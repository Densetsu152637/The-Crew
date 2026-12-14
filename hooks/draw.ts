// The panel's drawings: SVG helpers, the header's tiles, an agent's row, planned rows, the overview and the clock.
// Pure: imports nothing that runs the engine, so tools/ can import it under Node's type stripping.

import type { AgentRun, AgentStatus } from '../types'
import { CRAB_BOX, CRAB_SCALE, crab, crabCss, colorOf } from './crabs.ts'
import { FONT, costumeOf, ctxOf, elapsed, fitText, fmtCost, fmtRate, fmtTime, failedCount, fmtTokens, isFolded, progressOf, rateOf, roleLabel, roleOf, runCount, runModel, runTitle, textWidth, totals, tr, xml } from './format.ts'

// Room kept free at the pane's right edge: the desktop's scroll bar is drawn over the body when the content is
// taller than the pane, and the 8 px a column is reckoned at can run a little wide, so drawings stop short of it.
export const PANE_GUTTER = 20

// A Text or Button row on the desktop is about 20px; the estimate errs taller.
export const LINE_H = 24
// The engine refuses an Svg taller than 4096px; a drawing that could grow past it (the strip) stops there.
export const GRID_TILE = 4096

// Per class: the property it sets, its light colour and its dark one. A drawing carries the rules of the
// classes it uses, as every character of the pane counts against its tree's bound (TREE_CHARS).
export const PANE_CLASSES: [cls: string, prop: string, light: string, dark: string][] = [
  ['t', 'fill', '#1f1f1f', '#ececec'],
  ['s', 'fill', '#6b6b68', '#a8a8a4'],
  ['m', 'fill', '#9a9a96', '#7d7d79'],
  ['k', 'fill', '#ecebe8', '#2c2c2b'],
  ['ln', 'stroke', '#e4e4e1', '#333331'],
  ['yl', 'stroke', '#8a8a86', '#8f8f8b'],
  ['tile', 'fill', '#f4f3f0', '#262625'],
]
export const paneCss = (body: string): string => {
  const used = PANE_CLASSES.filter(([cls]) => body.includes(`class="${cls}"`) || body.includes(`class="${cls} `))
  if (!used.length) return ''
  const rules = (dark: boolean) => used.map(([cls, prop, light, night]) => `.${cls}{${prop}:${dark ? night : light}}`).join('')
  return `<style>${rules(false)}@media (prefers-color-scheme: dark){${rules(true)}}</style>`
}

// Only a drawing with a running mark carries this; finished and idle drawings hold no animation.
export const LIVE_CSS = `<style>.live{animation:p 1.6s ease-in-out infinite}@keyframes p{50%{opacity:.3}}
@media (prefers-reduced-motion: reduce){.live{animation:none}}</style>`

// A run's status as its row marks it, or `planned` for a task not started.
export const statusMark = (x: number, y: number, status: AgentStatus | 'planned', color: string): string => {
  switch (status) {
    case 'running':
      return `<circle class="live" cx="${x}" cy="${y}" r="3.5" fill="${color}"/>`
    case 'done':
      return `<path d="M${x - 5} ${y}l3.5 3.5 6.5-7" fill="none" stroke="#3B9C5F" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>`
    case 'failed':
      return `<path d="M${x - 4} ${y - 4}l8 8M${x + 4} ${y - 4}l-8 8" stroke="#D0453F" stroke-width="1.8" stroke-linecap="round"/>`
    // The main session between turns: a quiet ring in its own colour.
    case 'idle':
      return `<circle cx="${x}" cy="${y}" r="3.5" fill="none" stroke="${color}" stroke-width="1.4"/>`
    case 'planned':
      return `<circle cx="${x}" cy="${y}" r="5" fill="none" stroke="#9a9a96" stroke-width="1.4"/><path d="M${x} ${y - 2.5}v2.8l1.8 1.2" fill="none" stroke="#9a9a96" stroke-width="1.4" stroke-linecap="round"/>`
  }
}

// Text that starts at x, and text that ends at x (right-aligned).
export const startText = (x: number, y: number): string => `x="${x}" y="${y}"`
export const endText = (x: number, y: number): string => `x="${x}" y="${y}" text-anchor="end"`

