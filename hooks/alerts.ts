import { atom, read } from 'claude-code'
import type { EngineInterface, MatchedHook, PluginOptions, SessionRateLimit } from 'claude-code'

import type { AgentRun } from '../types'

import { costOf } from './format.ts'
import type { Usage } from './format.ts'
import { safely } from './guard.ts'
import { recordRunway, resetMinute } from './runway.ts'
import { currentSessionId } from './session.ts'

// A2, alerts: a budget cap (toast at 80%, notify at 100%), a runaway agent (3× its profile's median cost or steps)
// and a pool advisory (N agents running). Passive: nothing is denied or stopped. The root's own usage ledger stays
// the authority; these read their thresholds from the plugin's options alone.

const agents = atom({ plugin: 'the-crew', key: 'agents' } as const, [])
const root = atom({ plugin: 'the-crew', key: 'root' } as const, null)
const children = atom({ plugin: 'the-crew', key: 'children' } as const, [])

/** The alert settings, read from the plugin's options. */
export type AlertSettings = {
  /** What the cap counts: a rate-limit window's per cent used, or the root tree's estimated dollars. */
  capUnit: 'percent' | 'usd'
  /** The cap; 0 is none. */
  capValue: number
  isRunawayOn: boolean
  /** Running agents that raise the pool advisory; 0 is off. */
  poolSize: number
}

const num = (v: unknown): number => {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : NaN
  return Number.isFinite(n) && n > 0 ? n : 0
}

/**
 * The alert settings from the plugin's options: no cap, the runaway alert on and the pool advisory off by default.
 *
 * @param options - the plugin's options
 * @returns the settings
 */
export const alertSettings = (options: PluginOptions): AlertSettings => ({
  capUnit: options.capUnit === 'usd' ? 'usd' : 'percent',
  capValue: num(options.capValue),
  isRunawayOn: options.runawayAlert !== 'off',
  poolSize: Math.floor(num(options.poolAdvisory)),
})

// --- the cap, once per threshold across every session

/** The cap's thresholds, as fractions of it: a toast at the first, a notification at the second. */
export const WARN = 0.8
export const FULL = 1
/** Every marker's key starts so; outside `session:*`, so the snapshot sweep leaves them alone. */
export const MARKER_PREFIX = 'alert:'
// Markers older than this are let go when a new one is written.
const MARKER_TTL_MS = 8 * 24 * 3_600_000

// The markers this process already claimed or saw claimed: never read from the store again. Markers are only
// ever added (or let go once past their time, long after their window), so one seen set stays set.
const settled = new Set<string>()

/**
 * Claims a threshold's marker in the shared store: true for the session whose token the marker still holds after
 * the store's other work, false where it was already set or another session's write replaced this one.
 *
 * The store has no compare-and-set. This session writes its own token, reads it back, lets old markers go (a few
 * store round trips), then reads it again: a session whose write landed in between owns the marker, and this one
 * stands down. Two sessions both notify only when one read the marker empty before the other wrote it and wrote
 * its own only after the other's second read: a window of the other's prune, at a moment of the same threshold
 * crossing in both. That rare double notification is accepted.
 *
 * @param key - the marker's key
 * @param at - now (ms)
 * @returns whether this call claimed it
 * @throws the store's error when it cannot be read or written
 */
export async function claimMarker($: EngineInterface, key: string, at: number): Promise<boolean> {
  if (settled.has(key)) return false
  if ((await $.store.get(key)) !== undefined) {
    settled.add(key)
    return false
  }
  const by = `${at}:${Math.random().toString(36).slice(2)}`
  const holds = async (): Promise<boolean> => ((await $.store.get(key)) as { by?: string } | undefined)?.by === by
  await $.store.set(key, { by, at })
  settled.add(key)
  if (!(await holds())) return false
  await pruneMarkers($, at)
  return holds()
}

// Lets go of markers past their time, so windows long gone do not pile up in the store.
async function pruneMarkers($: EngineInterface, at: number): Promise<void> {
  for (const key of await $.store.keys()) {
    if (!key.startsWith(MARKER_PREFIX)) continue
    const held = (await $.store.get(key)) as { at?: number } | undefined
    if (typeof held?.at !== 'number' || at - held.at > MARKER_TTL_MS) await $.store.delete(key)
  }
}

/** One threshold crossing to raise: its marker's key, and the message. */
type Crossing = { key: string; level: number; text: string }

