// The subagent usage chart's counting: a window cut into columns, each column's agents, cost or tokens stacked by
// type, a cache of the last charts, and the terminal's line of blocks. The chart's axes and drawing live in
// usage-axis.ts and usage-draw.ts; everything is re-exported from here.
// Pure apart from the chart cache below: imports nothing that runs the engine, so tools/ can import it under
// Node's type stripping.

import type { AgentRun, UsageMetric, UsageWindow } from '../types'
import { colorOf } from './crabs.ts'
import { activeSpans, isFolded, roleOf, textWidth, roleWord } from './format.ts'
import { TOTAL_COLS, USAGE_COLS, clampCol, fmtMetric, markersOf } from './usage-axis.ts'
import type { UsageChart, UsageType } from './usage-axis.ts'

export * from './usage-axis.ts'
export * from './usage-draw.ts'

/** Where a window sits and how it is cut. */
type Window = { start: number; end: number; cols: number }



/**
 * The window a chart covers.
 * @param mode Which window.
 * @param at Now, in ms.
 * @param back How many windows back from now (a day or a week).
 * @param wanted A number of columns to use in place of the window's own.
 * @param timed The runs charted: the total starts at the first of them.
 * @returns Its start and end in ms and its column count.
 */
const windowFor = (mode: UsageWindow, at: number, back: number, wanted: number | undefined, timed: readonly AgentRun[]): Window => {
  if (mode === 'total') {
    const start = timed.reduce((m, a) => Math.min(m, a.startedAt), at)
    return { start, end: Math.max(at, start + 1), cols: wanted ?? TOTAL_COLS }
  }
  const [ms, n] = USAGE_COLS[mode]
  const end = at - back * ms
  return { start: end - ms, end, cols: wanted ?? n }
}

/** A run's whole amount of the metric: its cost, or its input and output tokens (a count is not an amount). */
const amountOf = (a: AgentRun, metric: UsageMetric): number =>
  metric === 'cost' ? (Number.isFinite(a.costUsd) ? a.costUsd : 0) : metric === 'tokens' ? (a.inputTokens || 0) + (a.outputTokens || 0) : 0

/**
 * The columns one run adds to and how much each takes: [column, share] pairs in the order the run's spans and their
 * columns come, which the caller adds up in that order so the sums stay the same.
 * A run is one agent in a column however many of its spans touch it; cost and tokens are the run's whole amount
 * over its active time, each column taking the share of it it holds.
 * @param a The run.
 * @param win The chart's window.
 * @param metric What the chart stacks.
 * @param at Now, in ms.
 * @returns The pairs, none when the run was never at work in the window.
 */
const binsOf = (a: AgentRun, { start, end, cols }: Window, metric: UsageMetric, at: number): [number, number][] => {
  const step = (end - start) / cols
  // A reused run counts only while it was at work: the spans it sat finished are left out.
  const spans = activeSpans(a, at)
  const active = spans.reduce((n, [s0, e0]) => n + (e0 - s0), 0)
  const amount = amountOf(a, metric)
  // The window includes its end, now: a run that started this moment is in it.
  const inWindow = spans.filter(([s0, e0]) => e0 > start && s0 <= end)
  const perSpan = inWindow.flatMap(([s0, e0]): [number, number][] => {
    // Every column the span overlaps, from the one it starts in to the one it ends in.
    const c0 = clampCol(Math.floor((s0 - start) / step), cols)
    const c1 = Math.max(c0, clampCol(Math.ceil((e0 - start) / step) - 1, cols))
    return Array.from({ length: c1 - c0 + 1 }, (_, i): [number, number] => {
      const c = c0 + i
      const from = Math.max(s0, start + c * step)
      const to = Math.min(e0, start + (c + 1) * step)
      return [c, (amount * Math.max(0, to - from)) / active]
    })
  })
  if (metric !== 'agents') return perSpan
  return [...new Set(perSpan.map(([c]) => c))].map((c): [number, number] => [c, 1])
}

/**
 * Subagent usage over a window of time: the window cut into columns, and in each column how much each type had at
 * work, stacked by type. A day looks back 24 hours in 15-minute columns, a week 7 days in 2-hour ones, each paged
 * back `back` windows from now; total runs from the first subagent's start to now. The folded row has no span, so it adds no column;
 * over the whole session its tally counts in each type's figures.
 * @param list Every run.
 * @param at Now, in ms.
 * @param mode Which window.
 * @param back How many windows back from now.
 * @param wanted The number of columns, in place of the window's own: the terminal asks for its width, the desktop
 * for fewer to fit.
 * @param metric What a column stacks.
 * @returns The chart, its types ordered by run count, most first.
 */