// A running time that counts by itself. The desktop loads a drawing anew whenever its markup changes, and
// a time written as text changed it every second: a new image a second per running row, which the app
// kept. Each place of the time is instead a strip of glyphs moved by a stepped CSS animation whose delay is
// set from the elapsed time at drawing, so the markup holds while the run goes on and is redrawn once a
// minute (DESKTOP_MS) to correct a strip that was loaded again. Per strip: its glyphs, and the seconds
// each shows for.
export type Strip = { glyphs: string[]; unit: number }
export const DIGITS = [...'0123456789']
// The minutes' tens with the hours before them, over ten hours: nothing under ten minutes, then 1–5, then 1:0 on.
export const HEAD = Array.from({ length: 60 }, (_, i) => {
  const h = Math.floor(i / 6)
  const t = i % 6
  return h ? `${h}:${t}` : t ? String(t) : ''
})
// The head strip turns over at ten hours; a longer run is written as text.
export const CLOCK_MAX = 10 * 3600_000 - 120_000
export const SECONDS: Strip = { glyphs: DIGITS, unit: 1 }
export const TENS: Strip = { glyphs: DIGITS.slice(0, 6), unit: 10 }
export const MINUTES: Strip = { glyphs: DIGITS, unit: 60 }
export const HEADS: Strip = { glyphs: HEAD, unit: 600 }

export const digitW = (size: number): number => size * 0.6
export const colonW = (size: number): number => size * 0.32

// A time or a width is never below 0, nor not a number: a run's elapsed time can come out negative, a narrow pane's room too.
const sinceZero = (n: number): number => (Number.isFinite(n) ? Math.max(0, n) : 0)

// The time's width as it will be by the next redraw, so it does not grow into the text before it.
export const clockWidth = (ms: number, size: number): number => {
  const s = Math.floor((sinceZero(ms) + 2 * DESKTOP_MS) / 1000)
  const dw = digitW(size)
  return 3 * dw + colonW(size) + (s >= 3600 ? 2 * dw + colonW(size) : s >= 600 ? dw : 0)
}

// The time `ms` ending at x, on the baseline y; `attrs` styles its glyphs as the text around it.
// A coordinate to two places: sums of widths otherwise print as 372.79999999999995.
const r2 = (n: number): number => Math.round(n * 100) / 100
export const clock = (x: number, y: number, size: number, time: number, attrs: string): string => {
  const ms = sinceZero(time)
  const dw = digitW(size)
  const lh = Math.ceil(size * 1.4)
  const base = Math.ceil(size)
  const rules: string[] = []
  const cell = (right: number, w: number, s: Strip): string => {
    const n = s.glyphs.length
    const period = n * s.unit
    rules.push(`.q${rules.length}{animation:q${n}x${lh} ${period}s steps(${n}) -${((ms / 1000) % period).toFixed(2)}s infinite}`)
    // The glyphs inherit the strip's styling: written on each of them, a running row's clock was ~18k characters.
    // A strip slower than the minute's redraw carries only the glyphs it can reach before then.
    const at = Math.floor(((ms / 1000) % period) / s.unit)
    const isNear = (i: number) => s.unit < DESKTOP_MS / 1000 || (i - at + n) % n <= 2
    const glyphs = s.glyphs.map((g, i) => (g && isNear(i) ? `<text x="${r2(w)}" y="${base + i * lh}">${g}</text>` : '')).join('')
    return `<svg x="${r2(right - w)}" y="${y - base}" width="${r2(w)}" height="${lh}" overflow="hidden"><g text-anchor="end" class="q${rules.length - 1}">${glyphs}</g></svg>`
  }
  const colon = x - 2 * dw - colonW(size) / 2
  const cells = [
    cell(x, dw, SECONDS),
    cell(x - dw, dw, TENS),
    `<text x="${r2(colon)}" y="${y}" text-anchor="middle">:</text>`,
    cell(x - 2 * dw - colonW(size), dw, MINUTES),
    cell(x - 3 * dw - colonW(size), 2 * dw + colonW(size), HEADS),
  ].join('')
  const frames = [10, 6, 60].map(n => `@keyframes q${n}x${lh}{to{transform:translateY(-${n * lh}px)}}`).join('')
  // The styling is written once, on a group around the strips: their glyphs and the colon inherit it.
  return `<g class="clk" aria-label="${fmtTime(ms)}"><style>${rules.join('')}${frames}</style><g${attrs}>${cells}</g></g>`
}

export const crabWidth = (scale: number): number => Math.round(CRAB_BOX * scale * 100) / 100

// A panel crab at x.
export const rowCrab = (x: number, y: number, costume: string, dim = false, isWalking = false): string =>
  crab(x, y, costume, dim, isWalking, CRAB_SCALE)

