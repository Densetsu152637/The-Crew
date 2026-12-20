import type { EngineInterface, On } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'

import type { AgentRun } from '../types'

import { MARKER_PREFIX, MIN_RUNS, alertSettings, checkPercentCap, claimMarker, feedFinished, poolOf, resetAlerts, runawayOf, treeCost, withStep } from './alerts.ts'

const NOW = Date.parse('2026-12-20T12:00:00Z')
const RESET = '2026-12-20T15:00:00Z'
const five = (percentUsed: number) => ({ kind: 'five_hour', percentUsed, resetsAt: RESET })

// One store shared by every simulated session, as `$.store` is plugin-wide.
const sharedStore = () => {
  const held = new Map<string, unknown>()
  const store = {
    get: async (k: string) => held.get(k),
    set: async (k: string, v: unknown) => { held.set(k, JSON.parse(JSON.stringify(v))) },
    delete: async (k: string) => { held.delete(k) },
    keys: async () => [...held.keys()],
  }
  return { held, store }
}
// A session over the shared store: what it toasted and notified.
const sessionOn = (store: ReturnType<typeof sharedStore>['store']) => {
  const toasts: string[] = []
  const notes: string[] = []
  const $ = {
    store,
    ui: {
      toast: (t: string) => { toasts.push(t) },
      notify: async (t: string) => { notes.push(t); return { isSent: true, channel: 'terminal_bell' } },
      log: () => undefined,
    },
  } as unknown as EngineInterface
  return { $, toasts, notes }
}

const run = (id: string, status: AgentRun['status'], costUsd: number, steps: number, over: Partial<AgentRun> = {}): AgentRun => ({
  id, agentId: id, type: 'doctrine:implementer', role: 'implementer', description: `Work ${id}`, model: 'claude-opus-5-5', status,
  startedAt: NOW, contextTokens: 0, contextMax: 0, inputTokens: 0, outputTokens: 0, costUsd, steps, round: 1, ...over,
})

test('alerts: by default no cap, the runaway alert on and the pool advisory off', () => {
  expect(alertSettings({})).toEqual({ capUnit: 'percent', capValue: 0, isRunawayOn: true, poolSize: 0 })
  expect(alertSettings({ capUnit: 'usd', capValue: 25, runawayAlert: 'off', poolAdvisory: 6 })).toEqual({ capUnit: 'usd', capValue: 25, isRunawayOn: false, poolSize: 6 })
  expect(alertSettings({ capValue: 'nonsense', poolAdvisory: -2 })).toMatchObject({ capValue: 0, poolSize: 0 })
})

test('alerts: the pool advisory is off by default, and fires once per time the pool fills', () => {
  resetAlerts()
  expect(poolOf(50, alertSettings({}))).toBeUndefined()
  const s = alertSettings({ poolAdvisory: 3 })
  expect(poolOf(2, s)).toBeUndefined()
  expect(poolOf(3, s)).toBe('The Crew: pool 3/3 running.')
  expect(poolOf(4, s)).toBeUndefined()
  expect(poolOf(2, s)).toBeUndefined()
  expect(poolOf(3, s)).toBe('The Crew: pool 3/3 running.')
})

test('alerts: the cap toasts at 80% and notifies at 100%, once across two sessions sharing a store', async () => {
  resetAlerts()
  const { held, store } = sharedStore()
  const a = sessionOn(store)
  const b = sessionOn(store)
  const s = alertSettings({ capUnit: 'percent', capValue: 50 })
  // Below 80% of the cap: nothing.
  await checkPercentCap(a.$, [five(39)], s, NOW)
  expect([a.toasts, b.toasts, a.notes, b.notes].map(x => x.length)).toEqual([0, 0, 0, 0])
  // 40% is 80% of a 50% cap: session A toasts; B, measuring the same window, does not.
  await checkPercentCap(a.$, [five(40)], s, NOW)
  await checkPercentCap(b.$, [five(41)], s, NOW + 1)
  await checkPercentCap(a.$, [five(42)], s, NOW + 2)
  expect(a.toasts).toEqual(['The Crew: the 5h rate limit is at 40%, 80% of your 50% cap.'])
  expect(b.toasts).toEqual([])
  // At the cap: B notifies (its first to see it); A, later, does not.
  await checkPercentCap(b.$, [five(50)], s, NOW + 3)
  await checkPercentCap(a.$, [five(55)], s, NOW + 4)
  expect(b.notes).toEqual(['The Crew: the 5h rate limit is at 50%, past your 50% cap.'])
  expect(a.notes).toEqual([])
  expect([...held.keys()].filter(k => k.startsWith(MARKER_PREFIX)).length).toBe(2)
  // A new window (a different reset) alerts again.
  await checkPercentCap(a.$, [{ ...five(45), resetsAt: '2026-12-20T20:00:00Z' }], s, NOW + 5)
  expect(a.toasts.length).toBe(2)
})

