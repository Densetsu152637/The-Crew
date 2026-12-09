// The strip of crabs: one per run, each costume drawn once and placed for every run that wears it.
// Pure: imports nothing that runs the engine, so tools/ can import it under Node's type stripping.

import type { AgentRun } from '../types'
import { colorOf } from './crabs.ts'
import { clip, costumeOf, fmtTokens, FONT, isFolded, roleOf, statusWord, xml } from './format.ts'
import { GRID_TILE, endText, rowCrab, svg } from './draw.ts'

// A strip of crabs, one per run, in rows that wrap at the pane's width: collapsed, every agent; under the
// finished section, the finished runs not drawn as rows. Each costume is drawn once and placed again for
// every run that wears it, so a long session's strip stays small. A running crab has a pulsing mark, a failed
// one a red one; a folded row carries how many it stands for. A strip holds as many crabs as `room` (characters
// of the tree) and the tallest drawing the engine takes allow; the rest go on further pages (`stripPages`).
export type StripIcon = { k: string; c: string; status: string; count?: number; dim?: boolean; title?: string }
export const STRIP_CELL = 36
export const STRIP_ROW = 32
// What one crab adds to the tree, serialized: its placement, then a mark or a count when it has one.
export const iconChars = (ic: StripIcon): number =>
  70 + (ic.status === 'running' || ic.status === 'failed' ? 80 : 0) + (ic.count ? 200 : 0) + (ic.title ? xml(ic.title).length + 30 : 0)

export const stripIcon = (a: AgentRun): StripIcon => ({
  k: costumeOf(a),
  c: colorOf(roleOf(a)),
  status: a.status,
  title: `${a.description || a.type}: ${statusWord(a.status)}`,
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

// How many of `icons`, from the first, one strip holds: crabs are placed while the room lasts, each costume's
// drawing costed with the first crab that wears it, and the drawing no taller than the engine takes. At least one.
export const stripFit = (W: number, icons: readonly StripIcon[], room: number): number => {
  let left = room - 400
  const cellsMax = Math.floor(GRID_TILE / STRIP_ROW) * perRowOf(W)
  const kinds = new Set<string>()
  let fit = 0
  while (fit < icons.length && fit < cellsMax) {
    const ic = icons[fit]!
    const cost = iconChars(ic) + (kinds.has(kindOf(ic)) ? 0 : def(kindOf(ic)).length)
    if (left - cost < 0) break
    left -= cost
    kinds.add(kindOf(ic))
    fit++
  }
  return Math.min(icons.length, Math.max(1, fit))
}

// Where each page of a strip starts: every page holds what `stripFit` lets it, so every crab is on one page.
export const stripPages = (W: number, icons: readonly StripIcon[], room: number): number[] => {
  const starts: number[] = []
  for (let at = 0; at < icons.length; at += stripFit(W, icons.slice(at), room)) starts.push(at)
  return starts.length ? starts : [0]
}

// The strip of `icons` from the first: as many as `stripFit` holds; `shown` says how many.
export const stripSvg = (W: number, icons: readonly StripIcon[], room: number): { source: string; height: number; shown: number } => {
  const perRow = perRowOf(W)
  const shown = icons.slice(0, stripFit(W, icons, room))
  const cells = shown.length
  const height = Math.max(1, Math.ceil(cells / perRow)) * STRIP_ROW
  const defs = [...new Set(shown.map(kindOf))].map(def).join('')
  const at = (i: number) => [(i % perRow) * STRIP_CELL, Math.floor(i / perRow) * STRIP_ROW] as const
  const body = shown
    .map((ic, i) => {
      const [x, y] = at(i)
      const mark =
        ic.status === 'running'
          ? `<circle class="live" cx="${x + 32}" cy="${y + 4}" r="3" fill="${ic.c}"/>`
          : ic.status === 'failed'
            ? `<circle cx="${x + 32}" cy="${y + 4}" r="3" fill="#D0453F"/>`
            : ''
      const count = ic.count ? `<text class="s" ${endText(x + 34, y + 30)} font-family="${FONT}" font-size="9">${fmtTokens(ic.count)}</text>` : ''
      const use = `href="#k-${ic.k}${ic.dim ? '-d' : ''}" x="${x}" y="${y}"`
      return `${ic.title ? `<use ${use}><title>${xml(ic.title)}</title></use>` : `<use ${use}/>`}${mark}${count}`
    })
    .join('')
  return { source: svg(W, height, `<defs>${defs}</defs>${body}`), height, shown: shown.length }
}

// The runs a strip shows, in words: "Build it: finished; Check docs: failed".
export const stripAlt = (runs: readonly AgentRun[]): string => clip(runs.map(a => `${a.description || a.type}: ${statusWord(a.status)}`).join('; '), 4000)
