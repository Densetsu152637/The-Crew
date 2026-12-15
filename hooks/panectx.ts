import type { Elements } from 'claude-code'

import type { AgentRun, Panel } from '../types'

import { agentCrabSvg, agentMarkSvg, agentSvg } from './draw.ts'
import { costumeOf, roleOf, tr } from './format.ts'
import { memo } from './memo.ts'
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
}
/** What both renderers draw from: the actions, the elements, the strings, the state read and the view derived. */
export type PaneCtx = { act: PaneActions; kit: Kit; s: Strings; st: PaneState; v: PaneView }

/**
 * The drawings a redraw builds, kept in the memo: a drawing is rebuilt only when what it shows changed, and a run
 * that ended no longer depends on the time. A run is serialized once per redraw for its keys, however many
 * drawings and budget checks ask for it.
 *
 * @param st - the state read for this redraw
 * @returns a row's text drawing (`agent`, at a width, titled or under a button), its crab and its status mark
 */
export function drawingsOf(st: PaneState) {
  const { at, clockAt, minute, isBusyNow, isDesktop } = st
  const isTicking = (a: AgentRun) => isDesktop && isBusyNow && a.endedAt === undefined
  const runJson = new Map<AgentRun, string>()
  const jsonOf = (a: AgentRun): string => {
    let j = runJson.get(a)
    if (j === undefined) runJson.set(a, (j = JSON.stringify(a)))
    return j
  }
  const rowKey = (W: number, a: AgentRun, titled: boolean) => `${W}|${titled}|${isTicking(a) ? `m${minute}` : a.endedAt === undefined ? at : 0}|${jsonOf(a)}`
  return {
    agent: (W: number, a: AgentRun, titled = true) => memo.get(`a${rowKey(W, a, titled)}`, () => agentSvg(W, a, isTicking(a) ? clockAt : at, titled, isTicking(a))),
    crab: (a: AgentRun) => memo.get(`c${JSON.stringify([costumeOf(a), a.status])}`, () => agentCrabSvg(a)),
    mark: (a: AgentRun) => memo.get(`k${JSON.stringify([roleOf(a), a.status])}`, () => agentMarkSvg(a)),
  }
}
/** The drawings of one redraw (see `drawingsOf`). */
export type Drawings = ReturnType<typeof drawingsOf>
