import { atom, read, update } from 'claude-code'
import type { AgentInfo, AgentStatus as HostStatus, EngineInterface, Register, SessionContextUsage, SessionMessage, SessionUsage, Timer } from 'claude-code'

import type { AgentRun, Flow, Panel } from '../types'

import { INDEX_KEY, fitSnapshot, hasTelemetry, jsonBytes, projectKey, promote, readIndex, reviveSnapshot, snapshotKey, touchIndex } from './keep.ts'
import { recordRoots, resetArchiveScan, scanArchived } from './archive.ts'
import type { Snapshot } from './keep.ts'
import { CLAY, COSTUMES, crab, colorOf } from './crabs.ts'
import { PROFILES, PROFILE_TAG, ROOT_ID, averageRate, byStart, clip, costOf, costumeOf, ctxOf, elapsed, fitText, fmtCost, fmtRate, fmtTime, fmtTokens, isFolded, jsonChars, modelName, norm, progressOf, rateOf, roleLabel, roleOf, roleOfSpawn, runModel, sampled, sessionRate, statusWord, roleWord, totals, tr, windowOf, withIdle } from './format.ts'
import type { Usage } from './format.ts'
import { CRAB_COL, DESKTOP_MS, LITE_COST, LITE_KEPT, MARK_COL, PANE_GUTTER, STATUS_GLYPH, TREE_CHARS, agentCrabSvg, agentMarkSvg, agentSvg, COMPACT_H, SECTION_H, badgeOf, compactDetails, compactRowSvg, costByRole, costLine, costRows, costTableHeight, costTableSvg, crewStats, ctxBar, headerHeight, headerLines, headerRows, headerStripHeight, headerStripSvg, headerSvg, sectionSvg, highlightLines, overviewOf, rowTextW, svg } from './draw.ts'
import { ACCENT, DONE, H, PHASES, barText, blank, isNewFlow, label, merge, plannedOf, plannedSvg, ratio, rowSvg, withWorking } from './flow.ts'
import type { Planned, ProgressInput } from './flow.ts'
import { USAGE_COLS, axisLabel, usageHeight, usageOf, usageSvg, usageText, usageScale, usageGutter, usageMarks, fmtMetric, legendFigure } from './usage.ts'
import type { UsageChart, UsageWindow, UsageMetric } from './usage.ts'
import { stripAlt, stripIcon, stripPages, stripRoom, stripSvg } from './strip.ts'

// the-crew: a fork of johnnyvizz's savvy-progress (MIT) that adds the main
// session's own row and a costume per workflow profile. Every namespace below
// (state keys, pane, command, tools) is its own, so both mods can load together.
const flow = atom({ plugin: 'the-crew', key: 'flow' } as const, null)
const agents = atom({ plugin: 'the-crew', key: 'agents' } as const, [])
const panel = atom({ plugin: 'the-crew', key: 'panel' } as const, {
  isCompact: false,
  usageBack: 0,
  autoOpenedFor: '',
  viewing: '',
})
const now = atom({ plugin: 'the-crew', key: 'now' } as const, 0)
// The main session's own usage, drawn as the panel's pinned first row.
const root = atom({ plugin: 'the-crew', key: 'root' } as const, null)
// Counts the rows the viewed subagent's conversation has kept: the open thread reads it, so a new row redraws the pane.
const threadRows = atom({ plugin: 'the-crew', key: 'threadRows' } as const, 0)

const TOOL = 'mcp__the-crew__progress'
const STEP_TOOL = 'mcp__the-crew__step'
const COMMAND = 'crew'
const PANE = 'crew-agents'
// The usage chart's controls: its window and paging, its metric, its scope, a row each.
// From this many columns the desktop pane lays its agents in two columns, COLUMN_GAP cells apart.
const WIDE_COLUMNS = 112
const COLUMN_GAP = 2
// What those controls add to the tree, at most.
const USAGE_CONTROLS_COST = 1500
// What a strip's page controls add to the tree, at most: kept out of the room the page itself takes.
const PAGER_COST = 800
// What the rows above the finished strip leave it, at least: room for its first STRIP_FLOOR crabs, or, listed,
// LIST_FLOOR rows. Many running agents would otherwise leave a crab or two a page.
const STRIP_FLOOR = 24
const LIST_FLOOR = 6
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
const failReasonOf = (reason: string, answer: string, refusal?: { category: string | null; explanation: string | null }): string => {
  const s = tr()
  const word = reason === 'aborted' ? s.interrupted : reason === 'refusal' ? s.refused : s.apiError
  const detail = reason === 'refusal' ? (refusal?.explanation || refusal?.category || '') : lastLine(answer)
  return detail ? `${word}: ${clip(detail.replace(/\s+/g, ' '), 160)}` : word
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

// A thread in the pane: its newest messages, each cut to THREAD_TEXT (the brief to BRIEF_TEXT), as many as
// fit what the tree budget leaves, spent newest first.
const THREAD_TEXT = 4000
const BRIEF_TEXT = 1200

// A run of tool calls in a thread is one line, as the main transcript groups them: "Read 3 files, ran 2 commands".
const TOOL_GROUPS: [RegExp, (n: number) => string][] = [
  [/^Read$/, n => `read ${n} file${n > 1 ? 's' : ''}`],
  [/^(Edit|MultiEdit|Write|NotebookEdit)$/, n => `edited ${n} file${n > 1 ? 's' : ''}`],
  [/^(Bash|PowerShell)$/, n => `ran ${n} command${n > 1 ? 's' : ''}`],
  [/^(Grep|Glob)$/, n => `searched ${n} pattern${n > 1 ? 's' : ''}`],
  [/^(WebFetch|WebSearch)$/, n => `looked up ${n} page${n > 1 ? 's' : ''}`],
  [/^(Agent|Task)$/, n => `started ${n} agent${n > 1 ? 's' : ''}`],
]

const toolSummary = (tools: readonly string[]): string => {
  const counts = new Map<string, { n: number; say: (n: number) => string }>()
  for (const tool of tools) {
    const name = tool.startsWith('mcp__') ? tool.split('__').slice(2).join('__') || tool : tool
    const group = TOOL_GROUPS.find(([re]) => re.test(name))
    const key = group ? group[0].source : name
    const say = group ? group[1] : (n: number) => (n > 1 ? `${name} ×${n}` : name)
    counts.set(key, { n: (counts.get(key)?.n ?? 0) + 1, say })
  }
  const line = [...counts.values()].map(c => c.say(c.n)).join(', ')
  return line.charAt(0).toUpperCase() + line.slice(1)
}

// A thread as the transcript reads: each message's words, and each run of tool calls between them as one
// summary line. A tool result carries no words of its own and is left out.
type ThreadItem = { kind: 'text'; isUser: boolean; text: string } | { kind: 'tools'; tools: string[] }

const threadItems = (messages: readonly SessionMessage[]): ThreadItem[] => {
  const items: ThreadItem[] = []
  let isFirstUser = true
  for (const m of messages) {
    if (m.text.trim()) {
      const isUser = m.role === 'user'
      items.push({ kind: 'text', isUser, text: clip(m.text.trim(), isUser && isFirstUser ? BRIEF_TEXT : THREAD_TEXT) })
      if (isUser) isFirstUser = false
    }
    if (m.toolUses.length === 0) continue
    const last = items[items.length - 1]
    if (last?.kind === 'tools') last.tools.push(...m.toolUses.map(u => u.tool))
    else items.push({ kind: 'tools', tools: m.toolUses.map(u => u.tool) })
  }
  return items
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

// A subagent's thread as last fetched; `version` says which events it was fetched after.
type Thread = { version: number; found: SessionMessage[] | { deny: string } }

// Opens the agents pane, or closes it when it is up; true when it ends up open.
// Moves the pane's window; a pane that cannot be scrolled (no surface, a test)
// still shows what it holds, so a refusal or a throw is let go.
async function scrollPane($: EngineInterface, to: 'start' | 'end'): Promise<void> {
  try {
    await $.ui.scroll({ in: PANE, to })
  } catch {
    // Nothing to move.
  }
}

// A thread opens on its newest message and keeps up with the ones that follow,
// as the pane's end does until the person scrolls away from it.
// The agent whose thread is open ('' for none), kept apart from the panel's state so a row stored for
// any other agent is let go without a read.
let viewingAgent = ''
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
  heardAt.delete(agentId)
  inTool.delete(agentId)
  abortedAgents.delete(agentId)
}

// Pressing a run's name puts its transcript in the app's main view, as picking it from the tasks list does. Only
// where the app will not (no transcript for it in the tasks list, a surface that draws none) is the thread drawn
// in the pane in place of the agents.
async function openThread($: EngineInterface, id: string, agentId: string, refresh: () => void): Promise<void> {
  if (agentId) {
    try {
      const shown = await $.ui.view({ agentId })
      if (!shown.deny) return
    } catch {
      // A host without the view: draw the thread in the pane.
    }
  }
  viewingAgent = agentId
  refresh()
  await update($, panel, prev => ({ ...prev, viewing: id }))
  await scrollPane($, 'end')
}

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
  const p = await read($, panel)
  if (p.autoOpenedFor === key) return
  await update($, panel, prev => ({ ...prev, autoOpenedFor: key }))
  void $.ui.open({ id: PANE, title: tr().pane })
}

