import type { AgentRun, AgentStatus, ChildSession, Flow, Panel, Phase, PlannedTask, RoleTally } from '../types'
import { FILLS_KEPT } from './ctxfill.ts'
import { FOLD_ID, IDLE_SPANS } from './format.ts'
import { reviveTally, tallyOf, untallied, workedMs } from './tally.ts'
import type { Untallied } from './tally.ts'
import { TOOLS_KEPT } from './toolmix.ts'

// What the panel keeps between runs of one session. The engine holds a plugin's state only for the
// process, so a session resumed later would start with an empty panel; this is the copy that outlives
// the process, stored under the session's id (`$.store`).
//
// Only the telemetry the servers do not keep is stored: the rows (status, model, tokens, cost, times,
// steps), the flow and the panel's settings. Subagent conversations stay with the engine, which fetches
// them from the transcript when a thread is opened.
//
// The engine caps a plugin's whole store at 4 MiB of JSON. So the copy is sized, not counted: each
// session's copy stays under SESSION_BYTES however many subagents it ran (the oldest finished ones are
// folded into one row that carries their totals), and sessions are dropped, least recently saved first,
// only once the copies together pass STORE_BYTES. A session with nothing on its panel is not stored.

/** The copy of one session's panel that outlives the process. */
export type Snapshot = {
  /** Which idea of the panel wrote it; another one is let go, as a stored value of another shape. */
  shape: 1 | 2
  savedAt: number
  flow: Flow | null
  agents: AgentRun[]
  root: AgentRun | null
  panel: Pick<Panel, 'isCompact'>
  /** The session's project root (see projectKey), so the usage chart can gather a project's sessions; absent before 2.0. */
  cwd?: string
  /** The sessions it started, as last read (see children.ts); absent before 2.2.3 and when it started none. */
  children?: ChildSession[]
}

/**
 * A project folder written one way, so copies of one project compare equal: forward slashes, no repeated or
 * trailing separator, and a Windows path (a drive letter or `//server`) in lower case, as its file system ignores case.
 */
export function projectKey(path: string): string {
  const p = path.trim().replace(/\\/g, '/')
  if (!p) return ''
  const lead = p.startsWith('//') ? '//' : p.startsWith('/') ? '/' : ''
  let key = lead + p.slice(lead.length).replace(/\/+/g, '/').replace(/\/$/, '')
  if (/^[a-zA-Z]:$/.test(key)) key += '/'
  return lead === '//' || /^[a-zA-Z]:\//.test(key) ? key.toLowerCase() : key
}

/** One stored session in the index, most recently saved first: its id and its copy's size. */
export type IndexEntry = { id: string; bytes: number }

/** The most one session's copy may take, as JSON text. */
export const SESSION_BYTES = 1024 * 1024
/** The most the copies may take together, leaving room under the engine's 4 MiB for the index. */
export const STORE_BYTES = 3 * 1024 * 1024
/** Index entries kept at most, whatever their size, so the index itself stays small. */
export const INDEX_MAX = 2000
export { FOLD_ID }

/** The store key of a session's copy. */
export const snapshotKey = (sessionId: string): string => `session:${sessionId}`
/** The store key of the index of stored sessions. */
export const INDEX_KEY = 'sessions'

/** The length of `value` as stored: JSON text, its non-ASCII characters at their UTF-8 width. */
export function jsonBytes(value: unknown): number {
  return textBytes(JSON.stringify(value) ?? '')
}

/** The UTF-8 length of JSON text already serialized. */
export function textBytes(s: string): number {
  let n = s.length
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i)
    if (c < 0x80) continue
    // Two bytes under U+0800, three above it; a surrogate pair is four, so each of its units is two.
    n += c < 0x800 || (c >= 0xd800 && c <= 0xdfff) ? 1 : 2
  }
  return n
}

/** Whether a panel holds anything worth keeping. */
export const hasTelemetry = (s: Pick<Snapshot, 'flow' | 'agents' | 'root' | 'children'>): boolean =>
  (s.children?.length ?? 0) > 0 ||
  s.agents.length > 0 || s.flow !== null || (s.root !== null && (s.root.inputTokens > 0 || s.root.costUsd > 0 || s.root.steps > 0))

