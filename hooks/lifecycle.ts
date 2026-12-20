import { atom, read, update } from 'claude-code'
import type { EngineInterface, HookOf, MatchedHook, PluginOptions, SessionUsage } from 'claude-code'

import { resetAlerts } from './alerts.ts'
import { COMMAND, PANE, PANEL_INITIAL } from './atoms.ts'
import { resetBand } from './band.tsx'
import { resetChildScan, startChildScan } from './children.ts'
import { resetArchive } from './fold.ts'
import { withFill } from './ctxfill.ts'
import { tr } from './format.ts'
import { safely } from './guard.ts'
import { projectKey } from './keep.ts'
import { reconcileHost, resetLiveness, syncTicker } from './liveness.ts'
import { memo } from './memo.ts'
import { dropOthers } from './others.ts'
import { autoOpen, togglePane } from './panectl.ts'
import { crewCommand, progressTool, stepTool } from './report-tools.ts'
import { newRoot, withContext } from './runs.ts'
import { SAVED_KEYS, cancelSave, forgetLastSaved, loadSnapshot, saveSnapshot, scheduleSave } from './save.ts'
import { currentSessionId, setSessionId, setStartFolder } from './session.ts'
import { resetQuiet } from './quiet.ts'
import { resetRunway } from './runway.ts'
import { promoteSession, startArchiveScan, sweepStore } from './store.ts'
import { resetMix } from './toolmix.ts'
import { resetTracking, setFinished } from './track.ts'

const agents = atom({ plugin: 'the-crew', key: 'agents' } as const, [])
const panel = atom({ plugin: 'the-crew', key: 'panel' } as const, PANEL_INITIAL)
const now = atom({ plugin: 'the-crew', key: 'now' } as const, 0)
// The main session's own usage, drawn as the panel's pinned first row.
const root = atom({ plugin: 'the-crew', key: 'root' } as const, null)
const children = atom({ plugin: 'the-crew', key: 'children' } as const, [])

type SessionEndHook = HookOf<'session.end'>

/**
 * `session.end` (an exit, a `/clear`, a resume of another): the session's copy is written now, under its own id.
 *
 * @param $ - the engine
 * @param e - the event
 * @param next - the rest of the chain
 * @returns the rest of the chain's result
 */
export async function onSessionEnd($: EngineInterface, e: Parameters<SessionEndHook>[1], next: Parameters<SessionEndHook>[2]): Promise<Awaited<ReturnType<SessionEndHook>>> {
  cancelSave()
  if (currentSessionId() && e.sessionId === currentSessionId()) await saveSnapshot($)
  return next(e)
}

// The session's usage as the status line has it, or undefined from a host with no figures: the row then counts
// from now, its window filled in by the first measure or step.
async function sessionUsage($: EngineInterface): Promise<SessionUsage | undefined> {
  try {
    return await $.session.usage()
  } catch {
    return undefined
  }
}

type StartArgs = Parameters<HookOf<'session.start'>>

/**
 * `session.start`: everything kept for the previous session is let go, the session's id and folder are read, the
 * stored copy is loaded into an empty panel, the store is swept, the tools and `/crew` are registered, the main
 * row is dated, and the engine's list and the ticker are read. Each step is guarded alone, so one that fails does
 * not leave the ticker, the tools or the command unset.
 *
 * @param $ - the engine
 * @param e - the event
 * @param next - the rest of the chain
 * @param options - the plugin's options (`startCollapsed`, `openAtStart`)
 * @returns the session start's own result
 */
export async function onSessionStart($: EngineInterface, e: StartArgs[1], next: StartArgs[2], options: PluginOptions): Promise<Awaited<ReturnType<HookOf<'session.start'>>>> {
  const started = await next(e)
  // Scroll samples a development build kept; nothing reads them.
  void $.store.delete('calibration').catch(() => undefined)
  // A reload starts from nothing: no timer of the old module, no drawing kept.
  resetLiveness()
  resetTracking()
  resetQuiet()
  resetMix()
  // The alerts' medians, the pool advisory and the markers seen were the previous session's.
  resetAlerts()
  resetArchive()
  resetChildScan()
  forgetLastSaved()
  memo.reset()
  resetBand()
  cancelSave()
  const before = currentSessionId()
  try {
    setSessionId(await $.session.id())
  } catch {
    setSessionId('')
  }
  setStartFolder(typeof e.cwd === 'string' ? projectKey(e.cwd) : '')
  dropOthers()
  // The runway shown was the previous session's; the next rate-limit measure sets this one's from the shared samples.
  await safely($, 'runway reset', () => resetRunway($))
  // Each step below is guarded alone: one that fails must not leave the ticker, the tools or the command unset.
  await safely($, 'panel reset', async () => {
    // Another session in the same process (not a reload, which starts with no id) may open the pane again.
    if (before && currentSessionId() !== before) {
      await update($, panel, prev => ({ ...prev, autoOpened: [] }))
      // Another session's spawned sessions are not this one's.
      await update($, children, () => [])
    }
    // A panel with nothing on it yet starts collapsed when `startCollapsed` says so, else as it is; a resumed copy then sets its own.
    if (options.startCollapsed === 'on' && (await read($, agents)).length === 0 && (await read($, root)) === null) {
      await update($, panel, prev => ({ ...prev, isCompact: true }))
    }
    // A new session's strips open on their first page.
    await update($, panel, prev => (prev.stripPage || prev.runningPage || prev.chainPage ? { ...prev, stripPage: 0, runningPage: 0, chainPage: 0 } : prev))
  })
  await safely($, 'stored copy', () => loadSnapshot($))
  try {
    await promoteSession($)
    await sweepStore($)
  } catch {
    // A store that cannot be listed is swept next time.
  }
  await safely($, 'archive scan', async () => {
    startArchiveScan($)
    startChildScan($)
  })
  // What the panel's state says now: finished subagents, for the hook that mirrors them.
  await safely($, 'finished agents', async () => {
    const kept = await read($, agents)
    setFinished(kept.flatMap(a => (a.agentId && a.status !== 'running' ? [a.agentId] : [])))
  })
  await safely($, 'tool progress', () => $.tool.register(progressTool()))
  await safely($, 'tool step', () => $.tool.register(stepTool()))
  await safely($, 'command', () => $.command.register(crewCommand()))

  // The main session's row: when the session began, and its live window, as the
  // status line has them (SessionUsage). A reload keeps the counts already made.
  await safely($, 'main row', async () => {
    const at = await $.clock.now()
    const usage = await sessionUsage($)
    await update($, root, prev => {
      const base = prev ?? newRoot(usage?.startedAt ?? at)
      const dated = usage ? { ...base, startedAt: usage.startedAt } : base
      return usage ? withContext(dated, usage.context) : dated
    })
  })

  // What the engine has at work now: a reload or a resume finds its agents as they stand.
  await reconcileHost($)
  await safely($, 'ticker', () => syncTicker($))
  // Once per session: a hot reload after the person closed the panel does not reopen it.
  if (options.openAtStart !== 'off') await safely($, 'auto open', () => autoOpen($, 'session-start'))
  return started
}

