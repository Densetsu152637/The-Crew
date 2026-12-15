// The panel's header: its tiles laid out as a grid, the crew's counts, and the header in its full, details and
// one-row forms. Pure: imports nothing that runs the engine, so tools/ can import it under Node's type stripping.

import type { AgentRun } from '../types'
import { FONT, elapsed, failedCount, fitText, fmtCost, fmtRate, fmtTime, fmtTokens, isFolded, runCount, textWidth, totals, tr, xml } from './format.ts'
import { endText, rowCrab, sinceZero, startText, svg } from './draw-core.ts'
import { CLOCK_MAX, clock, clockWidth } from './draw-clock.ts'

/**
 * Tiles, each a label over a figure, as the header draws them. Each tile is
 * as wide as its figure or label (and note) needs; a long figure ("≈$1234.5", "12:34:56") widens its own tile,
 * and what room is left is shared out evenly. Bold figures run a little wider than `textWidth` reckons. The
 * figures shrink, through `sizes`, only when the pane cannot fit them. A tile with `clockMs` counts by itself
 * (see `clock`); one with a `color` draws its figure in it; one with a `note` carries it at the right of its label, in `noteColor` if given, while the
 * tile has room for both.
 * `spoken`: the label the alt reads in place of `k`, where the drawn label is abbreviated.
 */
export type Tile = { k: string; v: string; spoken?: string; note?: string; noteColor?: string; color?: string; clockMs?: number }
/** How a grid of tiles is sized: the figure and label font sizes to try, largest first, the tile's height and where its label and figure sit. */
export type TileLayout = { sizes: [number, number][]; height: number; labelY: number; figureY: number }

/** The full header's tile layout. */
export const HEADER_TILES: TileLayout = { sizes: [[15, 11], [13, 11], [11, 9], [9, 8]], height: 40, labelY: 16, figureY: 33 }

/**
 * Rows of tiles laid out as one grid: a column is as wide as the widest tile in it needs, so the tiles line up
 * from row to row, and one figure size serves every row.
 */
export const tileGrid = (W: number, top: number, rows: Tile[][], layout: TileLayout, rowGap: number): string => {
  const gap = 6
  const pad = 9
  const cols = Math.max(...rows.map(r => r.length))
  const room = sinceZero(W - gap * (cols - 1))
  const noteW = (t: Tile, labelSize: number) => (t.note ? textWidth(t.note, labelSize) + 6 : 0)
  const needOf = (t: Tile, size: number, labelSize: number) =>
    Math.ceil(
      Math.max(t.clockMs !== undefined ? clockWidth(t.clockMs, size) : textWidth(t.v, size) * 1.08, textWidth(t.k, labelSize) + noteW(t, labelSize)) + pad * 2,
    )
  const need = (size: number, labelSize: number): number[] =>
    Array.from({ length: cols }, (_, j) => Math.max(0, ...rows.map(r => (r[j] ? needOf(r[j]!, size, labelSize) : 0))))
  const last = layout.sizes[layout.sizes.length - 1]!
  const [size, labelSize] = layout.sizes.find(([fs, ls]) => need(fs, ls).reduce((a, b) => a + b, 0) <= room) ?? last
  const needs = need(size, labelSize)
  const total = needs.reduce((a, b) => a + b, 0)
  // Spare room is shared evenly; past the pane's width, every column gives way in proportion.
  const widths = total <= room ? needs.map(n => n + (room - total) / cols) : needs.map(n => (n * room) / total)
  const xs = widths.map((_, i) => widths.slice(0, i).reduce((a, b) => a + b + gap, 0))
  const figure = `font-family="${FONT}" font-size="${size}" font-weight="600" font-variant-numeric="tabular-nums"`
  const tile = (t: Tile, i: number, y: number): string => {
    const x = xs[i]!
    const w = widths[i]!
    const inner = Math.max(0, w - pad * 2)
    const drawn =
      t.clockMs !== undefined
        ? clock(x + pad + clockWidth(t.clockMs, size), y + layout.figureY, size, t.clockMs, ` class="t" ${figure}`)
        : `<text ${t.color ? `fill="${t.color}"` : 'class="t"'} ${startText(x + pad, y + layout.figureY)} ${figure}>${xml(fitText(t.v, size, inner / 1.08))}</text>`
    // Squeezed, a tile drops its note before its label gives way.
    const hasNote = Boolean(t.note) && inner - noteW(t, labelSize) >= textWidth(t.k, labelSize)
    const note = hasNote
      ? `<text ${t.noteColor ? `fill="${t.noteColor}"` : 'class="m"'} ${endText(x + w - pad, y + layout.labelY)} font-family="${FONT}" font-size="${labelSize}">${xml(t.note ?? '')}</text>`
      : ''
    return `<rect class="tile" x="${x}" y="${y}" width="${w}" height="${layout.height}" rx="8"/>
<text class="s" ${startText(x + pad, y + layout.labelY)} font-family="${FONT}" font-size="${labelSize}">${xml(fitText(t.k, labelSize, hasNote ? inner - noteW(t, labelSize) : inner))}</text>${note}
${drawn}`
  }
  return rows.map((r, ri) => r.map((t, i) => tile(t, i, top + ri * (layout.height + rowGap))).join('')).join('')
}

