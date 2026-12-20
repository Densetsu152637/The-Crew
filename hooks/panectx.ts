import type { Elements } from 'claude-code'

import type { AgentRun, Panel } from '../types'

import { agentCrabSvg, agentMarkSvg, agentSvg } from './draw.ts'
import { costumeOf, roleOf, tr } from './format.ts'
import { memo } from './memo.ts'
import { quietFor } from './quiet.ts'
import type { PaneState, PaneView } from './pane.ts'

// --- the Pane: its state is read (readPane), what it shows is derived and weighed in pane.ts, and one
// renderer per surface draws from that.
/** The strings table in the session's language. */
export type Strings = ReturnType<typeof tr>
/** The elements both surfaces draw with. */
export type Kit = Pick<Elements['desktop'], 'Box' | 'Text' | 'Button'>
/** The desktop's drawn-image element. */
export type SvgTag = Elements['desktop']['Svg']
/**
 * How the drawing changes the panel (`patch`), opens a transcript (`open`) or picks the usage chart's scope
 * (`chooseScope`, which also drops the other sessions read for it). The engine's `$` is closed over by the
 * actions, never kept in the drawing.
 */
export type PaneActions = {
  patch: (change: (prev: Panel) => Panel) => unknown
  open: (agentId: string) => unknown
  chooseScope: (scope: 'session' | 'all') => unknown
  /** Sends a quiet agent the nudge message (see nudge.tsx); only a press of its Send calls it. */
  nudge: (agentId: string) => unknown
}
/** What both renderers draw from: the actions, the elements, the strings, the state read and the view derived. */
export type PaneCtx = { act: PaneActions; kit: Kit; s: Strings; st: PaneState; v: PaneView }

/** Whether a row's drawing carries its title (`isTitled`), or leaves it to a button laid over it. */
export type TitleShape = { isTitled: boolean }

/**
 * The drawings a redraw builds, kept in the memo: a drawing is rebuilt only when what it shows changed, and a run
 * that ended no longer depends on the time. A run is serialized once per redraw for its keys, however many
 * drawings and budget checks ask for it.
 *
 * @param st - the state read for this redraw
 * @returns a row's text drawing (`agent`, at a width, see TitleShape), its crab and its status mark
 */
export function drawingsOf(st: PaneState) {
  const { at, clockAt, minute, isBusyNow, isDesktop } = st
  const isTicking = (a: AgentRun) => isDesktop && isBusyNow && a.endedAt === undefined
  const runJson = new Map<AgentRun, string>()
  const jsonOf = (a: AgentRun): string => {
    const kept = runJson.get(a)
    if (kept !== undefined) return kept
    const json = JSON.stringify(a)
    runJson.set(a, json)
    return json
  }
  // How long a running agent has been quiet, in whole minutes as drawn (see quiet.ts); read once per row per redraw.
  const quietMs = (a: AgentRun): number => Math.floor(quietFor(a, clockAt) / 60_000) * 60_000
  const rowKey = (W: number, a: AgentRun, isTitled: boolean, quiet: number) => `${W}|${isTitled}|${isTicking(a) ? `m${minute}` : a.endedAt === undefined ? at : 0}|q${quiet}|${jsonOf(a)}`
  return {
    agent: (W: number, a: AgentRun, { isTitled }: TitleShape) => {
      const quiet = quietMs(a)
      return memo.get(`a${rowKey(W, a, isTitled, quiet)}`, () => agentSvg(W, a, isTicking(a) ? clockAt : at, isTitled, isTicking(a), { quietMs: quiet }))
    },
    quietMs,
    crab: (a: AgentRun) => memo.get(`c${JSON.stringify([costumeOf(a), a.status])}`, () => agentCrabSvg(a)),
    mark: (a: AgentRun) => memo.get(`k${JSON.stringify([roleOf(a), a.status])}`, () => agentMarkSvg(a)),
  }
}
/** The drawings of one redraw (see `drawingsOf`). */
export type Drawings = ReturnType<typeof drawingsOf>
