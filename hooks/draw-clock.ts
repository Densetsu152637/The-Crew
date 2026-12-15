// The panel's clock: a running time drawn as strips of glyphs that a stepped CSS animation moves, so it counts by
// itself without redrawing. Pure: imports nothing that runs the engine, so tools/ can import it under Node's type
// stripping.

import { fmtTime } from './format.ts'
import { sinceZero } from './draw-core.ts'

/**
 * A running time that counts by itself. The desktop loads a drawing anew whenever its markup changes, and
 * a time written as text changed it every second: a new image a second per running row, which the app
 * kept. Each place of the time is instead a strip of glyphs moved by a stepped CSS animation whose delay is
 * set from the elapsed time at drawing, so the markup holds while the run goes on and is redrawn once a
 * minute (DESKTOP_MS) to correct a strip that was loaded again. Per strip: its glyphs, and the seconds
 * each shows for.
 */
export type Strip = { glyphs: string[]; unit: number }
/** The digits a strip of the clock shows. */
export const DIGITS = [...'0123456789']
/** The minutes' tens with the hours before them, over ten hours: nothing under ten minutes, then 1–5, then 1:0 on. */
export const HEAD = Array.from({ length: 60 }, (_, i) => {
  const h = Math.floor(i / 6)
  const t = i % 6
  return h ? `${h}:${t}` : t ? String(t) : ''
})
/** The head strip turns over at ten hours; a longer run is written as text. */
export const CLOCK_MAX = 10 * 3600_000 - 120_000
/** The seconds' units: a digit a second. */
export const SECONDS: Strip = { glyphs: DIGITS, unit: 1 }
/** The seconds' tens: 0 to 5, a step every ten seconds. */
export const TENS: Strip = { glyphs: DIGITS.slice(0, 6), unit: 10 }
/** The minutes' units: a digit a minute. */
export const MINUTES: Strip = { glyphs: DIGITS, unit: 60 }
/** The minutes' tens with the hours before them: a step every ten minutes. */
export const HEADS: Strip = { glyphs: HEAD, unit: 600 }

/** The width of one digit of the clock at font `size`, in pixels. */
export const digitW = (size: number): number => size * 0.6
/** The width of the clock's colon at font `size`, in pixels. */
export const colonW = (size: number): number => size * 0.32


/** The time's width as it will be by the next redraw, so it does not grow into the text before it. */
export const clockWidth = (ms: number, size: number): number => {
  const s = Math.floor((sinceZero(ms) + 2 * DESKTOP_MS) / 1000)
  const dw = digitW(size)
  return 3 * dw + colonW(size) + (s >= 3600 ? 2 * dw + colonW(size) : s >= 600 ? dw : 0)
}

// The time `ms` ending at x, on the baseline y; `attrs` styles its glyphs as the text around it.
// A coordinate to two places: sums of widths otherwise print as 372.79999999999995.
const r2 = (n: number): number => Math.round(n * 100) / 100
/**
 * A running time that counts by itself, ending at `x` on the baseline `y`.
 * @param x The right edge of the time.
 * @param y The baseline.
 * @param size The font size.
 * @param time The time to show, in ms; below 0 or not a number reads as 0.
 * @param attrs SVG attributes (class, font) written once on the group that holds the strips, as the text around the time is styled.
 * @returns The clock as SVG, its animation delays set from `time`.
 */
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


/** The desktop's drawings count the seconds themselves (see `clock`): there the clock only redraws them once a minute. */
export const DESKTOP_MS = 60_000
