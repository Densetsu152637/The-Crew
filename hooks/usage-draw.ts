// The usage chart's drawing: stacked bars or running-total lines, the axis under them, and the chart's top figure.
// Pure: imports nothing that runs the engine, so tools/ can import it under Node's type stripping.

import { FONT, textWidth, xml } from './format.ts'
import { startText, svg } from './draw.ts'
import { AXIS_FONTS, BASE_Y, HEADROOM, LABEL_GAP, USAGE_H, countAxis, gutterOf, markersOf, placeLabels, usageHeight } from './usage-axis.ts'
import type { Marker, UsageChart } from './usage-axis.ts'

/**
 * Where the chart's columns sit: the gutter's width, each column's width and the gap between bars, and the height
 * one unit of the metric takes.
 */
type Plot = { left: number; cw: number; gap: number; unit: number }

/** The running total of a series: each entry is the sum of every entry up to it. */
const runningTotal = (counts: readonly number[]): number[] => {
  // A prefix sum has no native form that is clearer than this scan; it adds in order, as the chart's figures do.
  const out: number[] = []
  let sum = 0
  for (const n of counts) {
    sum += n
    out.push(sum)
  }
  return out
}

/**
 * Cost and tokens add up over the window: each type's figure in a column is what it has spent from the window's
 * start to that column's end, and the chart's top is the largest of those totals.
 */
const cumulativeOf = (u: UsageChart): UsageChart => {
  const types = u.types.map(t => ({ ...t, counts: runningTotal(t.counts) }))
  return { ...u, types, max: types.reduce((m, t) => Math.max(m, t.counts.at(-1) ?? 0), 0) }
}

/**
 * The chart's top figure: the tallest stack of agents, or the largest running total of cost or tokens.
 * @param u The chart.
 * @returns The figure at the top of its axis.
 */
export const chartTop = (u: UsageChart): number => (u.metric === 'agents' ? u.max : cumulativeOf(u).max)

/** One column's segment of a type: where its top sits and how tall it is. */
type Cell = { y: number; h: number }
/** A stretch of neighbouring columns that share one height: its first column, the column after its last, its segment. */
type Run = Cell & { from: number; to: number }
/** How far two segments' tops or heights may differ, in pixels, and still draw as one block. */
const RUN_TOLERANCE = 0.05

/**
 * Each type's segment per column, stacked: a type sits on the ones before it.
 * @param u The chart.
 * @param unit The height of one unit of the metric.
 * @returns Per type, per column, its segment, or null where it has none.
 */
const stackOf = (u: UsageChart, unit: number): (Cell | null)[][] =>
  u.types.reduce<{ base: number[]; rows: (Cell | null)[][] }>(
    ({ base, rows }, t) => {
      const row = base.map((b, c): Cell | null => {
        const n = t.counts[c] ?? 0
        return n ? { y: b - n * unit, h: n * unit } : null
      })
      return { base: row.map((cell, c) => cell?.y ?? base[c]!), rows: [...rows, row] }
    },
    { base: new Array<number>(u.cols).fill(BASE_Y), rows: [] },
  ).rows

/**
 * A row of segments merged: neighbouring ones within the tolerance of the first of their stretch become one run.
 * @param row One type's segments, by column.
 * @returns The runs, left to right.
 */
const runsOf = (row: readonly (Cell | null)[]): Run[] =>
  row.reduce<Run[]>((runs, cell, c) => {
    if (!cell) return runs
    const open = runs.at(-1)
    if (open && open.to === c && !(Math.abs(cell.y - open.y) > RUN_TOLERANCE || Math.abs(cell.h - open.h) > RUN_TOLERANCE)) {
      return [...runs.slice(0, -1), { ...open, to: c + 1 }]
    }
    return [...runs, { ...cell, from: c, to: c + 1 }]
  }, [])

/**
 * A type's segments in neighbouring columns that sit at the same height merge into one block, so a long run is
 * one shape, not one per column: the chart stays small however many agents ran.
 */
const barPaths = (u: UsageChart, { left, cw, gap, unit }: Plot): string =>
  stackOf(u, unit)
    .map((row, i) => {
      const d = runsOf(row)
        .map(r => {
          const w = ((r.to - r.from) * cw - gap).toFixed(1)
          return `M${(left + r.from * cw).toFixed(1)} ${r.y.toFixed(1)}h${w}v${r.h.toFixed(1)}h-${w}z`
        })
        .join('')
      return d ? `<path fill="${u.types[i]!.color}" d="${d}"/>` : ''
    })
    .join('')

/**
 * A type's running total as a line through the middle of each column (lines not stacked, so the types read
 * against each other), from the base just before its first figure to the window's end.
 */