// The engine refuses a pane whose tree passes 100,000 characters serialized (or 20,000 nodes), and the
// desktop then shows the pane empty. A long session's rows passed it, so every drawing the pane returns
// is spent from this budget, with room left for the elements around them.
export const TREE_CHARS = 90_000
// What an agent's one-line row (past the budget for drawn rows) adds to the tree, at most.
export const LITE_COST = 500
// How many one-line rows the drawn rows leave room for.
export const LITE_KEPT = 40
// Each row is its own SVG, so each carries the motion CSS only when its body uses it:
// a pulsing mark (`live`) or a walking crab (`run`).
// The font is named once per drawing, in its style, not on each of its texts: a running row's text and clock
// named it a dozen times, some 80 characters each, against the pane's size bound.
const FONT_ATTR = ` font-family="${FONT}"`
export const svg = (W: number, H: number, body: string): string => {
  const lean = body.replaceAll(FONT_ATTR, '')
  const font = lean.length < body.length ? `<style>text{font-family:${FONT}}</style>` : ''
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">${font}${paneCss(lean)}${lean.includes('class="live"') ? LIVE_CSS : ''}${runningCrabCss(lean)}${lean}</svg>`
}

// The crab motion a drawing's walking crabs use, their own props' rules only.
export const runningCrabCss = (body: string): string => {
  const walking = [...body.matchAll(/class="c-([a-z-]+) run"/g)].map(m => m[1] ?? '')
  return walking.length ? crabCss(walking) : ''
}

// Tiles, each a label over a figure, as the header draws them. Each tile is
// as wide as its figure or label (and note) needs; a long figure ("≈$1234.5", "12:34:56") widens its own tile,
// and what room is left is shared out evenly. Bold figures run a little wider than `textWidth` reckons. The
// figures shrink, through `sizes`, only when the pane cannot fit them. A tile with `clockMs` counts by itself
// (see `clock`); one with a `color` draws its figure in it; one with a `note` carries it at the right of its label, in `noteColor` if given, while the
// tile has room for both.
// `spoken`: the label the alt reads in place of `k`, where the drawn label is abbreviated.
export type Tile = { k: string; v: string; spoken?: string; note?: string; noteColor?: string; color?: string; clockMs?: number }
export type TileLayout = { sizes: [number, number][]; height: number; labelY: number; figureY: number }

export const HEADER_TILES: TileLayout = { sizes: [[15, 11], [13, 11], [11, 9], [9, 8]], height: 40, labelY: 16, figureY: 33 }

// Rows of tiles laid out as one grid: a column is as wide as the widest tile in it needs, so the tiles line up
// from row to row, and one figure size serves every row.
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

// The subagents' counts for the header's third row: finished runs and how many completed, the most at work at
// once, and how many agents were at work on average over the time from the first one's start to the last one's
// end, the main session counted as one: 1.0 is no parallelism.
export type CrewStats = { finished: number; completed: number; peak: number; parallel: number }

export const crewStats = (list: readonly AgentRun[], at: number): CrewStats | null => {
  if (!list.length) return null
  let finished = 0
  let failed = 0
  let work = 0
  let start = Infinity
  let end = -Infinity
  const marks: [number, number][] = []
  for (const a of list) {
    // A run is finished once done or failed; a folded row stands for as many as it carries, and how many failed.
    if (a.status === 'done' || a.status === 'failed') {
      finished += runCount(a)
      failed += failedCount(a)
    }
    // A folded row has no single span of its own: it counts toward the runs, not the time.
    if (isFolded(a)) continue
    // A run lasts at least a moment, so runs that started together count together, as the usage chart counts them.
    const e = Math.max(a.startedAt + 1, a.endedAt ?? at)
    work += Math.max(0, elapsed(a, at))
    start = Math.min(start, a.startedAt)
    end = Math.max(end, e)
    // An end before a start at the same moment.
    marks.push([a.startedAt, 1], [e, -1])
  }
  marks.sort((x, y) => x[0] - y[0] || x[1] - y[1])
  let peak = 0
  let live = 0
  for (const [, d] of marks) peak = Math.max(peak, (live += d))
  // A run that ended as it started still ran.
  if (marks.length && !peak) peak = 1
  const span = end - start
  return { finished, completed: finished - failed, peak, parallel: 1 + (span > 0 ? work / span : 0) }
}

export const HEADER_ROW_GAP = 6

// The header's tiles, by row: the session's cost and tokens; its time and rates; then, once a subagent ran,
// the subagents' counts.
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

// The pane's own title already says "Agents": the header names the flow, if any.
// `isTicking`: the time runs on, and counts by itself (see `clock`).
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

export const headerHeight = (title: string, crew: CrewStats | null): number => {
  const rows = crew ? 3 : 2
  return (title ? 28 : 0) + rows * HEADER_TILES.height + (rows - 1) * HEADER_ROW_GAP + 4
}

// The header's tiles as words, for its alt: one line per row, each label as spoken (`Estimated cost`).
export const headerLines = (rows: Tile[][]): string[] => rows.map(r => r.map(t => `${t.spoken ?? t.k} ${t.v}`).join(' · '))

