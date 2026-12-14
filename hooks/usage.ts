// The subagent usage chart: its window, columns stacked by type, axes and the terminal's line of blocks.
// Pure: imports nothing that runs the engine, so tools/ can import it under Node's type stripping.

import type { AgentRun } from '../types'
import { colorOf } from './crabs.ts'
import { FONT, activeSpans, fmtCost, fmtTokens, isFolded, roleOf, textWidth, roleWord, tr, xml } from './format.ts'
import { endText, startText, svg } from './draw.ts'

// Subagent usage over a window of time: the window cut into columns, and in each column how many subagents of
// each type were at work at any moment of it, stacked by type. A day looks back 24 hours in 15-minute columns,
// a week 7 days in 2-hour ones, each paged back `back` windows from now; total runs from the first subagent's
// start to now. Every agent at work in a column is counted, so a burst of any size shows whole.
export type UsageWindow = 'day' | 'week' | 'total'
// What a column stacks: the agents at work in it, or their estimated cost or tokens (input + output), each run's
// spread evenly over its active time.
export type UsageMetric = 'agents' | 'cost' | 'tokens'
export type UsageType = { role: string; color: string; counts: number[]; runs: number; total: number }
export type UsageChart = { mode: UsageWindow; metric: UsageMetric; start: number; end: number; cols: number; types: UsageType[]; max: number }

// A figure in the metric's unit: a count, a cost or a number of tokens.
export const fmtMetric = (v: number, metric: UsageMetric): string =>
  metric === 'cost' ? `≈${fmtCost(v)}` : metric === 'tokens' ? fmtTokens(v) : String(Math.round(v))
export const DAY_MS = 24 * 3600_000
export const USAGE_COLS: Record<Exclude<UsageWindow, 'total'>, [ms: number, cols: number]> = { day: [DAY_MS, 96], week: [7 * DAY_MS, 84] }
export const USAGE_H = 64

// `wanted` overrides the window's own number of columns: the terminal asks for its width, the desktop for fewer to fit.
export const usageOf = (list: readonly AgentRun[], at: number, mode: UsageWindow, back: number, wanted?: number, metric: UsageMetric = 'agents'): UsageChart => {
  const timed = list.filter(a => !isFolded(a))
  let start: number
  let end: number
  let cols: number
  if (mode === 'total') {
    start = timed.reduce((m, a) => Math.min(m, a.startedAt), at)
    end = Math.max(at, start + 1)
    cols = wanted ?? 96
  } else {
    const [ms, n] = USAGE_COLS[mode]
    end = at - back * ms
    start = end - ms
    cols = wanted ?? n
  }
  const step = (end - start) / cols
  const by = new Map<string, UsageType>()
  for (const a of timed) {
    // A reused run counts only while it was at work: the spans it sat finished are left out.
    const spans = activeSpans(a, at)
    const active = spans.reduce((n, [s0, e0]) => n + (e0 - s0), 0)
    // The window includes its end, now: a run that started this moment is in it.
    const inWindow = spans.filter(([s0, e0]) => e0 > start && s0 <= end)
    if (!inWindow.length) continue
    const role = roleOf(a)
    const g = by.get(role) ?? { role, color: colorOf(role), counts: new Array<number>(cols).fill(0), runs: 0, total: 0 }
    g.runs++
    // Cost and tokens: the run's whole amount over its active time, each column taking the share of it it holds.
    const amount = metric === 'cost' ? (Number.isFinite(a.costUsd) ? a.costUsd : 0) : metric === 'tokens' ? (a.inputTokens || 0) + (a.outputTokens || 0) : 0
    const counted = new Set<number>()
    for (const [s0, e0] of inWindow) {
      // Every column the span overlaps, from the one it starts in to the one it ends in.
      const c0 = Math.min(cols - 1, Math.max(0, Math.floor((s0 - start) / step)))
      const c1 = Math.max(c0, Math.min(cols - 1, Math.ceil((e0 - start) / step) - 1))
      for (let c = c0; c <= c1; c++) {
        if (metric === 'agents') {
          // A run is one agent in a column however many of its spans touch it.
          if (!counted.has(c)) g.counts[c]!++
          counted.add(c)
          continue
        }
        const from = Math.max(s0, start + c * step)
        const to = Math.min(e0, start + (c + 1) * step)
        const share = (amount * Math.max(0, to - from)) / active
        g.counts[c]! += share
        g.total += share
      }
    }
    if (metric === 'agents') g.total = g.runs
    by.set(role, g)
  }
  // The type with the most runs at the bottom of each stack.
  const types = [...by.values()].sort((x, y) => y.runs - x.runs || x.role.localeCompare(y.role))
  let max = 0
  for (let c = 0; c < cols; c++) max = Math.max(max, types.reduce((n, t) => n + (t.counts[c] ?? 0), 0))
  return { mode, metric, start, end, cols, types, max }
}