test('alerts: a jump past the cap notifies once and claims the 80% threshold silently', async () => {
  resetAlerts()
  const { store } = sharedStore()
  const a = sessionOn(store)
  const s = alertSettings({ capValue: 50 })
  await checkPercentCap(a.$, [five(60)], s, NOW)
  await checkPercentCap(a.$, [five(61)], s, NOW + 1)
  expect(a.notes.length).toBe(1)
  expect(a.toasts).toEqual(['The Crew: the 5h rate limit is at 60%, past your 50% cap.'])
})

test('alerts: a marker is claimed once, and old markers are let go', async () => {
  resetAlerts()
  const { held, store } = sharedStore()
  const a = sessionOn(store)
  held.set(`${MARKER_PREFIX}old`, { by: 'x', at: NOW - 30 * 24 * 3_600_000 })
  held.set('runway', { five_hour: { samples: [] } })
  expect(await claimMarker(a.$, `${MARKER_PREFIX}k`, NOW)).toBe(true)
  expect(await claimMarker(a.$, `${MARKER_PREFIX}k`, NOW)).toBe(false)
  expect([...held.keys()].sort()).toEqual([`${MARKER_PREFIX}k`, 'runway'])
})

// A store over `held` that counts its reads; the n-th read of a key takes the value first, then runs `onGet`
// (awaited) before answering it.
const countingStore = (held: Map<string, unknown>, onGet: (key: string, n: number) => Promise<void> = async () => undefined) => {
  const reads = new Map<string, number>()
  return {
    reads,
    store: {
      get: async (k: string) => {
        const n = (reads.get(k) ?? 0) + 1
        reads.set(k, n)
        const value = held.get(k)
        await onGet(k, n)
        return value
      },
      set: async (k: string, v: unknown) => { held.set(k, JSON.parse(JSON.stringify(v))) },
      delete: async (k: string) => { held.delete(k) },
      keys: async () => [...held.keys()],
    },
  }
}

test('alerts: a session whose write is replaced before its second read stands down, so only one claims', async () => {
  resetAlerts()
  const held = new Map<string, unknown>()
  const key = `${MARKER_PREFIX}race`
  // B read the marker empty before A wrote it, and writes its own just after A's first read-back: A must stand down.
  let releaseB = (): void => undefined
  const bMayWrite = new Promise<void>(resolve => { releaseB = resolve })
  let bWrote = (): void => undefined
  const bHasWritten = new Promise<void>(resolve => { bWrote = resolve })
  const a = countingStore(held, async (k, n) => {
    if (k !== key) return
    // A's read-back (its second read of the key) still finds its own token, then lets B write; A's next read
    // (the prune's) answers only once B wrote, so A's last read finds B's token.
    if (n === 2) releaseB()
    if (n === 3) await bHasWritten
  })
  const bBase = countingStore(held)
  const b = { ...bBase.store, set: async (k: string, v: unknown) => { await bMayWrite; await bBase.store.set(k, v); bWrote() } }
  const sa = sessionOn(a.store)
  const sb = sessionOn(b)
  // The two sessions are one process here; each must read the store itself, as two processes would.
  const claimA = claimMarker(sa.$, key, NOW)
  const bRead = await b.get(key)
  expect(bRead).toBeUndefined()
  const claimB = (async () => {
    await b.set(key, { by: 'b', at: NOW })
    return ((await b.get(key)) as { by?: string }).by === 'b'
  })()
  const [wonA, wonB] = await Promise.all([claimA, claimB])
  expect(wonA).toBe(false)
  expect(wonB).toBe(true)
})