// What Details opens under the one-row header: only the figures that row leaves out (input and output tokens,
// Avg tok/s, and once a subagent ran, Peak subagents and Avg parallelism), lined up as one grid.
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
export const detailsHeight = (crew: CrewStats | null): number => {
  const rows = crew ? 2 : 1
  return rows * HEADER_TILES.height + (rows - 1) * HEADER_ROW_GAP + 4
}
export const detailsSvg = (W: number, t: ReturnType<typeof totals>, avg: number, crew: CrewStats | null): string =>
  svg(W, detailsHeight(crew), tileGrid(W, 0, detailRows(t, avg, crew), HEADER_TILES, HEADER_ROW_GAP))

// The header folded to one row: the crowned crab of the main session, walking while it works, then the figures
// that matter most at a glance (time, rate, agents at work, runs done); the cost is on the breakdown by role. The full grid opens under it on
// hover or from Details.
export const STRIP_TILES: TileLayout = { sizes: [[14, 10], [13, 10], [11, 9], [9, 8]], height: 38, labelY: 14, figureY: 31 }
export const HEADER_CRAB = 42
export const headerStripTiles = (t: ReturnType<typeof totals>, rate: number, ticks: boolean, running: number, crew: CrewStats | null): Tile[] => {
  const s = tr()
  return [
    { k: s.time, v: fmtTime(t.time), ...(ticks ? { clockMs: t.time } : {}) },
    { k: s.rate, v: fmtRate(rate, false) },
    { k: s.agentsTile, v: running ? `${running} ${s.runningShort}` : s.idleShort, ...(running ? { color: '#3B9C5F' } : {}) },
    ...(crew ? [{ k: s.doneTile, v: `${crew.completed}/${crew.finished}`, ...(crew.completed < crew.finished ? { note: `${crew.finished - crew.completed}✕`, noteColor: '#D0453F' } : {}) }] : []),
  ]
}
export const headerStripHeight = (title: string): number => (title ? 26 : 0) + STRIP_TILES.height + 4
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

// `titled: false` leaves the title out, for a row whose title is drawn as a pressable over it.
// A row is three images side by side, in flow: the crab, the text, the status mark. Only the text
// changes every second (the elapsed time); the other two depend on the row's costume and state alone,
// so their markup holds while it runs and their CSS animations are not started over.
export const CRAB_COL = 44
export const MARK_COL = 22
export const rowTextW = (W: number): number => sinceZero(W - CRAB_COL - MARK_COL)

export const agentSvg = (W: number, a: AgentRun, at: number, titled = true, isTicking = false): string => {
  const TW = rowTextW(W)
  const s = tr()
  const color = colorOf(roleOf(a))
  const ctx = ctxOf(a)
  const textW = sinceZero(TW - 2)
  const meta = [runModel(a)]
  if (a.round > 1) meta.push(`${s.round} ${a.round}`)
  if (a.status === 'failed') meta.push(s.failed)
  const barW = textW
  // The role and model line keeps to the column too: the model gives way, then the role.
  const role = fitText(roleLabel(a), 11, textW)
  const metaRoom = textW - textWidth(`${role}  `, 11)
  const metaFit = metaRoom > 12 ? fitText(meta.join('  ·  '), 11, metaRoom) : ''
  const progress = progressOf(a)
  const time = elapsed(a, at)
  const cost = `≈${fmtCost(a.costUsd)}`
  const tokens = fmtTokens(a.contextTokens)
  // The stats keep to the text column: when they are too wide, the rate goes first, then the tokens, then the context.
  const usages = [
    `${s.ctx} ${ctx}% · ${tokens}  ${cost} · ${fmtRate(rateOf(a, at))}`,
    `${s.ctx} ${ctx}% · ${tokens}  ${cost}`,
    `${s.ctx} ${ctx}%  ${cost}`,
    cost,
  ]
  const statsFont = `font-family="${FONT}" font-size="11" font-variant-numeric="tabular-nums"`
  // A running time counts by itself, after the usage; the two spaces before it are kept as a gap.
  const ticks = isTicking && time < CLOCK_MAX
  const clockW = ticks ? clockWidth(time, 11) + textWidth('  ', 11) : 0
  const tailW = ticks ? clockW : textWidth(`  ${fmtTime(time)}`, 11)
  const usage = usages.find(u => textWidth(u, 11) + tailW <= barW) ?? cost
  const stats = `${usage}  ${fmtTime(time)}`
  const statsSvg = ticks
    ? `<text class="s" ${endText(2 + barW - clockW, 49)} ${statsFont}>${usage}</text>${clock(2 + barW, 49, 11, time, ` class="s" ${statsFont}`)}`
    : `<text class="s" ${endText(2 + barW, 49)} ${statsFont}>${stats}</text>`
  // A failed run shows why in place of its steps.
  const reason = a.status === 'failed' ? a.failReason ?? '' : ''
  const steps = reason || (a.stepTotal ? `${a.stepDone ?? 0}/${a.stepTotal}${a.stepNote ? ' · ' + a.stepNote : ''}` : '')
  const stepsW = Math.max(0, barW - (ticks ? textWidth(usage, 11) + clockW : textWidth(stats, 11)) - 12)
  // Without reported steps the bar falls back to the context, drawn grey.
  const fillW = Math.round(barW * fraction(progress ?? ctx / 100))
  return svg(
    TW,
    66,
    `${titled ? `<text class="t" ${startText(2, 18)} font-family="${FONT}" font-size="13" font-weight="600">${xml(fitText(runTitle(a), 13, textW))}</text>` : ''}
<text ${startText(2, 34)} font-family="${FONT}" font-size="11"><tspan fill="${color}">${xml(role)}</tspan><tspan class="s">${metaFit ? `  ${xml(metaFit)}` : ""}</tspan></text>
${steps && stepsW > 30 ? `<text ${reason ? 'fill="#D0453F"' : 'class="t"'} ${startText(2, 49)} font-family="${FONT}" font-size="11" font-variant-numeric="tabular-nums">${xml(fitText(steps, 11, stepsW))}</text>` : ''}
${statsSvg}
<rect class="k" x="2" y="55" width="${barW}" height="4" rx="2"/><rect${progress === null ? ' class="m"' : ''} x="2" y="55" width="${fillW}" height="4" rx="2"${progress === null ? '' : ` fill="${color}"`}/>
<line class="ln" x1="0" y1="65.5" x2="${TW}" y2="65.5"/>`,
  )
}