// Raises the highest threshold newly claimed: a toast for the warning, a notification at the cap. A lower
// threshold crossed in the same step is claimed with it, silently, so it does not fire later.
async function raise($: EngineInterface, crossings: readonly Crossing[], at: number): Promise<void> {
  let isRaised = false
  for (const c of [...crossings].sort((a, b) => b.level - a.level)) {
    if (!(await claimMarker($, c.key, at)) || isRaised) continue
    isRaised = true
    if (c.level >= FULL) {
      $.ui.toast(c.text, { timeoutMs: 10_000 })
      await $.ui.notify(c.text, { title: 'The Crew' }).catch(() => undefined)
    } else {
      $.ui.toast(c.text, { timeoutMs: 8_000 })
    }
  }
}

const KIND_LABELS: Record<string, string> = { five_hour: '5h', seven_day: '7d', spend_limit: 'spend' }
const levelsOf = (fraction: number): number[] => [WARN, FULL].filter(l => fraction >= l)
const pct = (n: number): string => `${Math.round(n * 10) / 10}%`

/**
 * The rate-limit cap: each window past 80% (or 100%) of the cap, keyed on the window, so one alert per window and
 * threshold across every session (the windows are account-wide).
 *
 * @param rateLimits - the readings of one measure
 * @param s - the settings
 * @param at - now (ms)
 * @throws the store's error
 */
export async function checkPercentCap($: EngineInterface, rateLimits: readonly SessionRateLimit[], s: AlertSettings, at: number): Promise<void> {
  if (s.capUnit !== 'percent' || s.capValue <= 0) return
  const crossings: Crossing[] = []
  for (const r of rateLimits) {
    if (typeof r.percentUsed !== 'number' || !Number.isFinite(r.percentUsed)) continue
    const label = KIND_LABELS[r.kind] ?? r.kind
    for (const level of levelsOf(r.percentUsed / s.capValue)) {
      crossings.push({
        // The window by its reset to the minute, so a reset read a second apart is the same window.
        key: `${MARKER_PREFIX}percent:${r.kind}:${resetMinute(r.resetsAt) ?? 'none'}:${Math.round(level * 100)}`,
        level,
        text: level >= FULL
          ? `The Crew: the ${label} rate limit is at ${pct(r.percentUsed)}, past your ${pct(s.capValue)} cap.`
          : `The Crew: the ${label} rate limit is at ${pct(r.percentUsed)}, 80% of your ${pct(s.capValue)} cap.`,
      })
    }
  }
  await raise($, crossings, at)
}

/**
 * The root tree's estimated cost: this session's main row, its subagents (a folded row carries what it folds) and
 * the sessions it spawned (each its main session and subagents together).
 *
 * @returns the estimate in dollars
 */
export function treeCost(main: AgentRun | null, list: readonly AgentRun[], kids: readonly { costUsd: number }[]): number {
  const c = (n: unknown): number => (typeof n === 'number' && Number.isFinite(n) ? n : 0)
  return c(main?.costUsd) + list.reduce((n, a) => n + c(a.costUsd), 0) + kids.reduce((n, k) => n + c(k.costUsd), 0)
}

/**
 * The dollar cap on the root tree's estimated cost, keyed on this session (its tree): once per threshold.
 *
 * @param sessionId - this session's id, naming its tree
 * @param s - the settings
 * @param at - now (ms)
 * @throws the store's error
 */
export async function checkUsdCap($: EngineInterface, sessionId: string, s: AlertSettings, at: number): Promise<void> {
  if (s.capUnit !== 'usd' || s.capValue <= 0) return
  const cost = treeCost(await read($, root), await read($, agents), await read($, children))
  const money = (n: number): string => `$${n.toFixed(2)}`
  const crossings = levelsOf(cost / s.capValue).map(level => ({
    key: `${MARKER_PREFIX}usd:${sessionId || 'session'}:${Math.round(level * 100)}`,
    level,
    text: level >= FULL
      ? `The Crew: est. ${money(cost)} spent by this session and its spawned sessions, past your ${money(s.capValue)} cap.`
      : `The Crew: est. ${money(cost)} spent by this session and its spawned sessions, 80% of your ${money(s.capValue)} cap.`,
  }))
  await raise($, crossings, at)
}

// --- runaway agents and the pool advisory, this session's own

/** A profile's reservoir: at most RESERVOIR finished runs' cost and steps, and how many it has seen. */
type Reservoir = { cost: number[]; steps: number[]; seen: number }
/** Finished runs kept per profile for its median. */
export const RESERVOIR = 50
/** No runaway alert for a profile before this many of its runs finished. */
export const MIN_RUNS = 5
/** A running agent past this many times its profile's median cost or steps is a runaway. */
export const RUNAWAY_FACTOR = 3

const reservoirs = new Map<string, Reservoir>()
// Runs already counted in their profile's reservoir, and runs already alerted on.
const fed = new Set<string>()
const alerted = new Set<string>()
// Whether the pool advisory has fired since the running count was last below its size.
let isPoolFull = false