/** The rows `folded` summed into one: their tokens, cost, steps and time, and how many they were. */
export function foldRows(folded: readonly AgentRun[]): AgentRun {
  const sum = (of: (a: AgentRun) => number): number => folded.reduce((n, a) => n + of(a), 0)
  const isFold = (a: AgentRun): boolean => a.id === FOLD_ID
  const count = sum(a => (isFold(a) ? a.folded ?? 0 : 1))
  // The figures are the tally's plus what an older fold did not tally, so the two sum to the row exactly.
  const tally = tallyOf(folded)
  const older = folded.filter(isFold).map(untallied)
  const total = (of: (t: RoleTally) => number, rest: (u: Untallied) => number): number =>
    tally.reduce((n, t) => n + of(t), 0) + older.reduce((n, u) => n + rest(u), 0)
  const input = total(t => t.inputTokens, u => u.inputTokens)
  const output = total(t => t.outputTokens, u => u.outputTokens)
  const cost = total(t => t.costUsd, u => u.costUsd)
  const steps = total(t => t.steps, u => u.steps)
  const time = sum(workedMs)
  const failed = total(t => t.failed, u => u.failed)
  const earliest = folded.reduce((m, a) => (a.startedAt < m ? a.startedAt : m), Infinity)
  const start = Number.isFinite(earliest) ? earliest : 0
  return {
    id: FOLD_ID,
    type: 'other',
    role: 'other',
    // The words are drawn from the count (`runTitle`), not kept.
    description: '',
    model: '',
    status: 'done',
    startedAt: start,
    endedAt: start + time,
    contextTokens: 0,
    contextMax: 0,
    inputTokens: input,
    outputTokens: output,
    costUsd: cost,
    steps,
    round: 0,
    folded: count,
    foldedFailed: failed,
    ...(tally.length ? { tally } : {}),
  }
}

/**
 * The rows as a copy keeps them within `budget` bytes: when they are too many, the oldest finished ones
 * (and any earlier fold) become one row carrying their totals, so the panel's totals stay exact. Running
 * rows are never folded, nor the newest ones.
 */
export function fitAgents(agents: readonly AgentRun[], budget: number): AgentRun[] {
  if (jsonBytes(agents) <= budget) return [...agents]
  const sizes = agents.map(a => jsonBytes(a) + 1)
  const foldRowBytes = jsonBytes(foldRows(agents)) + 64
  // Keep rows from the newest back while they fit; every finished row older than that is folded.
  let room = budget - foldRowBytes - 2
  const keep = new Array<boolean>(agents.length).fill(false)
  agents.forEach((a, i) => {
    if (a.status === 'running' && a.id !== FOLD_ID) {
      keep[i] = true
      room -= sizes[i] ?? 0
    }
  })
  for (let i = agents.length - 1; i >= 0; i--) {
    const size = sizes[i] ?? 0
    if (keep[i] || agents[i]?.id === FOLD_ID) continue
    if (size > room) break
    keep[i] = true
    room -= size
  }
  const folded = agents.filter((_, i) => !keep[i])
  const kept = agents.filter((_, i) => keep[i])
  return folded.length > 0 ? [foldRows(folded), ...kept] : kept
}

/** The snapshot within SESSION_BYTES. */
export function fitSnapshot(s: Snapshot, budget = SESSION_BYTES): Snapshot {
  // The live rate's samples are not kept: a resumed row is finished, and shows its lifetime average.
  const bare = (a: AgentRun): AgentRun => (a.rate ? { ...a, rate: undefined } : a)
  const slim = { ...s, agents: s.agents.map(bare), root: s.root ? bare(s.root) : null }
  const rest = jsonBytes({ ...slim, agents: [] })
  return { ...slim, agents: fitAgents(slim.agents, budget - rest) }
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const STATUSES: readonly AgentStatus[] = ['running', 'done', 'failed', 'idle']
const PHASES: readonly Phase[] = ['plan', 'design', 'delegate', 'review', 'close']
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0)
// A count, a size or a cost: never below 0.
const count = (v: unknown): number => Math.max(0, num(v))
const optNum = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)
const optCount = (v: unknown): number | undefined => {
  const n = optNum(v)
  return n === undefined ? undefined : Math.max(0, n)
}
const optStr = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined)
const statusOf = (v: unknown): AgentStatus | undefined => STATUSES.find(s => s === v)