const linePaths = (u: UsageChart, { left, cw, unit }: Plot): string =>
  u.types
    .map(t => {
      const first = t.counts.findIndex(n => n > 0)
      if (first < 0) return ''
      const point = (c: number, v: number) => `${(left + (c + 0.5) * cw).toFixed(1)} ${(BASE_Y - v * unit).toFixed(1)}`
      const rise = first > 0 ? [point(first - 1, 0)] : []
      const points = [...rise, ...t.counts.slice(first).map((v, i) => point(first + i, v))]
      const d = points.map((p, i) => `${i ? 'L' : 'M'}${p}`).join('')
      return `<path fill="none" stroke="${t.color}" stroke-width="1.5" stroke-linejoin="round" stroke-linecap="round" d="${d}"/>`
    })
    .join('')

/** The plot's padding at its right, in pixels. */
const PAD = 2
/** A marker's tick runs from this y down to the axis. */
const TICK_TOP = 2
const TICK_BOTTOM = USAGE_H + 7

/**
 * The labels' left edges when even the smallest font does not fit them all: the end's label ("now") is kept first
 * and the rest fill in from the left around it, those that would touch left out.
 * @param markers The markers, earliest first.
 * @param fromOf Where a marker's label would start on its own.
 * @param widthOf A label's width.
 * @returns The markers that keep a label, each with its left edge.
 */
const squeezedLabels = (markers: Marker[], fromOf: (m: Marker) => number, widthOf: (m: Marker) => number): [Marker, number][] => {
  const endFrom = fromOf(markers.at(-1)!)
  return markers.reduce<{ right: number; kept: [Marker, number][] }>(
    ({ right, kept }, m, i) => {
      const from = fromOf(m)
      const isLast = i === markers.length - 1
      if (!isLast && (from < right + LABEL_GAP || from + widthOf(m) > endFrom - LABEL_GAP)) return { right, kept }
      return { right: from + widthOf(m), kept: [...kept, [m, from]] }
    },
    { right: -Infinity, kept: [] },
  ).kept
}

/**
 * Agents as stacked columns, one path per type; cost and tokens as one running-total line per type, the axis
 * scaled to the highest. The tallest figure at the top left as the chart's scale (a column counts every run at work
 * at any moment of it, so it can exceed the exact peak in the header), the window's ends on the axis.
 * @param W The drawing's width.
 * @param chart The chart.
 * @param isNow Whether the window ends now.
 * @returns The chart as an SVG drawing.
 */
export const usageSvg = (W: number, chart: UsageChart, isNow: boolean): string => {
  const isLine = chart.metric !== 'agents'
  const u = isLine ? cumulativeOf(chart) : chart
  // A gutter at the left for the count axis's labels.
  const left = gutterOf(u)
  const inner = W - left - PAD
  const cw = inner / u.cols
  const plot: Plot = { left, cw, gap: cw > 3 ? 1 : 0, unit: u.max ? (USAGE_H - HEADROOM) / u.max : 0 }
  const paths = isLine ? linePaths(u, plot) : barPaths(u, plot)
  const axisY = USAGE_H + 16
  const x = (t: number) => left + ((t - u.start) / (u.end - u.start)) * inner
  // Each marker is a faint line through the chart, behind its bars, and a tick under it, its label below; the
  // labels take the largest font at which all eight fit. Narrower than even 7 px allows, a label that would overlap
  // the one before it is left out, its marker kept.
  const markers = markersOf(u, isNow)
  const fit = AXIS_FONTS.map(fs => ({ fs, at: placeLabels(markers, x, 0, W - PAD, fs) })).find(f => f.at)
  const size = fit?.fs ?? AXIS_FONTS.at(-1)!
  const widthOf = (m: Marker) => textWidth(m.label, size)
  const fromOf = (m: Marker) => {
    const w = widthOf(m)
    return Math.min(W - PAD - w, Math.max(0, m.anchor === 'start' ? x(m.t) : m.anchor === 'end' ? x(m.t) - w : x(m.t) - w / 2))
  }
  const placed: [Marker, number][] = fit?.at ? markers.map((m, i): [Marker, number] => [m, fit.at![i]!]) : squeezedLabels(markers, fromOf, widthOf)
  const labels = placed.map(
    ([m, from]) => `<text class="m" ${startText(Number(from.toFixed(1)), axisY)} font-family="${FONT}" font-size="${size}">${xml(m.label)}</text>`,
  )
  const lines = markers
    .map(m => {
      const mx = x(m.t).toFixed(1)
      return `<line class="ln" x1="${mx}" y1="${TICK_TOP}" x2="${mx}" y2="${TICK_BOTTOM}"/>`
    })
    .join('')
  return svg(
    W,
    usageHeight,
    `<rect class="tile" x="0" y="0" width="${W}" height="${USAGE_H + 4}" rx="4"/>${lines}${paths}
${countAxis(u, left, W - PAD)}
${labels.join('')}`,
  )
}