export const usageOf = (list: readonly AgentRun[], at: number, mode: UsageWindow, back: number, wanted?: number, metric: UsageMetric = 'agents'): UsageChart => {
  const timed = list.filter(a => !isFolded(a))
  const win = windowFor(mode, at, back, wanted, timed)
  const { start, end, cols } = win
  const charted = timed.map(a => ({ role: roleOf(a), bins: binsOf(a, win, metric, at) })).filter(r => r.bins.length)
  const by = new Map<string, UsageType>()
  for (const { role, bins } of charted) {
    // A local accumulation: float sums are added in the order the runs, spans and columns come, so the chart's
    // figures do not move; `g` is not seen until usageOf returns.
    const g = by.get(role) ?? { role, color: colorOf(role), counts: new Array<number>(cols).fill(0), runs: 0, total: 0 }
    g.runs++
    for (const [c, share] of bins) {
      g.counts[c]! += share
      g.total += share
    }
    if (metric === 'agents') g.total = g.runs
    by.set(role, g)
  }
  // The whole session also counts what was folded without a time to chart, under each run's own role.
  if (mode === 'total') {
    for (const t of list.flatMap(a => (isFolded(a) ? a.tally ?? [] : []))) {
      const g = by.get(t.role) ?? { role: t.role, color: colorOf(t.role), counts: new Array<number>(cols).fill(0), runs: 0, total: 0 }
      g.runs += t.runs
      g.total = metric === 'agents' ? g.runs : g.total + (metric === 'cost' ? t.costUsd : t.inputTokens + t.outputTokens)
      by.set(t.role, g)
    }
  }
  // The type with the most runs at the bottom of each stack.
  const types = [...by.values()].sort((x, y) => y.runs - x.runs || x.role.localeCompare(y.role))
  const max = Math.max(0, ...Array.from({ length: cols }, (_, c) => types.reduce((n, t) => n + (t.counts[c] ?? 0), 0)))
  return { mode, metric, start, end, cols, types, max }
}

/**
 * A type's figure in the legend: its runs, or its cost or tokens in the window.
 * @param t The type.
 * @param metric What the chart stacks.
 * @returns The figure as printed.
 */
export const legendFigure = (t: UsageType, metric: UsageMetric): string => (metric === 'agents' ? String(t.runs) : fmtMetric(t.total, metric))

/**
 * How many lines the legend wraps to at the pane's width.
 * @param u The chart.
 * @param W The pane's width.
 * @returns At least one.
 */
export const legendLines = (u: UsageChart, W: number): number =>
  Math.max(1, Math.ceil(textWidth(u.types.map(t => `■ ${roleWord(t.role)} ${legendFigure(t, u.metric)}`).join('  '), 13) / W))

/** The terminal chart's block characters, from empty to a full block. */
const BLOCKS = ' ▁▂▃▄▅▆▇█'

/**
 * The terminal's chart: how much was at work in each column, one block character per column, the tallest a full
 * block (a cost under a dollar included).
 * @param u The chart.
 * @returns A line of `u.cols` characters.
 */
export const usageText = (u: UsageChart): string => {
  const steps = BLOCKS.length - 1
  const top = u.max || 1
  return Array.from({ length: u.cols }, (_, c) => {
    const n = u.types.reduce((m, t) => m + (t.counts[c] ?? 0), 0)
    return BLOCKS[n ? Math.min(steps, Math.max(1, Math.round((n / top) * steps))) : 0] ?? ' '
  }).join('')
}

/**
 * The terminal chart's scale: the tallest column's figure in the metric's unit, at the left of the blocks.
 * @param u The chart.
 * @returns The figure as printed.
 */
export const usageScale = (u: UsageChart): string => fmtMetric(u.max, u.metric)
/**
 * The scale's width and a space; the terminal takes it from its columns before asking for the chart's.
 * @param u The chart.
 * @returns The width in characters.
 */
export const usageGutter = (u: UsageChart): number => usageScale(u).length + 1

/** The mark the terminal's marker line puts at each marker. */
const TICK = '|'

