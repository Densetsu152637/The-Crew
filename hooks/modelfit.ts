import type { AgentRun, RoleTally } from '../types'

import { archiveStamp, withArchived } from './fold.ts'
import { ROOT_ID, effortWord, elapsed, fmtCost, fmtTime, isFolded, jsonChars, modelName, roleOf, roleWord } from './format.ts'
import { NO_OTHERS } from './others.ts'
import type { PaneState } from './pane.ts'

// The model-fit table (A6): per profile, model and effort, how the finished runs went. It is computed on read from
// runs already held (this session's live list, the runs folded out of it, and, under All sessions, the other
// sessions' stored copies), never stored, and cached until those inputs change. Descriptive only.

/** The fewest finished runs a (profile, model, effort) needs before its row is shown. */
export const FIT_MIN_RUNS = 5
/** The table's heading, labelled descriptive. */
export const FIT_HEADING = 'Model fit · observed, not a recommendation'

/** One (profile, model, effort) row: its finished runs, their median est. $ and time, and how many failed. */
export type FitRow = {
  role: string
  model: string
  effort: string | undefined
  n: number
  medianCost: number
  medianMs: number
  // Failed runs as a share of n, 0 to 1.
  failRate: number
  // The est. $ the failed runs spent.
  failCost: number
}

/** The middle of the values, or the mean of the two middle ones; 0 for none. */
export function median(values: readonly number[]): number {
  if (values.length === 0) return 0
  const sorted = [...values].sort((x, y) => x - y)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? (sorted[mid] ?? 0) : ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2
}

// A run the table counts: one that ended (done or failed), not a folded row and not the main session's row.
const isCounted = (a: AgentRun): boolean => !isFolded(a) && a.id !== ROOT_ID && a.endedAt !== undefined && (a.status === 'done' || a.status === 'failed')

// One (profile, model, effort) group: its runs and its folded tallies.
type FitGroup = { role: string; model: string; effort: string | undefined; runs: AgentRun[]; folded: RoleTally[] }

// A group as one row. A folded entry counts all its runs; the medians read the samples it kept.
function rowOf({ role, model, effort, runs, folded }: FitGroup): FitRow {
  const failed = runs.filter(a => a.status === 'failed')
  const samples = folded.flatMap(t => t.samples)
  const n = runs.length + folded.reduce((s, t) => s + t.runs, 0)
  return {
    role,
    model,
    effort,
    n,
    medianCost: median([...runs.map(a => a.costUsd), ...samples.map(x => x[0])]),
    medianMs: median([...runs.map(a => elapsed(a, a.endedAt ?? a.startedAt)), ...samples.map(x => x[1])]),
    failRate: (failed.length + folded.reduce((s, t) => s + t.failed, 0)) / n,
    failCost: failed.reduce((s, a) => s + a.costUsd, 0) + folded.reduce((s, t) => s + t.failedCostUsd, 0),
  }
}

/**
 * The model-fit rows of the runs given: one per (profile, model, effort) with at least FIT_MIN_RUNS ended runs,
 * the most runs first. A run met twice (the same id and start) counts once.
 *
 * @param runs - every run to weigh; running and main-session rows are skipped, and a folded row counts by its tally
 * @returns the rows, most runs first, then by profile
 */
export function modelFitOf(runs: readonly AgentRun[]): FitRow[] {
  const seen = new Set<string>()
  const groups = new Map<string, FitGroup>()
  const groupOf = (role: string, model: string, effort: string | undefined): FitGroup => {
    const key = JSON.stringify([role, model, effort ?? ''])
    const group = groups.get(key) ?? { role, model, effort, runs: [], folded: [] }
    groups.set(key, group)
    return group
  }
  for (const a of runs) {
    if (isFolded(a)) for (const t of a.tally ?? []) groupOf(t.role, t.model, t.effort).folded.push(t)
    if (!isCounted(a)) continue
    const id = `${a.id}@${a.startedAt}`
    if (seen.has(id)) continue
    seen.add(id)
    groupOf(roleOf(a), modelName(a.model), a.effort).runs.push(a)
  }
  return [...groups.values()]
    .map(rowOf)
    .filter(r => r.n >= FIT_MIN_RUNS)
    .sort((x, y) => y.n - x.n || x.role.localeCompare(y.role) || x.model.localeCompare(y.model))
}