export const rowLine = (w: number): string => `<line class="ln" x1="0" y1="65.5" x2="${w}" y2="65.5"/>`

// A running row carries a bar in its role's colour at its left edge, so live work stands out from the rest.
export const agentCrabSvg = (a: AgentRun): string =>
  svg(
    CRAB_COL,
    66,
    `${a.status === 'running' ? `<rect x="0" y="6" width="3" height="54" rx="1.5" fill="${colorOf(roleOf(a))}"/>` : ''}${rowCrab(5, 14, costumeOf(a), false, a.status === 'running')}${rowLine(CRAB_COL)}`,
  )

export const agentMarkSvg = (a: AgentRun): string =>
  svg(MARK_COL, 66, `${statusMark(MARK_COL - 8, 16, a.status, colorOf(roleOf(a)))}${rowLine(MARK_COL)}`)

// A finished run as one short line: a small crab, its title, any badges it earned (Longest, Costliest...), its
// estimated cost and time, and its status mark. The rest of its stats open under it on hover.
export const COMPACT_H = 34
export const COMPACT_CRAB = 30
export const BADGE_H = 16
// Each badge in a colour of its own, whatever the run's role: time blue, cost amber, context violet, failure red.
export const BADGE_COLORS: Record<string, string> = { Longest: '#3A7BD5', Costliest: '#C98A12', 'Most context': '#8E5CC4', 'Latest failure': '#D0453F' }
export const badgeWidth = (label: string): number => Math.ceil(textWidth(label, 10)) + 12
export const badge = (x: number, y: number, label: string, color: string): string =>
  `<rect x="${x}" y="${y}" width="${badgeWidth(label)}" height="${BADGE_H}" rx="8" fill="${color}" fill-opacity=".16"/><text ${startText(x + 6, y + 11.5)} font-family="${FONT}" font-size="10" font-weight="600" fill="${color}">${xml(label)}</text>`