/** A stored row as the panel takes it back, built from what parses: undefined for one that is not a row; a bad count reads 0. */
function reviveRow(v: unknown, savedAt: number): AgentRun | undefined {
  if (!isObject(v) || typeof v.id !== 'string' || optNum(v.startedAt) === undefined) return undefined
  const startedAt = num(v.startedAt)
  const spans = Array.isArray(v.idle) ? v.idle.filter(isSpan).slice(-IDLE_SPANS) : []
  const status = statusOf(v.status)
  // A row whose status could not be read is finished: with no end of its own it ends when the copy was saved,
  // never before it started.
  const endedAt = optNum(v.endedAt) ?? (status ? undefined : Math.max(savedAt, startedAt))
  const isFold = v.id === FOLD_ID
  return {
    id: v.id,
    agentId: optStr(v.agentId),
    // An older copy typed the folded row by a word of its own, which read as a role.
    type: isFold ? 'other' : optStr(v.type) ?? 'other',
    role: optStr(v.role),
    // The folded row's words are drawn from its count; whatever text an older copy kept is let go.
    description: isFold ? '' : optStr(v.description) ?? '',
    model: optStr(v.model) ?? '',
    effort: optStr(v.effort),
    status: status ?? 'done',
    startedAt,
    endedAt,
    idleMs: optCount(v.idleMs),
    idle: spans.length ? spans : undefined,
    contextTokens: count(v.contextTokens),
    contextMax: count(v.contextMax),
    inputTokens: count(v.inputTokens),
    outputTokens: count(v.outputTokens),
    costUsd: count(v.costUsd),
    steps: count(v.steps),
    round: count(v.round),
    stepDone: optCount(v.stepDone),
    stepTotal: optCount(v.stepTotal),
    stepNote: optStr(v.stepNote),
    failReason: optStr(v.failReason),
    folded: optCount(v.folded),
    foldedFailed: optCount(v.foldedFailed),
    ...(isFold ? { tally: reviveTally(v.tally, count(v.folded)) } : {}),
    ...insightsOf(v),
  }
}

// A stored chain key is clipped to this many characters.
const CHAIN_CHARS = 60
/**
 * The crew-insight fields a stored row carries (chain key, top tools, the main row's fills and compactions),
 * each read only when well formed and kept as small as a live row keeps it; absent before 2.4.
 */
function insightsOf(v: Record<string, unknown>): Pick<AgentRun, 'chain' | 'tools' | 'fills' | 'compacts'> {
  const chain = typeof v.chain === 'string' && v.chain ? v.chain.slice(0, CHAIN_CHARS) : undefined
  const tools = Array.isArray(v.tools)
    ? v.tools
        .filter((t): t is [string, number] => Array.isArray(t) && t.length === 2 && typeof t[0] === 'string' && typeof t[1] === 'number' && Number.isFinite(t[1]) && t[1] > 0)
        .slice(0, TOOLS_KEPT)
        .map(([name, n]): [string, number] => [name.slice(0, CHAIN_CHARS), Math.floor(n)])
    : []
  const fills = Array.isArray(v.fills) ? v.fills.filter((n): n is number => typeof n === 'number' && Number.isFinite(n) && n >= 0).slice(-FILLS_KEPT) : []
  const compacts = optCount(v.compacts)
  return {
    ...(chain ? { chain } : {}),
    ...(tools.length ? { tools } : {}),
    ...(fills.length ? { fills } : {}),
    ...(compacts ? { compacts } : {}),
  }
}

// An idle span as stored: two finite times, the first before the second.
const isSpan = (v: unknown): v is [number, number] =>
  Array.isArray(v) && v.length === 2 && Number.isFinite(v[0]) && Number.isFinite(v[1]) && (v[0] as number) < (v[1] as number)

const reviveTask = (v: unknown): PlannedTask | undefined =>
  isObject(v) && typeof v.title === 'string'
    ? { title: v.title, role: optStr(v.role) ?? '', after: Array.isArray(v.after) ? v.after.filter((n): n is number => typeof n === 'number' && Number.isFinite(n)) : [] }
    : undefined

/** A stored flow as the panel takes it back: nothing runs in a new process, so none is running. */
function reviveFlow(v: unknown): Flow | null {
  if (!isObject(v)) return null
  const phase = PHASES.find(p => p === v.phase)
  return {
    title: optStr(v.title) ?? '',
    total: count(v.total),
    done: count(v.done),
    running: 0,
    phase: phase ?? 'plan',
    isFinished: v.isFinished === true,
    tasks: Array.isArray(v.tasks) ? v.tasks.map(reviveTask).filter((t): t is PlannedTask => t !== undefined) : [],
  }
}

/**
 * A stored snapshot as the panel resumes it: nothing runs in a process that has just started, so a run
 * that was running is failed at the time it was saved, and the main session rests. A row that cannot be
 * read is let go alone; undefined only for a value that is not a snapshot at all. Copies of shape 1 also
 * held thread text, which is ignored.
 */