/**
 * The terminal chart's marker line, under its blocks: a `|` at the column of each of the desktop's markers, and its
 * label after it, or before it where after runs into the next label or off the end (an end-anchored label always
 * before). A label that fits neither way is left out, its marker kept.
 * @param u The chart.
 * @param isNow Whether the window ends now.
 * @param gutter Blanks that lead the line, under the scale.
 * @returns The line, trailing blanks trimmed.
 */
export const usageMarks = (u: UsageChart, isNow: boolean, gutter = 0): string => {
  // Imperative on purpose: a label is placed against the labels already placed, so the order is the algorithm.
  const line = new Array<string>(u.cols).fill(' ')
  const colOf = (t: number) => clampCol(Math.floor(((t - u.start) / (u.end - u.start)) * u.cols), u.cols)
  const markers = markersOf(u, isNow).map(m => ({ ...m, c: colOf(m.t) }))
  for (const m of markers) line[m.c] = TICK
  // Blank cells from `from` for `w`, with no other label's text touching either side.
  const isLabel = (i: number) => i >= 0 && i < u.cols && line[i] !== ' ' && line[i] !== TICK
  const fits = (from: number, w: number) =>
    from >= 0 && from + w <= u.cols && line.slice(from, from + w).every(ch => ch === ' ') && !isLabel(from - 1) && !isLabel(from + w)
  for (const m of markers) {
    const w = m.label.length
    const from = m.anchor !== 'end' && fits(m.c + 1, w) ? m.c + 1 : m.c - w
    if (!fits(from, w)) continue
    for (let i = 0; i < w; i++) line[from + i] = m.label[i]!
  }
  return ' '.repeat(gutter) + line.join('').trimEnd()
}

/** The 32-bit FNV-1a offset basis and prime. */
const FNV_OFFSET = 2166136261
const FNV_PRIME = 16777619
/** How many charts the cache keeps: a redraw asks for one to three widths. */
const CACHE_LIMIT = 16

/**
 * A cheap fingerprint step: `t` folded into the hash `h` (FNV-1a).
 * Imperative on purpose: it runs over every character of every run on each redraw, and allocates nothing.
 */
const hashText = (h: number, t: string): number => {
  for (let i = 0; i < t.length; i++) h = Math.imul(h ^ t.charCodeAt(i), FNV_PRIME)
  return h
}
/** The fields of a run a chart reads, as one string. */
const fieldsOf = (a: AgentRun): string => {
  const idle = a.idle?.at(-1)
  return `${a.id}|${a.role}|${a.type}|${a.status}|${a.startedAt}|${a.endedAt ?? ''}|${a.costUsd}|${a.inputTokens}|${a.outputTokens}|${a.folded ?? ''}|${a.idleMs ?? ''}|${a.idle?.length ?? 0}|${idle ? idle.join(',') : ''};`
}
/**
 * A fingerprint of every field a chart reads from its runs: a redraw whose runs did not change reuses the chart
 * counted before instead of walking every run over every column again.
 */
const runsHash = (list: readonly AgentRun[]): number => list.reduce((h, a) => hashText(h, fieldsOf(a)), FNV_OFFSET) >>> 0

/**
 * A chart cache that remembers the last `limit` windows asked for, dropping the oldest first. It holds state, so
 * the one in this module serves the panel and a test can make its own.
 * @param limit How many charts to keep.
 * @returns A function that is usageOf, remembered. A cached chart is shared by every caller that asks again, so it
 * is read-only.
 */
export const createChartCache = (limit: number) => {
  const cache = new Map<string, Readonly<UsageChart>>()
  return (list: readonly AgentRun[], at: number, mode: UsageWindow, back: number, wanted?: number, metric: UsageMetric = 'agents'): Readonly<UsageChart> => {
    const key = `${list.length}:${runsHash(list)}:${at}:${mode}:${back}:${wanted ?? ''}:${metric}`
    const hit = cache.get(key)
    if (hit) return hit
    const oldest = cache.keys().next().value
    if (cache.size >= limit && oldest !== undefined) cache.delete(oldest)
    const chart = usageOf(list, at, mode, back, wanted, metric)
    cache.set(key, chart)
    return chart
  }
}

/** usageOf, remembered for the last few windows asked for (a redraw asks for one to three widths). */
export const usageOfCached = createChartCache(CACHE_LIMIT)