// A moment as the axis labels it: the clock time in a day, the weekday and date in a week.
export const two = (n: number) => String(n).padStart(2, '0')
export const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
// A day paged back from today (`isDated`) names its day too, or one 14:05 could not be told from another.
export const axisLabel = (ms: number, mode: UsageWindow, isDated = false): string => {
  const d = new Date(ms)
  const clockTime = `${two(d.getHours())}:${two(d.getMinutes())}`
  const day = `${WEEKDAYS[d.getDay()]} ${d.getDate()}`
  return mode === 'day' ? (isDated ? `${day} ${clockTime}` : clockTime) : mode === 'week' ? day : `${WEEKDAYS[d.getDay()]} ${clockTime}`
}

export const usageHeight = USAGE_H + 20

// The count axis's values: round steps (1, 2 or 5 times a power of ten, whole for agents), at most four lines.
// A step finer than the unit's labels show (a cent, a token) is raised to it, so no two lines read the same.
export const axisValues = (u: UsageChart): number[] => {
  if (!(u.max > 0) || !Number.isFinite(u.max)) return []
  const raw = u.max / 4
  const pow = 10 ** Math.floor(Math.log10(raw))
  let step = [1, 2, 5, 10].map(m => m * pow).find(s => s >= raw) ?? 10 * pow
  if (u.metric === 'agents') step = Math.max(1, Math.round(step))
  else step = Math.max(u.metric === 'cost' ? 0.01 : 1, step)
  const out: number[] = []
  for (let k = 1; k * step <= u.max * (1 + 1e-9); k++) out.push(k * step)
  return out
}

// The gutter at the chart's left holds the axis's widest label.
export const gutterOf = (u: UsageChart): number =>
  Math.max(24, Math.ceil(Math.max(0, ...axisValues(u).map(v => textWidth(fmtMetric(v, u.metric), 10)))) + 8)

// The count axis: dashed lines across the chart, over its bars, at the axis's values, each labelled in the gutter
// at the left in the metric's unit, and 0 at the base.
export const countAxis = (u: UsageChart, x0: number, x1: number): string => {
  if (!u.max) return ''
  const unit = (USAGE_H - 4) / u.max
  const label = (v: number, y: number) =>
    `<text class="s" ${endText(x0 - 4, y + 3.5)} font-family="${FONT}" font-size="10" font-variant-numeric="tabular-nums">${xml(v ? fmtMetric(v, u.metric) : '0')}</text>`
  let out = label(0, USAGE_H + 2)
  for (const v of axisValues(u)) {
    const y = (USAGE_H + 2 - v * unit).toFixed(1)
    out += `<line class="yl" x1="${x0}" y1="${y}" x2="${x1}" y2="${y}" stroke-width="1" stroke-dasharray="3 3" opacity=".75"/>${label(v, Number(y))}`
  }
  return out
}

// The axis's markers: eight in every window, evenly spaced and each labelled, the last at the window's end. A day
// marks every three hours back from its end, a week each day back from its end (its start included), the total
// eight across from its first run to now. Each carries its label and how the label sits on it.
export type Marker = { t: number; label: string; anchor: 'start' | 'middle' | 'end' }
export const MARKERS = 8
export const TOTAL_MARKERS = MARKERS