test('alerts: a marker claimed or seen claimed is not read from the store again', async () => {
  resetAlerts()
  const held = new Map<string, unknown>()
  const { reads, store } = countingStore(held)
  const a = sessionOn(store)
  const s = alertSettings({ capUnit: 'percent', capValue: 50 })
  await checkPercentCap(a.$, [five(60)], s, NOW)
  const full = `${MARKER_PREFIX}percent:five_hour:2026-12-20T15:00:00.000Z:100`
  const warn = `${MARKER_PREFIX}percent:five_hour:2026-12-20T15:00:00.000Z:80`
  const after = [reads.get(full), reads.get(warn)]
  for (let i = 0; i < 20; i++) await checkPercentCap(a.$, [five(61 + i)], s, NOW + i)
  expect([reads.get(full), reads.get(warn)]).toEqual(after)
  // Another process's marker, seen once, is not read again either.
  resetAlerts()
  held.set(`${MARKER_PREFIX}other`, { by: 'x', at: NOW })
  expect(await claimMarker(a.$, `${MARKER_PREFIX}other`, NOW)).toBe(false)
  expect(await claimMarker(a.$, `${MARKER_PREFIX}other`, NOW)).toBe(false)
  expect(reads.get(`${MARKER_PREFIX}other`)).toBe(1)
})

test('alerts: a reset reported a few seconds apart keys the same marker, to the minute', async () => {
  resetAlerts()
  const { held, store } = sharedStore()
  const a = sessionOn(store)
  const s = alertSettings({ capValue: 50 })
  await checkPercentCap(a.$, [{ ...five(41), resetsAt: '2026-12-20T15:00:01Z' }], s, NOW)
  await checkPercentCap(a.$, [{ ...five(42), resetsAt: '2026-12-20T14:59:59.400Z' }], s, NOW + 1)
  resetAlerts()
  await checkPercentCap(a.$, [{ ...five(43), resetsAt: '2026-12-20T15:00:02Z' }], s, NOW + 2)
  expect(a.toasts.length).toBe(1)
  expect([...held.keys()]).toEqual([`${MARKER_PREFIX}percent:five_hour:2026-12-20T15:00:00.000Z:80`])
})

test('alerts: the runaway check counts the step just taken', () => {
  const a = run('s', 'running', 1, 4)
  const usage = { model: 'claude-opus-5-5', input_tokens: 1000, output_tokens: 100, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }
  const stepped = withStep(a, usage, 'claude-opus-5-5')
  expect(stepped.steps).toBe(5)
  expect(stepped.costUsd).toBeGreaterThan(1)
  expect(withStep(a, null, 'claude-opus-5-5')).toBe(a)
})

test('alerts: the root tree costs its main row, its subagents and its spawned sessions', () => {
  expect(treeCost(run('root', 'idle', 1, 0), [run('a', 'done', 2, 1), run('b', 'running', 0.5, 1)], [{ costUsd: 3 }])).toBe(6.5)
  expect(treeCost(null, [], [])).toBe(0)
})

test('alerts: a runaway only after 5 finished runs of its profile, and once per agent', () => {
  resetAlerts()
  const live = run('live', 'running', 10, 4)
  const finished = [1, 2, 3, 4].map(i => run(`d${i}`, 'done', 1, 10))
  feedFinished([...finished, run('f', 'failed', 1, 10), { ...run('crew:folded', 'done', 1, 10), folded: 40 }])
  // Four done runs (the failure and the folded row not counted): too few.
  expect(MIN_RUNS).toBe(5)
  expect(runawayOf(live)).toBeUndefined()
  // A fifth, and the same runs again (counted once each).
  feedFinished([...finished, run('d5', 'done', 1, 10)])
  const text = runawayOf(live)
  expect(text).toBe('The Crew: Work live (implementer) is at est. $10.00, 10.0× the median of 5 finished implementer runs.')
  // Once per agent.
  expect(runawayOf({ ...live, costUsd: 20 })).toBeUndefined()
  // Under 3× on both: none; steps alone past 3×: one.
  expect(runawayOf(run('calm', 'running', 2.9, 29))).toBeUndefined()
  expect(runawayOf(run('busy', 'running', 1, 31))).toMatch(/31 steps, 3\.1× the median/)
  // Another profile has its own median, still empty.
  expect(runawayOf(run('x', 'running', 50, 50, { role: 'critic' }))).toBeUndefined()
})

