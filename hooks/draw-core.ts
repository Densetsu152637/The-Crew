// The panel's drawing basics: the shared styling and animation rules, the SVG wrapper that carries them, text
// placement, a run's status mark and a panel crab. Pure: imports nothing that runs the engine, so tools/ can import
// it under Node's type stripping.

import type { AgentStatus } from '../types'
import { CRAB_BOX, CRAB_SCALE, crab, crabCss } from './crabs.ts'
import { FONT } from './format.ts'

/**
 * Room kept free at the pane's right edge: the desktop's scroll bar is drawn over the body when the content is
 * taller than the pane, and the 8 px a column is reckoned at can run a little wide, so drawings stop short of it.
 */
export const PANE_GUTTER = 20

/** A Text or Button row on the desktop is about 20px; the estimate errs taller. */
export const LINE_H = 24
/** The engine refuses an Svg taller than 4096px; a drawing that could grow past it (the strip) stops there. */
export const GRID_TILE = 4096

/**
 * Per class: the property it sets, its light colour and its dark one. A drawing carries the rules of the
 * classes it uses, as every character of the pane counts against its tree's bound (TREE_CHARS).
 */
export const PANE_CLASSES: [cls: string, prop: string, light: string, dark: string][] = [
  ['t', 'fill', '#1f1f1f', '#ececec'],
  ['s', 'fill', '#6b6b68', '#a8a8a4'],
  ['m', 'fill', '#9a9a96', '#7d7d79'],
  ['k', 'fill', '#ecebe8', '#2c2c2b'],
  ['ln', 'stroke', '#e4e4e1', '#333331'],
  ['yl', 'stroke', '#8a8a86', '#8f8f8b'],
  ['tile', 'fill', '#f4f3f0', '#262625'],
]
/**
 * The rules of the classes a drawing uses, as a style element, for light and dark; nothing when it uses none.
 * @param body The drawing's markup.
 */
export const paneCss = (body: string): string => {
  const used = PANE_CLASSES.filter(([cls]) => body.includes(`class="${cls}"`) || body.includes(`class="${cls} `))
  if (!used.length) return ''
  const rules = (dark: boolean) => used.map(([cls, prop, light, night]) => `.${cls}{${prop}:${dark ? night : light}}`).join('')
  return `<style>${rules(false)}@media (prefers-color-scheme: dark){${rules(true)}}</style>`
}

/** Only a drawing with a running mark carries this; finished and idle drawings hold no animation. */
export const LIVE_CSS = `<style>.live{animation:p 1.6s ease-in-out infinite}@keyframes p{50%{opacity:.3}}
@media (prefers-reduced-motion: reduce){.live{animation:none}}</style>`

/** A run's status as its row marks it, or `planned` for a task not started. */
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

/** Text that starts at x, and text that ends at x (right-aligned). */
export const startText = (x: number, y: number): string => `x="${x}" y="${y}"`
/** The x, y and anchor attributes of text that ends at x (right-aligned). */
export const endText = (x: number, y: number): string => `x="${x}" y="${y}" text-anchor="end"`

/** A time or a width is never below 0, nor not a number: a run's elapsed time can come out negative, a narrow pane's room too. */
export const sinceZero = (n: number): number => (Number.isFinite(n) ? Math.max(0, n) : 0)

/** The width a crab takes at `scale`, in pixels. */
export const crabWidth = (scale: number): number => Math.round(CRAB_BOX * scale * 100) / 100

/** A panel crab at x. */
export const rowCrab = (x: number, y: number, costume: string, dim = false, isWalking = false): string =>
  crab(x, y, costume, dim, isWalking, CRAB_SCALE)

// Each row is its own SVG, so each carries the motion CSS only when its body uses it:
// a pulsing mark (`live`) or a walking crab (`run`).
// The font is named once per drawing, in its style, not on each of its texts: a running row's text and clock
// named it a dozen times, some 80 characters each, against the pane's size bound.
const FONT_ATTR = ` font-family="${FONT}"`
/**
 * A drawing wrapped as an SVG element: the font named once in a style, and the class rules and motion CSS the body uses.
 * @param W The width.
 * @param H The height.
 * @param body The drawing's markup.
 */
export const svg = (W: number, H: number, body: string): string => {
  const lean = body.replaceAll(FONT_ATTR, '')
  const font = lean.length < body.length ? `<style>text{font-family:${FONT}}</style>` : ''
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">${font}${paneCss(lean)}${lean.includes('class="live"') ? LIVE_CSS : ''}${runningCrabCss(lean)}${lean}</svg>`
}

/** The crab motion a drawing's walking crabs use, their own props' rules only. */
export const runningCrabCss = (body: string): string => {
  const walking = [...body.matchAll(/class="c-([a-z-]+) run"/g)].map(m => m[1] ?? '')
  return walking.length ? crabCss(walking) : ''
}

/** A share of a whole, held to [0, 1]: a bar never draws, or repeats a glyph, a negative number of times. */
export const fraction = (x: number): number => (Number.isFinite(x) ? Math.min(1, Math.max(0, x)) : 0)

/**
 * The engine refuses a pane whose tree passes 100,000 characters serialized (or 20,000 nodes), and the
 * desktop then shows the pane empty. A long session's rows passed it, so every drawing the pane returns
 * is spent from this budget, with room left for the elements around them.
 */
export const TREE_CHARS = 90_000
/** What an agent's one-line row (past the budget for drawn rows) adds to the tree, at most. */
export const LITE_COST = 500
/** How many one-line rows the drawn rows leave room for. */
export const LITE_KEPT = 40
