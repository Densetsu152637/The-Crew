import { expect, test } from 'claude-code/testing'

import type { AgentRun } from '../types'

import { LIVE_KEEP, LIVE_SLACK, REVIVE_KEEP, capLive, confirmRevived, isArchived, resetArchive, reviveArchived } from './fold.ts'
import { FOLD_ID, isFolded } from './format.ts'

const run = (i: number, over: Partial<AgentRun> = {}): AgentRun => ({
  id: `r${i}`,
  agentId: `a${i}`,
  type: 'general-purpose',
  description: `Task ${i}`,
  model: 'claude-haiku-4-5',
  status: 'done',
  startedAt: i * 1000,
  endedAt: i * 1000 + 500,
  contextTokens: 0,
  contextMax: 200_000,
  inputTokens: 10,
  outputTokens: 5,
  costUsd: 0.01,
  steps: 1,
  round: 1,
  ...over,
})
const sum = (list: readonly AgentRun[], of: (a: AgentRun) => number) => list.reduce((n, a) => n + of(a), 0)

test('fold: a list within the cap is returned as it is', () => {
  resetArchive()
  const list = Array.from({ length: LIVE_KEEP + LIVE_SLACK }, (_, i) => run(i))
  expect(capLive(list)).toBe(list)
  expect(list.some(a => isArchived(a.agentId ?? ''))).toBe(false)
})

test('fold: past the cap the oldest finished fold into one row, totals exact, running rows kept', () => {
  resetArchive()
  const running = run(9999, { status: 'running', endedAt: undefined, startedAt: 0 })
  const list = [running, ...Array.from({ length: LIVE_KEEP + LIVE_SLACK + 1 }, (_, i) => run(i))]
  const out = capLive(list)
  expect(out[0]?.id).toBe(FOLD_ID)
  expect(out.filter(a => !isFolded(a) && a.status !== 'running')).toHaveLength(LIVE_KEEP)
  expect(out).toContain(running)
  expect(out[0]?.folded).toBe(LIVE_SLACK + 1)
  // The oldest went; the newest stayed.
  expect(out.some(a => a.id === 'r0')).toBe(false)
  expect(out.some(a => a.id === `r${LIVE_KEEP + LIVE_SLACK}`)).toBe(true)
  expect(Math.round(sum(out, a => a.costUsd) * 1e9)).toBe(Math.round(sum(list, a => a.costUsd) * 1e9))
  expect(sum(out, a => a.inputTokens)).toBe(sum(list, a => a.inputTokens))
  const archivedCount = () => list.filter(a => isArchived(a.agentId ?? '')).length
  expect(archivedCount()).toBe(LIVE_SLACK + 1)
  // An updater run twice (a dry run, then the write) archives each run once.
  capLive(list)
  expect(archivedCount()).toBe(LIVE_SLACK + 1)
})

test('fold: a reused run comes back out of the folded row', () => {
  resetArchive()
  const list = Array.from({ length: LIVE_KEEP + LIVE_SLACK + 1 }, (_, i) => run(i))
  const out = capLive(list)
  expect(isArchived('a0')).toBe(true)
  const revived = reviveArchived(out, 'a0')
  // Pure: an updater run again on a missed write revives the same way, and the archive is unchanged until confirmed.
  expect(reviveArchived(out, 'a0')).toEqual(revived)
  expect(isArchived('a0')).toBe(true)
  confirmRevived('a0', out)
  expect(isArchived('a0')).toBe(true)
  confirmRevived('a0', revived)
  expect(isArchived('a0')).toBe(false)
  expect(revived.some(a => a.agentId === 'a0')).toBe(true)
  expect(revived.find(isFolded)?.folded).toBe(LIVE_SLACK)
  // Totals still exact: the run left the folded row as it came back.
  expect(Math.round(sum(revived, a => a.costUsd) * 1e9)).toBe(Math.round(sum(list, a => a.costUsd) * 1e9))
  // Nothing archived: the same list.
  expect(reviveArchived(revived, 'nobody')).toBe(revived)
})

test('fold: the runs kept for a reuse are bounded, the newest kept; the folded totals stay exact', () => {
  resetArchive()
  let list: AgentRun[] = []
  const n = REVIVE_KEEP + 200
  for (let i = 0; i < n; i++) list = capLive([...list, run(i)])
  const live = list.filter(a => !isFolded(a)).length
  expect(isArchived('a0')).toBe(false)
  expect(isArchived(`a${n - live - 1}`)).toBe(true)
  expect(isArchived(`a${n - live - 1 - REVIVE_KEEP}`)).toBe(false)
  expect(list.filter(a => !isFolded(a)).length).toBeLessThanOrEqual(LIVE_KEEP + LIVE_SLACK)
  expect(list.find(isFolded)?.folded).toBe(n - list.filter(a => !isFolded(a)).length)
  expect(Math.round(sum(list, a => a.costUsd) * 1e6)).toBe(Math.round(n * 0.01 * 1e6))
  // One no longer kept is not revived: the list is unchanged, and its earlier run stays counted in the folded row.
  expect(reviveArchived(list, 'a0')).toBe(list)
  resetArchive()
})