/** Clears the reservoirs, the alerts already raised and the markers seen (each session start; a new process starts with them empty). */
export const resetAlerts = (): void => {
  reservoirs.clear()
  fed.clear()
  alerted.clear()
  settled.clear()
  isPoolFull = false
}

const roleOf = (a: AgentRun): string => a.role || a.type || 'other'
const keyOf = (a: AgentRun): string => a.agentId || a.id

// The done runs a folded row kept as samples, each under its own role.
const feedTallies = (list: readonly AgentRun[]): void => {
  for (const t of list.flatMap(a => a.tally ?? [])) {
    for (const [cost, , steps, failed] of t.samples) if (!failed) feed(t.role, cost, steps)
  }
}

// Adds a run to a reservoir (Algorithm R: each of the runs seen is kept with the same chance).
const feed = (role: string, costUsd: number, steps: number): void => {
  const r = reservoirs.get(role) ?? { cost: [], steps: [], seen: 0 }
  r.seen += 1
  if (r.cost.length < RESERVOIR) {
    r.cost.push(costUsd)
    r.steps.push(steps)
  } else {
    const at = Math.floor(Math.random() * r.seen)
    if (at < RESERVOIR) {
      r.cost[at] = costUsd
      r.steps[at] = steps
    }
  }
  reservoirs.set(role, r)
}

const median = (xs: readonly number[]): number => {
  const s = [...xs].sort((a, b) => a - b)
  const mid = Math.floor(s.length / 2)
  return s.length === 0 ? 0 : s.length % 2 ? (s[mid] ?? 0) : ((s[mid - 1] ?? 0) + (s[mid] ?? 0)) / 2
}

/**
 * Counts the finished runs not yet counted, each in its profile's reservoir; failures are left out, and a folded
 * row counts only on the first call, by its tally. The live list is capped, so this is bounded per event.
 *
 * @param list - the live runs
 */
export function feedFinished(list: readonly AgentRun[]): void {
  // Nothing fed yet: a stored session is read for the first time, and its folded runs count by the samples their
  // tally kept. Later folds hold only runs fed as they finished.
  if (fed.size === 0) feedTallies(list)
  for (const a of list) {
    if (a.status !== 'done' || a.folded !== undefined || fed.has(keyOf(a))) continue
    fed.add(keyOf(a))
    feed(roleOf(a), a.costUsd || 0, a.steps || 0)
  }
}

/**
 * The runaway message for a running run, once per run: its cost or steps past RUNAWAY_FACTOR times its profile's
 * median, once MIN_RUNS of that profile finished.
 *
 * @param a - the run
 * @returns the message, or undefined when it is not (or already was) a runaway
 */
export function runawayOf(a: AgentRun): string | undefined {
  if (a.status !== 'running' || alerted.has(keyOf(a))) return undefined
  const role = roleOf(a)
  const r = reservoirs.get(role)
  if (!r || r.seen < MIN_RUNS) return undefined
  const cost = median(r.cost)
  const steps = median(r.steps)
  const costX = cost > 0 ? (a.costUsd || 0) / cost : 0
  const stepsX = steps > 0 ? (a.steps || 0) / steps : 0
  if (costX < RUNAWAY_FACTOR && stepsX < RUNAWAY_FACTOR) return undefined
  alerted.add(keyOf(a))
  const what = costX >= stepsX ? `est. $${(a.costUsd || 0).toFixed(2)}, ${costX.toFixed(1)}× the median` : `${a.steps} steps, ${stepsX.toFixed(1)}× the median`
  return `The Crew: ${a.description || role} (${role}) is at ${what} of ${r.seen} finished ${role} runs.`
}

/**
 * The pool advisory: once when the running count reaches the pool size, again only after it fell below.
 *
 * @param running - the agents running now
 * @param s - the settings
 * @returns the message, or undefined
 */
export function poolOf(running: number, s: AlertSettings): string | undefined {
  if (s.poolSize <= 0) return undefined
  if (running < s.poolSize) {
    isPoolFull = false
    return undefined
  }
  if (isPoolFull) return undefined
  isPoolFull = true
  return `The Crew: pool ${running}/${s.poolSize} running.`
}

/** A step's usage, which may name its model. */
type StepUsage = Usage & { model?: string }

/**
 * A run with the step just taken counted in: the panel's own `turn.step` handler, outside this one, writes the
 * row only after this one returns, so the row read here is a step behind.
 *
 * @param a - the run as the list holds it
 * @param usage - the step's usage, if it reported one
 * @param model - the step's model when its usage names none
 * @returns the run as the step leaves it
 */
export function withStep(a: AgentRun, usage: StepUsage | null | undefined, model: string): AgentRun {
  return usage ? { ...a, costUsd: a.costUsd + costOf(usage.model || model, usage, true), steps: a.steps + 1 } : a
}