type CommandHook = MatchedHook<'command.run', { command: typeof COMMAND }>

/**
 * `/crew`: shows or hides the panel; `/crew open` opens it, or brings it forward, without toggling.
 *
 * @param $ - the engine
 * @param e - the command, with its arguments
 * @returns the command's reply text
 * @throws when the engine refuses to open or close the pane
 */
export async function onCommand($: EngineInterface, e: Parameters<CommandHook>[1]): Promise<Awaited<ReturnType<CommandHook>>> {
  // `/crew open` opens the panel, or brings it forward from behind another tab, without toggling it.
  if ((e.args ?? '').trim() === 'open') {
    const at = await $.clock.now()
    await update($, now, () => at)
    await $.ui.open({ id: PANE, title: tr().pane })
    return { text: tr().opened }
  }
  const isOpen = await togglePane($)
  return { text: isOpen ? tr().opened : tr().closed }
}

type StateSetHook = MatchedHook<'state.set', { plugin: 'the-crew' }>

/**
 * `state.set` of the plugin's own state: a change to a saved key (SAVED_KEYS) is copied to the store a moment
 * later.
 *
 * @param $ - the engine
 * @param e - the event
 * @param next - the rest of the chain
 * @returns the write's own result
 */
export async function onStateSet($: EngineInterface, e: Parameters<StateSetHook>[1], next: Parameters<StateSetHook>[2]): Promise<Awaited<ReturnType<StateSetHook>>> {
  const set = await next(e)
  if (SAVED_KEYS.has(e.key)) await safely($, 'save timer', async () => scheduleSave($))
  return set
}

type MeasureHook = HookOf<'session.measure'>

/**
 * `session.measure`, the engine's own measure of the main session after each main-thread turn
 * (SessionMeasureInput): its live window's fill and size replace the step's estimate.
 *
 * @param $ - the engine
 * @param e - the event
 * @param next - the rest of the chain
 * @returns the measure's own result
 */
export async function onMeasure($: EngineInterface, e: Parameters<MeasureHook>[1], next: Parameters<MeasureHook>[2]): Promise<Awaited<ReturnType<MeasureHook>>> {
  const measured = await next(e)
  await safely($, 'measure', async () => {
    const at = await $.clock.now()
    // After a main-thread turn the fill moved: its record of the last few turns feeds the main row's runway.
    const tokens = e.context.tokens
    const isTurnFill = e.changed.includes('context') && typeof tokens === 'number'
    await update($, root, prev => {
      const r = withContext(prev ?? newRoot(at), e.context)
      return isTurnFill ? { ...r, fills: withFill(r.fills, tokens) } : r
    })
  })
  return measured
}

type CompactHook = HookOf<'session.compact'>

/**
 * `session.compact` of the main conversation, once it was compacted (not vetoed, not a precompute): the main row
 * counts it, and its fill record starts over, as the pace before it no longer says how fast the window fills.
 *
 * @param $ - the engine
 * @param e - the event
 * @param next - the rest of the chain
 * @returns the compaction's own result
 */
export async function onCompact($: EngineInterface, e: Parameters<CompactHook>[1], next: Parameters<CompactHook>[2]): Promise<Awaited<ReturnType<CompactHook>>> {
  const compacted = await next(e)
  if (e.agentId !== undefined || e.trigger === 'precompute' || typeof (compacted as { skip?: unknown }).skip === 'string') return compacted
  await safely($, 'compact', async () => {
    const at = await $.clock.now()
    await update($, root, prev => {
      const r = prev ?? newRoot(at)
      return { ...r, fills: [], compacts: (r.compacts ?? 0) + 1 }
    })
  })
  return compacted
}