export const markersOf = (u: UsageChart, isNow: boolean): Marker[] => {
  const span = u.end - u.start
  // A day's markers stop short of its start (24 h / 8 = 3 h each); a week's and the total's reach both ends.
  const reachesStart = u.mode !== 'day'
  const intervals = reachesStart ? MARKERS - 1 : MARKERS
  const out: Marker[] = []
  for (let i = 0; i < MARKERS; i++) {
    const t = u.end - ((MARKERS - 1 - i) * span) / intervals
    const d = new Date(t)
    const clockTime = `${two(d.getHours())}:${two(d.getMinutes())}`
    const date = `${WEEKDAYS[d.getDay()]} ${d.getDate()}`
    // A day by the clock, a week by weekday and date; the total by the clock over a day or less, weekday and clock
    // over a few days, weekday and date past that.
    const label =
      u.mode === 'day' ? clockTime : u.mode === 'week' ? date : span <= DAY_MS ? clockTime : span < 4 * DAY_MS ? `${WEEKDAYS[d.getDay()]} ${clockTime}` : date
    const isFirst = i === 0 && reachesStart
    const isLast = i === MARKERS - 1
    // The end reads "now", or for a window paged back its date as well, so one 14:05 is told from another.
    const end = isNow ? tr().now : u.mode === 'total' ? label : axisLabel(t, u.mode, true)
    out.push({ t, label: isLast ? end : label, anchor: isFirst ? 'start' : isLast ? 'end' : 'middle' })
  }
  return out
}

// The axis labels' font: the largest, from 10 px down to 7, at which every marker's label fits beside the next.
export const AXIS_FONTS = [10, 9, 8, 7]
const placeLabels = (markers: Marker[], x: (t: number) => number, lo: number, hi: number, size: number): number[] | null => {
  let right = -Infinity
  const out: number[] = []
  for (const m of markers) {
    const w = textWidth(m.label, size)
    const mx = Math.min(hi, Math.max(lo, x(m.t)))
    // A middle label is nudged inward at the edges rather than left out.
    let from = m.anchor === 'start' ? mx : m.anchor === 'end' ? mx - w : mx - w / 2
    from = Math.min(hi - w, Math.max(lo, from))
    if (from < right + 4) return null
    right = from + w
    out.push(from)
  }
  return out
}

// Where the chart's columns sit: the gutter's width, each column's width and the gap between bars, and the height
// one unit of the metric takes.
type Plot = { left: number; cw: number; gap: number; unit: number }

// The running total of a series: each entry is the sum of every entry up to it.
const runningTotal = (counts: readonly number[]): number[] => {
  let sum = 0
  return counts.map(n => (sum += n))
}

// Cost and tokens add up over the window: each type's figure in a column is what it has spent from the window's
// start to that column's end, and the chart's top is the largest of those totals.
const cumulativeOf = (u: UsageChart): UsageChart => {
  const types = u.types.map(t => ({ ...t, counts: runningTotal(t.counts) }))
  return { ...u, types, max: types.reduce((m, t) => Math.max(m, t.counts.at(-1) ?? 0), 0) }
}

// The chart's top figure: the tallest stack of agents, or the largest running total of cost or tokens.
export const chartTop = (u: UsageChart): number => (u.metric === 'agents' ? u.max : cumulativeOf(u).max)

// A type's segments in neighbouring columns that sit at the same height merge into one block, so a long run is
// one shape, not one per column: the chart stays small however many agents ran.
const barPaths = (u: UsageChart, { left, cw, gap, unit }: Plot): string => {
  const base = new Array<number>(u.cols).fill(USAGE_H + 2)
  return u.types
    .map(t => {
      let d = ''
      let from = -1
      let at: [number, number] = [0, 0]
      const close = (to: number) => {
        if (from < 0) return
        const w = (to - from) * cw - gap
        d += `M${(left + from * cw).toFixed(1)} ${at[0].toFixed(1)}h${w.toFixed(1)}v${at[1].toFixed(1)}h-${w.toFixed(1)}z`
        from = -1
      }
      for (let c = 0; c < u.cols; c++) {
        const n = t.counts[c] ?? 0
        if (!n) {
          close(c)
          continue
        }
        const h = n * unit
        const y = (base[c] ?? USAGE_H + 2) - h
        base[c] = y
        if (from >= 0 && (Math.abs(y - at[0]) > 0.05 || Math.abs(h - at[1]) > 0.05)) close(c)
        if (from < 0) {
          from = c
          at = [y, h]
        }
      }
      close(u.cols)
      return d ? `<path fill="${t.color}" d="${d}"/>` : ''
    })
    .join('')
}

