import type { Elements } from 'claude-code'

import type { AgentRun, Panel } from '../types'

import { agentCrabSvg, agentMarkSvg, agentSvg } from './draw.ts'
import { costumeOf, roleOf, tr } from './format.ts'
import { memo } from './memo.ts'
import type { PaneState, PaneView } from './pane.ts'

// --- the Pane: its state is read (readPane), what it shows is derived and weighed in pane.ts, and one
// renderer per surface draws from that.
export type Strings = ReturnType<typeof tr>
export type Kit = Pick<Elements['desktop'], 'Box' | 'Text' | 'Button'>
export type SvgTag = Elements['desktop']['Svg']
// What both renderers draw from.
// `act` is how the drawing changes the panel or opens a transcript: the engine's `$` is passed to a call, never kept.
export type PaneActions = {
  patch: (change: (prev: Panel) => Panel) => unknown
  open: (agentId: string) => unknown
  chooseScope: (scope: 'session' | 'all') => unknown
}
export type PaneCtx = { act: PaneActions; kit: Kit; s: Strings; st: PaneState; v: PaneView }

// The drawings a redraw builds, kept in the memo: a drawing is rebuilt only when what it shows changed, and a
// run that ended no longer depends on the time. A run is serialized once per redraw for its keys, however many
// drawings and budget checks ask for it.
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
export type Drawings = ReturnType<typeof drawingsOf>
