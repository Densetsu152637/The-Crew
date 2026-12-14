import { atom, read, update } from 'claude-code'
import type { AgentInfo, AgentStatus as HostStatus, Elements, EngineInterface, PluginOptions, Register, SessionContextUsage, SessionUsage, Timer, TurnCompleteReason } from 'claude-code'

import type { AgentRun, Flow, Panel } from '../types'

import { INDEX_KEY, fitSnapshot, hasTelemetry, projectKey, textBytes, promote, readIndex, reviveSnapshot, snapshotKey, touchIndex } from './keep.ts'
import { recordRoots, resetArchiveScan, scanArchived } from './archive.ts'
import type { Snapshot } from './keep.ts'
import { CLAY, COSTUMES, colorOf } from './crabs.ts'
import { PROFILES, PROFILE_TAG, runCount, runTitle, ROOT_ID, averageRate, byStart, clip, costOf, costumeOf, ctxOf, elapsed, fitText, fmtCost, fmtRate, fmtTime, fmtTokens, isFolded, jsonChars, modelName, norm, progressOf, rateOf, roleLabel, roleOf, roleOfSpawn, runModel, sampled, sessionRate, statusWord, roleWord, totals, tr, windowOf, withIdle } from './format.ts'
import type { Usage } from './format.ts'
import { CRAB_COL, DESKTOP_MS, LITE_COST, MARK_COL, STATUS_GLYPH, agentCrabSvg, agentMarkSvg, agentSvg, COMPACT_H, SECTION_H, badgeOf, compactDetails, compactRowSvg, compactTitleWidth, costByRole, costLine, costRows, costTableHeight, costTableSvg, crewStats, ctxBar, headerLines, headerRows, detailRows, detailsHeight, detailsSvg, headerStripHeight, headerStripSvg, sectionSvg, highlightLines, rowTextW, svg } from './draw.ts'
import { ACCENT, DONE, H, PHASES, barText, blank, isNewFlow, label, merge, parseProgress, parseStep, plannedOf, plannedSvg, ratio, rowSvg, withWorking } from './flow.ts'
import type { Planned } from './flow.ts'
import { axisLabel, usageHeight, usageOfCached, usageSvg, usageText, usageScale, usageGutter, usageMarks, fmtMetric, legendFigure, chartTop } from './usage.ts'
import type { UsageChart } from './usage.ts'
import { stripAlt, stripIcon, stripPages, stripRoom, stripSvg } from './strip.ts'
import { COLUMN_GAP, LIST_FLOOR, PAGER_COST, STRIP_FLOOR, compactRoom, deriveView, layoutDesktop, listStarts, paneWidths, spacerHeight } from './pane.ts'
import type { ChartSource, Layout, OtherSessions, PaneState, PaneView } from './pane.ts'

// the-crew: a fork of johnnyvizz's savvy-progress (MIT) that adds the main
// session's own row and a costume per workflow profile. Every namespace below
// (state keys, pane, command, tools) is its own, so both mods can load together.
const flow = atom({ plugin: 'the-crew', key: 'flow' } as const, null)
const agents = atom({ plugin: 'the-crew', key: 'agents' } as const, [])
const panel = atom({ plugin: 'the-crew', key: 'panel' } as const, {
  isCompact: false,
  usageBack: 0,
  autoOpened: [] as string[],
})
const now = atom({ plugin: 'the-crew', key: 'now' } as const, 0)
// The main session's own usage, drawn as the panel's pinned first row.
const root = atom({ plugin: 'the-crew', key: 'root' } as const, null)

const TOOL = 'mcp__the-crew__progress'
const STEP_TOOL = 'mcp__the-crew__step'
const COMMAND = 'crew'
const PANE = 'crew-agents'
// A finished run reused (resumed by a message, a turn started in its loop) is running
// again: its totals stay, and the time it sat finished is left out of its elapsed time.
const reactivated = (a: AgentRun, at: number): AgentRun =>
  a.status === 'running'
    ? a
    : {
        ...a,
        status: 'running',
        endedAt: undefined,
        idleMs: (a.idleMs ?? 0) + (a.endedAt === undefined ? 0 : Math.max(0, at - a.endedAt)),
        ...(a.endedAt !== undefined && at > a.endedAt ? { idle: withIdle(a.idle, [a.endedAt, at]) } : {}),
      }

// What a reused agent is handed: SendMessage's `summary` and its message, or the
// message alone a resume or a waking turn carries.
type Task = { summary?: string; prompt?: string }

// A task's title: its summary, else its message's first line.
const taskTitle = (t: Task): string =>
  clip((t.summary?.trim() || (t.prompt ?? '').split('\n').find(l => l.trim()) || '').trim().replace(/\s+/g, ' '), 80)

// A finished row given a new task is running again under the task's title: its role
// follows a new brief's `Profile:` tag and its reported steps start over. A running
// row is left as it is: a message to a busy agent waits behind its task.
const reused = (a: AgentRun, at: number, task: Task = {}): AgentRun => {
  if (a.status === 'running') return a
  const title = taskTitle(task)
  if (!title) return reactivated(a, at)
  const tag = PROFILE_TAG.exec(task.prompt ?? '')?.[1]?.toLowerCase() ?? ''
  return {
    ...reactivated(a, at),
    description: title,
    role: PROFILES.includes(tag) ? roleOfSpawn(a.type, task.prompt ?? '') : a.role,
    stepDone: undefined,
    stepTotal: undefined,
    stepNote: undefined,
  }
}

// The list with one agent's row renewed and moved last, the newest under Running.
const renew = (list: AgentRun[], agentId: string, at: number, task?: Task): AgentRun[] => {
  const row = list.find(a => a.agentId === agentId)
  if (!row || row.status === 'running') return list
  return [...list.filter(a => a !== row), reused(row, at, task)]
}

// --- the engine's own word on its agents. `$.agent.list()` gives each agent loop of the session with where it
// stands (AgentInfo.status); no event says when that changes. The rows follow the events, and the list settles
// what they miss: a loop the engine holds after its turn ended, one stopped without a turn's end, one woken unheard.
// How often the list is read while a subagent's row is running.
const HOST_MS = 5000
// The list may lag an event: within this time of one, a row keeps what the event said.
const HOST_GRACE_MS = 2000
// At work: not yet started, running a turn, or waiting (held on background work it owns, a plan's approval or
// an Agent call). Idle between turns, or ended, is not.
const isHostWorking = (s: HostStatus): boolean => s === 'pending' || s === 'running' || s === 'waiting'
const hostEnd = (s: HostStatus): 'done' | 'failed' => (s === 'failed' || s === 'killed' ? 'failed' : 'done')

// A turn's last non-empty line, collapsed to one line and kept short.
const lastLine = (text: string): string =>
  clip((text.split('\n').map(l => l.trim()).filter(Boolean).at(-1) ?? '').replace(/\s+/g, ' '), 160)

// Why a turn that did not answer ended, in a few words, with what the API or the turn said of it.
const failReasonOf = (reason: TurnCompleteReason, answer: string, refusal?: { category: string | null; explanation: string | null }): string => {
  const s = tr()
  const said = (word: string, detail: string): string => (detail ? `${word}: ${clip(detail.replace(/\s+/g, ' '), 160)}` : word)
  switch (reason) {
    case 'answer':
      // An answer is no failure: nothing to say.
      return ''
    case 'aborted':
      return said(s.interrupted, lastLine(answer))
    case 'refusal':
      return said(s.refused, refusal?.explanation || refusal?.category || '')
    case 'error':
      return said(s.apiError, lastLine(answer))
    default: {
      // A reason the engine adds later is named as it is, not read as an API error.
      const unknown: never = reason
      return said(String(unknown), lastLine(answer))
    }
  }
}
// A teammate's status in a terminal pane of its own is the word it last wrote in its team's roster, which a pane
// that closed or died leaves standing: the list is no word on it, and its row follows its events alone.
const isTeammate = (h: AgentInfo): boolean => h.teammateId !== undefined || h.type === 'teammate'
// The agents of the list whose status the rows follow: every one but a teammate.
const trusted = (host: readonly AgentInfo[]): AgentInfo[] => host.filter(h => !isTeammate(h))

// The rows as the engine's list has them. A finished row whose loop is at work there is running again, moved
// first under Running, unless `isWakeable` refuses it (a turn that ended by interruption, which the list may
// lag); a running row whose loop has ended or gone idle is finished. A row the list does not name, or names as
// a teammate, keeps what its events said, and so does one `isHeld` names (a tool call of its own in flight, an
// event heard within HOST_GRACE_MS). The same list comes back when nothing changed.
const settle = (
  list: AgentRun[],
  host: readonly AgentInfo[],
  at: number,
  isHeld: (agentId: string) => boolean,
  isWakeable: (agentId: string) => boolean = () => true,
): AgentRun[] => {
  const byId = new Map(trusted(host).map(h => [h.id, h]))
  const woken: string[] = []
  let isChanged = false
  const ended = list.map((a): AgentRun => {
    const h = a.agentId ? byId.get(a.agentId) : undefined
    if (!h || !a.agentId) return a
    if (isHostWorking(h.status)) {
      if (a.status !== 'running' && at - (a.endedAt ?? 0) >= HOST_GRACE_MS && isWakeable(a.agentId)) woken.push(a.agentId)
      return a
    }
    if (a.status !== 'running' || isHeld(a.agentId)) return a
    isChanged = true
    const status = hostEnd(h.status)
    return { ...a, status, endedAt: at, ...(status === 'failed' ? { failReason: `${tr().stopped} (${h.status})` } : {}) }
  })
  return woken.reduce((out, id) => renew(out, id, at), isChanged ? ended : list)
}

// A fresh row for the main session, counted from `startedAt` (SessionUsage.startedAt).
const newRoot = (startedAt: number): AgentRun => ({
  id: `crew-${ROOT_ID}`,
  type: ROOT_ID,
  role: ROOT_ID,
  description: '',
  model: '',
  status: 'idle',
  startedAt,
  contextTokens: 0,
  contextMax: 0,
  inputTokens: 0,
  outputTokens: 0,
  costUsd: 0,
  steps: 0,
  round: 1,
})

// The live window as the engine measures it (SessionContextUsage): its fill and its size.
const withContext = (r: AgentRun, c: SessionContextUsage): AgentRun => ({
  ...r,
  contextTokens: c.tokens ?? r.contextTokens,
  contextMax: c.window || r.contextMax,
})

// The prompt side, cache reads and writes included, as the status line counts the window.
const inputOf = (u: Usage): number => (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0)

// The row as drawn: its title.
const rootRow = (r: AgentRun | null): AgentRun | null => (r ? { ...r, description: tr().main } : null)

// Drawings kept between redraws, keyed by everything a drawing depends on, so a row
// that did not change is not built again. Two generations: a redraw reuses either, and
// keeps only what it used, so rows no longer shown drop out.
type Memo = { begin: () => void; reset: () => void; get: (key: string, build: () => string) => string }

const makeMemo = (): Memo => {
  let prev = new Map<string, string>()
  let next = new Map<string, string>()
  return {
    begin: () => {
      prev = next
      next = new Map()
    },
    reset: () => {
      prev = new Map()
      next = new Map()
    },
    get: (key, build) => {
      const hit = next.get(key) ?? prev.get(key) ?? build()
      next.set(key, hit)
      return hit
    },
  }
}