// A type's running total as a line through the middle of each column (lines not stacked, so the types read
// against each other), from the base just before its first figure to the window's end.
const linePaths = (u: UsageChart, { left, cw, unit }: Plot): string =>
  u.types
    .map(t => {
      const first = t.counts.findIndex(n => n > 0)
      if (first < 0) return ''
      const point = (c: number, v: number) => `${(left + (c + 0.5) * cw).toFixed(1)} ${(USAGE_H + 2 - v * unit).toFixed(1)}`
      const rise = first > 0 ? [point(first - 1, 0)] : []
      const points = [...rise, ...t.counts.slice(first).map((v, i) => point(first + i, v))]
      const d = points.map((p, i) => `${i ? 'L' : 'M'}${p}`).join('')
      return `<path fill="none" stroke="${t.color}" stroke-width="1.5" stroke-linejoin="round" stroke-linecap="round" d="${d}"/>`
    })
    .join('')

// Agents as stacked columns, one path per type; cost and tokens as one running-total line per type, the axis
// scaled to the highest. The tallest figure at the top left as the chart's scale (a column counts every run at work
// at any moment of it, so it can exceed the exact peak in the header), the window's ends on the axis.
export const usageSvg = (W: number, chart: UsageChart, isNow: boolean): string => {
  const isLine = chart.metric !== 'agents'
  const u = isLine ? cumulativeOf(chart) : chart
  const pad = 2
  // A gutter at the left for the count axis's labels.
  const left = gutterOf(u)
  const inner = W - left - pad
  const cw = inner / u.cols
  const plot: Plot = { left, cw, gap: cw > 3 ? 1 : 0, unit: u.max ? (USAGE_H - 4) / u.max : 0 }
  const paths = isLine ? linePaths(u, plot) : barPaths(u, plot)
  const axisY = USAGE_H + 16
  const x = (t: number) => left + ((t - u.start) / (u.end - u.start)) * inner
  // Each marker is a faint line through the chart, behind its bars, and a tick under it, its label below; the
  // labels take the largest font at which all eight fit. Narrower than even 7 px allows, a label that would overlap
  // the one before it is left out, its marker kept.
  const markers = markersOf(u, isNow)
  let size = AXIS_FONTS.at(-1)!
  let at = null as number[] | null
  for (const fs of AXIS_FONTS) {
    at = placeLabels(markers, x, 0, W - pad, fs)
    if (at) {
      size = fs
      break
    }
  }
  const labels: string[] = []
  const widthOf = (m: Marker) => textWidth(m.label, size)
  const fromOf = (m: Marker) => {
    const w = widthOf(m)
    return Math.min(W - pad - w, Math.max(0, m.anchor === 'start' ? x(m.t) : m.anchor === 'end' ? x(m.t) - w : x(m.t) - w / 2))
  }
  // Squeezed past 7 px, the end's label ("now") is kept first and the rest fill in from the left around it.
  const endFrom = fromOf(markers.at(-1)!)
  let right = -Infinity
  markers.forEach((m, i) => {
    const w = widthOf(m)
    const isLast = i === markers.length - 1
    const from = at ? at[i]! : fromOf(m)
    if (!at && !isLast && (from < right + 4 || from + w > endFrom - 4)) return
    right = from + w
    labels.push(`<text class="m" ${startText(Number(from.toFixed(1)), axisY)} font-family="${FONT}" font-size="${size}">${xml(m.label)}</text>`)
  })
  const lines = markers.map(m => `<line class="ln" x1="${x(m.t).toFixed(1)}" y1="2" x2="${x(m.t).toFixed(1)}" y2="${USAGE_H + 7}"/>`).join('')
  return svg(
    W,
    usageHeight,
    `<rect class="tile" x="0" y="0" width="${W}" height="${USAGE_H + 4}" rx="4"/>${lines}${paths}
${countAxis(u, left, W - pad)}
${labels.join('')}`,
  )
}

