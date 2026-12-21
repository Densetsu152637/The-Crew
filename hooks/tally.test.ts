import type { On } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'

import type { AgentRun, RoleTally } from '../types'

import { feedFinished, resetAlerts, runawayOf } from './alerts.ts'
import { costByRole } from './draw-cost.ts'
import { LIVE_KEEP, LIVE_SLACK, archivedRuns, capLive, expandFold, resetArchive } from './fold.ts'
import { FOLD_ID, ROOT_ID, isFolded, roleLabel, roleOf, tr } from './format.ts'
import { fitSnapshot, foldRows, reviveSnapshot } from './keep.ts'
import type { Snapshot } from './keep.ts'
import { modelFitOf } from './modelfit.ts'
import { SAMPLE_MAX, TALLY_MAX } from './tally.ts'
import { usageOf } from './usage.ts'

const ROLES = ['implementer', 'critic', 'explorer'] as const
const MODELS = ['claude-haiku-4-5', 'claude-sonnet-5-5']
const NOW = Date.parse('2026-12-20T12:00:00Z')

const run = (i: number, over: Partial<AgentRun> = {}): AgentRun => ({
  id: `r${i}`, agentId: `a${i}`, type: `doctrine:${ROLES[i % 3]}`, role: ROLES[i % 3], description: `Task ${i}`,
  model: MODELS[i % 2] ?? '', status: i % 7 === 0 ? 'failed' : 'done', startedAt: i * 1000, endedAt: i * 1000 + 100 + i,
  contextTokens: 0, contextMax: 200_000, inputTokens: 10 + i, outputTokens: 5 + i, costUsd: 0.1 + i / 1000, steps: 1 + (i % 4), round: 1,
  ...over,
})
const runs = (n: number, from = 0): AgentRun[] => Array.from({ length: n }, (_, i) => run(from + i))
const sum = <T,>(list: readonly T[], of: (x: T) => number): number => list.reduce((n, x) => n + of(x), 0)
const byRole = (rows: readonly AgentRun[]): Record<string, number> =>
  Object.fromEntries(costByRole(rows).map(g => [g.label, g.n]))
const tallied = (fold: AgentRun): Record<string, number> =>
  (fold.tally ?? []).reduce<Record<string, number>>((by, t) => ({ ...by, [t.role]: (by[t.role] ?? 0) + t.runs }), {})
const snapshot = (agents: AgentRun[]): Snapshot => ({ shape: 2, savedAt: NOW, flow: null, root: null, panel: { isCompact: false }, agents })

test('tally: its entries sum exactly to the folded row, over mixed roles, models and failures', () => {
  const list = runs(300)
  const fold = foldRows(list)
  const tally = fold.tally ?? []
  const of = (pick: (t: RoleTally) => number) => sum(tally, pick)
  expect(of(t => t.runs)).toBe(fold.folded)
  expect(of(t => t.failed)).toBe(fold.foldedFailed)
  expect(of(t => t.inputTokens)).toBe(fold.inputTokens)
  expect(of(t => t.outputTokens)).toBe(fold.outputTokens)
  expect(of(t => t.costUsd)).toBe(fold.costUsd)
  expect(of(t => t.steps)).toBe(fold.steps)
  expect(of(t => t.timeMs)).toBe((fold.endedAt ?? 0) - fold.startedAt)
  expect(tallied(fold)).toEqual({ implementer: 100, critic: 100, explorer: 100 })
  expect(of(t => t.failed)).toBe(list.filter(a => a.status === 'failed').length)
  // Three roles by two models: bounded by the combinations, not by the runs.
  expect(tally).toHaveLength(6)
  expect(tally.every(t => t.samples.length <= SAMPLE_MAX)).toBe(true)
  expect(roleLabel(fold)).toBe(tr().earlierMany)
})

test('tally: many distinct agent types stay bounded, and the totals stay exact', () => {
  const fold = foldRows(runs(500).map((a, i) => ({ ...a, role: 'other', type: `custom-${i}` })))
  // The cap, plus the one entry the overflow of this role is summed under.
  expect((fold.tally ?? []).length).toBeLessThanOrEqual(TALLY_MAX + 1)
  expect(sum(fold.tally ?? [], t => t.runs)).toBe(500)
})

test('tally: the breakdown by role counts folded runs under their own roles, with the archive and without', () => {
  resetArchive()
  const all = runs(LIVE_KEEP + LIVE_SLACK + 80)
  const live = capLive(all)
  expect(byRole(live)).toEqual(byRole(all))
  expect(byRole(expandFold(live, archivedRuns()))).toEqual(byRole(all))
  expect(Object.keys(byRole(live))).not.toContain('folded')
  resetArchive()
})

test('tally: folding twice, a stored copy and a reload keep it', () => {
  const first = foldRows(runs(200))
  const twice = foldRows([first, ...runs(100, 200)])
  expect(tallied(twice)).toEqual(tallied(foldRows(runs(300))))
  expect(twice.folded).toBe(300)
  const fitted = fitSnapshot(snapshot([twice, ...runs(400, 300)]), 40_000)
  const back = reviveSnapshot(JSON.parse(JSON.stringify(fitted)))
  const fold = back?.agents.find(isFolded)
  expect(sum(fold?.tally ?? [], t => t.runs)).toBe(fold?.folded)
  expect(byRole(back?.agents ?? [])).toEqual(byRole(runs(700)))
  const again = reviveSnapshot(JSON.parse(JSON.stringify(back)))
  expect(again?.agents.find(isFolded)?.tally).toEqual(fold?.tally)
})