// Subagents (by agent id) known to have a row, so a model request of one reads no state to find out. Filled as
// rows are found or made; an agent whose row is let go is dropped (see `forget`).
const rowedAgents = new Set<string>()
// Finished subagents (by agent id): a row stored in the conversation of one of these means it was reused.
const finishedAgents = new Set<string>()
// A reused subagent always starts from a new input: a brief (`prompt`) or a message sent to it (`delivery`).
// Its replies and tool results after it finished are not reuse.
const REUSE_DOORS = new Set(['prompt', 'delivery'])
// Per subagent: when an event last showed it at work, and how many of its tool calls are in flight (a
// permission prompt and a long command included). Either holds its row running against the engine's list.
const heardAt = new Map<string, number>()
// Calls are kept one by one, so a call its turn left behind (dropped at the turn's end) cannot take a later one's place.
const inTool = new Map<string, Set<object>>()
const isHeldAt = (at: number) => (agentId: string): boolean =>
  (inTool.get(agentId)?.size ?? 0) > 0 || at - (heardAt.get(agentId) ?? -Infinity) < HOST_GRACE_MS
// Agents whose last turn ended by interruption: the list may still call them at work for a while, so only an
// event of their own (a turn, a step, a tool call, a message or a resume) wakes them, not the list.
const abortedAgents = new Set<string>()
// An event showed the agent at work.
const heard = (agentId: string, at: number): void => {
  heardAt.set(agentId, at)
  abortedAgents.delete(agentId)
}
// An agent whose row was let go: nothing kept for it stays behind, however long the session runs. (The size cap
// folds rows only in the stored copy, which is loaded after `session.start` has cleared all of these.)
const forget = (agentId: string): void => {
  rowedAgents.delete(agentId)
  finishedAgents.delete(agentId)
  heardAt.delete(agentId)
  inTool.delete(agentId)
  abortedAgents.delete(agentId)
}

// Pressing a run's name puts its transcript in the app's main view, as picking it from the tasks list does.
// Where the app will not show one, the press does nothing.
async function openThread($: EngineInterface, agentId: string): Promise<void> {
  if (!agentId) return
  try {
    await $.ui.view({ agentId })
  } catch {
    // A host without the view: nothing to open.
  }
}

// Opens the agents pane, or closes it when it is up; true when it ends up open.
async function togglePane($: EngineInterface): Promise<boolean> {
  const isOpen = (await $.ui.panes()).some(p => p.id === PANE)
  if (isOpen) {
    await $.ui.close({ id: PANE })
    return false
  }
  const at = await $.clock.now()
  await update($, now, () => at)
  await $.ui.open({ id: PANE, title: tr().pane })
  return true
}

async function autoOpen($: EngineInterface, key: string): Promise<void> {
  // Each reason opens the pane once: the keys already used are kept, so a closed pane is not reopened by
  // a different reason taking turns with an earlier one. The key is taken in the same update that checks it,
  // so two callers at once do not both open; a refused open gives it back, and a later call tries again.
  let isTaken = false
  await update($, panel, prev => {
    const used = prev.autoOpened ?? []
    isTaken = !used.includes(key)
    return isTaken ? { ...prev, autoOpened: [...used, key] } : prev
  })
  if (!isTaken) return
  try {
    await $.ui.open({ id: PANE, title: tr().pane })
  } catch {
    await update($, panel, prev => ({ ...prev, autoOpened: (prev.autoOpened ?? []).filter(k => k !== key) }))
  }
}

// Panel bookkeeping around an event the panel only observes: a failure is logged and let go, never thrown into the
// tool call, spawn or turn it watches. The value of `f`, or undefined after a failure.
async function safely<T>($: EngineInterface, what: string, f: () => Promise<T>): Promise<T | undefined> {
  try {
    return await f()
  } catch (err) {
    try {
      $.ui.log(`the-crew: ${what}: ${err instanceof Error ? err.message : String(err)}`, { to: 'debug' })
    } catch {
      // A host with no log: the failure is let go.
    }
    return undefined
  }
}

// A finished subagent reused at `at`: its row is running again under its new task, first under Running, unless
// the caller just adopted it (`isAdopted`). Whatever the event it was heard in, the same four steps.
async function markReused($: EngineInterface, agentId: string, at: number, task?: Task, isAdopted = false): Promise<void> {
  finishedAgents.delete(agentId)
  heard(agentId, at)
  if (!isAdopted) await update($, agents, list => renew(list, agentId, at, task))
  await update($, now, () => at)
  await syncTicker($)
}

const memo = makeMemo()

// --- keeping the panel between runs of a session. The engine holds a plugin's state for the process
// only, so a session resumed later would start with an empty panel. A copy of its telemetry (see keep.ts)
// goes to the plugin's store under the session's id, written a moment after the panel's state changes.
// Conversations are not copied: the engine reads them from the transcript.
const SAVE_MS = 2000
const SAVED_KEYS = new Set(['flow', 'agents', 'root', 'panel'])
let sessionId = ''
// The folder the session started in (its start event's), as projectKey writes it: the project when the engine
// cannot say its root, and what a 2.0.0 copy stored.
let sessionCwd = ''
// The session's project root as projectKey writes it, asked of the engine (it moves with `/cd` or a worktree);
// the folder it started in when the engine cannot say. Stored with its copy so All sessions can find this project's.
async function projectRoot($: EngineInterface): Promise<string> {
  try {
    const root = projectKey(await $.session.root())
    if (root) return root
  } catch {
    // An engine without the accessor: the start folder.
  }
  return sessionCwd
}
// Other stored sessions of this project, read for the usage chart's All sessions scope: once, when that scope is
// first drawn, and again after the scope is chosen anew. `null` until a read is complete.
let otherSessions: OtherSessions | null = null
// Counts the times `otherSessions` was dropped: a read that began before a drop is stale and is not kept.
let otherGeneration = 0

// Copies saved before 2.0 name no folder and stay out. `isComplete` is false when the project or the store
// could not be read: the result is drawn but not kept, so the next drawing reads again.
async function readOtherSessions($: EngineInterface): Promise<OtherSessions & { isComplete: boolean }> {
  const out = { runs: [] as AgentRun[], sessions: 0, folded: 0, isComplete: false }
  const keys = new Set([await projectRoot($), sessionCwd].filter(Boolean))
  if (keys.size === 0) return out
  try {
    for (const e of readIndex(await $.store.get(INDEX_KEY))) {
      if (e.id === sessionId) continue
      const copy = reviveSnapshot(await $.store.get(snapshotKey(e.id)))
      if (!copy?.cwd || !keys.has(projectKey(copy.cwd))) continue
      out.sessions++
      for (const a of copy.agents) {
        if (isFolded(a)) out.folded += a.folded ?? 0
        else out.runs.push(a)
      }
    }
    out.isComplete = true
  } catch {
    // An unreadable store charts what was read, and is read again.
  }
  return out
}
let saveTimer: Timer | undefined

// Stores `snapshot` and the index. A refusal (the store full of older copies) drops the least recently
// saved other sessions one at a time and tries again; the session's previous copy stays until a new one lands.
// The store's index is read, changed and written back by more than one writer (a save, the archive scan):
// they run one at a time, so neither writes over the other's change.
let storeChain: Promise<unknown> = Promise.resolve()
const inOrder = <T,>(f: () => Promise<T>): Promise<T> => {
  const run = storeChain.then(f, f)
  storeChain = run.catch(() => undefined)
  return run
}

const writeSnapshot = ($: EngineInterface, snapshot: Snapshot, bytes: number): Promise<void> => inOrder(() => writeSnapshotNow($, snapshot, bytes))
// The engine's store names no capacity refusal apart from any other write error, so one write drops at most this
// many other sessions' copies: a transient error does not empty the store.
const MAX_EVICTIONS = 3
async function writeSnapshotNow($: EngineInterface, snapshot: Snapshot, bytes: number): Promise<void> {
  const { index, dropped } = touchIndex(await $.store.get(INDEX_KEY), sessionId, bytes)
  for (const id of dropped) await $.store.delete(snapshotKey(id))
  const others = index.slice(1)
  for (let evicted = 0; ; evicted++) {
    try {
      await $.store.set(snapshotKey(sessionId), snapshot)
      await $.store.set(INDEX_KEY, [index[0], ...others])
      return
    } catch (err) {
      const oldest = evicted < MAX_EVICTIONS ? others.pop() : undefined
      if (!oldest) throw err
      await $.store.delete(snapshotKey(oldest.id))
    }
  }
}

// Copies left behind by an index that lost them (a write cut short, an older version): let go, so they
// never count against the store's cap unseen.
// Run in order with the writers, the index read inside: a save landing between the index and the keys would
// otherwise have its fresh copy let go as unknown.
const sweepStore = ($: EngineInterface): Promise<void> =>
  inOrder(async () => {
    const known = new Set(readIndex(await $.store.get(INDEX_KEY)).map(e => snapshotKey(e.id)))
    for (const key of await $.store.keys()) if (key.startsWith('session:') && !known.has(key)) await $.store.delete(key)
  })

// A session opened again goes first in the index, so one in use is the last to be dropped, however old.
const promoteSession = ($: EngineInterface): Promise<void> =>
  inOrder(async () => {
    const index = promote(await $.store.get(INDEX_KEY), sessionId)
    if (index) await $.store.set(INDEX_KEY, index)
  })

// Copies of sessions the desktop app has archived are let go at once (see archive.ts); the open session's never.
const ARCHIVE_SCAN_MS = 5 * 60_000
let archiveTimer: Timer | undefined
let isScanning = false
async function discardArchived($: EngineInterface): Promise<void> {
  if (isScanning) return
  isScanning = true
  try {
    const roots = recordRoots({
      LOCALAPPDATA: await $.env.get('LOCALAPPDATA'),
      APPDATA: await $.env.get('APPDATA'),
      HOME: await $.env.get('HOME'),
      USERPROFILE: await $.env.get('USERPROFILE'),
    })
    const { ids: archived, commit } = await scanArchived($, roots)
    // This session's own copy is never discarded while it runs; its record is read again later (after a
    // `/clear`, this process goes on as another session and may discard it then).
    const isOwn = archived.delete(sessionId)
    if (archived.size > 0) {
      await inOrder(async () => {
        const index = readIndex(await $.store.get(INDEX_KEY))
        for (const e of index) if (archived.has(e.id)) await $.store.delete(snapshotKey(e.id))
        // Read again just before the write: a save between the two keeps its entry.
        const now = readIndex(await $.store.get(INDEX_KEY))
        const kept = now.filter(e => !archived.has(e.id))
        if (kept.length !== now.length) await $.store.set(INDEX_KEY, kept)
      })
    }
    if (!isOwn) commit()
  } catch {
    // Tried again at the next scan.
  } finally {
    isScanning = false
  }
}

// One save runs at a time: a save asked for meanwhile (the timer, a turn's end) runs once more after it, from the
// state as it is then, so an older state never queues its write last. The promise is the one in flight, so a
// caller that must have its copy written (a turn's end, a session's) waits for that rerun too.
let saving: Promise<void> | undefined
let isSaveDue = false
function saveSnapshot($: EngineInterface): Promise<void> {
  saveTimer = undefined
  if (saving) {
    isSaveDue = true
    return saving
  }
  const run = (async () => {
    try {
      do {
        isSaveDue = false
        await saveSnapshotOnce($)
      } while (isSaveDue)
    } finally {
      saving = undefined
      isSaveDue = false
    }
  })()
  saving = run
  return run
}

