// The strip of crabs: one per run, each costume drawn once and placed for every run that wears it.
// Pure: imports nothing that runs the engine, so tools/ can import it under Node's type stripping.

import type { AgentRun } from '../types'
import { colorOf } from './crabs.ts'
import { clip, costumeOf, fmtTokens, FONT, isFolded, roleOf, statusWord, xml } from './format.ts'
import { GRID_TILE, endText, rowCrab, startText, svg } from './draw.ts'

// A strip of crabs, one per run, in rows that wrap at the pane's width: collapsed, every agent; under the
// finished section, the finished runs not drawn as rows. Each costume is drawn once and placed again for
// every run that wears it, so a long session's strip stays small. A running crab has a pulsing mark, a failed
// one a red one; a folded row carries how many it stands for. Past `room` (characters of the tree) or the
// tallest drawing the engine takes, the rest are counted at the end.
// `title` is what a pointer over the crab shows: the run's name and state.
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

export const stripSvg = (W: number, icons: StripIcon[], room: number): { source: string; height: number; shown: number } => {
  const perRow = Math.max(1, Math.floor((W + STRIP_CELL - 33) / STRIP_CELL))
  // Every costume the strip could need is costed up front, then crabs are placed while the rest of the room lasts,
  // one cell kept for the "+N" and the drawing no taller than the engine takes.
  const kindOf = (ic: StripIcon) => `${ic.k}${ic.dim ? '-d' : ''}`
  const def = (id: string) => `<g id="k-${id}">${rowCrab(0, 0, id.replace(/-d$/, ''), id.endsWith('-d'))}</g>`
  let left = room - [...new Set(icons.map(kindOf))].reduce((n, id) => n + def(id).length, 0) - 400
  const cellsMax = Math.floor(GRID_TILE / STRIP_ROW) * perRow
  let fit = 0
  while (fit < icons.length && fit < cellsMax - 1 && left - iconChars(icons[fit]!) >= 0) left -= iconChars(icons[fit++]!)
  // The cell kept for "+N" takes the last crab when it is the only one left and fits.
  if (fit === icons.length - 1 && fit < cellsMax && left - iconChars(icons[fit]!) >= 0) fit = icons.length
  const shown = icons.slice(0, Math.max(1, fit))
  const more = icons.length - shown.length
  const cells = shown.length + (more ? 1 : 0)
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
  const [mx, my] = at(shown.length)
  const tail = more ? `<text class="s" ${startText(mx + 2, my + 21)} font-family="${FONT}" font-size="12">+${more}</text>` : ''
  return { source: svg(W, height, `<defs>${defs}</defs>${body}${tail}`), height, shown: shown.length }
}

// The runs a strip shows, in words: "Build it: finished; Check docs: failed".
export const stripAlt = (runs: readonly AgentRun[]): string => clip(runs.map(a => `${a.description || a.type}: ${statusWord(a.status)}`).join('; '), 4000)