// The room the title has left of the badges and stats, shared with the press-able title laid over the row so
// the two never overlap.
export const compactTitleWidth = (W: number, a: AgentRun, at: number, badges: readonly string[] = []): number => compactLayout(W, a, at, badges).titleW
const compactLayout = (W: number, a: AgentRun, at: number, badges: readonly string[]) => {
  const color = colorOf(roleOf(a))
  const y = COMPACT_H / 2
  const right = W - MARK_COL
  const statsX = right - 4
  const textX = COMPACT_CRAB + 4
  // The stats keep to the row: on a narrow pane the time goes, then the cost.
  const room = statsX - textX
  const stats = [`≈${fmtCost(a.costUsd)}  ${fmtTime(elapsed(a, at))}`, `≈${fmtCost(a.costUsd)}`, ''].find(t => textWidth(t, 11) <= room * 0.6) ?? ''
  const statsW = textWidth(stats, 11)
  // Badges sit left of the stats while the title keeps at least a third of the row; past that they drop, last first.
  // The badges that fit, first first; they are laid from the stats leftward, so the first ends up leftmost.
  const room0 = statsX - statsW - 10 - (textX + (W - textX) / 3)
  const kept: string[] = []
  let used = 0
  for (const b of badges) {
    if (used + badgeWidth(b) > room0) break
    used += badgeWidth(b) + 4
    kept.push(b)
  }
  let bx = statsX - statsW - 10
  const pills: string[] = []
  for (const b of [...kept].reverse()) {
    bx -= badgeWidth(b)
    pills.push(badge(bx, y - BADGE_H / 2, b, BADGE_COLORS[b] ?? color))
    bx -= 4
  }
  const titleW = Math.max(0, bx - textX - 6)
  return { color, y, statsX, textX, stats, pills, titleW }
}
export const compactRowSvg = (W: number, a: AgentRun, at: number, badges: readonly string[] = [], titled = true): string => {
  const { color, y, statsX, textX, stats, pills, titleW } = compactLayout(W, a, at, badges)
  return svg(
    W,
    COMPACT_H,
    `${crab(3, 5, costumeOf(a), false, false, (COMPACT_CRAB - 6) / CRAB_BOX)}
${titled ? `<text class="t" ${startText(textX, y + 4.5)} font-family="${FONT}" font-size="13" font-weight="600">${xml(fitText(runTitle(a), 13, titleW))}</text>` : ''}
${pills.join('')}
${stats ? `<text class="s" ${endText(statsX, y + 4)} font-family="${FONT}" font-size="11" font-variant-numeric="tabular-nums">${xml(stats)}</text>` : ''}
${statusMark(W - 8, y, a.status, color)}
<line class="ln" x1="0" y1="${COMPACT_H - 0.5}" x2="${W}" y2="${COMPACT_H - 0.5}"/>`,
  )
}

// A finished run's details, as its hover line reads them: role, model, context, tokens, rate, steps or why it failed.
export const compactDetails = (a: AgentRun, at: number): string => {
  const s = tr()
  const parts = [roleLabel(a), runModel(a), `${s.ctx} ${ctxOf(a)}%`, fmtTokens(a.contextTokens), fmtRate(rateOf(a, at))]
  if (a.stepTotal) parts.push(`${a.stepDone ?? 0}/${a.stepTotal}${a.stepNote ? ' ' + a.stepNote : ''}`)
  if (a.status === 'failed' && a.failReason) parts.push(a.failReason)
  return parts.join(' · ')
}

// A section's heading and its rule as one line: "RUNNING · 3", a dot per agent in its role's colour, then the rule.
export const SECTION_H = 24
export const sectionSvg = (W: number, label: string, colors: readonly string[] = []): string => {
  const y = 15
  // Drawn in capitals, bold and letter-spaced, so measured as drawn.
  const heading = label.toUpperCase()
  const lw = textWidth(heading, 10) * 1.12 + 0.8 * [...heading].length + 1
  const dots = colors.slice(0, Math.max(0, Math.floor((W - lw - 40) / 9)))
  const dotsSvg = dots.map((c, i) => `<circle cx="${(lw + 10 + i * 9).toFixed(1)}" cy="${y - 3.5}" r="3" fill="${c}"/>`).join('')
  const lineX = lw + 10 + dots.length * 9 + (dots.length ? 4 : 0)
  return svg(
    W,
    SECTION_H,
    `<text class="s" ${startText(0, y)} font-family="${FONT}" font-size="10" font-weight="600" letter-spacing=".8">${xml(heading)}</text>${dotsSvg}<line class="ln" x1="${lineX.toFixed(1)}" y1="${y - 3.5}" x2="${W}" y2="${y - 3.5}"/>`,
  )
}

// The short words a standout run's badges read, by its highlight's label.
export const badgeOf = (label: string): string => {
  const s = tr()
  return label === s.longestAgent ? s.badgeLongest : label === s.costliestAgent ? s.badgeCostliest : label === s.fullestAgent ? s.badgeFullest : label === s.latestFailure ? s.badgeFailure : label
}

// Each role's runs and cost, costliest first: the main session as root, a subagent by the word under its title,
// each in its role's colour.
export type CostGroup = { label: string; n: number; cost: number; color: string }
export const costByRole = (list: readonly AgentRun[]): CostGroup[] => {
  const by = new Map<string, CostGroup>()
  for (const a of list) {
    const label = roleLabel(a)
    const g = by.get(label) ?? { label, n: 0, cost: 0, color: colorOf(roleOf(a)) }
    g.n += runCount(a)
    g.cost += a.costUsd
    by.set(label, g)
  }
  return [...by.values()].sort((x, y) => y.cost - x.cost || x.label.localeCompare(y.label))
}

// A share of a whole, held to [0, 1]: a bar never draws, or repeats a glyph, a negative number of times.
const fraction = (x: number): number => (Number.isFinite(x) ? Math.min(1, Math.max(0, x)) : 0)
const shareOf = (cost: number, total: number): number => (total > 0 ? Math.round(fraction(cost / total) * 100) : 0)