export function reviveSnapshot(stored: unknown): Snapshot | undefined {
  if (!isObject(stored) || (stored.shape !== 1 && stored.shape !== 2) || !Array.isArray(stored.agents)) return undefined
  const savedAt = num(stored.savedAt)
  // A running row ends when the copy was saved, never before it started (a copy with no savedAt reads 0).
  const rest = (a: AgentRun): AgentRun => (a.status === 'running' ? { ...a, status: 'failed', endedAt: Math.max(savedAt, a.startedAt) } : a)
  const agents = stored.agents.map(a => reviveRow(a, savedAt)).filter((a): a is AgentRun => a !== undefined).map(rest)
  const root = reviveRow(stored.root, savedAt)
  const panel = isObject(stored.panel) ? stored.panel : {}
  return {
    shape: 2,
    savedAt,
    flow: reviveFlow(stored.flow),
    agents,
    root: root ? { ...root, status: root.status === 'running' ? 'idle' : root.status } : null,
    panel: {
      isCompact: panel.isCompact === true,
    },
    ...(typeof stored.cwd === 'string' && stored.cwd ? { cwd: stored.cwd } : {}),
    ...(Array.isArray(stored.children) ? { children: stored.children.map(reviveChild).filter((c): c is ChildSession => c !== undefined) } : {}),
  }
}

const CHILD_STATUSES: readonly ChildSession['status'][] = ['running', 'idle', 'archived']
// A stored spawned session, field by field; undefined when it names no session. Nothing runs in a process that has
// just started: one stored as running reads idle until the next scan.
function reviveChild(c: unknown): ChildSession | undefined {
  // Keyed by the desktop app's record (`local_…`) since 2.3.1; 2.3.0 keyed them by engine id, read again at the next scan.
  if (!isObject(c) || typeof c.id !== 'string' || !c.id.startsWith('local_')) return undefined
  const status = CHILD_STATUSES.find(x => x === c.status) ?? 'idle'
  return {
    id: c.id,
    ...(Array.isArray(c.engineIds) ? { engineIds: c.engineIds.filter((x): x is string => typeof x === 'string' && x !== '') } : {}),
    title: typeof c.title === 'string' ? c.title : '',
    depth: Math.max(1, Math.floor(num(c.depth))),
    status: status === 'running' ? 'idle' : status,
    model: typeof c.model === 'string' ? c.model : '',
    agents: num(c.agents),
    running: 0,
    failed: num(c.failed),
    costUsd: num(c.costUsd),
    inputTokens: num(c.inputTokens),
    outputTokens: num(c.outputTokens),
    savedAt: num(c.savedAt),
  }
}

/** A stored index as entries; the shape-1 index (a list of ids) reads with unknown sizes. */
export function readIndex(index: unknown): IndexEntry[] {
  if (!Array.isArray(index)) return []
  const seen = new Set<string>()
  const out: IndexEntry[] = []
  for (const x of index) {
    const e = typeof x === 'string' ? { id: x, bytes: 0 } : isObject(x) && typeof x.id === 'string' ? { id: x.id, bytes: count(x.bytes) } : undefined
    if (!e || seen.has(e.id)) continue
    seen.add(e.id)
    out.push(e)
  }
  return out
}

/**
 * The index with `id` first at `bytes`, and the ids it no longer holds: the least recently saved go once
 * the copies together pass `budget` or the index passes INDEX_MAX. The session being saved always stays.
 */
export function touchIndex(index: unknown, id: string, bytes: number, budget = STORE_BYTES): { index: IndexEntry[]; dropped: string[] } {
  const all = [{ id, bytes }, ...readIndex(index).filter(e => e.id !== id)]
  let total = 0
  const kept: IndexEntry[] = []
  const dropped: string[] = []
  for (const [i, e] of all.entries()) {
    if (i === 0 || (total + e.bytes <= budget && kept.length < INDEX_MAX)) {
      kept.push(e)
      total += e.bytes
    } else {
      dropped.push(e.id)
    }
  }
  return { index: kept, dropped }
}

/** The index with `id` moved first, its size kept; unchanged when it holds no `id`. A session in use again is kept longest. */
export function promote(index: unknown, id: string): IndexEntry[] | undefined {
  const all = readIndex(index)
  const at = all.findIndex(e => e.id === id)
  if (at <= 0) return undefined
  const [entry] = all.splice(at, 1)
  return entry ? [entry, ...all] : undefined
}
