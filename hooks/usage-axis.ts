// The usage chart's types, units and time axis: figures in a metric's unit, the count axis, and the markers and labels
// along the window. Pure: imports nothing that runs the engine, so tools/ can import it under Node's type stripping.

import type { UsageMetric, UsageWindow } from '../types'
import { FONT, fmtCost, fmtTokens, textWidth, tr, xml } from './format.ts'
import { endText } from './draw.ts'

/**
 * The window a usage chart covers: the last day (15-minute columns), the last week (2-hour columns), or the whole
 * session from its first subagent to now. A day or week is paged back `back` windows from now.
 */
export type { UsageWindow }
/**
 * What a column stacks: the agents at work in it, or their estimated cost or tokens (input + output), each run's
 * amount spread evenly over its active time.
 */
export type { UsageMetric }
/** One role's series in a chart: its figure per column, its run count, and its total over the window. */
export type UsageType = { role: string; color: string; counts: number[]; runs: number; total: number }
/**
 * Subagent usage over a window of time: the window cut into columns, and in each column how much each type had at
 * work, stacked by type. Every agent at work in a column is counted, so a burst of any size shows whole.
 */
export type UsageChart = { mode: UsageWindow; metric: UsageMetric; start: number; end: number; cols: number; types: UsageType[]; max: number }
/** One mark on the chart's time axis: its time, its label, and how the label sits on the mark. */
export type Marker = { t: number; label: string; anchor: 'start' | 'middle' | 'end' }

/**
 * A figure in the metric's unit: a count, a cost or a number of tokens.
 * @param v The figure.
 * @param metric The unit it is in.
 * @returns The figure as the chart prints it (a cost with its approximately-equal sign).
 */
export const fmtMetric = (v: number, metric: UsageMetric): string =>
  metric === 'cost' ? `≈${fmtCost(v)}` : metric === 'tokens' ? fmtTokens(v) : String(Math.round(v))

/** Milliseconds in a day. */
export const DAY_MS = 24 * 3600_000
/** A window's length in milliseconds and its default number of columns, for a day and a week. */
export const USAGE_COLS: Record<Exclude<UsageWindow, 'total'>, [ms: number, cols: number]> = { day: [DAY_MS, 96], week: [7 * DAY_MS, 84] }
/** The height of the chart's plot in pixels, under its axis labels. */
export const USAGE_H = 64
/** The whole-session window's default number of columns. */
export const TOTAL_COLS = 96
/** The plot's baseline: the bars stand on it, two pixels under the plot's height. */
export const BASE_Y = USAGE_H + 2
/** The plot's headroom for the tallest figure, in pixels. */
export const HEADROOM = 4

/** Where a window sits and how it is cut. */
type Window = { start: number; end: number; cols: number }

/** `c` limited to the columns 0 to cols - 1. */
export const clampCol = (c: number, cols: number): number => Math.min(cols - 1, Math.max(0, c))

/** A number as two digits. */
export const two = (n: number): string => String(n).padStart(2, '0')
/** The weekday names the axis uses, Sunday first. */
export const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
/** A moment's clock time, `14:05`. */
const clockOf = (d: Date): string => `${two(d.getHours())}:${two(d.getMinutes())}`
/** A moment's weekday and date, `Tue 7`. */
const dateOf = (d: Date): string => `${WEEKDAYS[d.getDay()]} ${d.getDate()}`

/**
 * A moment as the axis labels it: the clock time in a day, the weekday and date in a week.
 * @param ms The moment.
 * @param mode The chart's window.
 * @param isDated A day paged back from today names its day too, or one 14:05 could not be told from another.
 * @returns The label.
 */
export const axisLabel = (ms: number, mode: UsageWindow, isDated = false): string => {
  const d = new Date(ms)
  const clockTime = clockOf(d)
  return mode === 'day' ? (isDated ? `${dateOf(d)} ${clockTime}` : clockTime) : mode === 'week' ? dateOf(d) : `${WEEKDAYS[d.getDay()]} ${clockTime}`
}

/** The chart's whole height in pixels: the plot and the axis labels under it. */
export const usageHeight = USAGE_H + 20

/** The most count lines the axis draws. */
const MAX_AXIS_LINES = 4
/** The finest step of a cost axis: a cent. */
const CENT = 0.01
/** The slack that keeps a line at the chart's very top from falling to float rounding. */
const EPSILON = 1e-9

/**
 * The count axis's values: round steps (1, 2 or 5 times a power of ten, whole for agents), at most four lines.
 * A step finer than the unit's labels show (a cent, a token) is raised to it, so no two lines read the same.
 * @param u The chart.
 * @returns The values, lowest first; none when the chart's top is not a positive finite number.
 */