const memo = makeMemo()
// Per agent: how many events changed its thread, and the thread as fetched at some count.
const threadVersion = new Map<string, number>()
const threads = new Map<string, Thread>()
const touchThread = (agentId: string | undefined): void => {
  if (agentId) threadVersion.set(agentId, (threadVersion.get(agentId) ?? 0) + 1)
}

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
type OtherSessions = { runs: AgentRun[]; sessions: number; folded: number }
let otherSessions: OtherSessions | null = null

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
async function writeSnapshot($: EngineInterface, snapshot: Snapshot): Promise<void> {
  const bytes = jsonBytes(snapshot)
  const { index, dropped } = touchIndex(await $.store.get(INDEX_KEY), sessionId, bytes)
  for (const id of dropped) await $.store.delete(snapshotKey(id))
  const others = index.slice(1)
  for (;;) {
    try {
      await $.store.set(snapshotKey(sessionId), snapshot)
      await $.store.set(INDEX_KEY, [index[0], ...others])
      return
    } catch (err) {
      const oldest = others.pop()
      if (!oldest) throw err
      await $.store.delete(snapshotKey(oldest.id))
    }
  }
}

// Copies left behind by an index that lost them (a write cut short, an older version): let go, so they
// never count against the store's cap unseen.
async function sweepStore($: EngineInterface): Promise<void> {
  const known = new Set(readIndex(await $.store.get(INDEX_KEY)).map(e => snapshotKey(e.id)))
  for (const key of await $.store.keys()) if (key.startsWith('session:') && !known.has(key)) await $.store.delete(key)
}

// A session opened again goes first in the index, so one in use is the last to be dropped, however old.
async function promoteSession($: EngineInterface): Promise<void> {
  const index = promote(await $.store.get(INDEX_KEY), sessionId)
  if (index) await $.store.set(INDEX_KEY, index)
}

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
    const archived = await scanArchived($, roots)
    archived.delete(sessionId)
    if (archived.size === 0) return
    const index = readIndex(await $.store.get(INDEX_KEY))
    const kept = index.filter(e => !archived.has(e.id))
    for (const e of index) if (archived.has(e.id)) await $.store.delete(snapshotKey(e.id))
    if (kept.length !== index.length) await $.store.set(INDEX_KEY, kept)
  } catch {
    // Tried again at the next scan.
  } finally {
    isScanning = false
  }
}

async function saveSnapshot($: EngineInterface): Promise<void> {
  saveTimer = undefined
  if (!sessionId) return
  try {
    const p: Panel = await read($, panel)
    const project = await projectRoot($)
    const snapshot: Snapshot = {
      shape: 2,
      savedAt: await $.clock.now(),
      flow: await read($, flow),
      agents: await read($, agents),
      root: await read($, root),
      panel: { isCompact: p.isCompact, viewing: p.viewing ?? '' },
      ...(project ? { cwd: project } : {}),
    }
    // A session with nothing on its panel takes no place in the store, so it never pushes a busy one out.
    if (!hasTelemetry(snapshot)) return
    await writeSnapshot($, fitSnapshot(snapshot))
  } catch {
    // The store is a convenience: a refusal leaves the panel, and the previous copy, as they are.
  }
}

const scheduleSave = ($: EngineInterface): void => {
  if (sessionId && !saveTimer) saveTimer = $.clock.after(SAVE_MS, () => void saveSnapshot($))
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

async function syncTicker($: EngineInterface): Promise<void> {
  const isAgentBusy = (await read($, agents)).some(a => a.status === 'running')
  if (isAgentBusy && !hostTimer) hostTimer = $.clock.every(HOST_MS, () => void reconcileHost($))
  if (!isAgentBusy && hostTimer) {
    hostTimer.cancel()
    hostTimer = undefined
  }
  const isDesktop = paneSurfaces.size > 0 && [...paneSurfaces].every(s => s === 'desktop')
  const ms = isAgentBusy || (await read($, root))?.status === 'running' ? (isDesktop ? DESKTOP_MS : FAST_MS) : 0
  if (ticker?.ms === ms) return
  ticker?.timer.cancel()
  ticker = ms ? { ms, timer: $.clock.every(ms, () => void tick($)) } : undefined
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
    const missing = trusted(host).filter(h => isHostWorking(h.status) && !list.some(a => a.agentId === h.id))
    return missing.length ? [...settled, ...missing.map(h => newRun(h.id, at, h))] : settled
  }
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
      const t = await $.clock.now()
      if (t < recheckDue) return wait(recheckDue - t)
      recheckTimer = undefined
      await reconcileHost($)
    })
  }
  wait(RECHECK_MS)
}

