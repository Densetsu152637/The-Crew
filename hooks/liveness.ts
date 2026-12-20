import { atom, read, update } from 'claude-code'
import type { AgentInfo, EngineInterface, Timer } from 'claude-code'

import type { AgentRun } from '../types'

import { DESKTOP_MS } from './draw.ts'
import { capLive, confirmRevived, isArchived, reviveArchived } from './fold.ts'
import { dropStep, setWaiting } from './quiet.ts'
import { HOST_GRACE_MS, HOST_MS, isHostWorking, newRun, settle, trusted } from './runs.ts'
import { dropMix } from './toolmix.ts'
import { isAborted, isHeldAt, noteFinished, noteRunning } from './track.ts'

const agents = atom({ plugin: 'the-crew', key: 'agents' } as const, [])
const now = atom({ plugin: 'the-crew', key: 'now' } as const, 0)
// The main session's own usage, drawn as the panel's pinned first row.
const root = atom({ plugin: 'the-crew', key: 'root' } as const, null)

// The clock ticks only while something runs, for the elapsed times. It is cancelled when nothing does
// and started again by the event that starts work. A subagent reused after it finished is noticed by
// the rows its conversation then stores (`session.append`) and by its turn, spawn and message events,
// not by polling.
const FAST_MS = 1000
let ticker: { ms: number; timer: Timer } | undefined
// The surfaces that drew the panel this session; any but the desktop writes its times as text.
const paneSurfaces = new Set<string>()

async function isBusy($: EngineInterface): Promise<boolean> {
  return (await read($, agents)).some(a => a.status === 'running') || (await read($, root))?.status === 'running'
}

// Reads the engine's list every HOST_MS while a subagent's row is running, and once a moment after a
// subagent's turn ends (`recheck`); never while nothing runs.
let hostTimer: Timer | undefined
let recheckTimer: Timer | undefined

/**
 * Notes a surface that drew the panel: the ticker's pace follows the surfaces seen.
 *
 * @returns true the first time this session the surface draws
 */
export const addSurface = (surface: string): boolean => {
  if (paneSurfaces.has(surface)) return false
  paneSurfaces.add(surface)
  return true
}

/**
 * What session.start clears: the ticker, the list's timers and the surfaces seen. The reconcile and sync passes
 * under way are left to finish.
 */
export const resetLiveness = (): void => {
  ticker?.timer.cancel()
  ticker = undefined
  hostTimer?.cancel()
  hostTimer = undefined
  recheckTimer?.cancel()
  recheckTimer = undefined
  paneSurfaces.clear()
}

let isSyncing = false
let isSyncDue = false
/**
 * Starts, retimes or stops the ticker and the list's timer to match what runs. One call decides at a time: a call
 * made meanwhile runs once more after it, reading the rows as they are then, so two never set a ticker the other
 * cancels.
 *
 * @param list - the rows as a caller just wrote them, which spares a read
 * @throws when the panel's state cannot be read or the clock refuses a timer
 */
export async function syncTicker($: EngineInterface, list?: readonly AgentRun[]): Promise<void> {
  if (isSyncing) {
    isSyncDue = true
    return
  }
  isSyncing = true
  try {
    let given = list
    do {
      isSyncDue = false
      await syncTickerNow($, given)
      given = undefined
    } while (isSyncDue)
  } finally {
    isSyncing = false
    isSyncDue = false
  }
}

async function syncTickerNow($: EngineInterface, list?: readonly AgentRun[]): Promise<void> {
  const isAgentBusy = (list ?? (await read($, agents))).some(a => a.status === 'running')
  if (isAgentBusy && !hostTimer) hostTimer = $.clock.every(HOST_MS, () => reconcileHost($))
  if (!isAgentBusy && hostTimer) {
    hostTimer.cancel()
    hostTimer = undefined
  }
  const isDesktop = paneSurfaces.size > 0 && [...paneSurfaces].every(s => s === 'desktop')
  const ms = isAgentBusy || (await read($, root))?.status === 'running' ? (isDesktop ? DESKTOP_MS : FAST_MS) : 0
  if (ticker?.ms === ms) return
  ticker?.timer.cancel()
  ticker = ms ? { ms, timer: $.clock.every(ms, () => tick($)) } : undefined
}

/** The engine's agent list, or undefined from a host without one; never throws. */
export async function hostAgents($: EngineInterface): Promise<AgentInfo[] | undefined> {
  try {
    const listed = await $.agent.list()
    return Array.isArray(listed) ? listed : undefined
  } catch {
    return undefined
  }
}