// The engine with the plugin loaded: its measures carry the readings to the cap, its toasts and notifications heard.
async function session($: Engine, on: On, more: () => void = () => undefined) {
  mock.clock(on, { now: NOW })
  mock.env(on, { LANG: 'en_US.UTF-8' })
  const held = new Map<string, unknown>()
  on('store.get', (_$, e) => ({ value: held.get(e.key) }) as never)
  on('store.set', (_$, e) => { held.set(e.key, JSON.parse(JSON.stringify(e.value))); return { value: undefined } as never })
  on('store.delete', (_$, e) => { held.delete(e.key); return { value: undefined } as never })
  on('store.keys', () => ({ value: [...held.keys()] }) as never)
  on('settings.read', async () => ({ value: {} }) as never)
  on('session.start', async () => ({ cwd: '/repo' }) as never)
  on('session.measure', (_$, e) => ({ changed: e.changed }))
  const toasts: string[] = []
  const notes: string[] = []
  on('ui.toast', (_$, e) => { toasts.push(e.text); return { value: undefined } as never })
  on('ui.notify', (_$, e) => { notes.push(e.text); return { value: { isSent: true, channel: 'terminal_bell' } } as never })
  on('ui.log', () => ({ value: undefined }) as never)
  more()
  await $.session.start({ source: 'startup', cwd: '/repo', surface: 'terminal', isInteractive: true } as never)
  const measure = (percentUsed: number) => $.session.measure({ context: { window: 1_000_000 }, rateLimits: [five(percentUsed)], changed: ['rateLimits'] } as never)
  return { toasts, notes, measure }
}

test('alerts: with no cap set, a measure raises nothing', async ($, on) => {
  const { toasts, notes, measure } = await session($, on)
  await measure(99)
  expect([toasts, notes]).toEqual([[], []])
})

test('alerts: a rate-limit cap from the options toasts and notifies through the engine', { options: { capValue: 50 } } as never, async ($, on) => {
  const { toasts, notes, measure } = await session($, on)
  await measure(30)
  await measure(41)
  await measure(42)
  expect(toasts).toEqual(['The Crew: the 5h rate limit is at 41%, 80% of your 50% cap.'])
  await measure(51)
  expect(notes).toEqual(['The Crew: the 5h rate limit is at 51%, past your 50% cap.'])
})

// A subagent spawned and stepping, with the plugin loaded: the matched turn.step handler runs the pool check.
async function crew($: Engine, on: On) {
  const MODEL = 'claude-haiku-4-5'
  const heard = await session($, on, () => {
    on('tool.register', (_$, e) => ({ value: { tool: `mcp__the-crew__${e.name}` } }))
    on('command.register', (_$, e) => ({ value: { command: e.name } }))
    on('ui.open', () => ({ value: { isPlaced: true } }))
    on('session.usage', () => ({ value: { startedAt: NOW, context: { window: 1_000_000 }, rateLimits: [] } }) as never)
    on('agent.spawn', () => ({ model: MODEL, agentId: 'a1' }))
    on('turn.step', async function* (_$, e) {
      return { turnId: e.turnId, index: 0, answer: '', toolUses: [], stopReason: 'end_turn', usage: (e as { usage?: unknown }).usage ?? null } as never
    })
  })
  await $.agent.spawn({ tool_use_id: 't1', prompt: 'p', description: 'Pool work', subagentType: 'general-purpose', provider: 'engine', parentModel: MODEL, background: false, fork: false } as never)
  const usage = { model: MODEL, input_tokens: 100, output_tokens: 10, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }
  const step = async () => {
    const stream = ($.turn.step as (e: unknown) => AsyncIterable<unknown>)({ index: 0, messageCount: 1, turnId: 'turn', model: MODEL, agentId: 'a1', usage })
    for await (const _ of stream) void _
  }
  return { ...heard, step }
}

test('alerts: the pool advisory stays silent by default with an agent running', async ($, on) => {
  resetAlerts()
  const { toasts, step } = await crew($, on)
  await step()
  await step()
  expect(toasts.filter(t => t.includes('pool'))).toEqual([])
})

test('alerts: with poolAdvisory set, a subagent step at the pool size toasts once', { options: { poolAdvisory: 1 } } as never, async ($, on) => {
  resetAlerts()
  const { toasts, step } = await crew($, on)
  await step()
  await step()
  expect(toasts.filter(t => t.includes('pool'))).toEqual(['The Crew: pool 1/1 running.'])
})

test('alerts: a new session start lets go of the last session\'s alerts, so the pool advisory can fire again', { options: { poolAdvisory: 1 } } as never, async ($, on) => {
  resetAlerts()
  const { toasts, step } = await crew($, on)
  await step()
  expect(toasts.filter(t => t.includes('pool')).length).toBe(1)
  // A /clear in the same process: a new session starts with the subagent still listed as running.
  await $.session.start({ source: 'clear', cwd: '/repo', surface: 'terminal', isInteractive: true } as never)
  await step()
  expect(toasts.filter(t => t.includes('pool')).length).toBe(2)
})
