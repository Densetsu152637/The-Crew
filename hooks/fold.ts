import type { AgentRun } from '../types'

import { FOLD_ID, isFolded } from './format.ts'
import { foldRows } from './keep.ts'
import { tallyLess, workedMs } from './tally.ts'
import { noteUnrowed } from './track.ts'

/**
 * The live list's cap. Every event that writes the rows, every redraw and every save walks the whole list, so it is
 * kept short: past LIVE_KEEP + LIVE_SLACK finished runs, the oldest finished ones beyond the newest LIVE_KEEP are
 * summed into the one folded row (its totals and its per-role tally exact) and are no longer drawn. The slack makes
 * the fold happen in batches, not on every finish.
 */
export const LIVE_KEEP = 24
export const LIVE_SLACK = 8
/**
 * The most folded runs kept in memory for a reuse (see `reviveArchived`), newest kept. A reused agent past these
 * gets a new row for its new work, and its earlier run stays counted in the folded row's totals.
 */
export const REVIVE_KEEP = 500

// This process's folded runs by agent id, oldest first (a Map keeps insertion order), kept only so a reused agent
// continues its run: they are never drawn, and the folded row's tally answers every figure. Keyed by agent, so an
// updater run more than once (a dry run, then the write) archives a run once, and a lookup costs no walk. A stored
// copy keeps only the folded row's totals: after a restart the earlier runs are counted, not listed.
const archived = new Map<string, AgentRun>()

/** A new session's panel starts with no archived rows. */
export const resetArchive = (): void => {
  archived.clear()
}

// A folded run as kept for a reuse: its token-rate samples are let go, as they are stale by the time it runs again.
const slim = (a: AgentRun): AgentRun => {
  const { rate: _rate, ...rest } = a
  return rest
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
  for (const a of moved) {
    if (!a.agentId) continue
    noteUnrowed(a.agentId)
    archived.delete(a.agentId)
    archived.set(a.agentId, slim(a))
  }
  for (const id of archived.keys()) {
    if (archived.size <= REVIVE_KEEP) break
    archived.delete(id)
  }
  const fold = foldRows(prior ? [prior, ...moved] : moved)
  return [fold, ...list.filter(a => !out.has(a) && a.id !== FOLD_ID)]
}

/** Whether the archive holds a run of `agentId`. */
export const isArchived = (agentId: string): boolean => archived.has(agentId)

// The folded row less `rows` (runs it counts): what it stands for besides them, or null when nothing.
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
 * The list with the latest archived run of `agentId` back as a row of its own, out of the folded row's totals, so a
 * reused agent continues the run it had; the same list when none is archived or it already has a row. Pure: the
 * engine may run an updater again on a missed write, so the archive changes only in `confirmRevived`, after it.
 */
export function reviveArchived(list: AgentRun[], agentId: string): AgentRun[] {
  const row = archived.get(agentId)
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
  const row = archived.get(agentId)
  if (!row || !stored.some(a => a.id === row.id && a.agentId === agentId)) return
  archived.delete(agentId)
}