export const axisValues = (u: UsageChart): number[] => {
  if (!(u.max > 0) || !Number.isFinite(u.max)) return []
  const raw = u.max / MAX_AXIS_LINES
  const pow = 10 ** Math.floor(Math.log10(raw))
  const round = [1, 2, 5, 10].map(m => m * pow).find(s => s >= raw) ?? 10 * pow
  const step = u.metric === 'agents' ? Math.max(1, Math.round(round)) : Math.max(u.metric === 'cost' ? CENT : 1, round)
  const bound = u.max * (1 + EPSILON)
  // The multiples of the step up to the top: k * step, as the lines are drawn, one more than can fit.
  return Array.from({ length: Math.ceil(bound / step) + 1 }, (_, i) => (i + 1) * step).filter(v => v <= bound)
}

/**
 * The gutter at the chart's left holds the axis's widest label.
 * @param u The chart.
 * @returns Its width in pixels.
 */
export const gutterOf = (u: UsageChart): number =>
  Math.max(24, Math.ceil(Math.max(0, ...axisValues(u).map(v => textWidth(fmtMetric(v, u.metric), 10)))) + 8)

/**
 * The count axis: dashed lines across the chart, over its bars, at the axis's values, each labelled in the gutter
 * at the left in the metric's unit, and 0 at the base.
 * @param u The chart.
 * @param x0 The plot's left edge.
 * @param x1 The plot's right edge.
 * @returns The axis as SVG; none for a chart with no figure.
 */
export const countAxis = (u: UsageChart, x0: number, x1: number): string => {
  if (!u.max) return ''
  const unit = (USAGE_H - HEADROOM) / u.max
  const label = (v: number, y: number) =>
    `<text class="s" ${endText(x0 - 4, y + 3.5)} font-family="${FONT}" font-size="10" font-variant-numeric="tabular-nums">${xml(v ? fmtMetric(v, u.metric) : '0')}</text>`
  const lines = axisValues(u).map(v => {
    const y = (BASE_Y - v * unit).toFixed(1)
    return `<line class="yl" x1="${x0}" y1="${y}" x2="${x1}" y2="${y}" stroke-width="1" stroke-dasharray="3 3" opacity=".75"/>${label(v, Number(y))}`
  })
  return label(0, BASE_Y) + lines.join('')
}

/** How many markers the axis has in every window. */
export const MARKERS = 8

/**
 * The axis's markers: eight in every window, evenly spaced and each labelled, the last at the window's end. A day
 * marks every three hours back from its end, a week each day back from its end (its start included), the total
 * eight across from its first run to now. Each carries its label and how the label sits on it.
 * @param u The chart.
 * @param isNow Whether the window ends now: its end then reads "now".
 * @returns The markers, earliest first.
 */
export const markersOf = (u: UsageChart, isNow: boolean): Marker[] => {
  const span = u.end - u.start
  // A day's markers stop short of its start (24 h / 8 = 3 h each); a week's and the total's reach both ends.
  const reachesStart = u.mode !== 'day'
  const intervals = reachesStart ? MARKERS - 1 : MARKERS
  return Array.from({ length: MARKERS }, (_, i): Marker => {
    const t = u.end - ((MARKERS - 1 - i) * span) / intervals
    const d = new Date(t)
    const clockTime = clockOf(d)
    const date = dateOf(d)
    // A day by the clock, a week by weekday and date; the total by the clock over a day or less, weekday and clock
    // over a few days, weekday and date past that.
    const label =
      u.mode === 'day' ? clockTime : u.mode === 'week' ? date : span <= DAY_MS ? clockTime : span < 4 * DAY_MS ? `${WEEKDAYS[d.getDay()]} ${clockTime}` : date
    const isFirst = i === 0 && reachesStart
    const isLast = i === MARKERS - 1
    // The end reads "now", or for a window paged back its date as well, so one 14:05 is told from another.
    const end = isNow ? tr().now : u.mode === 'total' ? label : axisLabel(t, u.mode, true)
    return { t, label: isLast ? end : label, anchor: isFirst ? 'start' : isLast ? 'end' : 'middle' }
  })
}

/** The axis labels' font sizes, the largest first: from 10 px down to 7. */
export const AXIS_FONTS = [10, 9, 8, 7]
/** The least gap between two axis labels, in pixels. */
export const LABEL_GAP = 4

/**
 * Where each marker's label starts, at one font size, or none when they do not all fit beside each other.
 * A middle label is nudged inward at the edges rather than left out.
 * @param markers The markers, earliest first.
 * @param x A time's x position.
 * @param lo The left limit of the labels.
 * @param hi The right limit of the labels.
 * @param size The font size.
 * @returns The labels' left edges, or null when two would touch.
 */
export const placeLabels = (markers: Marker[], x: (t: number) => number, lo: number, hi: number, size: number): number[] | null => {
  // Imperative on purpose: each label is placed against the one before it, and the first that touches ends it.
  let right = -Infinity
  const out: number[] = []
  for (const m of markers) {
    const w = textWidth(m.label, size)
    const mx = Math.min(hi, Math.max(lo, x(m.t)))
    const raw = m.anchor === 'start' ? mx : m.anchor === 'end' ? mx - w : mx - w / 2
    const from = Math.min(hi - w, Math.max(lo, raw))
    if (from < right + LABEL_GAP) return null
    right = from + w
    out.push(from)
  }
  return out
}

