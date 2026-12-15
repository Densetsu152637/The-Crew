import { atom, read, update } from 'claude-code'
import type { EngineInterface, HookOf, MatchedHook, PluginOptions, SessionUsage } from 'claude-code'

import { COMMAND, PANE, PANEL_INITIAL } from './atoms.ts'
import { resetBand } from './band.tsx'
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
import { promoteSession, startArchiveScan, sweepStore } from './store.ts'
import { resetTracking, setFinished } from './track.ts'

const agents = atom({ plugin: 'the-crew', key: 'agents' } as const, [])
const panel = atom({ plugin: 'the-crew', key: 'panel' } as const, PANEL_INITIAL)
const now = atom({ plugin: 'the-crew', key: 'now' } as const, 0)
// The main session's own usage, drawn as the panel's pinned first row.
const root = atom({ plugin: 'the-crew', key: 'root' } as const, null)

// A session ending (an exit, a `/clear`, a resume of another) writes its copy now, under its own id.
type SessionEndHook = HookOf<'session.end'>

export async function onSessionEnd($: EngineInterface, e: Parameters<SessionEndHook>[1], next: Parameters<SessionEndHook>[2]): Promise<Awaited<ReturnType<SessionEndHook>>> {
  cancelSave()
  if (currentSessionId() && e.sessionId === currentSessionId()) await saveSnapshot($)
  return next(e)
}

type StartArgs = Parameters<HookOf<'session.start'>>

export async function onSessionStart($: EngineInterface, e: StartArgs[1], next: StartArgs[2], options: PluginOptions): Promise<Awaited<ReturnType<HookOf<'session.start'>>>> {
  const started = await next(e)
  // Scroll samples a development build kept; nothing reads them.
  void $.store.delete('calibration').catch(() => undefined)
  // A reload starts from nothing: no timer of the old module, no drawing kept.
  resetLiveness()
  resetTracking()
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
  // Each step below is guarded alone: one that fails must not leave the ticker, the tools or the command unset.
  await safely($, 'panel reset', async () => {
    // Another session in the same process (not a reload, which starts with no id) may open the pane again.
    if (before && currentSessionId() !== before) await update($, panel, prev => ({ ...prev, autoOpened: [] }))
    // A panel with nothing on it yet starts collapsed when `startCollapsed` says so, else as it is; a resumed copy then sets its own.
    if (options.startCollapsed === 'on' && (await read($, agents)).length === 0 && (await read($, root)) === null) {
      await update($, panel, prev => ({ ...prev, isCompact: true }))
    }
    // A new session's strips open on their first page.
    await update($, panel, prev => (prev.stripPage ? { ...prev, stripPage: 0 } : prev))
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
    let usage: SessionUsage | undefined
    try {
      usage = await $.session.usage()
    } catch {
      // No figures from this host: count from now, the window filled in by the first measure or step.
    }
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

// Every change to the panel's state is copied to the store a moment later.
type StateSetHook = MatchedHook<'state.set', { plugin: 'the-crew' }>

export async function onStateSet($: EngineInterface, e: Parameters<StateSetHook>[1], next: Parameters<StateSetHook>[2]): Promise<Awaited<ReturnType<StateSetHook>>> {
  const set = await next(e)
  if (SAVED_KEYS.has(e.key)) await safely($, 'save timer', async () => scheduleSave($))
  return set
}

// The engine's own measure of the main session after each main-thread turn
// (SessionMeasureInput): its live window's fill and size replace the step's estimate.
type MeasureHook = HookOf<'session.measure'>

export async function onMeasure($: EngineInterface, e: Parameters<MeasureHook>[1], next: Parameters<MeasureHook>[2]): Promise<Awaited<ReturnType<MeasureHook>>> {
  const measured = await next(e)
  await safely($, 'measure', async () => {
    const at = await $.clock.now()
    await update($, root, prev => withContext(prev ?? newRoot(at), e.context))
  })
  return measured
}
