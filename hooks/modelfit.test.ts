import type { On } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'

import type { AgentRun } from '../types'

import { TREE_CHARS } from './draw.ts'
import { FOLD_ID } from './format.ts'
import { FIT_HEADING, FIT_MIN_RUNS, createFitCache, fitCache, fitChars, fitLine, fitRowsOf, fitTop, median, modelFitOf } from './modelfit.ts'
import type { PaneState } from './pane.ts'

// The model-fit table: per profile, model and effort, n, median est. $ and time, failure rate and failure $; rows
// under FIT_MIN_RUNS runs, running and folded rows left out; shown only in the opened List, within the tree budget.

const run = (i: number, over: Partial<AgentRun> = {}): AgentRun => ({
  id: `r${i}`,
  agentId: `a${i}`,
  type: 'general-purpose',
  role: 'implementer',
  description: `Task ${i}`,
  model: 'claude-opus-5-5',
  effort: 'high',
  status: 'done',
  startedAt: i * 100_000,
  endedAt: i * 100_000 + 60_000,
  contextTokens: 0,
  contextMax: 200_000,
  inputTokens: 10,
  outputTokens: 5,
  costUsd: 1,
  steps: 1,
  round: 1,
  ...over,
})

test('modelfit: median is the middle value, or the mean of the two middle ones', () => {
  expect(median([])).toBe(0)
  expect(median([3, 1, 2])).toBe(2)
  expect(median([4, 1, 3, 2])).toBe(2.5)
})

test('modelfit: a row\'s n, medians, failure rate and failure $ are computed from its ended runs', () => {
  // Five implementer runs on opus/high: costs 1..5, active times 1..5 min (one with 1 min idle), two failed.
  const runs = [
    run(1, { costUsd: 1, endedAt: 100_000 + 60_000 }),
    run(2, { costUsd: 2, endedAt: 200_000 + 120_000 }),
    run(3, { costUsd: 3, endedAt: 300_000 + 240_000, idleMs: 60_000 }),
    run(4, { costUsd: 4, endedAt: 400_000 + 240_000, status: 'failed' }),
    run(5, { costUsd: 5, endedAt: 500_000 + 300_000, status: 'failed' }),
  ]
  const [row, ...more] = modelFitOf(runs)
  expect(more).toHaveLength(0)
  expect(row).toEqual({ role: 'implementer', model: 'Opus 5.5', effort: 'high', n: 5, medianCost: 3, medianMs: 180_000, failRate: 0.4, failCost: 9 })
  expect(fitLine(row as never)).toContain('n 5 · ≈$3.00 · 3:00 · 40% failed · ≈$9.00')
})

test('modelfit: under FIT_MIN_RUNS no row; running, idle, folded and main-session rows are not counted', () => {
  const four = Array.from({ length: FIT_MIN_RUNS - 1 }, (_, i) => run(i))
  expect(modelFitOf(four)).toEqual([])
  const skipped = [
    run(90, { status: 'running', endedAt: undefined }),
    run(91, { status: 'idle' }),
    run(92, { id: FOLD_ID, folded: 50, foldedFailed: 3 }),
    run(93, { id: 'root' }),
  ]
  expect(modelFitOf([...four, ...skipped])).toEqual([])
  // The same run met twice (live and archived) counts once.
  expect(modelFitOf([...four, four[0] as AgentRun])).toEqual([])
})

test('modelfit: one row per (profile, model, effort), the most runs first', () => {
  const runs = [
    ...Array.from({ length: 5 }, (_, i) => run(i)),
    ...Array.from({ length: 6 }, (_, i) => run(10 + i, { effort: 'low' })),
    ...Array.from({ length: 7 }, (_, i) => run(20 + i, { role: 'critic' })),
    ...Array.from({ length: 5 }, (_, i) => run(30 + i, { model: 'claude-haiku-4-5' })),
  ]
  const rows = modelFitOf(runs)
  expect(rows.map(r => [r.role, r.model, r.effort, r.n])).toEqual([
    ['critic', 'Opus 5.5', 'high', 7],
    ['implementer', 'Opus 5.5', 'low', 6],
    ['implementer', 'Haiku 4.5', 'high', 5],
    ['implementer', 'Opus 5.5', 'high', 5],
  ])
})

test('modelfit: the cache recomputes only when the archive, the other sessions or the ended runs change', () => {
  const cache = createFitCache()
  const list = Array.from({ length: 6 }, (_, i) => run(i))
  const others: AgentRun[] = []
  const first = cache.rowsOf({ list, archived: [], archiveStamp: 1, others })
  expect(cache.computes()).toBe(1)
  // The same list, and the same runs read anew: no recompute.
  expect(cache.rowsOf({ list, archived: [], archiveStamp: 1, others })).toBe(first)
  expect(cache.rowsOf({ list: list.map(a => ({ ...a })), archived: [], archiveStamp: 1, others })).toBe(first)
  // A running run's change does not count either.
  expect(cache.rowsOf({ list: [...list, run(50, { status: 'running', endedAt: undefined })], archived: [], archiveStamp: 1, others })).toBe(first)
  expect(cache.computes()).toBe(1)
  // An ended run, a new archive stamp, or another sessions' read each recompute.
  cache.rowsOf({ list: [...list, run(60)], archived: [], archiveStamp: 1, others })
  cache.rowsOf({ list, archived: [], archiveStamp: 2, others })
  cache.rowsOf({ list, archived: [], archiveStamp: 2, others: [run(70)] })
  expect(cache.computes()).toBe(4)
})