// "implementer ×3  ≈$4.21  38%": one line of the breakdown, as its alt reads it.
export const costLine = (g: { label: string; n: number; cost: number }, total: number): string =>
  `${g.label} ×${g.n}  ≈${fmtCost(g.cost)}  ${shareOf(g.cost, total)}%`

// The terminal's breakdown: one line per role, its columns aligned, with a bar of its share of the cost.
//   implementer  ×3   ≈$4.21  ████░░░░░░  38%
export const costRows = (groups: readonly CostGroup[], total: number, barW = 10): string[] => {
  const labelW = Math.max(0, ...groups.map(g => g.label.length))
  const runsW = Math.max(0, ...groups.map(g => String(g.n).length)) + 1
  const costs = groups.map(g => `≈${fmtCost(g.cost)}`)
  const costW = Math.max(0, ...costs.map(c => c.length))
  return groups.map((g, i) => {
    const share = shareOf(g.cost, total)
    const filled = Math.round(barW * fraction(total > 0 ? g.cost / total : 0))
    const bar = '█'.repeat(filled) + '░'.repeat(barW - filled)
    return `${g.label.padEnd(labelW)}  ${`×${g.n}`.padEnd(runsW)}  ${costs[i]!.padStart(costW)}  ${bar}  ${String(share).padStart(3)}%`
  })
}

// The desktop's breakdown: a small table in a tile, one row per role. Each row has its role's colour as a swatch,
// its name, its runs, its share as a bar in the role's colour, its estimated cost and its share in per cent,
// the figures right-aligned in columns; a total row closes it.
export const COST_ROW_H = 22
export const costTableHeight = (groups: readonly CostGroup[]): number => (groups.length ? (groups.length + 2) * COST_ROW_H + 8 : 0)
export type TableOpts = { valueLabel?: string; fmt?: (v: number) => string }
export const costTableSvg = (W: number, groups: readonly CostGroup[], total: number, opts: TableOpts = {}): string => {
  const H = costTableHeight(groups)
  const pad = 10
  const size = 12
  const num = `font-size="${size}" font-variant-numeric="tabular-nums"`
  const head = `font-size="10"`
  const fmt = opts.fmt ?? ((v: number) => `≈${fmtCost(v)}`)
  const costs = groups.map(g => fmt(g.cost))
  const totalCost = fmt(total)
  const runs = groups.reduce((n, g) => n + g.n, 0)
  const s = tr()
  const valueLabel = opts.valueLabel ?? s.costAmount
  // Columns from the right: share (%), cost, runs; the bar takes what the name leaves between them.
  const pctW = textWidth('100%', size)
  const costW = Math.max(textWidth(valueLabel, 10), ...[...costs, totalCost].map(c => textWidth(c, size)))
  const runsW = Math.max(textWidth(s.costRuns, 10), ...groups.map(g => textWidth(`×${g.n}`, size)), textWidth(`×${runs}`, size))
  const nameX = pad + 16
  // On a narrow pane the share in per cent goes first, then the runs, so the name keeps at least 40 px.
  const hasPct = W - pad - pctW - 14 - costW - 14 - runsW - 14 >= nameX + 40
  const xPct = W - pad
  const xCost = Math.round(hasPct ? xPct - pctW - 14 : W - pad)
  const hasRuns = xCost - costW - 14 - runsW >= nameX + 40
  const xRuns = Math.round(xCost - costW - 14)
  const nameEnd = (hasRuns ? xRuns - runsW : xCost - costW) - 12
  const nameW = Math.round(Math.max(0, Math.min(Math.max(0, ...groups.map(g => textWidth(g.label, size))), Math.max(40, (W - 2 * pad) * 0.32), nameEnd - nameX)))
  const barX = nameX + nameW + 12
  const barW = Math.max(0, (hasRuns ? xRuns - runsW : xCost - costW) - 14 - barX)
  const rowY = (i: number) => 4 + (i + 1) * COST_ROW_H
  let body = `<rect class="tile" x="0" y="0" width="${W}" height="${H}" rx="4"/>`
  // The header row: the columns' names, dim.
  const hy = 4 + COST_ROW_H / 2 + 4
  body += `<text class="m" ${startText(nameX, hy)} ${head}>${xml(s.costRole)}</text>`
  if (barW >= 24) body += `<text class="m" ${startText(barX, hy)} ${head}>${xml(s.costShare)}</text>`
  if (hasRuns) body += `<text class="m" ${endText(xRuns, hy)} ${head}>${xml(s.costRuns)}</text>`
  body += `<text class="m" ${endText(xCost, hy)} ${head}>${xml(valueLabel)}</text>${hasPct ? `<text class="m" ${endText(xPct, hy)} ${head}>%</text>` : ''}`
  groups.forEach((g, i) => {
    const y = rowY(i)
    const ty = y + COST_ROW_H / 2 + 4
    const portion = fraction(total > 0 ? g.cost / total : 0)
    body += `<line class="ln" x1="${pad}" y1="${y}" x2="${W - pad}" y2="${y}"/>`
    body += `<rect x="${pad}" y="${y + COST_ROW_H / 2 - 5}" width="10" height="10" rx="2" fill="${g.color}"/>`
    body += `<text class="t" ${startText(nameX, ty)} font-size="${size}">${xml(fitText(g.label, size, nameW))}</text>`
    if (barW >= 24) {
      const by = y + COST_ROW_H / 2 - 3
      body += `<rect class="k" x="${barX.toFixed(1)}" y="${by}" width="${barW.toFixed(1)}" height="6" rx="3"/>`
      if (portion > 0) body += `<rect x="${barX.toFixed(1)}" y="${by}" width="${Math.max(3, barW * portion).toFixed(1)}" height="6" rx="3" fill="${g.color}"/>`
    }
    if (hasRuns) body += `<text class="s" ${endText(xRuns, ty)} ${num}>×${g.n}</text>`
    body += `<text class="t" ${endText(xCost, ty)} ${num}>${xml(costs[i]!)}</text>`
    if (hasPct) body += `<text class="s" ${endText(xPct, ty)} ${num}>${shareOf(g.cost, total)}%</text>`
  })
  // The total row, over a firmer rule.
  const y = rowY(groups.length)
  const ty = y + COST_ROW_H / 2 + 4
  body += `<line class="yl" x1="${pad}" y1="${y}" x2="${W - pad}" y2="${y}" opacity=".5"/>`
  body += `<text class="t" ${startText(nameX, ty)} font-size="${size}" font-weight="600">${xml(s.costTotal)}</text>`
  if (hasRuns) body += `<text class="s" ${endText(xRuns, ty)} ${num}>×${runs}</text>`
  body += `<text class="t" ${endText(xCost, ty)} ${num} font-weight="600">${xml(totalCost)}</text>`
  if (hasPct) body += `<text class="s" ${endText(xPct, ty)} ${num}>${total > 0 ? 100 : 0}%</text>`
  // The font is set once for the whole table: the pane's tree has a size bound, and a table row has six texts.
  return svg(W, H, `<g font-family="${FONT}">${body}</g>`)
}