async function saveSnapshotOnce($: EngineInterface): Promise<void> {
  if (!sessionId) return
  // After a `/clear` the process goes on under a new id with no `session.start`: the copy follows the current id,
  // so the cleared session's copy (written at its `session.end`) is not overwritten by what comes after it.
  try {
    sessionId = (await $.session.id()) || sessionId
  } catch {
    // Keep the id we have.
  }
  try {
    const p: Panel = await read($, panel)
    const project = await projectRoot($)
    const snapshot: Snapshot = {
      shape: 2,
      savedAt: await $.clock.now(),
      flow: await read($, flow),
      agents: await read($, agents),
      root: await read($, root),
      panel: { isCompact: p.isCompact },
      ...(project ? { cwd: project } : {}),
    }
    // A session with nothing on its panel takes no place in the store, so it never pushes a busy one out.
    if (!hasTelemetry(snapshot)) return
    // Serialized once: its size for the index, and its text to skip a write that would store what is stored.
    const fitted = fitSnapshot(snapshot)
    const json = JSON.stringify(fitted)
    const same = `${sessionId}|${json.replace(/"savedAt":\d+,/, '')}`
    if (same === lastSaved) return
    lastSaved = ''
    await writeSnapshot($, fitted, textBytes(json))
    lastSaved = same
  } catch {
    // The store is a convenience: a refusal leaves the panel, and the previous copy, as they are.
  }
}

// What the last write stored (its session id and text, `savedAt` left out); '' when unknown.
let lastSaved = ''

const scheduleSave = ($: EngineInterface): void => {
  if (sessionId && !saveTimer) saveTimer = $.clock.after(SAVE_MS, () => saveSnapshot($))
}

// The stored copy of this session, if any, loaded only into an empty panel (a hot reload keeps the live
// state, which is newer than the copy).
async function loadSnapshot($: EngineInterface): Promise<void> {
  if (!sessionId) return
  let snapshot: Snapshot | undefined
  try {
    snapshot = reviveSnapshot(await $.store.get(snapshotKey(sessionId)))
  } catch {
    return
  }
  if (!snapshot) return
  const isEmpty = (await read($, agents)).length === 0 && (await read($, flow)) === null && (await read($, root)) === null
  if (!isEmpty) return
  await update($, flow, () => snapshot.flow)
  await update($, agents, () => snapshot.agents)
  await update($, root, () => snapshot.root)
  await update($, panel, prev => ({ ...prev, ...snapshot.panel }))
}

// The clock ticks only while something runs, for the elapsed times. It is cancelled when nothing does
// and started again by the event that starts work. A subagent reused after it finished is noticed by
// the rows its conversation then stores (`session.append`) and by its turn, spawn and message events,
// not by polling.
const FAST_MS = 1000
let ticker: { ms: number; timer: Timer } | undefined
// The surfaces that drew the panel this session; any but the desktop writes its times as text.
const paneSurfaces = new Set<string>()

const isBusy = async ($: EngineInterface): Promise<boolean> =>
  (await read($, agents)).some(a => a.status === 'running') || (await read($, root))?.status === 'running'

// Reads the engine's list every HOST_MS while a subagent's row is running, and once a moment after a
// subagent's turn ends (`recheck`); never while nothing runs.
let hostTimer: Timer | undefined
let recheckTimer: Timer | undefined