let isReconciling = false
let isReconcileDue = false
/**
 * Settles the rows against the engine's list (see `settle`), and adds a row for each agent the list has at work
 * that has none (a teammate never: its status may be stale). Nothing is written when nothing changed. A read
 * asked for while one is under way is not dropped: one more pass runs after it, with the list as it is then.
 *
 * @remarks Never throws: a refused read or write leaves the rows as they were. Side effects: the finished set,
 * the panel's time and the ticker follow the settled rows.
 */
export async function reconcileHost($: EngineInterface): Promise<void> {
  if (isReconciling) {
    isReconcileDue = true
    return
  }
  isReconciling = true
  try {
    do {
      isReconcileDue = false
      try {
        await reconcilePass($)
      } catch {
        // A refused read or write leaves the rows as they were; a pass asked for meanwhile still runs.
      }
    } while (isReconcileDue)
  } finally {
    isReconciling = false
    isReconcileDue = false
  }
}

async function reconcilePass($: EngineInterface): Promise<void> {
  const host = await hostAgents($)
  if (!host) return
  // Who the list holds as `waiting` is no quiet agent (see quiet.ts); read on every pass, changed or not.
  setWaiting(trusted(host).filter(h => h.status === 'waiting').map(h => h.id))
  const at = await $.clock.now()
  const isHeld = isHeldAt(at)
  const isWakeable = (agentId: string) => !isAborted(agentId)
  // An agent at work whose run was folded comes back as its row, which `settle` then wakes; never a second row.
  const revive = trusted(host).filter(h => isHostWorking(h.status) && isArchived(h.id)).map(h => h.id)
  const apply = (rows: AgentRun[]): AgentRun[] => {
    const list = revive.reduce((l, id) => reviveArchived(l, id), rows)
    const settled = settle(list, host, at, { isHeld, isWakeable })
    const rowed = new Set(list.map(a => a.agentId))
    const missing = trusted(host).filter(h => isHostWorking(h.status) && !rowed.has(h.id))
    return capLive(missing.length ? [...settled, ...missing.map(h => newRun(h.id, at, h))] : settled)
  }
  // `update` always writes (and redraws): only a pass that changes something calls it.
  const list = await read($, agents)
  if (apply(list) === list) return
  const next = await update($, agents, apply)
  for (const id of revive) confirmRevived(id, next)
  for (const a of next) {
    if (!a.agentId) continue
    if (a.status === 'running') noteRunning(a.agentId)
    else {
      noteFinished(a.agentId)
      dropStep(a.agentId)
      dropMix(a.agentId)
    }
  }
  await update($, now, () => at)
  await syncTicker($)
}

// How long after the list may lag an event it is read again, past the grace.
const RECHECK_SLACK_MS = 500
const RECHECK_MS = HOST_GRACE_MS + RECHECK_SLACK_MS
let recheckDue = 0
/**
 * A subagent's turn ended at `at` (ms): the list is read again a moment later, as it may not have caught up yet
 * (a loop the engine holds on its background work shows `waiting` only after the turn's end). A burst of ends
 * reads it once, after the last of them: one timer, put off while ends keep coming.
 *
 * @throws when the engine's clock refuses the timer
 */
export function recheck($: EngineInterface, at: number): void {
  recheckDue = at + RECHECK_MS
  if (recheckTimer) return
  const wait = (ms: number): void => {
    recheckTimer = $.clock.after(ms, async () => {
      let t: number
      try {
        t = await $.clock.now()
      } catch {
        // No clock now: the timer is let go, so the next end of a turn sets one again.
        recheckTimer = undefined
        return
      }
      if (t < recheckDue) return wait(recheckDue - t)
      recheckTimer = undefined
      await reconcileHost($)
    })
  }
  wait(RECHECK_MS)
}

/**
 * Writes the panel's time `at` (ms), only while no ticker writes it: each write redraws the pane, and a redraw
 * drops the buttons of the drawing before it, so a press landing just after one is lost.
 */
export async function touchNow($: EngineInterface, at: number): Promise<void> {
  if (!ticker) await update($, now, () => at)
}

// Ticks the running clocks (agents', and the main session's mid-turn).
async function tick($: EngineInterface): Promise<void> {
  try {
    const at = await $.clock.now()
    if (await isBusy($)) await update($, now, () => at)
    await syncTicker($)
  } catch {
    // A host with no clock, or a store that refuses: the next tick tries again.
  }
}