test('tally: an older copy with no tally keeps its totals, as earlier subagents of no known role', () => {
  const old = {
    id: FOLD_ID, type: 'folded', role: 'other', description: '', model: '', status: 'done', startedAt: 0, endedAt: 500,
    inputTokens: 100, outputTokens: 50, costUsd: 9, steps: 30, folded: 40, foldedFailed: 3,
  }
  const fold = reviveSnapshot({ shape: 2, savedAt: NOW, agents: [old] })?.agents[0] as AgentRun
  expect([fold.folded, fold.foldedFailed, fold.inputTokens, fold.costUsd]).toEqual([40, 3, 100, 9])
  expect(fold.type).not.toBe('folded')
  expect(costByRole([fold]).map(g => [g.label, g.n, g.cost])).toEqual([[tr().earlierMany, 40, 9]])
  // Folded again with newer runs: the old ones stay unknown, the new ones keep their roles.
  const next = foldRows([fold, ...runs(6)])
  expect(next.folded).toBe(46)
  expect(next.costUsd).toBe(sum(next.tally ?? [], t => t.costUsd) + 9)
  expect(byRole([next])).toEqual({ [tr().earlierMany]: 40, implementer: 2, critic: 2, explorer: 2 })
})

test('tally: the model-fit table and the runaway alert read folded runs under their roles', () => {
  const list = runs(120).map(a => ({ ...a, status: 'done' as const, model: 'claude-haiku-4-5', costUsd: 1 }))
  const fold = foldRows(list)
  const fit = modelFitOf([fold])
  expect(fit.map(r => [r.role, r.n, r.medianCost])).toEqual([['critic', 40, 1], ['explorer', 40, 1], ['implementer', 40, 1]])
  expect(modelFitOf(list).map(r => [r.role, r.n])).toEqual(fit.map(r => [r.role, r.n]))
  resetAlerts()
  feedFinished([fold])
  expect(runawayOf({ ...run(1, { id: 'now', agentId: 'now', status: 'running', costUsd: 50 }), role: 'critic' })).toBeDefined()
  resetAlerts()
})

test('tally: the whole-session chart legend counts folded runs by role', () => {
  const fold = foldRows(runs(30))
  const chart = usageOf([fold, run(31, { startedAt: NOW - 1000, endedAt: NOW })], NOW, 'total', 0)
  expect(chart.types.map(t => [t.role, t.runs]).sort()).toEqual([['critic', 11], ['explorer', 10], ['implementer', 10]])
})

// A session whose subagents a Workflow spawns: each carries the run's one tool call id and its own agent type.
const workflow = async ($: Engine, on: On) => {
  const state: { rows: AgentRun[] } = { rows: [] }
  mock.clock(on, { now: NOW })
  mock.env(on, { LANG: 'en_US.UTF-8' })
  on('state.set', { plugin: 'the-crew' }, (_$, e, next) => {
    const write = e as unknown as { key: string; value: unknown }
    if (write.key === 'agents') state.rows = write.value as AgentRun[]
    return next(e)
  })
  on('settings.read', async () => ({ value: {} }) as never)
  on('tool.register', (_$, e) => ({ value: { tool: `mcp__the-crew__${e.name}` } }))
  on('command.register', (_$, e) => ({ value: { command: e.name } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', async () => ({ cwd: '/repo' }) as never)
  on('session.id', () => ({ value: 'sess-wf' }) as never)
  on('agent.spawn', (_$, e) => ({ model: 'claude-haiku-4-5', agentId: `w-${e.description}` }))
  on('turn.complete', () => ({ text: '' }) as never)
  await $.session.start({ source: 'startup', cwd: '/repo', surface: 'terminal', isInteractive: true } as never)
  return state
}

test('tally: a workflow of three roles past the live cap keeps each agent\'s own role', async ($, on) => {
  const state = await workflow($, on)
  const n = 135
  for (let i = 0; i < n; i++) {
    await $.agent.spawn({
      tool_use_id: 'wf-call', prompt: 'Do the step', description: `${i}`, subagentType: `doctrine:${ROLES[i % 3]}`,
      provider: { plugin: 'engine', tier: 'core' }, parentModel: 'claude-opus-5-5', workflow: { runId: 'wf_1', agentIndex: i + 1 },
    } as never)
    await $.turn.complete({ turnId: `t${i}`, agentId: `w-${i}`, reason: 'answer', answer: 'ok', durationMs: 1, isAborted: false } as never)
  }
  const rows = state.rows.filter(a => a.id !== ROOT_ID)
  const fold = rows.find(isFolded)
  expect(fold).toBeDefined()
  expect(rows.filter(a => !isFolded(a)).every(a => ROLES.some(r => r === roleOf(a)))).toBe(true)
  expect(byRole(rows)).toEqual({ implementer: 45, critic: 45, explorer: 45 })
})