// Checks the live runs: counts the finished, raises a runaway for the stepping run and the pool advisory.
async function checkRuns($: EngineInterface, agentId: string | undefined, s: AlertSettings, step?: { usage: StepUsage | null | undefined; model: string }): Promise<void> {
  if (!s.isRunawayOn && s.poolSize <= 0) return
  const list = await read($, agents)
  if (s.isRunawayOn) {
    feedFinished(list)
    const found = agentId ? list.find(a => a.agentId === agentId) : undefined
    const run = found && step ? withStep(found, step.usage, step.model) : found
    const text = run ? runawayOf(run) : undefined
    if (text) $.ui.toast(text, { timeoutMs: 10_000 })
  }
  const pool = poolOf(list.reduce((n, a) => n + (a.status === 'running' ? 1 : 0), 0), s)
  if (pool) $.ui.toast(pool, { timeoutMs: 6_000 })
}

// --- the hooks: each is registered with a matcher, beneath the panel's own unmatched handler of the event

type RateMeasureHook = MatchedHook<'session.measure', { changed: 'rateLimits' }>
type CostMeasureHook = MatchedHook<'session.measure', { changed: 'cost' }>
type SubStepHook = MatchedHook<'turn.step', { agentId: RegExp }>
type SubCompleteHook = MatchedHook<'turn.complete', { agentId: RegExp }>

/**
 * `session.measure` when a rate-limit window moved: a runway sample (A1), then the per cent cap (A2).
 *
 * @param $ - the engine
 * @param e - the event
 * @param next - the rest of the chain
 * @param options - the plugin's options
 * @returns the measure's own result
 */
export async function onRateMeasure($: EngineInterface, e: Parameters<RateMeasureHook>[1], next: Parameters<RateMeasureHook>[2], options: PluginOptions): Promise<Awaited<ReturnType<RateMeasureHook>>> {
  const measured = await next(e)
  const rateLimits = e.rateLimits ?? []
  if (rateLimits.length === 0) return measured
  await safely($, 'runway', async () => recordRunway($, rateLimits, await $.clock.now()))
  const s = alertSettings(options)
  if (s.capUnit === 'percent' && s.capValue > 0) await safely($, 'cap alert', async () => checkPercentCap($, rateLimits, s, await $.clock.now()))
  return measured
}

/**
 * `session.measure` when the session's cost grew: the dollar cap on the root tree (A2).
 *
 * @param $ - the engine
 * @param e - the event
 * @param next - the rest of the chain
 * @param options - the plugin's options
 * @returns the measure's own result
 */
export async function onCostMeasure($: EngineInterface, e: Parameters<CostMeasureHook>[1], next: Parameters<CostMeasureHook>[2], options: PluginOptions): Promise<Awaited<ReturnType<CostMeasureHook>>> {
  const measured = await next(e)
  const s = alertSettings(options)
  if (s.capUnit === 'usd' && s.capValue > 0) await safely($, 'cap alert', async () => checkUsdCap($, currentSessionId(), s, await $.clock.now()))
  return measured
}

/**
 * `turn.step` of a subagent: its request moved its cost and steps; checks it for a runaway, and the pool.
 *
 * @param $ - the engine
 * @param e - the event
 * @param next - the rest of the chain
 * @param options - the plugin's options
 * @returns the request's own result, its chunks passed through unchanged
 */
export async function* onSubagentStep($: EngineInterface, e: Parameters<SubStepHook>[1], next: Parameters<SubStepHook>[2], options: PluginOptions): ReturnType<SubStepHook> {
  const result = yield* next(e)
  const agentId = e.agentId
  await safely($, 'runaway alert', async () => checkRuns($, agentId, alertSettings(options), { usage: result.usage, model: e.model }))
  return result
}

/**
 * `turn.complete` of a subagent: counts it towards its profile's median once finished, checks the pool, and the
 * dollar cap (subagent spending moves it between main-thread measures).
 *
 * @param $ - the engine
 * @param e - the event
 * @param next - the rest of the chain
 * @param options - the plugin's options
 * @returns the rest of the chain's result
 */
export async function onSubagentComplete($: EngineInterface, e: Parameters<SubCompleteHook>[1], next: Parameters<SubCompleteHook>[2], options: PluginOptions): Promise<Awaited<ReturnType<SubCompleteHook>>> {
  const done = await next(e)
  const s = alertSettings(options)
  await safely($, 'alerts', async () => {
    await checkRuns($, undefined, s)
    if (s.capUnit === 'usd' && s.capValue > 0) await checkUsdCap($, currentSessionId(), s, await $.clock.now())
  })
  return done
}
