import { expect, test } from 'claude-code/testing'

import type { AgentRun } from '../types'

import { LIVE_KEEP, LIVE_SLACK, archivedRuns, capLive, confirmRevived, expandFold, isArchived, resetArchive, reviveArchived } from './fold.ts'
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
  expect(archivedRuns()).toHaveLength(0)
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
  expect(archivedRuns()).toHaveLength(LIVE_SLACK + 1)
  // An updater run twice (a dry run, then the write) archives each run once.
  capLive(list)
  expect(archivedRuns()).toHaveLength(LIVE_SLACK + 1)
})

test('fold: the archive opens the folded row up, and a reused run comes back out of it', () => {
  resetArchive()
  const list = Array.from({ length: LIVE_KEEP + LIVE_SLACK + 1 }, (_, i) => run(i))
  const out = capLive(list)
  const expanded = expandFold(out)
  expect(expanded).toHaveLength(list.length)
  expect(expanded.some(isFolded)).toBe(false)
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
