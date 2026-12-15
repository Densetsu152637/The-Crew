// The strip of crabs: one per run, each costume drawn once and placed for every run that wears it.
// Pure: imports nothing that runs the engine, so tools/ can import it under Node's type stripping.

import type { AgentRun } from '../types'
import { colorOf } from './crabs.ts'
import { clip, costumeOf, fmtTokens, FONT, isFolded, jsonChars, roleOf, runTitle, statusWord, xml } from './format.ts'
import { GRID_TILE, endText, rowCrab, svg } from './draw.ts'

/**
 * A strip of crabs, one per run, in rows that wrap at the pane's width: collapsed, every agent; under the
 * finished section, the finished runs not drawn as rows. Each costume is drawn once and placed again for
 * every run that wears it, so a long session's strip stays small. A running crab has a pulsing mark, a failed
 * one a red one; a folded row carries how many it stands for. A strip holds as many crabs as `room` (characters
 * of the tree) and the tallest drawing the engine takes allow; the rest go on further pages (`stripPages`).
 */
export type StripIcon = { k: string; c: string; status: string; count?: number; dim?: boolean; title?: string }
/** The width of one crab's cell in a strip. */
export const STRIP_CELL = 36
/** The height of one row of a strip. */
export const STRIP_ROW = 32
/** The strip's icon for a run: its costume and colour, its status and its title, with the count a folded row stands for. */
export const stripIcon = (a: AgentRun): StripIcon => ({
  k: costumeOf(a),
  c: colorOf(roleOf(a)),
  status: a.status,
  title: `${runTitle(a)}: ${statusWord(a.status)}`,
  ...(isFolded(a) ? { count: a.folded } : {}),
})

const perRowOf = (W: number): number => Math.max(1, Math.floor((W + STRIP_CELL - 33) / STRIP_CELL))
const kindOf = (ic: StripIcon): string => `${ic.k}${ic.dim ? '-d' : ''}`
const defs = new Map<string, string>()
const def = (id: string): string => {
  let d = defs.get(id)
  if (d === undefined) defs.set(id, (d = `<g id="k-${id}">${rowCrab(0, 0, id.replace(/-d$/, ''), id.endsWith('-d'))}</g>`))
  return d
}

// One crab of a strip, the `i`th: its costume placed in its cell with its title, then a mark or a count when it has one.
const placed = (ic: StripIcon, i: number, perRow: number): string => {
  const x = (i % perRow) * STRIP_CELL
  const y = Math.floor(i / perRow) * STRIP_ROW
  const mark =
    ic.status === 'running'
      ? `<circle class="live" cx="${x + 32}" cy="${y + 4}" r="3" fill="${ic.c}"/>`
      : ic.status === 'failed'
        ? `<circle cx="${x + 32}" cy="${y + 4}" r="3" fill="#D0453F"/>`
        : ''
  const count = ic.count ? `<text class="s" ${endText(x + 34, y + 30)} font-family="${FONT}" font-size="9">${fmtTokens(ic.count)}</text>` : ''
  const use = `href="#k-${kindOf(ic)}" x="${x}" y="${y}"`
  return `${ic.title ? `<use ${use}><title>${xml(ic.title)}</title></use>` : `<use ${use}/>`}${mark}${count}`
}

// The alt (`stripAlt`) names every titled crab, "Build it: finished; ", up to ALT_CLIP characters.
const ALT_CLIP = 4000
/** What a strip's own markup takes from its room before any crab, in tree characters. */
const STRIP_OVERHEAD = 400
/** How much more room `stripRoom` tries at each step. */
const STRIP_ROOM_STEP = 250

/**
 * How many of `icons`, from the first, one strip holds: crabs are placed while the room lasts, each costed as
 * drawn and escaped in the tree, with its name in the alt and its costume's drawing with the first crab that
 * wears it; the drawing no taller than the engine takes. At least one.
 */
export const stripFit = (W: number, icons: readonly StripIcon[], room: number): number => {
  let left = room - STRIP_OVERHEAD
  const perRow = perRowOf(W)
  const cellsMax = Math.floor(GRID_TILE / STRIP_ROW) * perRow
  const kinds = new Set<string>()
  // The alt so far, raw and escaped; past the clip it is at most ALT_CLIP characters and their escaping.
  let altRaw = 0
  let altEsc = 0
  const altCost = () => Math.min(altEsc, ALT_CLIP + altEsc - altRaw)
  let fit = 0
  while (fit < icons.length && fit < cellsMax) {
    const ic = icons[fit]!
    const before = altCost()
    if (ic.title) {
      altRaw += ic.title.length + 2
      altEsc += jsonChars(ic.title) + 2
    }
    const cost = jsonChars(placed(ic, fit, perRow)) + altCost() - before + (kinds.has(kindOf(ic)) ? 0 : jsonChars(def(kindOf(ic))))
    if (left - cost < 0) break
    left -= cost
    kinds.add(kindOf(ic))
    fit++
  }
  return Math.min(icons.length, Math.max(1, fit))
}

/** The room a strip of all of `icons` takes, at most the engine's tallest drawing: what `stripFit` charges for them. */
export const stripRoom = (W: number, icons: readonly StripIcon[]): number => {
  let room = STRIP_OVERHEAD
  const all = Math.min(icons.length, Math.floor(GRID_TILE / STRIP_ROW) * perRowOf(W))
  while (stripFit(W, icons, room) < all) room += STRIP_ROOM_STEP
  return room
}

/** Where each page of a strip starts: every page holds what `stripFit` lets it, so every crab is on one page. */
export const stripPages = (W: number, icons: readonly StripIcon[], room: number): number[] => {
  const starts: number[] = []
  for (let at = 0; at < icons.length; at += stripFit(W, icons.slice(at), room)) starts.push(at)
  return starts.length ? starts : [0]
}

/** The strip of `icons` from the first: as many as `stripFit` holds; `shown` says how many. */
export const stripSvg = (W: number, icons: readonly StripIcon[], room: number): { source: string; height: number; shown: number } => {
  const perRow = perRowOf(W)
  const shown = icons.slice(0, stripFit(W, icons, room))
  const cells = shown.length
  const height = Math.max(1, Math.ceil(cells / perRow)) * STRIP_ROW
  const defs = [...new Set(shown.map(kindOf))].map(def).join('')
  const body = shown.map((ic, i) => placed(ic, i, perRow)).join('')
  return { source: svg(W, height, `<defs>${defs}</defs>${body}`), height, shown: shown.length }
}

/** The runs a strip shows, in words: "Build it: finished; Check docs: failed". */
export const stripAlt = (runs: readonly AgentRun[]): string => clip(runs.map(a => `${runTitle(a)}: ${statusWord(a.status)}`).join('; '), ALT_CLIP)