/**
 * The subagents' counts for the header's third row: finished runs and how many completed, the most at work at
 * once, and how many agents were at work on average over the time from the first one's start to the last one's
 * end, the main session counted as one: 1.0 is no parallelism.
 */
export type CrewStats = { finished: number; completed: number; peak: number; parallel: number }

/**
 * The subagents' counts for the header's third row.
 * @param list Every run.
 * @param at Now, in ms.
 * @returns The counts, or null when there are no runs.
 */
export const crewStats = (list: readonly AgentRun[], at: number): CrewStats | null => {
  if (!list.length) return null
  // A run is finished once done or failed; a folded row stands for as many as it carries, and how many failed.
  const done = list.filter(a => a.status === 'done' || a.status === 'failed')
  const finished = done.reduce((n, a) => n + runCount(a), 0)
  const failed = done.reduce((n, a) => n + failedCount(a), 0)
  // A folded row has no single span of its own: it counts toward the runs, not the time.
  const timed = list.filter(a => !isFolded(a))
  // A run lasts at least a moment, so runs that started together count together, as the usage chart counts them.
  const endOf = (a: AgentRun) => Math.max(a.startedAt + 1, a.endedAt ?? at)
  const work = timed.reduce((n, a) => n + Math.max(0, elapsed(a, at)), 0)
  const start = timed.reduce((m, a) => Math.min(m, a.startedAt), Infinity)
  const end = timed.reduce((m, a) => Math.max(m, endOf(a)), -Infinity)
  // Each run is a +1 at its start and a -1 at its end; an end before a start at the same moment.
  const marks = timed.flatMap((a): [number, number][] => [[a.startedAt, 1], [endOf(a), -1]]).sort((x, y) => x[0] - y[0] || x[1] - y[1])
  const swept = marks.reduce((acc, [, d]) => ({ live: acc.live + d, peak: Math.max(acc.peak, acc.live + d) }), { live: 0, peak: 0 })
  // A run that ended as it started still ran.
  const peak = marks.length && !swept.peak ? 1 : swept.peak
  const span = end - start
  return { finished, completed: finished - failed, peak, parallel: 1 + (span > 0 ? work / span : 0) }
}

/** The space between the header's rows of tiles, in pixels. */
export const HEADER_ROW_GAP = 6

/**
 * The header's tiles, by row: the session's cost and tokens; its time and rates; then, once a subagent ran,
 * the subagents' counts.
 */
export const headerRows = (t: ReturnType<typeof totals>, rate: number, avg: number, ticks: boolean, crew: CrewStats | null): Tile[][] => {
  const s = tr()
  return [
    [
      { k: s.cost, spoken: s.estimatedCost, v: '≈' + fmtCost(t.cost) },
      { k: s.input, v: fmtTokens(t.input) },
      { k: s.output, v: fmtTokens(t.output) },
    ],
    [
      { k: s.time, v: fmtTime(t.time), ...(ticks ? { clockMs: t.time } : {}) },
      { k: s.rate, v: fmtRate(rate, false) },
      { k: s.avgRate, v: fmtRate(avg, false, 1) },
    ],
    ...(crew
      ? [
          [
            { k: s.completed, v: `${crew.completed}/${crew.finished}` },
            { k: s.peakSubagents, v: String(crew.peak) },
            { k: s.avgParallel, v: `${crew.parallel.toFixed(1)}×` },
          ],
        ]
      : []),
  ]
}

/**
 * The pane's own title already says "Agents": the header names the flow, if any.
 * `isTicking`: the time runs on, and counts by itself (see `clock`).
 */
export const headerSvg = (W: number, title: string, t: ReturnType<typeof totals>, rate: number, avg: number, isTicking: boolean, crew: CrewStats | null): string => {
  const top = title ? 28 : 0
  const rows = headerRows(t, rate, avg, isTicking && t.time < CLOCK_MAX, crew)
  return svg(
    W,
    headerHeight(title, crew),
    `${title ? `<text class="t" ${startText(0, 15)} font-family="${FONT}" font-size="14" font-weight="600">${xml(fitText(title, 14, W))}</text>` : ''}
${tileGrid(W, top, rows, HEADER_TILES, HEADER_ROW_GAP)}`,
  )
}

/** The full header's height: its title, three rows of tiles once a subagent ran (two before), and the gaps. */
export const headerHeight = (title: string, crew: CrewStats | null): number => {
  const rows = crew ? 3 : 2
  return (title ? 28 : 0) + rows * HEADER_TILES.height + (rows - 1) * HEADER_ROW_GAP + 4
}

