// What the folded row remembers of the runs it stands for: their figures summed by role (with the type where the
// role's word is the type, and the model and effort the model-fit table groups by). Bounded by the roles, not by
// the runs. Pure: imports nothing that runs the engine.

import type { AgentRun, RoleTally, TallySample } from '../types'

import { isFolded, labelType, modelName, roleOf } from './format.ts'

/** The most entries a tally keeps apart; past it a new combination is summed under its role alone. */
export const TALLY_MAX = 48
/** The newest runs an entry keeps as samples, for the model-fit table's medians and the runaway alert's. */
export const SAMPLE_MAX = 16

/** A run's time at work: its end less its start and the spans it sat finished; 0 for one with no end. */
export const workedMs = (a: AgentRun): number =>
  a.endedAt !== undefined ? Math.max(0, a.endedAt - a.startedAt - (a.idleMs ?? 0)) : 0

const keyOf = (t: Pick<RoleTally, 'role' | 'type' | 'model' | 'effort'>): string => JSON.stringify([t.role, t.type ?? '', t.model, t.effort ?? ''])

// One run as an entry of its own.
const entryOf = (a: AgentRun): RoleTally => {
  const type = labelType(a)
  const failed = a.status === 'failed'
  const costUsd = a.costUsd || 0
  return {
    role: roleOf(a),
    ...(type ? { type } : {}),
    model: modelName(a.model),
    ...(a.effort ? { effort: a.effort } : {}),
    runs: 1,
    failed: failed ? 1 : 0,
    failedCostUsd: failed ? costUsd : 0,
    inputTokens: a.inputTokens || 0,
    outputTokens: a.outputTokens || 0,
    costUsd,
    timeMs: workedMs(a),
    steps: a.steps || 0,
    samples: [[costUsd, workedMs(a), a.steps || 0, failed ? 1 : 0]],
  }
}

const added = (x: RoleTally, y: RoleTally): RoleTally => ({
  ...x,
  runs: x.runs + y.runs,
  failed: x.failed + y.failed,
  failedCostUsd: x.failedCostUsd + y.failedCostUsd,
  inputTokens: x.inputTokens + y.inputTokens,
  outputTokens: x.outputTokens + y.outputTokens,
  costUsd: x.costUsd + y.costUsd,
  timeMs: x.timeMs + y.timeMs,
  steps: x.steps + y.steps,
  samples: [...x.samples, ...y.samples].slice(-SAMPLE_MAX),
})

// Entries of one combination summed, in the order first seen.
const merged = (entries: readonly RoleTally[]): RoleTally[] => {
  const by = new Map<string, RoleTally>()
  for (const t of entries) {
    const own = keyOf(t)
    const key = by.has(own) || by.size < TALLY_MAX ? own : keyOf({ role: t.role, model: '' })
    const prior = by.get(key)
    if (prior) by.set(key, added(prior, t))
    else if (key === own) by.set(key, t)
    else by.set(key, { ...t, type: undefined, model: '', effort: undefined })
  }
  return [...by.values()]
}

/** The tally of `rows`: a folded row brings the tally it has (none from an older version), any other run itself. */
export const tallyOf = (rows: readonly AgentRun[]): RoleTally[] =>
  merged(rows.flatMap(a => (isFolded(a) ? a.tally ?? [] : [entryOf(a)])))

/** What a folded row stands for beyond its tally: the runs whose role is not known (folded by an older version). */
export type Untallied = { runs: number; failed: number; costUsd: number; inputTokens: number; outputTokens: number; steps: number }

/** The folded row's figures less its tally's; zero runs when the tally covers them all. */
export function untallied(fold: AgentRun): Untallied {
  const tally = fold.tally ?? []
  const rest = (total: number, of: (t: RoleTally) => number): number => Math.max(0, total - tally.reduce((n, t) => n + of(t), 0))
  return {
    runs: rest(fold.folded ?? 0, t => t.runs),
    failed: rest(fold.foldedFailed ?? 0, t => t.failed),
    costUsd: rest(fold.costUsd, t => t.costUsd),
    inputTokens: rest(fold.inputTokens, t => t.inputTokens),
    outputTokens: rest(fold.outputTokens, t => t.outputTokens),
    steps: rest(fold.steps, t => t.steps),
  }
}

// The samples left once each of `gone`'s is taken out, once.
const without = (samples: readonly TallySample[], gone: readonly TallySample[]): TallySample[] => {
  const counts = new Map<string, number>()
  for (const s of gone) counts.set(String(s), (counts.get(String(s)) ?? 0) + 1)
  return samples.filter(s => {
    const n = counts.get(String(s)) ?? 0
    if (n > 0) counts.set(String(s), n - 1)
    return n === 0
  })
}

/** `tally` less the runs `rows`, which it counts; an entry left with no runs goes. */
export function tallyLess(tally: readonly RoleTally[], rows: readonly AgentRun[]): RoleTally[] {
  const by = new Map(tally.map(t => [keyOf(t), t]))
  for (const a of rows) {
    const one = entryOf(a)
    // Past TALLY_MAX the run was summed under its role alone.
    const key = by.has(keyOf(one)) ? keyOf(one) : keyOf({ role: one.role, model: '' })
    const t = by.get(key)
    if (!t) continue
    by.set(key, {
      ...t,
      runs: t.runs - 1,
      failed: Math.max(0, t.failed - one.failed),
      failedCostUsd: Math.max(0, t.failedCostUsd - one.failedCostUsd),
      inputTokens: Math.max(0, t.inputTokens - one.inputTokens),
      outputTokens: Math.max(0, t.outputTokens - one.outputTokens),
      costUsd: Math.max(0, t.costUsd - one.costUsd),
      timeMs: Math.max(0, t.timeMs - one.timeMs),
      steps: Math.max(0, t.steps - one.steps),
      samples: without(t.samples, one.samples),
    })
  }
  return [...by.values()].filter(t => t.runs > 0)
}

// A stored name is clipped to this many characters.
const NAME_CHARS = 80
const count = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0)
const name = (v: unknown): string => (typeof v === 'string' ? v.slice(0, NAME_CHARS) : '')

const isSample = (v: unknown): v is TallySample => Array.isArray(v) && v.length === 4 && v.every(n => typeof n === 'number' && Number.isFinite(n) && n >= 0)

const reviveEntry = (v: unknown): RoleTally[] => {
  if (typeof v !== 'object' || v === null) return []
  const t = v as Record<string, unknown>
  const role = name(t.role)
  const runs = Math.floor(count(t.runs))
  if (!role || !runs) return []
  return [{
    role,
    ...(name(t.type) ? { type: name(t.type) } : {}),
    model: name(t.model),
    ...(name(t.effort) ? { effort: name(t.effort) } : {}),
    runs,
    failed: Math.min(runs, Math.floor(count(t.failed))),
    failedCostUsd: count(t.failedCostUsd),
    inputTokens: count(t.inputTokens),
    outputTokens: count(t.outputTokens),
    costUsd: count(t.costUsd),
    timeMs: count(t.timeMs),
    steps: count(t.steps),
    samples: Array.isArray(t.samples) ? t.samples.filter(isSample).slice(-SAMPLE_MAX) : [],
  }]
}

/**
 * A stored tally, read field by field; undefined when there is none, or when it counts more runs than the row
 * stands for (`folded`), which shows them as of unknown role.
 */
export function reviveTally(v: unknown, folded: number): RoleTally[] | undefined {
  if (!Array.isArray(v)) return undefined
  const tally = merged(v.flatMap(reviveEntry))
  return tally.length && tally.reduce((n, t) => n + t.runs, 0) <= folded ? tally : undefined
}
