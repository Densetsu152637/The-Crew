import type { AgentRun } from '../types'

import { FOLD_ID, isFolded } from './format.ts'
import { foldRows } from './keep.ts'
import { tallyLess, workedMs } from './tally.ts'
import { noteUnrowed } from './track.ts'

/**
 * The live list's cap. Every event that writes the rows, and every redraw, walks the whole list, so a session that
 * ran thousands of subagents made each event cost more than the last (some 140 ms per spawn and finish at 2,000
 * runs). Past LIVE_KEEP + LIVE_SLACK finished runs, the oldest finished ones beyond the newest LIVE_KEEP are summed
 * into the one folded row (its totals exact) and their rows move to `archived`, kept in memory only and read only
 * when the finished list is opened. The slack makes the fold happen in batches, not on every finish.
 */
export const LIVE_KEEP = 100
export const LIVE_SLACK = 25

// This process's folded rows, oldest first. A stored copy keeps only the folded row's totals, as it always has:
// after a restart the earlier runs are counted, not listed.
let archived: AgentRun[] = []
// Their ids with their ends: an updater may be run more than once (a dry run to see whether anything changes,
// then the write), and a run is archived once; a reused agent that finished again is archived again.
const archivedIds = new Set<string>()
let archiveVersion = 0

/** The rows folded out of the live list this process, oldest first. */
export const archivedRuns = (): readonly AgentRun[] => archived
/** Changes whenever a fold adds rows, for keys of drawings that list them. */
export const archiveStamp = (): number => archiveVersion
/** A new session's panel starts with no archived rows. */
export const resetArchive = (): void => {
  archived = []
  archivedIds.clear()
  archiveVersion++
}

/**
 * The list within the live cap: unchanged (the same array) while its finished runs number at most
 * LIVE_KEEP + LIVE_SLACK; else the oldest finished runs past the newest LIVE_KEEP are folded into the folded row,
 * which goes first. Running rows are never folded. Side effect: the folded rows are archived and their agents no
 * longer count as having a row, so a reused one gets a new row.
 */
export function capLive(list: AgentRun[]): AgentRun[] {
  let finished = 0
  for (const a of list) if (a.status !== 'running' && !isFolded(a)) finished++
  if (finished <= LIVE_KEEP + LIVE_SLACK) return list
  // Oldest first by when they ended (a run with no end by its start), so the newest finished stay live.
  const endOf = (a: AgentRun) => a.endedAt ?? a.startedAt
  const done = list.filter(a => a.status !== 'running' && !isFolded(a)).sort((x, y) => endOf(x) - endOf(y))
  const out = new Set(done.slice(0, finished - LIVE_KEEP))
  const prior = list.find(isFolded)
  const moved = list.filter(a => out.has(a))
  const keyOf = (a: AgentRun) => `${a.id}@${a.endedAt ?? a.startedAt}`
  const fresh = moved.filter(a => !archivedIds.has(keyOf(a)))
  if (fresh.length) {
    for (const a of fresh) archivedIds.add(keyOf(a))
    archived = [...archived, ...fresh]
    archiveVersion++
  }
  for (const a of moved) if (a.agentId) noteUnrowed(a.agentId)
  const fold = foldRows(prior ? [prior, ...moved] : moved)
  return [fold, ...list.filter(a => !out.has(a) && a.id !== FOLD_ID)]
}

/** Whether the archive holds a run of `agentId`. */
export const isArchived = (agentId: string): boolean => archived.some(a => a.agentId === agentId)

// The folded row less `rows` (archived runs it counts): what it stands for besides them, or null when nothing.
function foldLess(fold: AgentRun, rows: readonly AgentRun[]): AgentRun | null {
  const left = (fold.folded ?? 0) - rows.length
  if (left <= 0) return null
  const sum = (of: (a: AgentRun) => number) => rows.reduce((n, a) => n + of(a), 0)
  const elapsed = sum(workedMs)
  return {
    ...fold,
    folded: left,
    foldedFailed: Math.max(0, (fold.foldedFailed ?? 0) - sum(a => (a.status === 'failed' ? 1 : 0))),
    inputTokens: Math.max(0, fold.inputTokens - sum(a => a.inputTokens || 0)),
    outputTokens: Math.max(0, fold.outputTokens - sum(a => a.outputTokens || 0)),
    costUsd: Math.max(0, fold.costUsd - sum(a => a.costUsd || 0)),
    steps: Math.max(0, fold.steps - sum(a => a.steps || 0)),
    endedAt: Math.max(fold.startedAt, (fold.endedAt ?? fold.startedAt) - elapsed),
    ...(fold.tally ? { tally: tallyLess(fold.tally, rows) } : {}),
  }
}

/**
 * `live` with its folded row opened up: the archived runs in its place, and the folded row only for what the archive
 * does not hold (runs folded out of a stored copy). Unchanged while nothing is archived.
 */
export function expandFold(live: readonly AgentRun[], runs: readonly AgentRun[] = archived): AgentRun[] {
  if (runs.length === 0) return [...live]
  return live.flatMap(a => {
    if (!isFolded(a)) return [a]
    const rest = foldLess(a, runs)
    return rest ? [rest, ...runs] : [...runs]
  })
}

/**
 * This session's runs, each counted once: the archived ones as rows of their own, and the folded row only for what
 * the archive does not hold.
 */
export const withArchived = (live: readonly AgentRun[], runs: readonly AgentRun[]): readonly AgentRun[] =>
  runs.length === 0 ? live : live.some(isFolded) ? expandFold(live, runs) : [...runs, ...live]

// The index of the latest archived run of `agentId`, or -1.
const latestOf = (agentId: string): number => {
  for (let i = archived.length - 1; i >= 0; i--) if (archived[i]?.agentId === agentId) return i
  return -1
}

/**
 * The list with the latest archived run of `agentId` back as a row of its own, out of the folded row's totals, so a
 * reused agent continues the run it had; the same list when none is archived or it already has a row. Pure: the
 * engine may run an updater again on a missed write, so the archive changes only in `confirmRevived`, after it.
 */
export function reviveArchived(list: AgentRun[], agentId: string): AgentRun[] {
  const row = archived[latestOf(agentId)]
  if (!row || list.some(a => a.agentId === agentId)) return list
  const kept = list.flatMap(a => {
    if (!isFolded(a)) return [a]
    const rest = foldLess(a, [row])
    return rest ? [rest] : []
  })
  return [...kept, row]
}

/**
 * After a write that revived `agentId` (see `reviveArchived`): when the stored list now holds its row, the run
 * leaves the archive, so the opened list shows it once.
 */
export function confirmRevived(agentId: string, stored: readonly AgentRun[]): void {
  const at = latestOf(agentId)
  const row = archived[at]
  if (!row || !stored.some(a => a.id === row.id && a.agentId === agentId)) return
  archived = archived.filter((_, i) => i !== at)
  archivedIds.delete(`${row.id}@${row.endedAt ?? row.startedAt}`)
  archiveVersion++
}