/** One row as a line: profile, model and effort, then n, median est. $ and time, failure rate and failure $. */
export const fitLine = (r: FitRow): string =>
  `${roleWord(r.role)} · ${r.model}${r.effort ? ` · ${effortWord(r.effort)}` : ''}: n ${r.n} · ≈${fmtCost(r.medianCost)} · ${fmtTime(r.medianMs)} · ${Math.round(r.failRate * 100)}% failed · ≈${fmtCost(r.failCost)}`

// The fields of an ended run the table reads, so a list read anew with the same runs reuses the rows.
const fitFields = (list: readonly AgentRun[]): string =>
  list.reduce((s, a) => (isFolded(a) ? `${s}fold|${a.folded}|${a.costUsd}|${a.startedAt};` : isCounted(a) ? `${s}${a.id}|${a.startedAt}|${a.endedAt}|${a.status}|${a.role}|${a.model}|${a.effort ?? ''}|${a.costUsd}|${a.idleMs ?? 0};` : s), '')

/** What the table is computed from: the live list, the folded-out runs with their stamp, and the other sessions' runs. */
export type FitInputs = { list: readonly AgentRun[]; archived: readonly AgentRun[]; archiveStamp: number; others: readonly AgentRun[] }

/**
 * A model-fit cache: the rows are recomputed only when the archive's stamp, the other sessions' runs or the live
 * list's ended runs change. The live list is matched by identity first, then by the fields the table reads.
 *
 * @returns the cached `modelFitOf`, and how many times it computed (for tests)
 */
export function createFitCache() {
  let kept: { list: readonly AgentRun[]; fields: string; archiveStamp: number; others: readonly AgentRun[]; rows: FitRow[] } | null = null
  let computes = 0
  const rowsOf = (inputs: FitInputs): FitRow[] => {
    const { list, archived, archiveStamp, others } = inputs
    if (kept && kept.archiveStamp === archiveStamp && kept.others === others) {
      if (kept.list === list) return kept.rows
      const fields = fitFields(list)
      if (fields === kept.fields) {
        kept = { ...kept, list }
        return kept.rows
      }
    }
    computes++
    const rows = modelFitOf([...withArchived(list, archived), ...others])
    kept = { list, fields: fitFields(list), archiveStamp, others, rows }
    return rows
  }
  return { rowsOf, computes: () => computes, reset: () => void (kept = null) }
}

/** The pane's model-fit cache, shared by both surfaces. */
export const fitCache = createFitCache()

/**
 * The model-fit rows for a redraw: this session's runs and the folded-out ones, and the other sessions' runs while
 * the usage chart's scope is All sessions.
 *
 * @param st - the state read for this redraw
 * @returns the rows with FIT_MIN_RUNS or more runs, cached until the inputs change
 */
export function fitRowsOf(st: PaneState): FitRow[] {
  return fitCache.rowsOf({ list: st.list, archived: st.archived ?? [], archiveStamp: archiveStamp(), others: (st.isAllSessions ? st.others : NO_OTHERS).runs })
}

// What one text row adds to the tree besides its text: its element, key and props.
const FIT_ROW_OVERHEAD = 160

/** What the table's heading and these rows take of the tree, in serialized characters. */
export const fitChars = (rows: readonly FitRow[]): number =>
  rows.length ? jsonChars(FIT_HEADING) + FIT_ROW_OVERHEAD + rows.reduce((n, r) => n + jsonChars(fitLine(r)) + FIT_ROW_OVERHEAD, 0) : 0

/**
 * The most rows (the most runs first) whose heading and lines fit `room` tree characters.
 *
 * @param rows - the rows, most runs first
 * @param room - the tree characters the table may take
 * @returns the rows shown; none when not even the heading and one row fit
 */
export function fitTop(rows: readonly FitRow[], room: number): FitRow[] {
  let k = 0
  while (k < rows.length && fitChars(rows.slice(0, k + 1)) <= room) k++
  return rows.slice(0, k)
}