// `list` is the rows as a caller just wrote them, which spares a read. One call decides at a time: a call made
// meanwhile runs once more after it, reading the rows as they are then, so two never set a ticker the other cancels.
let isSyncing = false
let isSyncDue = false
async function syncTicker($: EngineInterface, list?: readonly AgentRun[]): Promise<void> {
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

// The engine's list, or nothing from a host without one.
async function hostAgents($: EngineInterface): Promise<AgentInfo[] | undefined> {
  try {
    const listed = await $.agent.list()
    return Array.isArray(listed) ? listed : undefined
  } catch {
    return undefined
  }
}

// The rows settled against the engine's list (see `settle`), and a row for each agent the list has at work
// that has none (a teammate never: its status may be stale). Nothing is written when nothing changed. A read
// asked for while one is under way is not dropped: one more pass runs after it, with the list as it is then.
let isReconciling = false
let isReconcileDue = false
async function reconcileHost($: EngineInterface): Promise<void> {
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
  const at = await $.clock.now()
  const isHeld = isHeldAt(at)
  const isWakeable = (agentId: string) => !abortedAgents.has(agentId)
  const apply = (list: AgentRun[]): AgentRun[] => {
    const settled = settle(list, host, at, isHeld, isWakeable)
    const rowed = new Set(list.map(a => a.agentId))
    const missing = trusted(host).filter(h => isHostWorking(h.status) && !rowed.has(h.id))
    return missing.length ? [...settled, ...missing.map(h => newRun(h.id, at, h))] : settled
  }
  // `update` always writes (and redraws): only a pass that changes something calls it.
  const list = await read($, agents)
  if (apply(list) === list) return
  const next = await update($, agents, apply)
  for (const a of next) {
    if (!a.agentId) continue
    if (a.status === 'running') finishedAgents.delete(a.agentId)
    else finishedAgents.add(a.agentId)
  }
  await update($, now, () => at)
  await syncTicker($)
}

// A subagent's turn ended: the list is read again a moment later, as it may not have caught up yet (a loop
// the engine holds on its background work shows `waiting` only after the turn's end). A burst of ends reads it
// once, after the last of them: one timer, put off while ends keep coming.
const RECHECK_MS = HOST_GRACE_MS + 500
let recheckDue = 0
function recheck($: EngineInterface, at: number): void {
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

// Ticks the running clocks (agents', and the main session's mid-turn).
// The panel's time, written by an event only while no ticker writes it: each write redraws the pane, and a
// redraw drops the buttons of the drawing before it, so a press landing just after one is lost.
async function touchNow($: EngineInterface, at: number): Promise<void> {
  if (!ticker) await update($, now, () => at)
}

async function tick($: EngineInterface): Promise<void> {
  try {
    const at = await $.clock.now()
    if (await isBusy($)) await update($, now, () => at)
    await syncTicker($)
  } catch {
    // A host with no clock, or a store that refuses: the next tick tries again.
  }
}

// The band's drawing as last made. While its inputs stand it is the same string, so the engine does not
// load it again; a changed input draws it anew, from the clock at that time (see `barMotionCss`).
let band: { key: string; source: string } | undefined
const bandDrawing = (f: Flow, width: number, isWorking: boolean, at: number): string => {
  const key = JSON.stringify([f, width, isWorking])
  if (band?.key !== key) band = { key, source: rowSvg(f, width, isWorking, at) }
  return band.source
}

// The time for the band's phase; a host with no clock answers with the process's.
const bandClock = async ($: EngineInterface): Promise<number> => {
  try {
    return await $.clock.now()
  } catch {
    return Date.now()
  }
}

// A subagent at work with no row (dropped by an older version, folded out of a large stored copy, or
// spawned before the panel loaded) gets one again, running, so its reuse shows. Its description and type
// come from the engine's agent list. A loop the list does not name (the engine's own forks for compaction or
// memory, which carry ids no list names) is no subagent and gets none; a host with no list names none, and
// the row is then named from its task. True when a row was added.
async function adoptAgent($: EngineInterface, agentId: string, at: number, prompt?: string): Promise<boolean> {
  // An agent known to have a row needs no read: each model request of a subagent asks.
  if (rowedAgents.has(agentId)) return false
  if ((await read($, agents)).some(a => a.agentId === agentId)) {
    rowedAgents.add(agentId)
    return false
  }
  const host = await hostAgents($)
  const info = host?.find(l => l.id === agentId)
  if (host && !info) return false
  const run = newRun(agentId, at, info, prompt)
  await update($, agents, list => (list.some(a => a.agentId === agentId) ? list : [...list, run]))
  rowedAgents.add(agentId)
  finishedAgents.delete(agentId)
  heard(agentId, at)
  return true
}

// A running row for an agent that had none, named from the engine's list or, without it, from its task.
const newRun = (agentId: string, at: number, info?: { description?: string; type?: string; name?: string }, prompt?: string): AgentRun => {
  const type = info?.type || 'general-purpose'
  return {
    id: agentId,
    agentId,
    type,
    role: roleOfSpawn(type, prompt ?? ''),
    description: info?.description || info?.name || taskTitle({ prompt }) || agentId,
    model: '',
    status: 'running',
    startedAt: at,
    contextTokens: 0,
    contextMax: 0,
    inputTokens: 0,
    outputTokens: 0,
    costUsd: 0,
    steps: 0,
    round: 1,
  }
}

// --- the Pane: its state is read (readPane), what it shows is derived and weighed in pane.ts, and one
// renderer per surface draws from that.
type Strings = ReturnType<typeof tr>
type Kit = Pick<Elements['desktop'], 'Box' | 'Text' | 'Button'>
type SvgTag = Elements['desktop']['Svg']
// What both renderers draw from.
// `act` is how the drawing changes the panel or opens a transcript: the engine's `$` is passed to a call, never kept.
type PaneActions = { patch: (change: (prev: Panel) => Panel) => unknown; open: (agentId: string) => unknown }
type PaneCtx = { act: PaneActions; kit: Kit; s: Strings; st: PaneState; v: PaneView }

const NO_OTHERS: OtherSessions = { runs: [], sessions: 0, folded: 0 }

// This project's other stored sessions, for All sessions: read once and kept until the scope is chosen again.
async function readOthers($: EngineInterface, isAllSessions: boolean): Promise<OtherSessions> {
  if (!isAllSessions) return NO_OTHERS
  if (otherSessions) return otherSessions
  const generation = otherGeneration
  const result = await readOtherSessions($)
  if (result.isComplete && generation === otherGeneration) otherSessions = result
  return result
}

// Reads what a redraw shows: the panel's atoms, the clocks and the other sessions the chart's scope asks for.
async function readPane($: EngineInterface, options: PluginOptions, target: { surface: string; isDesktop: boolean }): Promise<PaneState> {
  const { isDesktop } = target
  const list = await read($, agents)
  const f = await read($, flow)
  const p: Panel = await read($, panel)
  // The main session's row, pinned first; absent only before the session started.
  const main = rootRow(await read($, root))
  if (!paneSurfaces.has(target.surface)) {
    paneSurfaces.add(target.surface)
    await syncTicker($)
  }
  const at = list.reduce((m, a) => Math.max(m, a.startedAt), Math.max(await read($, now), main?.startedAt ?? 0, 0))
  // While anything runs, the desktop draws each running time from the clock now, to count on by itself;
  // such a drawing is kept for the minute, as the panel's `now` moves only once a minute there.
  const isBusyNow = list.some(a => a.status === 'running') || main?.status === 'running'
  const clockAt = isDesktop && isBusyNow ? Math.max(at, await $.clock.now()) : at
  const hasFinished = list.some(a => a.status !== 'running')
  // First in the finished section: subagent usage over the chosen window, running ones included.
  // The chart ends at the time it is drawn, not at the panel's last tick: idle, that tick may be hours old.
  // Up to the next whole minute, so the drawing is reused within a minute and a run started now stays in it.
  const usageAt = hasFinished ? Math.ceil(Math.max(at, await $.clock.now()) / 60_000) * 60_000 : at
  const isAllSessions = options.showChart !== 'off' && hasFinished && p.usageScope === 'all'
  return { list, f, p, main, isDesktop, at, clockAt, minute: Math.floor(clockAt / DESKTOP_MS), isBusyNow, usageAt, isAllSessions, others: await readOthers($, isAllSessions) }
}

// The drawings a redraw builds, kept in the memo: a drawing is rebuilt only when what it shows changed, and a
// run that ended no longer depends on the time. A run is serialized once per redraw for its keys, however many
// drawings and budget checks ask for it.
function drawingsOf(st: PaneState) {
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
type Drawings = ReturnType<typeof drawingsOf>

// --- the controls both surfaces share.
const toggleCompact = ({ act, kit: { Button }, s, st }: PaneCtx) => (
  <Button key="compact" label={st.p.isCompact ? s.expand : s.collapse} plain onPress={() => act.patch(prev => ({ ...prev, isCompact: !prev.isCompact, stripPage: 0 }))} />
)

// The usage chart's controls: its window and paging, its metric, its scope, a row each.
const usageControls = ({ act, kit: { Box, Button }, s, st, v }: PaneCtx) =>
  v.showChart && v.finished.length > 0 ? (
    <Box key="usage-controls" flexDirection="row" flexWrap="wrap" columnGap={4}>
      <Box key="usage-window" flexDirection="row" gap={2}>
        {(['day', 'week', 'total'] as const).map(m => (
          <Button
            key={`usage-${m}`}
            label={m === v.usageMode ? `[${s[m]}]` : s[m]}
            plain
            onPress={() => act.patch(prev => ({ ...prev, usage: m, usageBack: 0 }))}
          />
        ))}
        {v.hasEarlier && (
          <Button key="usage-earlier" label={s.earlier} plain onPress={() => act.patch(prev => ({ ...prev, usageBack: (prev.usageBack ?? 0) + 1 }))} />
        )}
        {v.usageBack > 0 && (
          <Button key="usage-later" label={s.later} plain onPress={() => act.patch(prev => ({ ...prev, usageBack: Math.max(0, (prev.usageBack ?? 0) - 1) }))} />
        )}
      </Box>
      <Box key="usage-metrics" flexDirection="row" gap={2}>
        {(['agents', 'cost', 'tokens'] as const).map(m => (
          <Button
            key={`usage-metric-${m}`}
            label={m === v.usageMetric ? `[${s[`${m}Metric` as const]}]` : s[`${m}Metric` as const]}
            plain
            onPress={() => act.patch(prev => ({ ...prev, usageMetric: m }))}
          />
        ))}
      </Box>
      <Box key="usage-scopes" flexDirection="row" gap={2}>
        {(['session', 'all'] as const).map(sc => (
          <Button
            key={`usage-scope-${sc}`}
            label={(st.p.usageScope ?? 'session') === sc ? `[${sc === 'all' ? s.allSessions : s.thisSession}]` : sc === 'all' ? s.allSessions : s.thisSession}
            plain
            onPress={() => {
              otherSessions = null
              otherGeneration++
              return act.patch(prev => ({ ...prev, usageScope: sc, usageBack: 0 }))
            }}
          />
        ))}
      </Box>
    </Box>
  ) : null

// Under the chart in All sessions: that no other session of this project was found, so the scope visibly
// answers; or how many runs folded out of stored copies have no span to chart.
const usageNote = ({ kit: { Text }, s, st }: PaneCtx) => {
  const { isAllSessions, others } = st
  const text = !isAllSessions ? '' : others.sessions === 0 ? s.noOtherSessions : others.folded > 0 ? `${others.folded} ${s.notCharted}` : ''
  return text ? (
    <Text key="usage-note" dimColor wrap="truncate-end">
      {text}
    </Text>
  ) : null
}

// Under a strip (or its list) that pages: back and on a page, and which runs this one holds, as "41–80 of 312".
// The page shown is the one asked for, clamped to the pages there are now.
const pager = ({ act, kit: { Box, Text, Button }, s }: PaneCtx, key: string, page: number, pages: number, from: number, shown: number, total: number) =>
  pages > 1 ? (
    <Box key={key} flexDirection="row" gap={2}>
      {page > 0 && <Button key={`${key}-prev`} label={s.previous} plain onPress={() => act.patch(prev => ({ ...prev, stripPage: page - 1 }))} />}
      <Text key={`${key}-at`} dimColor wrap="truncate-end">
        {`${from + 1}–${from + shown} ${s.ofWord} ${total}`}
      </Text>
      {page < pages - 1 && <Button key={`${key}-next`} label={s.next} plain onPress={() => act.patch(prev => ({ ...prev, stripPage: page + 1 }))} />}
    </Box>
  ) : null

// --- the desktop.

// The header, the controls under it and the role table: what the collapsed and the full layouts share.
function deskFrame(c: PaneCtx, Svg: SvgTag, bodyColumns: number) {
  const { act, kit: { Box, Button }, s, st, v } = c
  const { list, p, main, isBusyNow, clockAt, minute } = st
  const { everyone, t, crew, title, running, summary } = v
  const { isWide, column: W, head: WH } = paneWidths(bodyColumns)
  const tc = isBusyNow ? totals(everyone, clockAt) : t
  const rate = sessionRate(everyone, clockAt)
  const avg = averageRate(tc)
  const crewNow = isBusyNow ? crewStats(list, clockAt) : crew
  // The header folds to one row: the crowned crab and the key figures. Details opens the full grid under it.
  const isMainWorking = main?.status === 'running'
  const headStrip = memo.get(
    `hs${JSON.stringify([WH, title, tc.cost, fmtRate(rate), isBusyNow ? minute : tc.time, running.length, crewNow?.finished, crewNow?.completed, isMainWorking])}`,
    () => headerStripSvg(WH, title, tc, rate, isBusyNow, running.length, crewNow, isMainWorking),
  )
  const headStripH = headerStripHeight(title)
  const headGrid = memo.get(`hd${JSON.stringify([WH, tc.input, tc.output, fmtRate(avg), crewNow?.peak, crewNow?.parallel.toFixed(1)])}`, () => detailsSvg(WH, tc, avg, crewNow))
  const headGridH = detailsHeight(crewNow)
  const detailsAlt = `${s.sessionDetails}: ${headerLines(detailRows(tc, avg, crewNow)).join('; ')}`
  const headerBlock = (
    <Box key="header" flexDirection="column">
      <Svg key="header-strip" source={headStrip} alt={title ? `${title}: ${summary}` : summary} width={WH} height={headStripH} />
      {p.isHeaderOpen && <Svg key="header-grid" source={headGrid} alt={detailsAlt} width={WH} height={headGridH} />}
    </Box>
  )
  const toggleDetails = (
    <Button key="details" label={`${p.isHeaderOpen ? '▾' : '▸'} ${s.details}`} plain onPress={() => act.patch(prev => ({ ...prev, isHeaderOpen: !prev.isHeaderOpen }))} />
  )
  const deskControls = (
    <Box key="controls" flexDirection="row" flexWrap="wrap" columnGap={3}>
      {toggleCompact(c)}
      {toggleDetails}
    </Box>
  )
  // The breakdown by role, always shown above the main session's row once a subagent ran: a table in a
  // tile, each role's colour, runs, share bar, estimated cost and per cent, and a total row.
  const deskBreakdown = list.length && !p.isRolesClosed ? costByRole(everyone) : []
  // Its button folds and unfolds it, and carries the session's estimated cost either way.
  const rolesToggle = list.length ? (
    <Button
      key="roles"
      label={`${p.isRolesClosed ? '▸' : '▾'} ${s.byRole} · ≈${fmtCost(tc.cost)}`}
      plain
      onPress={() => act.patch(prev => ({ ...prev, isRolesClosed: !prev.isRolesClosed }))}
    />
  ) : null
  const costTableH = costTableHeight(deskBreakdown)
  const costTableSource = deskBreakdown.length ? memo.get(`ct${JSON.stringify([W, deskBreakdown, t.cost])}`, () => costTableSvg(W, deskBreakdown, t.cost)) : ''
  const costTable = deskBreakdown.length ? (
    <Svg key="cost-table" source={costTableSource} alt={`${s.byRole}: ${deskBreakdown.map(g => costLine(g, t.cost)).join('; ')}`} width={W} height={costTableH} />
  ) : null
  const costTableChars = deskBreakdown.length ? jsonChars(costTableSource) + 80 * deskBreakdown.length + 300 : 0
  // A section's heading and rule as one drawn line, with a dot per agent in its role's colour.
  const section = (key: string, text: string, colors: readonly string[] = [], width = W) => (
    <Svg key={key} source={memo.get(`sec${JSON.stringify([width, text, colors])}`, () => sectionSvg(width, text, colors))} alt={text} width={width} height={SECTION_H} />
  )
  return { Svg, W, WH, isWide, headStrip, headGrid, headerBlock, deskControls, rolesToggle, costTable, costTableChars, section }
}
type Frame = ReturnType<typeof deskFrame>

// The rows the desktop draws: a running agent's card, a finished one's short line, a one-line row past the
// budget, and what each costs the tree.
function deskRows(c: PaneCtx, d: Frame, dr: Drawings) {
  const { act, kit: { Box, Text, Button }, st, v } = c
  const { Svg, W } = d
  const { at, main } = st
  const { overview } = v
  // A row's drawing: crab, text and status mark side by side each its own image so the text changing each
  // second does not load the other two again. With `view`, the title is a Button laid over the text.
  const drawn = (a: AgentRun, alt: string, view = false) => (
    <Box key={view ? `row-${a.id}` : a.id} flexDirection="row">
      <Svg source={dr.crab(a)} alt={`${costumeOf(a)} crab`} width={CRAB_COL} height={66} />
      <Svg source={dr.agent(W, a, !view)} alt={alt} width={rowTextW(W)} height={66} />
      <Svg source={dr.mark(a)} alt={statusWord(a.status)} width={MARK_COL} height={66} />
      {view && (
        <Box position="absolute" top={0} left={6} right={0} alignItems="flex-start">
          <Button key={`view-${a.id}`} label={fitText(runTitle(a), 13, W - CRAB_COL - MARK_COL - 8)} plain onPress={() => act.open(a.agentId ?? '')} />
        </Box>
      )}
    </Box>
  )
  // A finished run as one short line, with the badges it earned; its other stats open under it on hover.
  const badgesOf = (a: AgentRun): string[] => (overview?.highlights.find(hl => hl.a === a)?.labels ?? []).map(badgeOf)
  const compactDrawing = (a: AgentRun, titled: boolean) =>
    memo.get(`cr${JSON.stringify([W, titled, a.id, a.description, a.status, a.costUsd, a.endedAt, badgesOf(a)])}`, () => compactRowSvg(W, a, at, badgesOf(a), titled))
  const compactRow = (a: AgentRun, alt: string) => {
    const view = Boolean(a.agentId)
    const labels = overview?.highlights.find(hl => hl.a === a)?.labels ?? []
    return (
      <Box key={`crow-${a.id}`} flexDirection="column">
        <Box key={`row-${a.id}`} flexDirection="row">
          <Svg source={compactDrawing(a, !view)} alt={labels.length ? `${labels.join(', ')} — ${alt}` : alt} width={W} height={COMPACT_H} />
          {view && (
            <Box position="absolute" top={0} left={4} right={0} alignItems="flex-start">
              <Button key={`view-${a.id}`} label={fitText(runTitle(a), 13, Math.max(0, compactTitleWidth(W, a, at, badgesOf(a)) - 8))} plain onPress={() => act.open(a.agentId ?? '')} />
            </Box>
          )}
        </Box>
        <Box flexDirection="column" display="none" hover={{ display: 'flex' }}>
          <Text dimColor wrap="truncate-end">{`   ${compactDetails(a, at)}`}</Text>
        </Box>
      </Box>
    )
  }
  const isCompactRow = (a: AgentRun) => a.status !== 'running'
  // What a row adds to the serialized tree: its three drawings, their alts and the elements around them.
  const rowCost = (a: AgentRun, view: boolean): number =>
    a !== main && isCompactRow(a)
      ? jsonChars(compactDrawing(a, !view)) + 4 * a.description.length + 900
      : jsonChars(dr.crab(a)) + jsonChars(dr.agent(W, a, !view)) + jsonChars(dr.mark(a)) + 3 * a.description.length + 600
  // A subagent's row: pressing its title opens its transcript in the app's main view.
  // Neither an Svg nor a Box takes a press, so the title is a Button laid over the row.
  const agentRow = (a: AgentRun, state: string) => {
    const alt = `${runTitle(a)}: ${modelName(a.model)}${a.status === 'failed' && a.failReason ? `, ${a.failReason}` : ''}, ${state}`
    return isCompactRow(a) ? compactRow(a, alt) : drawn(a, alt, Boolean(a.agentId))
  }
  // One line per agent past the budget: its title (opening its transcript) and its state in words.
  const liteRow = (a: AgentRun) => (
    <Box key={`lite-${a.id}`} flexDirection="row" gap={1}>
      {a.agentId ? (
        <Button key={`view-${a.id}`} label={fitText(runTitle(a), 13, W / 2)} plain onPress={() => act.open(a.agentId ?? '')} />
      ) : (
        <Text wrap="truncate-end">{fitText(runTitle(a), 13, W / 2)}</Text>
      )}
      <Text dimColor wrap="truncate-end">
        {`${STATUS_GLYPH[a.status]} ${roleLabel(a)} · ${runModel(a)} · ≈${fmtCost(a.costUsd)} · ${fmtRate(rateOf(a, at))} · ${fmtTime(elapsed(a, at))}${a.status === 'failed' && a.failReason ? ` · ${a.failReason}` : ''}`}
      </Text>
    </Box>
  )
  const plannedDrawing = (pl: Planned) => memo.get(`p${JSON.stringify([W, pl])}`, () => plannedSvg(W, pl))
  return { drawn, rowCost, agentRow, liteRow, plannedDrawing }
}
type Rows = ReturnType<typeof deskRows>

// The desktop pane: the header, then the collapsed strip or the full layout.
function drawDesktop(c: PaneCtx, Svg: SvgTag, bodyColumns: number) {
  const { kit: { Box } } = c
  const d = deskFrame(c, Svg, bodyColumns)
  const dr = drawingsOf(c.st)
  if (c.st.p.isCompact) return drawDeskCompact(c, d)
  const rows = deskRows(c, d, dr)
  const { working, plannedPart, finishedPart, spacer } = deskSections(c, d, rows)
  const cells = Math.ceil(d.W / 8)
  return (
    <Box flexDirection="column">
      {d.headerBlock}
      {d.deskControls}
      {d.isWide ? (
        <Box key="columns" flexDirection="row" columnGap={COLUMN_GAP} alignItems="flex-start">
          <Box key="col-left" flexDirection="column" width={cells}>
            {working}
            {plannedPart}
          </Box>
          <Box key="col-right" flexDirection="column" width={cells}>
            {finishedPart}
          </Box>
        </Box>
      ) : (
        <Box key="column" flexDirection="column">
          {working}
          {finishedPart}
          {plannedPart}
        </Box>
      )}
      {spacer}
    </Box>
  )
}

// Collapsed: every agent, the main session first, then the subagents in the order they started; planned tasks
// dim at the end, all as crabs of one strip.
function drawDeskCompact(c: PaneCtx, d: Frame) {
  const { kit: { Box }, s, st, v } = c
  const { Svg, W } = d
  const { list, p, main } = st
  const runs = [...(main ? [main] : []), ...byStart(list)]
  const icons = [...runs.map(stripIcon), ...v.planned.map(pl => ({ k: Object.hasOwn(COSTUMES, pl.role) ? pl.role : 'other', c: colorOf(pl.role || 'other'), status: 'planned', dim: true }))]
  // Past what one strip holds, the strip pages; the main session, first, is always on the first page.
  const room = compactRoom({ header: jsonChars(d.headStrip), details: p.isHeaderOpen ? jsonChars(d.headGrid) : 0, table: d.costTableChars })
  const key = JSON.stringify([W, room, icons])
  const starts = JSON.parse(memo.get(`scp${key}`, () => JSON.stringify(stripPages(W, icons, room)))) as number[]
  const page = Math.min(p.stripPage ?? 0, starts.length - 1)
  const from = starts[page] ?? 0
  const drawn = memo.get(`sc${page}:${key}`, () => JSON.stringify(stripSvg(W, icons.slice(from), room)))
  const { source, height, shown } = JSON.parse(drawn) as { source: string; height: number; shown: number }
  const pageRuns = runs.slice(from, from + shown)
  const strip = <Svg key="strip" source={source} alt={`${pageRuns.length} ${s.agentsCount}: ${stripAlt(pageRuns)}`} width={W} height={height} />
  return (
    <Box flexDirection="column">
      {d.headerBlock}
      {d.deskControls}
      {d.rolesToggle}
      {d.costTable}
      {strip}
      {pager(c, 'strip-pages', page, starts.length, from, shown, icons.length)}
    </Box>
  )
}

// The finished strip (or its list) past the rows drawn, paged to the room the layout left it: the page shown,
// its drawing, and the runs on it. Either pages past what the room holds, so every run is on one page.
function restPaging(c: PaneCtx, d: Frame, layout: Layout<AgentRun, Planned>, restIcons: ReturnType<typeof stripIcon>[], isListed: boolean) {
  const { p } = c.st
  const { rest } = c.v
  const { W } = d
  const { pageRoom, perList } = layout
  const restKey = JSON.stringify([W, pageRoom, restIcons])
  const restStarts: number[] = isListed
    ? listStarts(rest.length, perList)
    : restIcons.length
      ? (JSON.parse(memo.get(`sfp${restKey}`, () => JSON.stringify(stripPages(W, restIcons, pageRoom)))) as number[])
      : [0]
  const page = Math.min(p.stripPage ?? 0, restStarts.length - 1)
  const from = restStarts[page] ?? 0
  const strip = restIcons.length
    ? (JSON.parse(memo.get(`sf${page}:${restKey}`, () => JSON.stringify(stripSvg(W, restIcons.slice(from), pageRoom)))) as { source: string; height: number; shown: number })
    : null
  const shown = isListed ? Math.min(perList, rest.length - from) : (strip?.shown ?? 0)
  return { strip, runs: rest.slice(from, from + shown), pager: c.v.showStrip && rest.length > 0 ? pager(c, 'strip-pages', page, restStarts.length, from, shown, rest.length) : null }
}

// The full layout's parts: the running section, the planned tasks, the finished section and the end spacer,
// each drawn as far as the budget allows.
function deskSections(c: PaneCtx, d: Frame, rows: Rows) {
  const { act, kit: { Text, Button }, s, st, v } = c
  const { Svg, W, WH } = d
  const { p, main, usageAt } = st
  const { running, finished, planned, standouts, rest, overview, showChart, showStrip, usageMode, usageMetric, usageBack, usageRuns } = v
  const isListed = Boolean(p.isStripList) && showStrip && rest.length > 0
  const restIcons = showStrip && !isListed ? rest.map(stripIcon) : []
  const floorWanted =
    showStrip && rest.length > 0
      ? PAGER_COST + (isListed ? LIST_FLOOR * LITE_COST : Number(memo.get(`sfl${JSON.stringify([W, restIcons.slice(0, STRIP_FLOOR)])}`, () => String(stripRoom(W, restIcons.slice(0, STRIP_FLOOR))))))
      : 0
  const chart: ChartSource | null =
    showChart && finished.length > 0
      ? {
          start: () => usageOfCached(usageRuns, usageAt, usageMode, usageBack, usageMode === 'total' ? Math.max(24, Math.floor((W - 4) / 4)) : undefined, usageMetric),
          draw: u => memo.get(`us${JSON.stringify([W, u.mode, u.metric, u.start, u.end, u.cols, u.max, u.types, usageBack === 0])}`, () => usageSvg(W, u, usageBack === 0)),
          halve: cols => usageOfCached(usageRuns, usageAt, usageMode, usageBack, cols, usageMetric),
        }
      : null
  const layout = layoutDesktop({
    header: jsonChars(d.headStrip),
    details: p.isHeaderOpen ? jsonChars(d.headGrid) : 0,
    main: main ? rows.rowCost(main, false) : 0,
    running,
    standouts,
    planned,
    restCount: rest.length,
    isStripShown: showStrip,
    floorWanted,
    tableChars: d.costTableChars,
    chart,
    rowChars: a => rows.rowCost(a, Boolean(a.agentId)),
    plannedChars: pl => rows.plannedDrawing(pl).length,
  })
  const { full, lite, hasTable, usage, graph, hasGraph, shownPlanned, hidden } = layout
  const rested = restPaging(c, d, layout, restIcons, isListed)
  const stripList = isListed ? rested.runs : []
  const note = usageNote(c)
  const row = (a: AgentRun, state: string) => (full.has(a) ? rows.agentRow(a, state) : lite.has(a) ? rows.liteRow(a) : null)
  // A highlight is named only over a row the budget left room for.
  const shownHighlights = overview ? overview.highlights.filter(hl => full.has(hl.a) || lite.has(hl.a)) : []
  const spacerH = spacerHeight({
    hasGraph,
    isEmpty: v.isEmpty,
    hasHidden: hidden > 0,
    hasNote: note !== null,
    hasStripButton: rest.length > 0 && showStrip,
    hasRestPager: rested.pager !== null,
    stripList: stripList.length,
    lite: lite.size,
  })
  const runningColors = running.map(a => colorOf(roleOf(a)))
  const finishedCount = finished.reduce((n, a) => n + runCount(a), 0)
  const metricWord = usageMetric === 'cost' ? `, ${s.costMetric}` : usageMetric === 'tokens' ? `, ${s.tokensMetric}` : ''
  const usageScopeWord = st.isAllSessions ? `, ${st.others.sessions + 1} ${s.sessionsWord}` : ''
  const working = [
    d.rolesToggle,
    hasTable && d.costTable,
    main && rows.drawn(main, `${main.description}: ${modelName(main.model)}, ${main.status === 'running' ? s.isRunning : s.isIdle}`),
    v.isEmpty && (
      <Text key="empty" dimColor>
        {s.empty}
      </Text>
    ),
    running.length > 0 && d.section('h-run', `${s.running} · ${running.length}`, runningColors),
    ...running.map(a => row(a, s.isRunning)),
  ]
  const plannedPart = [
    planned.length > 0 && d.section('h-plan', `${s.planned} · ${planned.length}`),
    ...shownPlanned.map(pl => <Svg key={`plan-${pl.n}`} source={rows.plannedDrawing(pl)} alt={`${pl.n}. ${pl.title}: ${s.isPlanned}`} width={W} height={46} />),
    hidden > 0 && (
      <Text key="h-hidden" dimColor>
        {`+${hidden} ${s.hidden}`}
      </Text>
    ),
  ]
  const finishedPart = [
    finished.length > 0 && d.section('h-done', `${s.finished} · ${finishedCount}`),
    hasGraph && usageControls(c),
    hasGraph && usage && (
      <Svg
        key="usage"
        source={graph}
        alt={`${s.usage}, ${s[usage.mode]}${metricWord}${usageScopeWord}: ${usage.types.reduce((n, t) => n + t.runs, 0)} ${s.agentsCount}, ${s.maxWord} ${fmtMetric(chartTop(usage), usage.metric)}${usage.metric === 'agents' ? '' : `, ${s.evenSpread}`}`}
        width={W}
        height={usageHeight}
      />
    ),
    hasGraph && note,
    ...(overview?.rows.map(a => row(a, s.isFinished)) ?? []),
    ...shownHighlights.map(hl => row(hl.a, s.isFinished)),
    rested.strip && <Svg key="strip-done" source={rested.strip.source} alt={`${rested.runs.length} ${s.agentsCount}: ${stripAlt(rested.runs)}`} width={W} height={rested.strip.height} />,
    rest.length > 0 && showStrip && (
      <Button
        key="strip-list"
        label={`${p.isStripList ? '▾' : '▸'} ${s.listWord}`}
        plain
        onPress={() => act.patch(prev => ({ ...prev, isStripList: !prev.isStripList, stripPage: 0 }))}
      />
    ),
    ...stripList.map(rows.liteRow),
    rested.pager,
  ]
  const spacer = <Svg key="end-spacer" source={memo.get(`sp${WH}x${spacerH}`, () => svg(WH, spacerH, ''))} alt="end of the agents" width={WH} height={spacerH} />
  return { working, plannedPart, finishedPart, spacer }
}

// --- the terminal: the same content in text rows.

// An agent as three lines: its title and state, its role and model, and its context bar with the figures.
function terminalRow(c: PaneCtx, a: AgentRun, barW: number) {
  const { kit: { Box, Text }, s, st } = c
  const { at } = st
  const color = colorOf(roleOf(a))
  const ctx = ctxOf(a)
  const progress = progressOf(a)
  const model = runModel(a)
  const steps = a.stepTotal ? `${a.stepDone ?? 0}/${a.stepTotal}${a.stepNote ? ' ' + a.stepNote : ''} · ` : ''
  return (
    <Box key={a.id} flexDirection="column" marginBottom={1}>
      <Box flexDirection="row" gap={1}>
        <Text color={color}>▣</Text>
        <Text bold wrap="truncate-end">
          {runTitle(a)}
        </Text>
        <Text color={a.status === 'failed' ? 'red' : a.status === 'done' ? 'green' : color}>{STATUS_GLYPH[a.status]}</Text>
      </Box>
      <Text dimColor wrap="truncate-end">
        {'  '}
        {roleLabel(a)} · {model}
        {a.round > 1 ? ` · ${s.round} ${a.round}` : ''}
      </Text>
      {a.status === 'failed' && a.failReason ? (
        <Text color="red" wrap="truncate-end">
          {'  '}
          {a.failReason}
        </Text>
      ) : null}
      <Text wrap="truncate-end">
        {'  '}
        {progress === null ? <Text dimColor>{ctxBar(ctx, barW)}</Text> : <Text color={color}>{ctxBar(progress * 100, barW)}</Text>}
        <Text dimColor>
          {' '}
          {steps}{s.ctx} {ctx}% · {fmtTokens(a.contextTokens)} ≈{fmtCost(a.costUsd)} · {fmtRate(rateOf(a, at))} {fmtTime(elapsed(a, at))}
        </Text>
      </Text>
    </Box>
  )
}

// The types in the window, as many as ran, in the chart's colours.
const usageLegend = ({ kit: { Text } }: PaneCtx, u: UsageChart) => (
  <Text key="usage-legend" wrap="wrap">
    {u.types.map((t, i) => (
      <Text key={`lg-${t.role}`}>
        {i ? '  ' : ''}
        <Text color={t.color}>■</Text>
        <Text dimColor>{` ${roleWord(t.role)} ${legendFigure(t, u.metric)}`}</Text>
      </Text>
    ))}
  </Text>
)

// The usage chart as text lines: the line, its marks, its axis and legend, and the scope's note.
function terminalChart(c: PaneCtx, cols: number) {
  const { kit: { Text }, s, st, v } = c
  const { usageRuns, usageMode, usageMetric, usageBack } = v
  // The scale's gutter comes out of the line's width: measured on a first pass, its figure from the second.
  const chartOf = (w: number) => usageOfCached(usageRuns, st.usageAt, usageMode, usageBack, Math.max(8, w), usageMetric)
  const gutter = usageGutter(chartOf(cols - 2))
  const u = chartOf(cols - 2 - gutter)
  const lead = Math.max(gutter, usageGutter(u))
  const label = usageBack === 0 && usageMode !== 'total' ? s.now : axisLabel(u.end, u.mode, true)
  return [
    <Text key="usage-chart" wrap="truncate-end">
      <Text dimColor>{`${usageScale(u).padStart(lead - 1)} `}</Text>
      <Text color={ACCENT}>{usageText(u)}</Text>
    </Text>,
    <Text key="usage-marks" dimColor wrap="truncate-end">
      {usageMarks(u, usageBack === 0, lead)}
    </Text>,
    <Text key="usage-axis" dimColor wrap="truncate-end">
      {`${axisLabel(u.start, u.mode, usageBack > 0)} → ${label} · ${s.maxWord} ${fmtMetric(u.max, u.metric)}`}
    </Text>,
    usageLegend(c, u),
    usageNote(c),
  ]
}

// The terminal pane: a title and controls, the header's figures, the breakdown by role, then the agents
// (or, collapsed, one glyph each).
function drawTerminal(c: PaneCtx, bodyColumns: number) {
  const { act, kit: { Box, Text, Button }, s, st, v } = c
  const { list, p, main, at } = st
  const { running, finished, planned, everyone, t, crew, title, rest, overview, showChart, showStrip } = v
  const cols = Math.max(24, bodyColumns || 40)
  const barW = Math.max(6, Math.min(20, cols - 34))
  const row = (a: AgentRun) => terminalRow(c, a, barW)
  const toggleCost = (
    <Button
      key="cost"
      label={`${p.isCostOpen ? '▾' : '▸'} ${s.costByRole}`}
      plain
      onPress={() => act.patch(prev => ({ ...prev, isCostOpen: !prev.isCostOpen }))}
    />
  )
  // The breakdown: aligned columns with a bar of each role's share.
  const costLines = costRows(v.breakdown, t.cost).map((line, i) => (
    <Text key={`cost-${i}`} dimColor wrap="truncate-end">
      {`  ${line}`}
    </Text>
  ))
  const controls = (
    <Box key="controls" flexDirection="row" gap={2}>
      {toggleCompact(c)}
      {toggleCost}
    </Box>
  )
  return (
    <Box flexDirection="column">
      <Box flexDirection="row" justifyContent="space-between">
        <Text bold wrap="truncate-end">
          {title}
        </Text>
        {controls}
      </Box>
      {headerRows(t, sessionRate(everyone, at), averageRate(t), false, crew).map((r, i) => (
        <Text key={`hr-${i}`} wrap="truncate-end">
          {r.map((tl, j) => (
            <Text key={`hc-${j}`}>
              {j ? <Text dimColor> · </Text> : null}
              <Text dimColor>{tl.k} </Text>
              <Text bold>{tl.v}</Text>
            </Text>
          ))}
        </Text>
      ))}
      {costLines}
      {p.isCompact ? (
        <Text wrap="truncate-end">
          {[...(main ? [main] : []), ...byStart(list)].map(a => (
            <Text key={a.id} color={colorOf(roleOf(a))}>
              {STATUS_GLYPH[a.status]}{' '}
            </Text>
          ))}
          {planned.map(pl => (
            <Text key={`plan-${pl.n}`} dimColor>
              ◷{' '}
            </Text>
          ))}
        </Text>
      ) : (
        <Box flexDirection="column" marginTop={1}>
          {main && row(main)}
          {v.isEmpty && <Text dimColor>{s.empty}</Text>}
          {running.length > 0 && <Text dimColor>{'─'.repeat(Math.min(cols, 60))}</Text>}
          {running.length > 0 && <Text dimColor>{s.running} · {running.length}</Text>}
          {running.map(row)}
          {finished.length > 0 && <Text dimColor>{'─'.repeat(Math.min(cols, 60))}</Text>}
          {finished.length > 0 && <Text dimColor>{s.finished}</Text>}
          {usageControls(c)}
          {showChart && finished.length > 0 && terminalChart(c, cols)}
          {overview?.rows.map(row)}
          {overview?.highlights.map(hl => [
            ...highlightLines(hl).map((line, i) => (
              <Text key={`hl-${hl.a.id}-${i}`} wrap="truncate-end">
                <Text dimColor>{line}</Text>
                <Text bold>{runTitle(hl.a)}</Text>
              </Text>
            )),
            row(hl.a),
          ])}
          {rest.length > 0 && !showStrip && <Text dimColor>{`+${rest.length} ${s.hidden}`}</Text>}
          {rest.length > 0 && showStrip && (
            <Text wrap="wrap">
              {rest.map(a => (
                <Text key={`r-${a.id}`} color={a.status === 'failed' ? 'red' : colorOf(roleOf(a))}>
                  {STATUS_GLYPH[a.status]}{' '}
                </Text>
              ))}
            </Text>
          )}
          {planned.length > 0 && <Text dimColor>{s.planned} · {planned.length}</Text>}
          {planned.map(pl => {
            const role = pl.role || 'other'
            return (
              <Box key={`plan-${pl.n}`} flexDirection="column" marginBottom={1}>
                <Text dimColor wrap="truncate-end">
                  <Text color={colorOf(role)}>▢</Text> {pl.n}. {pl.title} ◷
                </Text>
                <Text dimColor wrap="truncate-end">
                  {'  '}
                  {roleWord(role)}
                  {pl.after.length ? ` · ${s.after} ${pl.after.join(', ')}` : ''}
                </Text>
              </Box>
            )
          })}
        </Box>
      )}
    </Box>
  )
}


export const register: Register = (on, options) => {
  // A session ending (an exit, a `/clear`, a resume of another) writes its copy now, under its own id.
  on('session.end', async ($, e, next) => {
    saveTimer?.cancel()
    saveTimer = undefined
    if (sessionId && e.sessionId === sessionId) await saveSnapshot($)
    return next(e)
  })

  on('session.start', async ($, e, next) => {
    const started = await next(e)
    // Scroll samples a development build kept; nothing reads them.
    void $.store.delete('calibration').catch(() => undefined)
    // A reload starts from nothing: no timer of the old module, no drawing kept.
    ticker?.timer.cancel()
    ticker = undefined
    hostTimer?.cancel()
    hostTimer = undefined
    recheckTimer?.cancel()
    recheckTimer = undefined
    heardAt.clear()
    inTool.clear()
    abortedAgents.clear()
    rowedAgents.clear()
    lastSaved = ''
    memo.reset()
    paneSurfaces.clear()
    band = undefined
    saveTimer?.cancel()
    saveTimer = undefined
    const before = sessionId
    try {
      sessionId = await $.session.id()
    } catch {
      sessionId = ''
    }
    sessionCwd = typeof e.cwd === 'string' ? projectKey(e.cwd) : ''
    otherSessions = null
    otherGeneration++
    // Each step below is guarded alone: one that fails must not leave the ticker, the tools or the command unset.
    await safely($, 'panel reset', async () => {
      // Another session in the same process (not a reload, which starts with no id) may open the pane again.
      if (before && sessionId !== before) await update($, panel, prev => ({ ...prev, autoOpened: [] }))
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
      archiveTimer?.cancel()
      resetArchiveScan()
      void discardArchived($)
      archiveTimer = $.clock.every(ARCHIVE_SCAN_MS, () => discardArchived($))
    })
    // What the panel's state says now: finished subagents, for the hook that mirrors them.
    await safely($, 'finished agents', async () => {
      const kept = await read($, agents)
      finishedAgents.clear()
      for (const a of kept) if (a.agentId && a.status !== 'running') finishedAgents.add(a.agentId)
    })
    await safely($, 'tool progress', () => $.tool.register({
      name: 'progress',
      description:
        'Report the progress of an orchestrated plan to the progress bar above the prompt and the agents panel. ' +
        'Call it after presenting the plan (title, total, tasks, phase "delegate"), each time a task is accepted (done), ' +
        'when switching phase or re-planning (tasks), and once at the end with finished: true. Fields left out keep their previous value. ' +
        'For the main session only: a call from a subagent is ignored (workers report with `step`).',
      inputSchema: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'Short name of the overall task, a few words.' },
          total: { type: 'integer', minimum: 0, description: 'Number of planned worker tasks.' },
          done: { type: 'integer', minimum: 0, description: 'Number of tasks accepted after review.' },
          phase: { type: 'string', enum: [...PHASES] },
          finished: { type: 'boolean', description: 'True once the flow is closed.' },
          tasks: {
            type: 'array',
            description:
              'The planned worker tasks in order, numbered from 1. Each title must equal the Agent tool `description` the task will be delegated with, so the panel can match runs to tasks.',
            items: {
              type: 'object',
              properties: {
                title: { type: 'string', description: 'A few words; reused verbatim as the Agent description.' },
                role: { type: 'string', enum: [...PROFILES], description: 'The profile the task will be delegated as; drawn in its costume.' },
                after: { type: 'array', items: { type: 'integer' }, description: 'Numbers of the tasks this one waits for.' },
              },
              required: ['title'],
            },
          },
        },
      },
    }))
    await safely($, 'tool step', () => $.tool.register({
      name: 'step',
      description:
        'For subagents: report progress on your own task to the agents panel. ' +
        'Right after reading the brief, call it with `total` (your plan in 3-8 steps) and `done: 0`; ' +
        'call it again as each step finishes. Cheap and silent: it only draws a bar.',
      inputSchema: {
        type: 'object',
        properties: {
          done: { type: 'integer', minimum: 0, description: 'Steps finished so far.' },
          total: { type: 'integer', minimum: 1, description: 'Steps planned; may change if the plan changes.' },
          note: { type: 'string', description: 'The step in progress, a few words.' },
        },
        required: ['done'],
      },
      // In every agent's tool list, not behind ToolSearch: workers do not go looking for it.
      isDeferred: false,
    }))
    await safely($, 'command', () => $.command.register({
      name: COMMAND,
      description: 'Show or hide the crew panel: the main session plus running, finished and planned subagents, with model, context, cost and time',
      argumentHint: 'open',
    }))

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
  })

  on('command.run', { command: COMMAND }, async ($, e) => {
    // `/crew open` opens the panel, or brings it forward from behind another tab, without toggling it.
    if ((e.args ?? '').trim() === 'open') {
      const at = await $.clock.now()
      await update($, now, () => at)
      await $.ui.open({ id: PANE, title: tr().pane })
      return { text: tr().opened }
    }
    const isOpen = await togglePane($)
    return { text: isOpen ? tr().opened : tr().closed }
  })

  // A subagent's tool call: while it is in flight (its permission prompt, a long command) the agent is at work,
  // whatever the engine's list says. A call from a finished agent means it is at work again: its row is running,
  // first under Running. Only those read the state; every other call is let go without a read.
  on('tool.call', async ($, e, next) => {
    const agentId = e.agentId
    if (!agentId) return next(e)
    const call = {}
    const calls = inTool.get(agentId) ?? new Set<object>()
    calls.add(call)
    inTool.set(agentId, calls)
    try {
      if (finishedAgents.has(agentId)) {
        await safely($, 'tool call', async () => {
          const at = await $.clock.now()
          finishedAgents.delete(agentId)
          heard(agentId, at)
          await markReused($, agentId, at, undefined, await adoptAgent($, agentId, at))
        })
      }
      return await next(e)
    } finally {
      const left = inTool.get(agentId)
      left?.delete(call)
      if (left?.size === 0) inTool.delete(agentId)
    }
  })

  on('tool.call', { tool: TOOL }, async ($, e) => {
    // The flow is the main session's: a call from a worker's loop carries its agentId
    // and changes nothing, or any subagent could rename, finish or reset the flow.
    if (e.agentId) return { result: 'ignored: only the main session reports the flow' }
    const input = parseProgress(e)
    const prev = await read($, flow)
    if (isNewFlow(prev, input) && input.title !== undefined) {
      // A new flow starts with a clean list; agents still running stay. What was kept for the rows let go goes too.
      const before = await read($, agents)
      const kept = await update($, agents, list => list.filter(a => a.status === 'running'))
      const left = new Set(kept.map(a => a.agentId))
      for (const a of before) if (a.agentId && !left.has(a.agentId)) forget(a.agentId)
      await syncTicker($)
    }
    const next = await update($, flow, p => merge(p, input))
    if (next && input.tasks?.length && options.autoOpen !== 'off') await autoOpen($, next.title)
    return { result: `ok: ${label(withWorking(next ?? blank(), await read($, agents)))}` }
  })

  // A worker's own progress: the call runs in the worker's loop, so agentId names it.
  on('tool.call', { tool: STEP_TOOL }, async ($, e) => {
    const input = parseStep(e)
    const agentId = e.agentId
    if (!agentId) return { result: 'ignored: only subagents report steps' }
    let matched = false
    await update($, agents, list =>
      list.map(a => {
        if (a.agentId !== agentId) return a
        matched = true
        const total = Math.max(0, Math.round(input.total ?? a.stepTotal ?? 0))
        const done = Math.max(0, Math.round(input.done ?? a.stepDone ?? 0))
        return { ...a, stepTotal: total, stepDone: total ? Math.min(total, done) : done, stepNote: input.note }
      }),
    )
    return { result: matched ? 'ok' : `ignored: no panel row for agent ${agentId}` }
  })

  // A message to a finished subagent resumes it with a new task: its row is renewed
  // before the send, as a resumed run may end before the call answers.
  on('tool.call', { tool: 'SendMessage' }, async ($, e, next) => {
    // The model's input: a text is taken as one, anything else (a structured message) is no task for the row.
    const input: Readonly<Record<string, unknown>> = { ...e }
    const text = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined)
    const to = typeof input.to === 'string' ? input.to.replace(/\s*\[[^\]]*\]$/, '').trim() : ''
    // The row this message resumes, renewed before the send (null when it resumes none).
    const row = await safely($, 'message', async (): Promise<AgentRun | null> => {
      const list = await read($, agents)
      if (!to || !list.some(a => a.agentId && a.status !== 'running')) return null
      let id = list.some(a => a.agentId === to) ? to : undefined
      if (!id) {
        try {
          id = (await $.agent.list()).find(l => l.id === to || l.name === to)?.id
        } catch {
          // No agent list from this host: the resume's own spawn renews the row.
        }
      }
      const found = id ? list.find(a => a.agentId === id) : undefined
      if (!found?.agentId || found.status === 'running') return null
      await markReused($, found.agentId, await $.clock.now(), { summary: text(input.summary), prompt: text(input.message) })
      return found
    })
    if (!row?.agentId) return next(e)
    const agentId = row.agentId
    // Refused, nothing resumed (or the send itself failed): the row is as it was.
    const restore = (): Promise<unknown> =>
      safely($, 'message restore', async () => {
        finishedAgents.add(agentId)
        await update($, agents, rows => rows.map(a => (a.id === row.id && a.status === 'running' ? row : a)))
        await syncTicker($)
      })
    try {
      const sent = await next(e)
      if (sent.deny !== undefined) await restore()
      return sent
    } catch (err) {
      await restore()
      throw err
    }
  })

  on('agent.spawn', async ($, e, next) => {
    // A resume renews its row before the run starts, as the run may end before the
    // spawn answers; a refused resume leaves it as it was.
    const resumed = e.resume?.agentId
    const before = resumed
      ? await safely($, 'resume', async () => {
          const row = (await read($, agents)).find(a => a.agentId === resumed)
          if (row) await markReused($, resumed, await $.clock.now(), { prompt: e.prompt })
          return row
        })
      : undefined
    if (resumed && before) {
      const restore = (): Promise<unknown> =>
        safely($, 'resume restore', async () => {
          if (before.status !== 'running') finishedAgents.add(resumed)
          await update($, agents, list => list.map(a => (a.id === before.id && a.status === 'running' && before.status !== 'running' ? before : a)))
          await syncTicker($)
        })
      try {
        const started = await next(e)
        if (started.deny !== undefined) await restore()
        return started
      } catch (err) {
        await restore()
        throw err
      }
    }
    if (resumed) {
      const started = await next(e)
      if (started.deny === undefined) {
        await safely($, 'resume adopt', async () => {
          await adoptAgent($, resumed, await $.clock.now(), e.prompt)
          await syncTicker($)
        })
      }
      return started
    }

    const started = await next(e)
    if (started.deny !== undefined) return started

    await safely($, 'spawn', async () => {
      const at = await $.clock.now()
      let isPriorDone = false
      await update($, agents, list => {
        const id = started.agentId ?? e.tool_use_id
        const round = 1 + list.filter(a => a.id !== id && norm(a.description) === norm(e.description) && e.description).length
        const run: AgentRun = {
          id,
          agentId: started.agentId,
          type: e.subagentType,
          role: roleOfSpawn(e.subagentType, e.prompt),
          description: e.description,
          model: started.model,
          status: 'running',
          startedAt: at,
          contextTokens: 0,
          contextMax: windowOf(started.model),
          inputTokens: 0,
          outputTokens: 0,
          costUsd: 0,
          steps: 0,
          round,
        }
        // The run may have been adopted already (its first step, its brief stored, heard before the spawn
        // answered): that row keeps what it counted and its state, and takes the spawn's name, role and type.
        const prior = list.find(a => a.id === run.id)
        isPriorDone = prior !== undefined && prior.status !== 'running'
        const row: AgentRun = prior
          ? { ...prior, type: run.type, role: run.role, description: run.description, round, model: prior.model || run.model, contextMax: prior.contextMax || run.contextMax, startedAt: Math.min(prior.startedAt, run.startedAt) }
          : run
        // Every row is kept: a cap dropped the oldest ones, their totals with them, and a reused one never showed running.
        return [...list.filter(a => a.id !== run.id), row]
      })
      if (started.agentId) {
        rowedAgents.add(started.agentId)
        if (isPriorDone) finishedAgents.add(started.agentId)
        else finishedAgents.delete(started.agentId)
        heard(started.agentId, at)
      }
      await update($, now, () => at)
      await syncTicker($)
      // `off` keeps the panel shut; `any` is the default, and the engine reads a value the option no longer lists as it.
      if (options.autoOpen !== 'off') await autoOpen($, 'any-agent')
    })
    return started
  })

  // A turn starts: the main loop's row walks while it runs, and a subagent's finished
  // row, its agent reused, is running again.
  on('turn.start', async ($, e, next) => {
    const started = await next(e)
    const agentId = e.agentId
    await safely($, 'turn start', async () => {
      const at = await $.clock.now()
      if (agentId !== undefined) heard(agentId, at)
      if (agentId === undefined) {
        await update($, root, (prev): AgentRun => ({ ...(prev ?? newRoot(at)), status: 'running' }))
        await update($, now, () => at)
        await syncTicker($)
      } else if (await adoptAgent($, agentId, at, e.text)) {
        await markReused($, agentId, at, undefined, true)
      } else if ((await read($, agents)).some(a => a.agentId === agentId && a.status !== 'running')) {
        await markReused($, agentId, at, { prompt: e.text })
      }
    })
    return started
  })

  // Each model request: live context, tokens and cost, of a subagent or of the main loop.
  on('turn.step', async function* ($, e, next) {
    const result = yield* next(e)
    const agentId = e.agentId
    const usage = result.usage
    if (!usage) return result
    await safely($, 'turn step', async () => {
      if (!agentId) {
        const model = usage.model || e.model
        const at = await $.clock.now()
        await update($, root, prev => {
          const r = prev ?? newRoot(at)
          return {
            ...r,
            model,
            effort: typeof e.effort === 'string' ? e.effort : r.effort,
            // The input side, as the status line counts the window (SessionContextUsage.tokens).
            contextTokens: inputOf(usage),
            contextMax: r.contextMax || windowOf(model),
            inputTokens: (r.inputTokens || 0) + inputOf(usage),
            outputTokens: (r.outputTokens || 0) + (usage.output_tokens || 0),
            rate: sampled(r, at, usage.output_tokens || 0),
            costUsd: r.costUsd + costOf(model, usage, true),
            steps: r.steps + 1,
          }
        })
        await touchNow($, at)
        return
      }

      const model = usage.model || e.model
      const at = await $.clock.now()
      heard(agentId, at)
      await adoptAgent($, agentId, at)
      // A step of a finished agent whose turn's start went unheard: running again, first under Running, as a
      // turn's start would have put it.
      if (finishedAgents.has(agentId)) {
        finishedAgents.delete(agentId)
        await update($, agents, list => renew(list, agentId, at))
      }
      const stepped = await update($, agents, list =>
        list.map((a): AgentRun =>
          a.agentId !== agentId
            ? a
            : {
                ...a,
                model,
                effort: typeof e.effort === 'string' ? e.effort : a.effort,
                status: 'running',
                endedAt: undefined,
                contextTokens: inputOf(usage) + (usage.output_tokens || 0),
                contextMax: windowOf(model),
                inputTokens: (a.inputTokens || 0) + inputOf(usage),
                outputTokens: (a.outputTokens || 0) + (usage.output_tokens || 0),
                rate: sampled(a, at, usage.output_tokens || 0),
                costUsd: a.costUsd + costOf(model, usage, true),
                steps: a.steps + 1,
              },
        ),
      )
      await touchNow($, at)
      await syncTicker($, stepped)
    })
    return result
  })

  // Each row a subagent's conversation keeps (its reply, a tool call's result, a message sent to it):
  // a row of a finished subagent means it was reused: its row is running again. Any other agent's rows
  // are let go without a state read.
  on('session.append', async ($, e, next) => {
    const stored = await next(e)
    const agentId = e.agentId
    if (!agentId || stored.deny !== undefined) return stored
    // A new input for an agent that is finished, or that has no row: it is at work again. Only these doors
    // read the state; every other row is let go without one.
    if (REUSE_DOORS.has(e.door)) {
      await safely($, 'appended row', async () => {
        if (!finishedAgents.has(agentId) && (await read($, agents)).some(a => a.agentId === agentId && a.status === 'running')) return
        const at = await $.clock.now()
        // The row carries the new task's brief.
        const content = e.message.content as unknown
        const text = Array.isArray(content) ? content.map(b => (b as { text?: unknown }).text).find(t => typeof t === 'string') : content
        const prompt = typeof text === 'string' ? text : undefined
        await markReused($, agentId, at, { prompt }, await adoptAgent($, agentId, at, prompt))
      })
    }
    return stored
  })

  on('turn.complete', async ($, e, next) => {
    await safely($, 'turn complete', async () => {
      const agentId = e.agentId
      if (agentId) {
        const at = await $.clock.now()
        // A turn ended, but the engine may hold the agent's loop on work it owns (a background command, an Agent
        // call, a plan's approval): it is still at work, and its row stays running until the list says it ended.
        // Not for a teammate, whose listed status may be stale, nor after an interruption.
        const host = e.reason === 'aborted' ? undefined : (await hostAgents($))?.find(h => h.id === agentId)
        const isHeld = host !== undefined && !isTeammate(host) && host.status === 'waiting'
        // The turn is over: a tool call it left unanswered (a permission prompt cancelled) no longer holds the row.
        inTool.delete(agentId)
        if (isHeld) heard(agentId, at)
        else finishedAgents.add(agentId)
        // An interrupted run is woken by an event of its own, not by a list that may not have caught up.
        if (e.reason === 'aborted') abortedAgents.add(agentId)
        // A row follows its events alone; its conversation is not read.
        await update($, agents, list =>
          list.map((a): AgentRun => {
            if (a.agentId !== agentId) return a
            // A run whose steps went unseen still gets the turn's own sum, added to the
            // turns before it when the agent was reused.
            const fallback = a.steps === 0 && e.usage
            return {
              ...a,
              ...(isHeld
                ? {}
                : e.reason === 'answer'
                  ? { status: 'done' as AgentRun['status'], endedAt: at, failReason: undefined }
                  : {
                      status: 'failed' as AgentRun['status'],
                      endedAt: at,
                      failReason: failReasonOf(e.reason, e.answer, e.reason === 'refusal' ? e.refusal : undefined),
                    }),
              ...(fallback && e.usage
                ? {
                    model: e.usage.model || a.model,
                    inputTokens: (a.inputTokens || 0) + inputOf(e.usage),
                    outputTokens: (a.outputTokens || 0) + (e.usage.output_tokens || 0),
                    costUsd: a.costUsd + costOf(e.usage.model || a.model, e.usage, false),
                  }
                : {}),
            }
          }),
        )
        await update($, now, () => at)
        await syncTicker($)
        recheck($, at)
      } else {
        // The main loop's turn ended: its row rests until the next prompt.
        const at = await $.clock.now()
        await update($, root, (prev): AgentRun => ({ ...(prev ?? newRoot(at)), status: 'idle' }))
        await update($, now, () => at)
        await syncTicker($)
      }
    })
    // A turn is over: write the copy now rather than after the usual wait, as the process may end next.
    saveTimer?.cancel()
    await saveSnapshot($)
    return next(e)
  })

  // Every change to the panel's state is copied to the store a moment later.
  on('state.set', { plugin: 'the-crew' }, async ($, e, next) => {
    const set = await next(e)
    if (SAVED_KEYS.has(e.key)) await safely($, 'save timer', async () => scheduleSave($))
    return set
  })

  // The engine's own measure of the main session after each main-thread turn
  // (SessionMeasureInput): its live window's fill and size replace the step's estimate.
  on('session.measure', async ($, e, next) => {
    const measured = await next(e)
    await safely($, 'measure', async () => {
      const at = await $.clock.now()
      await update($, root, prev => withContext(prev ?? newRoot(at), e.context))
    })
    return measured
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const ui = $.ui.resolve(e)
    const isDesktop = e.surface === 'desktop' && 'Svg' in ui
    const st = await readPane($, options, { surface: e.surface, isDesktop })
    const act: PaneActions = { patch: change => update($, panel, change), open: agentId => openThread($, agentId) }
    const c: PaneCtx = { act, kit: ui, s: tr(), st, v: deriveView(st, options) }
    memo.begin()
    if (e.surface === 'desktop' && 'Svg' in ui) return drawDesktop(c, ui.Svg, e.props.bodyColumns)
    return drawTerminal(c, e.props.bodyColumns)
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const stored = await read($, flow)
    if (stored === null || e.props.hasSurvey) return next(e)
    // Draw this row with the other mods' bands beneath it. Claude Code's own placeholder ({ type: 'engine' }) is
    // never nested: the desktop drops a band that nests it.
    const drawn = await Promise.resolve(next(e)).catch(() => null)
    const below = drawn && typeof drawn === 'object' && (drawn as { type?: string }).type !== 'engine' ? drawn : null

    const ui = $.ui.resolve(e)
    const { Box, Text, Button } = ui
    const list = await read($, agents)
    // The band's running count is the subagents at work now, as the panel's Running section counts them.
    const f = withWorking(stored, list)
    const crew = list.length + plannedOf(f, list).length
    const isWorking = f.running > 0
    const crewButton = (
      <Button key="crew-agents" label={`×${crew}`} plain onPress={async () => {
        await togglePane($)
      }} />
    )
    const percent = `${Math.round(ratio(f) * 100)}%`
    const dismiss = (
      <Button
        key="crew-dismiss"
        label="✕"
        plain
        role="dismiss"
        onPress={() => update($, flow, () => null)}
      />
    )

    // The terminal's element table is completed with an `Svg` that draws nothing: test the surface too.
    if (e.surface !== 'terminal' && 'Svg' in ui) {
      const { Svg } = ui
      // About 8 CSS px per reported column; the rest is the count, the dismiss
      // and their gaps. No floor above the slot: a row wider than it would wrap.
      const width = Math.max(180, Math.min(1600, (e.props.bodyColumns || 100) * 8 - 96))
      return (
        <Box flexDirection="column">
          <Box flexDirection="row" alignItems="center" gap={1}>
            <Svg source={bandDrawing(f, width, isWorking, await bandClock($))} alt={`${f.title}: ${label(f)}, ${percent}`} width={width} height={H} />
            {crewButton}
            {dismiss}
          </Box>
          {below}
        </Box>
      )
    }

    const cols = e.props.bodyColumns || 100
    const titleW = Math.max(8, Math.min(30, f.title.length + 2, Math.floor(cols / 3)))
    const width = Math.max(6, Math.min(40, cols - titleW - 32))
    return (
      <Box flexDirection="column">
        <Box flexDirection="row" gap={2}>
          <Box width={titleW} flexShrink={0}>
            <Text color={f.isFinished ? DONE : ACCENT}>● </Text>
            <Text wrap="truncate-end">{f.title}</Text>
          </Box>
          <Text color={f.isFinished ? DONE : ACCENT}>{barText(f, width)}</Text>
          <Text bold>{label(f)}</Text>
          <Text dimColor>{percent}</Text>
          <Text color={CLAY}>▣</Text>
          {crewButton}
          {dismiss}
        </Box>
        {below}
      </Box>
    )
  })
}