// A type's figure in the legend: its runs, or its cost or tokens in the window.
export const legendFigure = (t: UsageType, metric: UsageMetric): string => (metric === 'agents' ? String(t.runs) : fmtMetric(t.total, metric))

// How many lines the legend wraps to at the pane's width.
export const legendLines = (u: UsageChart, W: number): number =>
  Math.max(1, Math.ceil(textWidth(u.types.map(t => `■ ${roleWord(t.role)} ${legendFigure(t, u.metric)}`).join('  '), 13) / W))

// The terminal's chart: how much was at work in each column, one block character per column, the tallest a full
// block (a cost under a dollar included).
export const usageText = (u: UsageChart): string => {
  const blocks = ' ▁▂▃▄▅▆▇█'
  const top = u.max || 1
  return Array.from({ length: u.cols }, (_, c) => {
    const n = u.types.reduce((m, t) => m + (t.counts[c] ?? 0), 0)
    return blocks[n ? Math.min(8, Math.max(1, Math.round((n / top) * 8))) : 0]
  }).join('')
}

// The terminal chart's scale: the tallest column's figure in the metric's unit, at the left of the blocks. The
// gutter is its width and a space; the terminal takes it from its columns before asking for the chart's.
export const usageScale = (u: UsageChart): string => fmtMetric(u.max, u.metric)
export const usageGutter = (u: UsageChart): number => usageScale(u).length + 1

// The terminal chart's marker line, under its blocks: a `|` at the column of each of the desktop's markers, and its
// label after it, or before it where after runs into the next label or off the end (an end-anchored label always
// before). A label that fits neither way is left out, its marker kept. `gutter` blanks lead the line, under the scale.
export const usageMarks = (u: UsageChart, isNow: boolean, gutter = 0): string => {
  const line = new Array<string>(u.cols).fill(' ')
  const colOf = (t: number) => Math.min(u.cols - 1, Math.max(0, Math.floor(((t - u.start) / (u.end - u.start)) * u.cols)))
  const markers = markersOf(u, isNow).map(m => ({ ...m, c: colOf(m.t) }))
  for (const m of markers) line[m.c] = '|'
  // Blank cells from `from` for `w`, with no other label's text touching either side.
  const isLabel = (i: number) => i >= 0 && i < u.cols && line[i] !== ' ' && line[i] !== '|'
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

// A cheap fingerprint of every field a chart reads from its runs: a redraw whose runs did not change reuses the
// chart counted before instead of walking every run over every column again.
const hashText = (h: number, t: string): number => {
  for (let i = 0; i < t.length; i++) h = Math.imul(h ^ t.charCodeAt(i), 16777619)
  return h
}
const runsHash = (list: readonly AgentRun[]): number => {
  let h = 2166136261
  for (const a of list) {
    const idle = a.idle?.at(-1)
    h = hashText(h, `${a.id}|${a.role}|${a.type}|${a.status}|${a.startedAt}|${a.endedAt ?? ''}|${a.costUsd}|${a.inputTokens}|${a.outputTokens}|${a.folded ?? ''}|${a.idleMs ?? ''}|${a.idle?.length ?? 0}|${idle ? idle.join(',') : ''};`)
  }
  return h >>> 0
}
// A cached chart is shared by every caller that asks again, so it is read-only.
const chartCache = new Map<string, Readonly<UsageChart>>()
// usageOf, remembered for the last few windows asked for (a redraw asks for one to three widths).
export const usageOfCached = (list: readonly AgentRun[], at: number, mode: UsageWindow, back: number, wanted?: number, metric: UsageMetric = 'agents'): Readonly<UsageChart> => {
  const key = `${list.length}:${runsHash(list)}:${at}:${mode}:${back}:${wanted ?? ''}:${metric}`
  const hit = chartCache.get(key)
  if (hit) return hit
  if (chartCache.size >= 16) chartCache.clear()
  const chart = usageOf(list, at, mode, back, wanted, metric)
  chartCache.set(key, chart)
  return chart
}