// --- the finished subagents' overview: their counts, then the runs that stand out, each drawn as its own row.

// A run that stands out and what for ("Longest agent", "Most expensive agent"): one entry per run.
export type Highlight = { labels: string[]; a: AgentRun }

export type Overview = {
  highlights: Highlight[]
  // With fewer than two runs to compare, the runs themselves, drawn as rows with no label.
  rows: AgentRun[]
}

export const overviewOf = (list: readonly AgentRun[], at: number): Overview => {
  const s = tr()
  const timed = list.filter(a => !isFolded(a))
  const endOf = (a: AgentRun) => Math.max(a.startedAt, a.endedAt ?? at)
  const highlights: Highlight[] = []
  if (timed.length >= 2) {
    // The run scoring highest, if any scores above 0; a run that stands out twice is drawn once, under both labels.
    const top = (score: (a: AgentRun) => number): AgentRun | undefined =>
      timed.reduce<AgentRun | undefined>((best, a) => (score(a) > 0 && (!best || score(a) > score(best)) ? a : best), undefined)
    const add = (label: string, a: AgentRun | undefined) => {
      if (!a) return
      const h = highlights.find(x => x.a === a)
      if (h) h.labels.push(label)
      else highlights.push({ labels: [label], a })
    }
    add(s.longestAgent, top(a => elapsed(a, at)))
    add(s.costliestAgent, top(a => a.costUsd))
    add(s.fullestAgent, top(a => ctxOf(a)))
    add(s.latestFailure, top(a => (a.status === 'failed' ? endOf(a) : 0)))
  }
  return { highlights, rows: timed.length >= 2 ? [] : timed }
}

// One line per label a highlighted run earns, stacked over its row, so a run that stands out more than once
// does not run one long line past the pane's edge.
export const highlightLines = (h: Highlight): string[] => h.labels.map(label => `${label}: `)

export const ctxBar = (pct: number, width: number): string => {
  const filled = Math.round(Math.max(0, width) * fraction(pct / 100))
  return '█'.repeat(filled) + '░'.repeat(Math.max(0, Math.max(0, width) - filled))
}

export const STATUS_GLYPH = { running: '●', done: '✓', failed: '✗', planned: '◷', idle: '○' } as const satisfies Record<AgentStatus | 'planned', string>

// --- the main session's row: one AgentRun kept apart from the subagents.

// The desktop's drawings count the seconds themselves (see `clock`): there the clock only redraws them once a minute.
export const DESKTOP_MS = 60_000