// Ticks the running clocks (agents', and the main session's mid-turn).
async function tick($: EngineInterface): Promise<void> {
  const at = await $.clock.now()
  if (await isBusy($)) await update($, now, () => at)
  await syncTicker($)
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
  if ((await read($, agents)).some(a => a.agentId === agentId)) return false
  const host = await hostAgents($)
  const info = host?.find(l => l.id === agentId)
  if (host && !info) return false
  const run = newRun(agentId, at, info, prompt)
  await update($, agents, list => (list.some(a => a.agentId === agentId) ? list : [...list, run]))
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

// CALIBRATION (dev build only, removed before release): what the desktop pane reports as it scrolls, next
// to the height the panel drew, so its scroll unit can be measured. Kept under `calibration` in the store.
let lastDrawn: { gridH: number; offset: number; bodyRows: number; columns: number } | undefined
const samples: unknown[] = []
async function sample($: EngineInterface, kind: string, data: Record<string, unknown>): Promise<void> {
  samples.push({ kind, at: await $.clock.now(), ...data, drawn: lastDrawn })
  if (samples.length > 60) samples.splice(0, samples.length - 60)
  try {
    await $.store.set('calibration', samples)
  } catch {
    // Not needed for the panel.
  }
}

export const register: Register = (on, options) => {
  on('ui.scroll', async ($, e, next) => {
    const moved = await next(e)
    const s = e as unknown as { requestId?: string; offset: number; by: number; bodyRows: number; contentRows: number; origin: { kind: string } }
    if (s.requestId === PANE) void sample($, 'scroll', { offset: s.offset, by: s.by, bodyRows: s.bodyRows, contentRows: s.contentRows, origin: s.origin.kind, answered: moved })
    return moved
  })

  on('session.start', async ($, e, next) => {
    const started = await next(e)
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
    memo.reset()
    threads.clear()
    paneSurfaces.clear()
    band = undefined
    saveTimer?.cancel()
    saveTimer = undefined
    try {
      sessionId = await $.session.id()
    } catch {
      sessionId = ''
    }
    sessionCwd = typeof e.cwd === 'string' ? projectKey(e.cwd) : ''
    otherSessions = null
    // A panel with nothing on it yet starts collapsed when `startCollapsed` says so, else as it is; a resumed copy then sets its own.
    if (options.startCollapsed === 'on' && (await read($, agents)).length === 0 && (await read($, root)) === null) {
      await update($, panel, prev => ({ ...prev, isCompact: true }))
    }
    // A new session's strips open on their first page.
    await update($, panel, prev => (prev.stripPage ? { ...prev, stripPage: 0 } : prev))
    await loadSnapshot($)
    try {
      await promoteSession($)
      await sweepStore($)
    } catch {
      // A store that cannot be listed is swept next time.
    }
    archiveTimer?.cancel()
    resetArchiveScan()
    void discardArchived($)
    archiveTimer = $.clock.every(ARCHIVE_SCAN_MS, () => void discardArchived($))
    // What the panel's state says now: finished subagents and the open thread, for the hooks that mirror them.
    const kept = await read($, agents)
    finishedAgents.clear()
    for (const a of kept) if (a.agentId && a.status !== 'running') finishedAgents.add(a.agentId)
    const open = (await read($, panel)).viewing
    viewingAgent = kept.find(a => a.id === open)?.agentId ?? ''
    await $.tool.register({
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
    })
    await $.tool.register({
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
    })
    await $.command.register({
      name: COMMAND,
      description: 'Show or hide the crew panel: the main session plus running, finished and planned subagents, with model, context, cost and time',
      argumentHint: 'open',
    })

    // The main session's row: when the session began, and its live window, as the
    // status line has them (SessionUsage). A reload keeps the counts already made.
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

    // What the engine has at work now: a reload or a resume finds its agents as they stand.
    await reconcileHost($)
    await syncTicker($)
    // Once per session: a hot reload after the person closed the panel does not reopen it.
    if (options.openAtStart !== 'off') await autoOpen($, 'session-start')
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
        finishedAgents.delete(agentId)
        const at = await $.clock.now()
        heard(agentId, at)
        if (!(await adoptAgent($, agentId, at))) await update($, agents, list => renew(list, agentId, at))
        await update($, now, () => at)
        await syncTicker($)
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
    const input = e as unknown as ProgressInput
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
    const input = e as unknown as { done?: number; total?: number; note?: string }
    const agentId = e.agentId
    if (!agentId) return { result: 'ignored: only subagents report steps' }
    let matched = false
    await update($, agents, list =>
      list.map(a => {
        if (a.agentId !== agentId) return a
        matched = true
        const total = Math.max(0, Math.round(input.total ?? a.stepTotal ?? 0))
        const done = Math.max(0, Math.round(input.done ?? a.stepDone ?? 0))
        return { ...a, stepTotal: total, stepDone: total ? Math.min(total, done) : done, stepNote: input.note?.trim() || undefined }
      }),
    )
    return { result: matched ? 'ok' : `ignored: no panel row for agent ${agentId}` }
  })

  // A message to a finished subagent resumes it with a new task: its row is renewed
  // before the send, as a resumed run may end before the call answers.
  on('tool.call', { tool: 'SendMessage' }, async ($, e, next) => {
    const input = e as unknown as { to?: unknown; summary?: string; message?: string }
    const to = typeof input.to === 'string' ? input.to.replace(/\s*\[[^\]]*\]$/, '').trim() : ''
    const list = await read($, agents)
    if (!to || !list.some(a => a.agentId && a.status !== 'running')) return next(e)
    let id = list.some(a => a.agentId === to) ? to : undefined
    if (!id) {
      try {
        id = (await $.agent.list()).find(l => l.id === to || l.name === to)?.id
      } catch {
        // No agent list from this host: the resume's own spawn renews the row.
      }
    }
    const row = id ? list.find(a => a.agentId === id) : undefined
    if (!row || row.status === 'running') return next(e)
    const at = await $.clock.now()
    finishedAgents.delete(row.agentId as string)
    heard(row.agentId as string, at)
    await update($, agents, rows => renew(rows, row.agentId as string, at, { summary: input.summary, prompt: input.message }))
    await update($, now, () => at)
    await syncTicker($)
    const sent = await next(e)
    // Refused, nothing resumed: the row is as it was.
    if (sent.deny !== undefined) {
      await update($, agents, rows => rows.map(a => (a.id === row.id && a.status === 'running' ? row : a)))
      await syncTicker($)
    }
    return sent
  })

  on('agent.spawn', async ($, e, next) => {
    // A resume renews its row before the run starts, as the run may end before the
    // spawn answers; a refused resume leaves it as it was.
    const resumed = e.resume?.agentId
    const before = resumed ? (await read($, agents)).find(a => a.agentId === resumed) : undefined
    if (resumed && before) {
      const at = await $.clock.now()
      finishedAgents.delete(resumed)
      heard(resumed, at)
      await update($, agents, list => renew(list, resumed, at, { prompt: e.prompt }))
      await update($, now, () => at)
      await syncTicker($)
      const started = await next(e)
      if (started.deny !== undefined) {
        await update($, agents, list => list.map(a => (a.id === before.id && a.status === 'running' && before.status !== 'running' ? before : a)))
        await syncTicker($)
      }
      return started
    }
    if (resumed) {
      const started = await next(e)
      if (started.deny === undefined) {
        await adoptAgent($, resumed, await $.clock.now(), e.prompt)
        await syncTicker($)
      }
      return started
    }

    const started = await next(e)
    if (started.deny !== undefined) return started

    const at = await $.clock.now()
    await update($, agents, list => {
      const round = 1 + list.filter(a => norm(a.description) === norm(e.description) && e.description).length
      const run: AgentRun = {
        id: started.agentId ?? e.tool_use_id,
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
      // Every row is kept: a cap dropped the oldest ones, their totals with them, and a reused one never showed running.
      return [...list.filter(a => a.id !== run.id), run]
    })
    if (started.agentId) {
      finishedAgents.delete(started.agentId)
      heard(started.agentId, at)
    }
    await update($, now, () => at)
    await syncTicker($)
    // `off` keeps the panel shut; `any` is the default, and the engine reads a value the option no longer lists as it.
    if (options.autoOpen !== 'off') await autoOpen($, 'any-agent')
    return started
  })

  // A turn starts: the main loop's row walks while it runs, and a subagent's finished
  // row, its agent reused, is running again.
  on('turn.start', async ($, e, next) => {
    const started = await next(e)
    const agentId = e.agentId
    const at = await $.clock.now()
    if (agentId !== undefined) heard(agentId, at)
    if (agentId === undefined) {
      await update($, root, (prev): AgentRun => ({ ...(prev ?? newRoot(at)), status: 'running' }))
      await update($, now, () => at)
      await syncTicker($)
    } else if (await adoptAgent($, agentId, at, e.text)) {
      await update($, now, () => at)
      await syncTicker($)
    } else if ((await read($, agents)).some(a => a.agentId === agentId && a.status !== 'running')) {
      finishedAgents.delete(agentId)
      await update($, agents, list => renew(list, agentId, at, { prompt: e.text }))
      await update($, now, () => at)
      await syncTicker($)
    }
    return started
  })

  // Each model request: live context, tokens and cost, of a subagent or of the main loop.
  on('turn.step', async function* ($, e, next) {
    const result = yield* next(e)
    const agentId = e.agentId
    const usage = result.usage
    if (!usage) return result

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
      await update($, now, () => at)
      return result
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
    await update($, agents, list =>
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
    await update($, now, () => at)
    await syncTicker($)
    return result
  })

  // Each row a subagent's conversation keeps (its reply, a tool call's result, a message sent to it):
  // `next` answers once the row is stored, so the refetch then sees it. A row of a finished subagent
  // means it was reused: its row is running again. Only the thread being viewed redraws; any other
  // agent's rows are let go without a state read.
  on('session.append', async ($, e, next) => {
    const stored = await next(e)
    const agentId = e.agentId
    if (!agentId || stored.deny !== undefined) return stored
    // A new input for an agent that is finished, or that has no row: it is at work again. Only these doors
    // read the state; every other row is let go without one.
    if (REUSE_DOORS.has(e.door) && (finishedAgents.has(agentId) || !(await read($, agents)).some(a => a.agentId === agentId && a.status === 'running'))) {
      finishedAgents.delete(agentId)
      const at = await $.clock.now()
      heard(agentId, at)
      // The row carries the new task's brief.
      const content = e.message.content as unknown
      const text = Array.isArray(content) ? content.map(b => (b as { text?: unknown }).text).find(t => typeof t === 'string') : content
      const prompt = typeof text === 'string' ? text : undefined
      if (!(await adoptAgent($, agentId, at, prompt))) await update($, agents, list => renew(list, agentId, at, { prompt }))
      await update($, now, () => at)
      await syncTicker($)
    }
    if (agentId === viewingAgent) {
      touchThread(agentId)
      await update($, threadRows, n => n + 1)
    }
    return stored
  })

  on('turn.complete', async ($, e, next) => {
    const agentId = e.agentId
    if (agentId) {
      const at = await $.clock.now()
      touchThread(agentId)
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
      // Its conversation is read only while its thread is open (the render keeps that copy); a row follows its events alone.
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
    // A turn is over: write the copy now rather than after the usual wait, as the process may end next.
    saveTimer?.cancel()
    await saveSnapshot($)
    return next(e)
  })

  // Every change to the panel's state is copied to the store a moment later.
  on('state.set', { plugin: 'the-crew' }, async ($, e, next) => {
    const set = await next(e)
    if (SAVED_KEYS.has(e.key)) scheduleSave($)
    return set
  })

  // The engine's own measure of the main session after each main-thread turn
  // (SessionMeasureInput): its live window's fill and size replace the step's estimate.
  on('session.measure', async ($, e, next) => {
    const measured = await next(e)
    const at = await $.clock.now()
    await update($, root, prev => withContext(prev ?? newRoot(at), e.context))
    return measured
  })

  // Scrolled back down to a thread's end, the pane follows it again.
  on('ui.scroll', { component: 'Pane', requestId: PANE }, async ($, e, next) => {
    const moved = await next(e)
    const isAtEnd = e.offset >= e.contentRows - e.bodyRows
    if (!moved.deny && e.origin.kind === 'person' && e.by > 0 && isAtEnd && (await read($, panel)).viewing) {
      void scrollPane($, 'end')
    }
    return moved
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const s = tr()
    const ui = $.ui.resolve(e)
    const { Box, Text, Button } = ui
    const list = await read($, agents)
    const f = await read($, flow)
    const p: Panel = await read($, panel)
    // The main session's row, pinned first; absent only before the session started.
    const main = rootRow(await read($, root))
    // A thread is not redrawn by the clock: it reads the time off the clock once, and not from the ticking `now`.
    const isDesktop = e.surface === 'desktop' && 'Svg' in ui
    if (!paneSurfaces.has(e.surface)) {
      paneSurfaces.add(e.surface)
      await syncTicker($)
    }
    const isThread = isDesktop && Boolean(p.viewing && list.find(a => a.id === p.viewing)?.agentId)
    const at = Math.max(isThread ? await $.clock.now() : await read($, now), ...list.map(a => a.startedAt), main?.startedAt ?? 0, 0)
    // While anything runs, the desktop draws each running time from the clock now, to count on by itself;
    // such a drawing is kept for the minute, as the panel's `now` moves only once a minute there.
    const isBusyNow = list.some(a => a.status === 'running') || main?.status === 'running'
    const clockAt = isDesktop && isBusyNow ? Math.max(at, await $.clock.now()) : at
    const minute = Math.floor(clockAt / DESKTOP_MS)
    const isTicking = (a: AgentRun) => isDesktop && isBusyNow && a.endedAt === undefined
    memo.begin()
    if (!isThread) threads.clear()
    // A drawing is rebuilt only when what it shows changed: a run that ended no longer depends on the time.
    const rowKey = (W: number, a: AgentRun, titled: boolean) =>
      JSON.stringify([W, titled, a, isTicking(a) ? `m${minute}` : a.endedAt === undefined ? at : 0])
    const agentDrawing = (W: number, a: AgentRun, titled = true) =>
      memo.get(`a${rowKey(W, a, titled)}`, () => agentSvg(W, a, isTicking(a) ? clockAt : at, titled, isTicking(a)))
    const crabDrawing = (a: AgentRun) => memo.get(`c${JSON.stringify([costumeOf(a), a.status])}`, () => agentCrabSvg(a))
    const markDrawing = (a: AgentRun) => memo.get(`k${JSON.stringify([roleOf(a), a.status])}`, () => agentMarkSvg(a))

    const running = list.filter(a => a.status === 'running').reverse()
    const finished = list.filter(a => a.status !== 'running').reverse()
    const planned = plannedOf(f, list)
    const everyone = main ? [main, ...list] : list
    const t = totals(everyone, at)
    // The pane's title says "Agents"; inside, only the flow's own name.
    const title = f && !f.isFinished ? f.title : ''

    const toggleCompact = (
      <Button
        key="compact"
        label={p.isCompact ? s.expand : s.collapse}
        plain
        onPress={() => update($, panel, prev => ({ ...prev, isCompact: !prev.isCompact, stripPage: 0 }))}
      />
    )
    const toggleCost = (
      <Button
        key="cost"
        label={`${p.isCostOpen ? '▾' : '▸'} ${s.costByRole}`}
        plain
        onPress={() => update($, panel, prev => ({ ...prev, isCostOpen: !prev.isCostOpen }))}
      />
    )
    const breakdown = p.isCostOpen ? costByRole(everyone) : []
    // The finished section: the runs that stand out, each as its own row, then a strip of the rest.
    // Settings: each section can be left out (`showChart`, `showHighlights`, `showStrip`).
    const showChart = options.showChart !== 'off'
    const showStrip = options.showStrip !== 'off'
    const found = finished.length > 0 ? overviewOf(finished, at) : null
    const overview = found && options.showHighlights === 'off' ? { ...found, highlights: [] } : found
    const standouts = overview ? [...overview.rows, ...overview.highlights.map(hl => hl.a)] : []
    const rest = byStart(finished.filter(a => !standouts.includes(a)))
    // First in the finished section: subagent usage over the chosen window, running ones included.
    // The chart ends at the time it is drawn, not at the panel's last tick: idle, that tick may be hours old.
    // Up to the next whole minute, so the drawing is reused within a minute and a run started now stays in it.
    const usageAt = finished.length > 0 ? Math.ceil(Math.max(at, await $.clock.now()) / 60_000) * 60_000 : at
    const usageMode: UsageWindow = p.usage ?? (options.defaultWindow === 'week' || options.defaultWindow === 'total' ? options.defaultWindow : 'day')
    const usageMetric: UsageMetric = p.usageMetric ?? 'agents'
    const metricWord = usageMetric === 'cost' ? `, ${s.costMetric}` : usageMetric === 'tokens' ? `, ${s.tokensMetric}` : ''
    const usageBack = usageMode === 'total' ? 0 : (p.usageBack ?? 0)
    // All sessions adds this project's other stored sessions, read once and kept until the scope is chosen again.
    const isAllSessions = showChart && finished.length > 0 && p.usageScope === 'all'
    let others: OtherSessions = otherSessions ?? { runs: [], sessions: 0, folded: 0 }
    if (isAllSessions && !otherSessions) {
      const read = await readOtherSessions($)
      others = read
      if (read.isComplete) otherSessions = read
    }
    if (!isAllSessions) others = { runs: [], sessions: 0, folded: 0 }
    const usageRuns = others.runs.length ? [...list, ...others.runs] : list
    const usageScopeWord = isAllSessions ? `, ${others.sessions + 1} ${s.sessionsWord}` : ''
    // Earlier pages back only while a subagent started before the window shown.
    const firstStart = Math.min(Infinity, ...usageRuns.filter(a => !isFolded(a)).map(a => a.startedAt))
    const hasEarlier = usageMode !== 'total' && usageAt - (usageBack + 1) * USAGE_COLS[usageMode][0] > firstStart
    const usageControls =
      showChart && finished.length > 0 ? (
        <Box key="usage-controls" flexDirection="row" flexWrap="wrap" columnGap={4}>
          <Box key="usage-window" flexDirection="row" gap={2}>
            {(['day', 'week', 'total'] as const).map(m => (
              <Button
                key={`usage-${m}`}
                label={m === usageMode ? `[${s[m]}]` : s[m]}
                plain
                onPress={() => update($, panel, prev => ({ ...prev, usage: m, usageBack: 0 }))}
              />
            ))}
            {hasEarlier && (
              <Button key="usage-earlier" label={s.earlier} plain onPress={() => update($, panel, prev => ({ ...prev, usageBack: (prev.usageBack ?? 0) + 1 }))} />
            )}
            {usageBack > 0 && (
              <Button key="usage-later" label={s.later} plain onPress={() => update($, panel, prev => ({ ...prev, usageBack: Math.max(0, (prev.usageBack ?? 0) - 1) }))} />
            )}
          </Box>
          <Box key="usage-metrics" flexDirection="row" gap={2}>
            {(['agents', 'cost', 'tokens'] as const).map(m => (
              <Button
                key={`usage-metric-${m}`}
                label={m === usageMetric ? `[${s[`${m}Metric` as const]}]` : s[`${m}Metric` as const]}
                plain
                onPress={() => update($, panel, prev => ({ ...prev, usageMetric: m }))}
              />
            ))}
          </Box>
          <Box key="usage-scopes" flexDirection="row" gap={2}>
            {(['session', 'all'] as const).map(sc => (
              <Button
                key={`usage-scope-${sc}`}
                label={(p.usageScope ?? 'session') === sc ? `[${sc === 'all' ? s.allSessions : s.thisSession}]` : sc === 'all' ? s.allSessions : s.thisSession}
                plain
                onPress={() => {
                  otherSessions = null
                  return update($, panel, prev => ({ ...prev, usageScope: sc, usageBack: 0 }))
                }}
              />
            ))}
          </Box>
        </Box>
      ) : null
    // Under a strip (or its list) that pages: back and on a page, and which runs this one holds, as "41–80 of 312".
    // The page shown is the one asked for, clamped to the pages there are now.
    const pager = (key: string, page: number, pages: number, from: number, shown: number, total: number) =>
      pages > 1 ? (
        <Box key={key} flexDirection="row" gap={2}>
          {page > 0 && <Button key={`${key}-prev`} label={s.previous} plain onPress={() => update($, panel, prev => ({ ...prev, stripPage: page - 1 }))} />}
          <Text key={`${key}-at`} dimColor wrap="truncate-end">
            {`${from + 1}–${from + shown} ${s.ofWord} ${total}`}
          </Text>
          {page < pages - 1 && <Button key={`${key}-next`} label={s.next} plain onPress={() => update($, panel, prev => ({ ...prev, stripPage: page + 1 }))} />}
        </Box>
      ) : null
    // Under the chart in All sessions: that no other session of this project was found, so the scope visibly
    // answers; or how many runs folded out of stored copies have no span to chart.
    const usageNoteText = !isAllSessions ? '' : others.sessions === 0 ? s.noOtherSessions : others.folded > 0 ? `${others.folded} ${s.notCharted}` : ''
    const usageNote = usageNoteText ? (
      <Text key="usage-note" dimColor wrap="truncate-end">
        {usageNoteText}
      </Text>
    ) : null
    // The types in the window, as many as ran, in the chart's colours.
    const usageLegend = (u: UsageChart) => (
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
    const crew = crewStats(list, at)
    // The terminal's breakdown: aligned columns with a bar of each role's share.
    const costLines = costRows(breakdown, t.cost).map((line, i) => (
      <Text key={`cost-${i}`} dimColor wrap="truncate-end">
        {`  ${line}`}
      </Text>
    ))
    const controls = (
      <Box key="controls" flexDirection="row" gap={2}>
        {toggleCompact}
        {toggleCost}
      </Box>
    )
    const isEmpty = list.length === 0 && planned.length === 0
    const summary = headerLines(headerRows(t, sessionRate(everyone, at), averageRate(t), false, crew)).join('; ')

    if (e.surface === 'desktop' && 'Svg' in ui) {
      const { Svg, Markdown } = ui
      // A wide pane (WIDE_COLUMNS or more) lays the agents in two columns: running and planned at the left, the
      // finished section at the right, each column W wide; the header spans both (WF).
      const WF = Math.min(1800, Math.max(120, (e.props.bodyColumns || 40) * 8 - 8 - PANE_GUTTER))
      const isWide = (e.props.bodyColumns || 40) >= WIDE_COLUMNS
      const W = isWide ? Math.min(860, Math.floor((WF - COLUMN_GAP * 8) / 2)) : Math.min(900, WF)
      const WH = isWide ? 2 * W + COLUMN_GAP * 8 : W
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
      const headGrid = memo.get(
        `h${JSON.stringify([WH, '', tc.cost, tc.input, tc.output, fmtRate(rate), fmtRate(avg), isBusyNow ? minute : tc.time, crewNow?.finished, crewNow?.completed, crewNow?.peak, crewNow?.parallel.toFixed(1)])}`,
        () => headerSvg(WH, '', tc, rate, avg, isBusyNow, crewNow),
      )
      const headGridH = headerHeight('', crewNow)
      const headerBlock = (
        <Box key="header" flexDirection="column">
          <Svg key="header-strip" source={headStrip} alt={title ? `${title}: ${summary}` : summary} width={WH} height={headStripH} />
          {p.isHeaderOpen && <Svg key="header-grid" source={headGrid} alt={`${s.sessionDetails}: ${summary}`} width={WH} height={headGridH} />}
        </Box>
      )
      // The desktop's breakdown: a table in a tile, each role's colour, runs, share and cost, and a total row.
      const costTableH = costTableHeight(breakdown)
      const costTable = breakdown.length ? (
        <Svg
          key="cost-table"
          source={memo.get(`ct${JSON.stringify([W, breakdown, t.cost])}`, () => costTableSvg(W, breakdown, t.cost))}
          alt={`${s.costByRole}: ${breakdown.map(g => costLine(g, t.cost)).join('; ')}`}
          width={W}
          height={costTableH}
        />
      ) : null
      const costTableChars = breakdown.length ? memo.get(`ct${JSON.stringify([W, breakdown, t.cost])}`, () => costTableSvg(W, breakdown, t.cost)).length + 300 * breakdown.length + 400 : 0
      // A section's heading and rule as one drawn line, with a dot per agent in its role's colour.
      const section = (key: string, text: string, colors: readonly string[] = [], width = W) => (
        <Svg key={key} source={memo.get(`sec${JSON.stringify([width, text, colors])}`, () => sectionSvg(width, text, colors))} alt={text} width={width} height={SECTION_H} />
      )

      // A row's drawing: crab, text and status mark side by side each its own
      // image so the text changing each second does not load the other two again. With `view`, the
      // title is a Button laid over the text.
      const drawn = (a: AgentRun, alt: string, view = false) => (
        <Box key={view ? `row-${a.id}` : a.id} flexDirection="row">
          <Svg source={crabDrawing(a)} alt={`${costumeOf(a)} crab`} width={CRAB_COL} height={66} />
          <Svg source={agentDrawing(W, a, !view)} alt={alt} width={rowTextW(W)} height={66} />
          <Svg source={markDrawing(a)} alt={statusWord(a.status)} width={MARK_COL} height={66} />
          {view && (
            <Box position="absolute" top={0} left={6} right={0} alignItems="flex-start">
              <Button
                key={`view-${a.id}`}
                label={fitText(a.description || a.type, 13, W - CRAB_COL - MARK_COL - 8)}
                plain
                onPress={() => openThread($, a.id, a.agentId ?? '', () => touchThread(a.agentId))}
              />
            </Box>
          )}
        </Box>
      )

      // What a row adds to the serialized tree: its three drawings, their alts and the elements around them.
      const rowCost = (a: AgentRun, view: boolean): number =>
        a !== main && isCompactRow(a)
          ? jsonChars(compactDrawing(a, !view)) + 4 * a.description.length + 900
          : jsonChars(crabDrawing(a)) + jsonChars(agentDrawing(W, a, !view)) + jsonChars(markDrawing(a)) + 3 * a.description.length + 600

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
                  <Button key={`view-${a.id}`} label={fitText(a.description || a.type, 13, W * 0.45)} plain onPress={() => openThread($, a.id, a.agentId ?? '', () => touchThread(a.agentId))} />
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

      // A subagent's row: pressing its title opens its thread in the pane, in place
      // of the agents (the desktop app keeps its main view to itself). Neither an
      // Svg nor a Box takes a press, so the title is a Button laid over the row.
      const agentRow = (a: AgentRun, state: string) => {
        const alt = `${a.description}: ${modelName(a.model)}${a.status === 'failed' && a.failReason ? `, ${a.failReason}` : ''}, ${state}`
        return isCompactRow(a) ? compactRow(a, alt) : drawn(a, alt, Boolean(a.agentId))
      }

      // A subagent's thread in place of the agents, its row on top and a way back above
      // and below it: the one below is in view while the pane follows the newest message.
      const viewing = p.viewing ? list.find(a => a.id === p.viewing) : undefined
      if (viewing?.agentId) {
        const back = (key: string) => (
          <Button
            key={key}
            label={`‹ ${s.backToAgents}`}
            plain
            onPress={async () => {
              viewingAgent = ''
              await update($, panel, prev => ({ ...prev, viewing: '' }))
              await scrollPane($, 'start')
            }}
          />
        )
        // The thread is fetched again when an event of this agent changed it, not on the clock.
        await read($, threadRows)
        const version = threadVersion.get(viewing.agentId) ?? 0
        let cached = threads.get(viewing.agentId)
        if (!cached || cached.version !== version) {
          const found = await $.session.messages({ agentId: viewing.agentId })
          cached = { version, found }
          threads.set(viewing.agentId, cached)
        }
        const found = cached.found
        const items = 'deny' in found ? [] : threadItems(found)
        // What the tree has left after the row and the back buttons, spent newest first; JSON's escapes count.
        let budget = TREE_CHARS - rowCost(viewing, false) - 1000
        let first = items.length
        while (first > 0) {
          const it = items[first - 1]
          const cost = (it?.kind === 'text' ? JSON.stringify(it.text).length : 0) + 150
          if (cost > budget && first < items.length) break
          budget -= cost
          first--
        }
        const thread =
          'deny' in found
            ? [<Text key="deny" dimColor>{found.deny}</Text>]
            : items.slice(first).map((it, i) =>
                it.kind === 'text' ? (
                  <Markdown key={`m-${i}`} text={it.text} dimColor={it.isUser} />
                ) : (
                  <Text key={`t-${i}`} dimColor wrap="truncate-end">
                    {`⎿ ${toolSummary(it.tools)}`}
                  </Text>
                ),
              )
        return (
          <Box flexDirection="column" gap={1}>
            {back('back')}
            {drawn(viewing, `${viewing.description}: ${modelName(viewing.model)}`)}
            {thread.length > 0 ? thread : <Text dimColor>{s.noThread}</Text>}
            {back('back-end')}
          </Box>
        )
      }

      if (p.isCompact) {
        // Every agent, the main session first, then the subagents in the order they started; planned tasks dim at the end.
        const runs = [...(main ? [main] : []), ...byStart(list)]
        const icons = [...runs.map(stripIcon), ...planned.map(pl => ({ k: Object.hasOwn(COSTUMES, pl.role) ? pl.role : 'other', c: colorOf(pl.role || 'other'), status: 'planned', dim: true }))]
        // Past what one strip holds, the strip pages; the main session, first, is always on the first page.
        const compactRoom = TREE_CHARS - jsonChars(headStrip) - (p.isHeaderOpen ? jsonChars(headGrid) : 0) - 4000 - PAGER_COST - costTableChars
        const key = JSON.stringify([W, compactRoom, icons])
        const starts = JSON.parse(memo.get(`scp${key}`, () => JSON.stringify(stripPages(W, icons, compactRoom)))) as number[]
        const page = Math.min(p.stripPage ?? 0, starts.length - 1)
        const from = starts[page] ?? 0
        const drawn = memo.get(`sc${page}:${key}`, () => JSON.stringify(stripSvg(W, icons.slice(from), compactRoom)))
        const { source, height, shown } = JSON.parse(drawn) as { source: string; height: number; shown: number }
        const pageRuns = runs.slice(from, from + shown)
        const strip = <Svg key="strip" source={source} alt={`${pageRuns.length} ${s.agentsCount}: ${stripAlt(pageRuns)}`} width={W} height={height} />
        return (
          <Box flexDirection="column">
            {headerBlock}
            {controls}
            {costTable}
            {strip}
            {pager('strip-pages', page, starts.length, from, shown, icons.length)}
          </Box>
        )
      }
      // Rows are drawn in order (running, then finished newest first) while the tree budget lasts, keeping
      // room for up to LITE_KEPT later agents as one-line rows; past that budget the rest are one-line rows,
      // and past even those, counted on one line. Planned tasks take what is left. Section counts stay whole.
      let room = TREE_CHARS - jsonChars(headStrip) - (p.isHeaderOpen ? jsonChars(headGrid) : 0) - 3000 - costTableChars - (main ? rowCost(main, false) : 0)
      // The chart takes at most a third of what is left: past that its columns are halved, coarser but whole, and
      // only one that still will not fit at a dozen columns is left out, with its controls.
      let usage = showChart && finished.length > 0 ? usageOf(usageRuns, usageAt, usageMode, usageBack, usageMode === 'total' ? Math.max(24, Math.floor((W - 4) / 4)) : undefined, usageMetric) : null
      let graph = ''
      while (usage) {
        const u = usage
        graph = memo.get(`us${JSON.stringify([W, u.mode, u.start, u.types, usageBack === 0])}`, () => usageSvg(W, u, usageBack === 0))
        if (graph.length <= room / 3 || u.cols <= 12) break
        usage = usageOf(usageRuns, usageAt, usageMode, usageBack, Math.floor(u.cols / 2), usageMetric)
      }
      // A graph that would take more than a third of what is left is not drawn: the rows come first.
      const hasGraph = graph.length > 0 && graph.length <= room / 3
      if (hasGraph) room -= jsonChars(graph) + USAGE_CONTROLS_COST
      // Under the chart, its roles as a table in the chart's colours: runs, and estimated cost (or tokens, when the
      // chart stacks tokens) in the window, with a bar of each role's share. It stands in for the chart's legend.
      const tableMetric: UsageMetric = usageMetric === 'tokens' ? 'tokens' : 'cost'
      const tableChart = hasGraph && usage ? (usage.metric === tableMetric ? usage : usageOf(usageRuns, usageAt, usageMode, usageBack, usage.cols, tableMetric)) : null
      const roleGroups = (tableChart?.types ?? []).map(t => ({ label: roleWord(t.role), n: t.runs, cost: t.total, color: t.color })).sort((x, y) => y.cost - x.cost || x.label.localeCompare(y.label))
      const roleTotal = roleGroups.reduce((n, g) => n + g.cost, 0)
      const roleOpts = tableMetric === 'tokens' ? { valueLabel: s.tokensMetric, fmt: fmtTokens } : {}
      const roleTable = roleGroups.length ? memo.get(`rt${JSON.stringify([W, roleGroups, tableMetric])}`, () => costTableSvg(W, roleGroups, roleTotal, roleOpts)) : ''
      if (roleTable) room -= jsonChars(roleTable) + 400
      // The finished runs drawn as rows are the ones that stand out (or the one run there is); the rest are a strip.
      const listed = [...running, ...standouts]
      // The runs not drawn as rows keep a floor of the room, whatever the rows above them take: enough for the
      // strip's first STRIP_FLOOR crabs or LIST_FLOOR of its listed rows, and the page controls.
      const isListed = Boolean(p.isStripList) && showStrip && rest.length > 0
      const restIcons = showStrip && !isListed ? rest.map(stripIcon) : []
      const floor =
        showStrip && rest.length > 0
          ? PAGER_COST + (isListed ? LIST_FLOOR * LITE_COST : Number(memo.get(`sfl${JSON.stringify([W, restIcons.slice(0, STRIP_FLOOR)])}`, () => String(stripRoom(W, restIcons.slice(0, STRIP_FLOOR))))))
          : 0
      room -= floor
      const full = new Set<AgentRun>()
      const lite = new Set<AgentRun>()
      listed.forEach((a, i) => {
        const cost = rowCost(a, Boolean(a.agentId))
        if (lite.size === 0 && cost + Math.min(listed.length - i - 1, LITE_KEPT) * LITE_COST <= room) {
          room -= cost
          full.add(a)
        } else if (LITE_COST <= room) {
          room -= LITE_COST
          lite.add(a)
        }
      })
      const plannedDrawing = (pl: Planned) => memo.get(`p${JSON.stringify([W, pl])}`, () => plannedSvg(W, pl))
      const shownPlanned: Planned[] = []
      for (const pl of planned) {
        const cost = plannedDrawing(pl).length + pl.title.length + 300
        if (cost > room) break
        room -= cost
        shownPlanned.push(pl)
      }
      // The runs not drawn as rows: a strip of crabs, or listed, one-line rows each opening its thread, in place
      // of the strip. Either pages past what the room left holds, so every run is on one page.
      room += floor
      const pageRoom = room - PAGER_COST
      const restKey = JSON.stringify([W, pageRoom, restIcons])
      const perList = Math.max(1, Math.floor(pageRoom / LITE_COST))
      const restStarts: number[] = isListed
        ? Array.from({ length: Math.ceil(rest.length / perList) }, (_, i) => i * perList)
        : restIcons.length
          ? (JSON.parse(memo.get(`sfp${restKey}`, () => JSON.stringify(stripPages(W, restIcons, pageRoom)))) as number[])
          : [0]
      const restPage = Math.min(p.stripPage ?? 0, restStarts.length - 1)
      const restFrom = restStarts[restPage] ?? 0
      const restStrip = restIcons.length
        ? (JSON.parse(memo.get(`sf${restPage}:${restKey}`, () => JSON.stringify(stripSvg(W, restIcons.slice(restFrom), pageRoom)))) as { source: string; height: number; shown: number })
        : null
      const restShown = isListed ? Math.min(perList, rest.length - restFrom) : (restStrip?.shown ?? 0)
      const stripRuns = rest.slice(restFrom, restFrom + restShown)
      const stripList = isListed ? stripRuns : []
      const restPager = showStrip && rest.length > 0 ? pager('strip-pages', restPage, restStarts.length, restFrom, restShown, rest.length) : null
      const hidden = listed.length - full.size - lite.size + planned.length - shownPlanned.length + (!showStrip ? rest.length : 0)
      // One line per agent past the budget: its title (opening its thread) and its state in words.
      const liteRow = (a: AgentRun) => (
        <Box key={`lite-${a.id}`} flexDirection="row" gap={1}>
          {a.agentId ? (
            <Button
              key={`view-${a.id}`}
              label={fitText(a.description || a.type, 13, W / 2)}
              plain
              onPress={() => openThread($, a.id, a.agentId ?? '', () => touchThread(a.agentId))}
            />
          ) : (
            <Text wrap="truncate-end">{fitText(a.description || a.type, 13, W / 2)}</Text>
          )}
          <Text dimColor wrap="truncate-end">
            {`${STATUS_GLYPH[a.status]} ${roleLabel(a)} · ${runModel(a)} · ≈${fmtCost(a.costUsd)} · ${fmtRate(rateOf(a, at))} · ${fmtTime(elapsed(a, at))}${a.status === 'failed' && a.failReason ? ` · ${a.failReason}` : ''}`}
          </Text>
        </Box>
      )
      const row = (a: AgentRun, state: string) => (full.has(a) ? agentRow(a, state) : lite.has(a) ? liteRow(a) : null)
      // A highlight is named only over a row the budget left room for.
      const shownHighlights = overview ? overview.highlights.filter(hl => full.has(hl.a) || lite.has(hl.a)) : []
      // The rows drawn as text (buttons, notes, one-line rows): the engine counts each as one row of the pane,
      // while the desktop draws them taller, so a spacer at the end lets the pane scroll to its true end.
      const textRows =
        1 + (hasGraph ? 2 : 0) + (isEmpty ? 1 : 0) + (hidden > 0 ? 1 : 0) + (usageNote && hasGraph ? 1 : 0) + (rest.length && showStrip ? 1 : 0) + (restPager ? 1 : 0) + stripList.length + lite.size
      const spacerH = Math.ceil((textRows * 8 + 48) / 4) * 4
      lastDrawn = { gridH: spacerH, offset: e.props.scroll?.offset ?? -1, bodyRows: e.props.scroll?.bodyRows ?? -1, columns: e.props.bodyColumns }
      const toggleDetails = (
        <Button key="details" label={`${p.isHeaderOpen ? '▾' : '▸'} ${s.details}`} plain onPress={() => update($, panel, prev => ({ ...prev, isHeaderOpen: !prev.isHeaderOpen }))} />
      )
      const deskControls = (
        <Box key="controls" flexDirection="row" flexWrap="wrap" columnGap={3}>
          {toggleCompact}
          {toggleDetails}
          {!hasGraph && toggleCost}
        </Box>
      )
      const runningColors = running.map(a => colorOf(roleOf(a)))
      const finishedCount = finished.reduce((n, a) => n + (a.folded ?? 1), 0)
      const working = [
        main && drawn(main, `${main.description}: ${modelName(main.model)}, ${main.status === 'running' ? s.isRunning : s.isIdle}`),
        isEmpty && (
          <Text key="empty" dimColor>
            {s.empty}
          </Text>
        ),
        running.length > 0 && section('h-run', `${s.running} · ${running.length}`, runningColors),
        ...running.map(a => row(a, s.isRunning)),
      ]
      const plannedPart = [
        planned.length > 0 && section('h-plan', `${s.planned} · ${planned.length}`),
        ...shownPlanned.map(pl => <Svg key={`plan-${pl.n}`} source={plannedDrawing(pl)} alt={`${pl.n}. ${pl.title}: ${s.isPlanned}`} width={W} height={46} />),
        hidden > 0 && (
          <Text key="h-hidden" dimColor>
            {`+${hidden} ${s.hidden}`}
          </Text>
        ),
      ]
      const finishedPart = [
        finished.length > 0 && section('h-done', `${s.finished} · ${finishedCount}`),
        hasGraph && usageControls,
        hasGraph && usage && (
          <Svg
            key="usage"
            source={graph}
            alt={`${s.usage}, ${s[usage.mode]}${metricWord}${usageScopeWord}: ${usage.types.reduce((n, t) => n + t.runs, 0)} ${s.agentsCount}, ${s.maxWord} ${fmtMetric(usage.max, usage.metric)}${usage.metric === 'agents' ? '' : `, ${s.evenSpread}`}`}
            width={W}
            height={usageHeight}
          />
        ),
        roleTable && (
          <Svg
            key="role-table"
            source={roleTable}
            alt={`${s.byRole}: ${roleGroups.map(g => `${g.label} ×${g.n} ${tableMetric === 'tokens' ? fmtTokens(g.cost) : `≈${fmtCost(g.cost)}`}`).join('; ')}`}
            width={W}
            height={costTableHeight(roleGroups)}
          />
        ),
        hasGraph && usageNote,
        ...(overview?.rows.map(a => row(a, s.isFinished)) ?? []),
        ...shownHighlights.map(hl => row(hl.a, s.isFinished)),
        restStrip && <Svg key="strip-done" source={restStrip.source} alt={`${stripRuns.length} ${s.agentsCount}: ${stripAlt(stripRuns)}`} width={W} height={restStrip.height} />,
        rest.length > 0 && showStrip && (
          <Button
            key="strip-list"
            label={`${p.isStripList ? '▾' : '▸'} ${s.listWord}`}
            plain
            onPress={() => update($, panel, prev => ({ ...prev, isStripList: !prev.isStripList, stripPage: 0 }))}
          />
        ),
        ...stripList.map(liteRow),
        restPager,
      ]
      const spacer = <Svg key="end-spacer" source={memo.get(`sp${WH}x${spacerH}`, () => svg(WH, spacerH, ''))} alt="end of the agents" width={WH} height={spacerH} />
      const cells = Math.ceil(W / 8)
      return (
        <Box flexDirection="column">
          {headerBlock}
          {deskControls}
          {costTable}
          {isWide ? (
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

    // Terminal: the same content in text rows.
    const cols = Math.max(24, e.props.bodyColumns || 40)
    const barW = Math.max(6, Math.min(20, cols - 34))
    const row = (a: AgentRun) => {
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
              {a.description || a.type}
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
            {isEmpty && <Text dimColor>{s.empty}</Text>}
            {running.length > 0 && <Text dimColor>{'─'.repeat(Math.min(cols, 60))}</Text>}
            {running.length > 0 && <Text dimColor>{s.running} · {running.length}</Text>}
            {running.map(row)}
            {finished.length > 0 && <Text dimColor>{'─'.repeat(Math.min(cols, 60))}</Text>}
            {finished.length > 0 && <Text dimColor>{s.finished}</Text>}
            {usageControls}
            {showChart && finished.length > 0 &&
              (() => {
                // The scale's gutter comes out of the line's width: measured on a first pass, its figure from the second.
                const chartOf = (w: number) => usageOf(usageRuns, usageAt, usageMode, usageBack, Math.max(8, w), usageMetric)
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
                  usageLegend(u),
                  usageNote,
                ]
              })()}
            {overview?.rows.map(row)}
            {overview?.highlights.map(hl => [
              ...highlightLines(hl).map((line, i) => (
                <Text key={`hl-${hl.a.id}-${i}`} wrap="truncate-end">
                  <Text dimColor>{line}</Text>
                  <Text bold>{hl.a.description || hl.a.type}</Text>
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
      <Button key="crew-agents" label={`×${crew}`} plain onPress={() => void togglePane($)} />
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

    const cols = e.props.bodyColumns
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