test('modelfit: fitTop keeps the most-run rows that fit the room', () => {
  const rows = modelFitOf(Array.from({ length: 30 }, (_, i) => run(i, { role: ['implementer', 'critic', 'tester'][i % 3] })))
  expect(rows).toHaveLength(3)
  expect(fitTop(rows, 1_000_000)).toEqual(rows)
  expect(fitTop(rows, fitChars(rows.slice(0, 2)))).toEqual(rows.slice(0, 2))
  expect(fitTop(rows, 10)).toEqual([])
})

test('modelfit: a redraw whose state was read anew with the same runs does not recompute the table', () => {
  fitCache.reset()
  const list = Array.from({ length: 8 }, (_, i) => run(i))
  const others = { runs: Array.from({ length: 5 }, (_, i) => run(100 + i, { role: 'critic' })), sessions: 1, folded: 0 }
  const st = (over: Partial<PaneState>) => ({ list, archived: [], isAllSessions: false, others, ...over }) as PaneState
  const before = fitCache.computes()
  const first = fitRowsOf(st({}))
  expect(first).toHaveLength(1)
  // Redraws read the list anew: same runs, new objects.
  expect(fitRowsOf(st({ list: list.map(a => ({ ...a })) }))).toBe(first)
  expect(fitRowsOf(st({ list: list.map(a => ({ ...a })) }))).toBe(first)
  expect(fitCache.computes()).toBe(before + 1)
  // All sessions adds the other sessions' runs: recomputed once, then kept.
  const all = fitRowsOf(st({ isAllSessions: true }))
  expect(all.map(r => r.role)).toEqual(['implementer', 'critic'])
  expect(fitRowsOf(st({ isAllSessions: true }))).toBe(all)
  expect(fitCache.computes()).toBe(before + 2)
})

// --- in the pane: 400 finished runs of eight profiles, the list opened.

const PLUGIN = 'the-crew'
const NOW = Date.parse('2026-12-01T12:00:00Z')
const pane = { title: '', isFocused: false, bodyColumns: 60, placement: 'dock', scroll: { offset: 0, bodyRows: 30 }, view: {} } as const
const PROFILES = ['implementer', 'explorer', 'tester', 'critic', 'researcher', 'debugger', 'auditor', 'navigator']

const session = async ($: Engine, on: On) => {
  mock.clock(on, { now: NOW })
  mock.env(on, { LANG: 'en_US.UTF-8' })
  on('settings.read', async () => ({ value: {} }) as never)
  on('tool.register', (_$, e) => ({ value: { tool: `mcp__the-crew__${e.name}` } }))
  on('command.register', (_$, e) => ({ value: { command: e.name } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', async () => ({ cwd: '/repo' }) as never)
  on('agent.spawn', (_$, e) => ({ model: 'claude-opus-5-5', agentId: `a-${e.tool_use_id}` }))
  on('turn.start', (_$, e) => ({ turnId: e.turnId }))
  on('turn.complete', () => ({ text: '' }) as never)
  on('session.messages', () => ({ value: [] }) as never)
  await $.session.start({ source: 'startup', cwd: '/repo', surface: 'desktop', isInteractive: true } as never)
  await $.turn.start({ turnId: 'm1', text: 'go' } as never)
}

const finished = async ($: Engine, count: number) => {
  for (let i = 0; i < count; i++) {
    await $.agent.spawn({
      tool_use_id: `t${i}`,
      prompt: `Role: leaf; Profile: ${PROFILES[i % PROFILES.length]}`,
      description: `Task ${i}: a description of the work as long as the workflow writes them`,
      subagentType: 'general-purpose',
      provider: { plugin: 'engine', tier: 'core' },
      parentModel: 'claude-opus-5-5',
      background: true,
      fork: false,
    } as never)
  }
  for (let i = 0; i < count; i++) {
    await $.turn.complete({ turnId: `s${i}`, agentId: `a-t${i}`, reason: 'answer', answer: 'ok', durationMs: 1, isAborted: false } as never)
  }
}

const mount = ($: Engine) => $.ui.mount({ plugin: PLUGIN, surface: 'desktop', component: 'Pane', requestId: 'crew-agents', props: pane })

test('modelfit: the table shows only in the opened List, within the tree budget at 400 runs, and goes with List off', { timeoutMs: 120_000 } as never, async ($, on) => {
  await session($, on)
  await finished($, 400)
  const ui = await mount($)
  expect(await ui.find({ type: 'Text', text: FIT_HEADING })).toBeUndefined()
  await ui.press({ key: 'strip-list' })
  expect(await ui.find({ type: 'Text', text: FIT_HEADING })).toBeDefined()
  expect(JSON.stringify(await ui.drawn()).length).toBeLessThan(TREE_CHARS)
  // Every profile has 50 ended runs (live and archived together); each row reads n 50.
  const rows = await ui.findAll({ type: 'Text', text: /: n \d+ · ≈\$/ })
  expect(rows).toHaveLength(PROFILES.length)
  for (const el of rows) expect(JSON.stringify(el)).toContain('n 50 ·')
  // The list still holds several rows on its page.
  expect((await ui.findAll({ type: 'Box' })).filter(b => String(b.key).startsWith('lite-')).length).toBeGreaterThanOrEqual(5)
  // The next page keeps the table and the budget.
  await ui.press({ key: 'strip-pages-next' })
  expect(JSON.stringify(await ui.drawn()).length).toBeLessThan(TREE_CHARS)
  expect(await ui.find({ type: 'Text', text: FIT_HEADING })).toBeDefined()
  // List off: the table goes.
  await ui.press({ key: 'strip-list' })
  expect(await ui.find({ type: 'Text', text: FIT_HEADING })).toBeUndefined()
  await ui.unmount()
})
