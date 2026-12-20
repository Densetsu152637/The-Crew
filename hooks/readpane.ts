import { atom, read } from 'claude-code'
import type { EngineInterface, PluginOptions } from 'claude-code'

import type { Panel } from '../types'

import { PANEL_INITIAL } from './atoms.ts'
import { DESKTOP_MS } from './draw.ts'
import { openChildRuns } from './children.ts'
import { archivedRuns } from './fold.ts'
import { addSurface, syncTicker } from './liveness.ts'
import { NO_OTHERS, readOthers } from './others.ts'
import type { PaneState } from './pane.ts'
import { rootRow } from './runs.ts'

const MINUTE_MS = 60_000

const flow = atom({ plugin: 'the-crew', key: 'flow' } as const, null)
const agents = atom({ plugin: 'the-crew', key: 'agents' } as const, [])
const panel = atom({ plugin: 'the-crew', key: 'panel' } as const, PANEL_INITIAL)
const now = atom({ plugin: 'the-crew', key: 'now' } as const, 0)
// The main session's own usage, drawn as the panel's pinned first row.
const root = atom({ plugin: 'the-crew', key: 'root' } as const, null)
// The sessions this one started (see children.ts).
const children = atom({ plugin: 'the-crew', key: 'children' } as const, [])

/**
 * Reads what a redraw shows: the panel's atoms, the clocks and the other sessions the chart's scope asks for.
 *
 * @param $ - the engine
 * @param options - the plugin's options (`showChart`)
 * @param target - the surface drawing, and whether it draws the desktop's images
 * @returns the pane's state for this redraw
 * @remarks Side effect: the first draw on a surface notes it and retimes the ticker, before the panel's time is
 * read, as the desktop ticks once a minute.
 */
export async function readPane($: EngineInterface, options: PluginOptions, target: { surface: string; isDesktop: boolean }): Promise<PaneState> {
  const { isDesktop } = target
  const list = await read($, agents)
  const f = await read($, flow)
  const p: Panel = await read($, panel)
  // The main session's row, pinned first; absent only before the session started.
  const main = rootRow(await read($, root))
  if (addSurface(target.surface)) await syncTicker($)
  const at = list.reduce((m, a) => Math.max(m, a.startedAt), Math.max(await read($, now), main?.startedAt ?? 0, 0))
  // While anything runs, the desktop draws each running time from the clock now, to count on by itself;
  // such a drawing is kept for the minute, as the panel's `now` moves only once a minute there.
  const isBusyNow = list.some(a => a.status === 'running') || main?.status === 'running'
  const clockAt = isDesktop && isBusyNow ? Math.max(at, await $.clock.now()) : at
  const hasFinished = list.some(a => a.status !== 'running')
  // First in the finished section: subagent usage over the chosen window, running ones included.
  // The chart ends at the time it is drawn, not at the panel's last tick: idle, that tick may be hours old.
  // Up to the next whole minute, so the drawing is reused within a minute and a run started now stays in it.
  const usageAt = hasFinished ? Math.ceil(Math.max(at, await $.clock.now()) / MINUTE_MS) * MINUTE_MS : at
  const isAllSessions = options.showChart !== 'off' && hasFinished && p.usageScope === 'all'
  // The sessions this one started, and the runs of those whose lines are open.
  const kids = await read($, children)
  return { list, f, p, main, isDesktop, at, clockAt, minute: Math.floor(clockAt / DESKTOP_MS), isBusyNow, usageAt, isAllSessions, others: isAllSessions ? await readOthers($) : NO_OTHERS, archived: archivedRuns(), children: kids, kidRuns: !p.isKidsClosed && p.openKids?.length ? await openChildRuns($, kids, p.openKids) : {} }
}