/** The header's tiles as words, for its alt: one line per row, each label as spoken (`Estimated cost`). */
export const headerLines = (rows: Tile[][]): string[] => rows.map(r => r.map(t => `${t.spoken ?? t.k} ${t.v}`).join(' · '))

/**
 * What Details opens under the one-row header: only the figures that row leaves out (input and output tokens,
 * Avg tok/s, and once a subagent ran, Peak subagents and Avg parallelism), lined up as one grid.
 */
export const detailRows = (t: ReturnType<typeof totals>, avg: number, crew: CrewStats | null): Tile[][] => {
  const s = tr()
  return [
    [
      { k: s.input, v: fmtTokens(t.input) },
      { k: s.output, v: fmtTokens(t.output) },
      { k: s.avgRate, v: fmtRate(avg, false, 1) },
    ],
    ...(crew
      ? [
          [
            { k: s.peakSubagents, v: String(crew.peak) },
            { k: s.avgParallel, v: `${crew.parallel.toFixed(1)}×` },
          ],
        ]
      : []),
  ]
}
/** The height of what Details opens: one row of tiles, or two once a subagent ran. */
export const detailsHeight = (crew: CrewStats | null): number => {
  const rows = crew ? 2 : 1
  return rows * HEADER_TILES.height + (rows - 1) * HEADER_ROW_GAP + 4
}
/**
 * What Details opens under the one-row header, as one drawing.
 * @param W The width.
 * @param t The session's totals.
 * @param avg The session's average rate.
 * @param crew The crew's counts, if any.
 */
export const detailsSvg = (W: number, t: ReturnType<typeof totals>, avg: number, crew: CrewStats | null): string =>
  svg(W, detailsHeight(crew), tileGrid(W, 0, detailRows(t, avg, crew), HEADER_TILES, HEADER_ROW_GAP))

/**
 * The header folded to one row: the crowned crab of the main session, walking while it works, then the figures
 * that matter most at a glance (time, rate, agents at work, runs done); the cost is on the breakdown by role. The full grid opens under it on
 * hover or from Details.
 */
export const STRIP_TILES: TileLayout = { sizes: [[14, 10], [13, 10], [11, 9], [9, 8]], height: 38, labelY: 14, figureY: 31 }
/** The width the one-row header gives its crown crab. */
export const HEADER_CRAB = 42
/**
 * The one-row header's tiles: time, rate, agents at work and runs done.
 * @param t The session's totals.
 * @param rate The session's rate now.
 * @param ticks Whether the time counts by itself.
 * @param running How many agents are at work.
 * @param crew The crew's counts, if any.
 */
export const headerStripTiles = (t: ReturnType<typeof totals>, rate: number, ticks: boolean, running: number, crew: CrewStats | null): Tile[] => {
  const s = tr()
  return [
    { k: s.time, v: fmtTime(t.time), ...(ticks ? { clockMs: t.time } : {}) },
    { k: s.rate, v: fmtRate(rate, false) },
    { k: s.agentsTile, v: running ? `${running} ${s.runningShort}` : s.idleShort, ...(running ? { color: '#3B9C5F' } : {}) },
    ...(crew ? [{ k: s.doneTile, v: `${crew.completed}/${crew.finished}`, ...(crew.completed < crew.finished ? { note: `${crew.finished - crew.completed}✕`, noteColor: '#D0453F' } : {}) }] : []),
  ]
}
/** The one-row header's height, with a title row when there is a title. */
export const headerStripHeight = (title: string): number => (title ? 26 : 0) + STRIP_TILES.height + 4
/**
 * The one-row header as one drawing.
 * @param W The width.
 * @param title The flow's title, or none.
 * @param t The session's totals.
 * @param rate The session's rate now.
 * @param isTicking Whether the time runs on and counts by itself.
 * @param running How many agents are at work.
 * @param crew The crew's counts, if any.
 * @param isMainWorking Whether the main session is at work: its crab walks.
 */
export const headerStripSvg = (W: number, title: string, t: ReturnType<typeof totals>, rate: number, isTicking: boolean, running: number, crew: CrewStats | null, isMainWorking: boolean): string => {
  const top = title ? 26 : 0
  const tiles = headerStripTiles(t, rate, isTicking && t.time < CLOCK_MAX, running, crew)
  return svg(
    W,
    headerStripHeight(title),
    `${title ? `<text class="t" ${startText(0, 15)} font-family="${FONT}" font-size="14" font-weight="600">${xml(fitText(title, 14, W))}</text>` : ''}
<rect class="tile" x="0" y="${top}" width="${HEADER_CRAB - 4}" height="${STRIP_TILES.height}" rx="8"/>${rowCrab(3, top + 3, 'root', false, isMainWorking)}
<g transform="translate(${HEADER_CRAB},0)">${tileGrid(W - HEADER_CRAB, top, [tiles], STRIP_TILES, 0)}</g>`,
  )
}
