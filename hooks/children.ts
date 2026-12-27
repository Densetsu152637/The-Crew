import { atom, read, update } from 'claude-code'
import type { EngineInterface, Timer } from 'claude-code'

import type { AgentStatus, ChildRun, ChildSession } from '../types'

import { recordRoots, recordsUnder, sessionFolders } from './archive.ts'
import { FOLD_ID } from './format.ts'
import { snapshotKey } from './keep.ts'
import { currentSessionId } from './session.ts'

// --- sessions this one spawned. The engine names no session's parent, but the Claude desktop app records it: each
// session's record (`claude-code-sessions/**/local_<id>.json`) names the engine's session id (`cliSessionId`) and,
// for one another session started, that session's record id (`spawnedFrom.sessionId`). Every session runs this
// panel, which stores its copy under its engine id; so this session finds its descendants in the records and reads
// their copies. Best effort throughout: no desktop app, an unreadable record or a format that moved on finds none.

const children = atom({ plugin: 'the-crew', key: 'children' } as const, [])

/** How often the records and the descendants' copies are read again. */
export const CHILD_SCAN_MS = 120_000

/** What a record says of its session's place among the others. */
export type RecordLink = { id: string; engineIds: string[]; parent?: string; title: string; isArchived: boolean; lastActivityAt?: number }

/** A session record's link: its id, its engine ids, the record that started it and its title; null for no record. */
export function linkOf(record: unknown): RecordLink | null {
  if (typeof record !== 'object' || record === null) return null
  const r = record as Record<string, unknown>
  if (typeof r.sessionId !== 'string' || !r.sessionId) return null
  const engineIds = [r.cliSessionId, r.lastAssistantCliSessionId].filter((x, i, all): x is string => typeof x === 'string' && x !== '' && all.indexOf(x) === i)
  const from = typeof r.spawnedFrom === 'object' && r.spawnedFrom !== null ? (r.spawnedFrom as Record<string, unknown>).sessionId : undefined
  return {
    id: r.sessionId,
    engineIds,
    ...(typeof from === 'string' && from ? { parent: from } : {}),
    title: typeof r.title === 'string' ? r.title : '',
    isArchived: r.isArchived === true,
    ...(typeof r.lastActivityAt === 'number' && Number.isFinite(r.lastActivityAt) ? { lastActivityAt: r.lastActivityAt } : {}),
  }
}

/**
 * How long after its record last saw activity a session's stored running rows are believed: a process that ended
 * or crashed with a subagent at work leaves its copy running for good, while one at work keeps its record's
 * activity fresh.
 */
export const STALE_MS = 20 * 60_000

/**
 * The sessions below the one whose engine id is `own`, at any depth, each with its depth (1 for one it started),
 * in the order found. A loop in the records is cut where it closes.
 */
export function descendants(links: readonly RecordLink[], own: string): { link: RecordLink; depth: number }[] {
  const self = links.find(l => l.engineIds.includes(own))
  if (!self) return []
  const out: { link: RecordLink; depth: number }[] = []
  const seen = new Set([self.id])
  let level = [self.id]
  for (let depth = 1; level.length > 0; depth++) {
    const next: string[] = []
    for (const l of links) {
      if (!l.parent || !level.includes(l.parent) || seen.has(l.id)) continue
      seen.add(l.id)
      out.push({ link: l, depth })
      next.push(l.id)
    }
    level = next
  }
  return out
}

const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0)
const rows = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter((a): a is Record<string, unknown> => typeof a === 'object' && a !== null) : [])

/**
 * A descendant's figures from its stored copies, keyed by its record: one copy per engine id the record names (a
 * `/clear` goes on as another engine session), added up. A running row is believed only while the record saw
 * activity within STALE_MS of `now`. Its own panel only: a session it started in turn is a row of its own. Null
 * when no copy can be read.
 */
export function summarize(copies: readonly unknown[], link: RecordLink, depth: number, now: number): ChildSession | null {
  const read = copies.filter((c): c is Record<string, unknown> => typeof c === 'object' && c !== null && ((c as Record<string, unknown>).shape === 1 || (c as Record<string, unknown>).shape === 2))
  if (read.length === 0) return null
  const roots = read.map(s => (typeof s.root === 'object' && s.root !== null ? (s.root as Record<string, unknown>) : null)).filter((r): r is Record<string, unknown> => r !== null)
  const agents = read.flatMap(s => rows(s.agents))
  const all = [...roots, ...agents]
  const sum = (of: (a: Record<string, unknown>) => number) => all.reduce((n, a) => n + of(a), 0)
  const runsOf = (a: Record<string, unknown>) => (a.id === FOLD_ID ? num(a.folded) : 1)
  const isLive = link.lastActivityAt === undefined || now - link.lastActivityAt < STALE_MS
  const running = isLive ? agents.filter(a => a.status === 'running').length : 0
  const isRunning = isLive && all.some(a => a.status === 'running')
  const newest = read.reduce((m, s) => (num(s.savedAt) > num(m.savedAt) ? s : m))
  const newestRoot = typeof newest.root === 'object' && newest.root !== null ? (newest.root as Record<string, unknown>) : null
  return {
    id: link.id,
    engineIds: link.engineIds,
    title: link.title,
    depth,
    status: link.isArchived ? 'archived' : isRunning ? 'running' : 'idle',
    model: newestRoot && typeof newestRoot.model === 'string' ? newestRoot.model : '',
    agents: agents.reduce((n, a) => n + runsOf(a), 0),
    running: link.isArchived ? 0 : running,
    failed: agents.reduce((n, a) => n + (a.id === FOLD_ID ? num(a.foldedFailed) : a.status === 'failed' ? 1 : 0), 0),
    costUsd: sum(a => num(a.costUsd)),
    inputTokens: sum(a => num(a.inputTokens)),
    outputTokens: sum(a => num(a.outputTokens)),
    savedAt: read.reduce((m, s) => Math.max(m, num(s.savedAt)), 0),
  }
}

/**
 * The descendants as they stand now, merged over what was known: a fresh copy replaces a session's figures; one
 * whose copy is gone (the desktop app archived it, and its copy was let go) keeps its last figures, marked
 * archived when its record says so. Known sessions the records no longer name stay as they were. Each keeps its
 * place; new ones follow, in the order found (a parent before the sessions it started).
 */
export function mergeChildren(known: readonly ChildSession[], fresh: readonly ChildSession[], archivedIds: ReadonlySet<string>): ChildSession[] {
  const byId = new Map(fresh.map(c => [c.id, c]))
  const had = new Set(known.map(c => c.id))
  const kept = known.map(c => byId.get(c.id) ?? (archivedIds.has(c.id) && c.status !== 'archived' ? { ...c, status: 'archived' as const, running: 0 } : c))
  return [...kept, ...fresh.filter(c => !had.has(c.id))]
}

// Per record path: when it was last read and what it said, so an unchanged record is not read again.
const parsed = new Map<string, { mtime: number; link: RecordLink | null }>()
let timer: Timer | undefined
let isScanning = false
// Counts the resets: a scan begun for an earlier session (before a reset) writes nothing.
let generation = 0

async function scanLinks($: EngineInterface): Promise<RecordLink[]> {
  const roots = recordRoots({
    LOCALAPPDATA: await $.env.get('LOCALAPPDATA'),
    APPDATA: await $.env.get('APPDATA'),
    HOME: await $.env.get('HOME'),
    USERPROFILE: await $.env.get('USERPROFILE'),
  })
  const links: RecordLink[] = []
  for (const folder of await sessionFolders($, roots)) {
    for (const path of await recordsUnder($, folder)) {
      let mtime = 0
      try {
        mtime = (await $.fs.stat(path)).mtimeMs
      } catch {
        continue
      }
      let entry = parsed.get(path)
      if (entry?.mtime !== mtime) {
        try {
          entry = { mtime, link: linkOf(JSON.parse((await $.fs.read(path)) as string)) }
          parsed.set(path, entry)
        } catch {
          // Unreadable or mid-write: what was read before stands, and it is read again next scan.
        }
      }
      if (entry?.link) links.push(entry.link)
    }
  }
  return links
}

/**
 * Reads the records and the descendants' copies, and writes the panel's list of them when it changed. Never
 * throws; one scan at a time.
 */
export async function scanChildren($: EngineInterface): Promise<void> {
  const own = currentSessionId()
  if (isScanning || !own) return
  const gen = generation
  isScanning = true
  try {
    const found = descendants(await scanLinks($), own)
    const now = await $.clock.now()
    const fresh: ChildSession[] = []
    const archived = new Set<string>()
    for (const { link, depth } of found) {
      if (link.isArchived) archived.add(link.id)
      const copies: unknown[] = []
      for (const id of link.engineIds) copies.push(await $.store.get(snapshotKey(id)))
      const summary = summarize(copies, link, depth, now)
      if (summary) fresh.push(summary)
    }
    // Another session took this process over meanwhile: these are not its spawned sessions.
    if (gen !== generation || currentSessionId() !== own) return
    const known: ChildSession[] = await read($, children)
    const next = mergeChildren(known, fresh, archived)
    if (JSON.stringify(next) !== JSON.stringify(known)) await update($, children, () => next)
  } catch {
    // Tried again at the next scan.
  } finally {
    if (gen === generation) isScanning = false
  }
}

/** One scan now, then one every CHILD_SCAN_MS; the previous timer cancelled. */
export function startChildScan($: EngineInterface): void {
  timer?.cancel()
  void scanChildren($)
  timer = $.clock.every(CHILD_SCAN_MS, () => scanChildren($))
}

/** What session.start clears: the timer and the records read. The list itself is the panel's state. */
export const resetChildScan = (): void => {
  timer?.cancel()
  timer = undefined
  parsed.clear()
  openedRuns.clear()
  // A scan under way is left to finish and writes nothing; the next one need not wait for it.
  generation++
  isScanning = false
}

/** How many runs an opened spawned session lists: its running ones first, then its latest finished. */
export const CHILD_RUNS = 8

/** An opened spawned session's runs as listed, and how many more it has. */
export type ChildRuns = { runs: ChildRun[]; more: number }

const STATUSES: readonly AgentStatus[] = ['running', 'done', 'failed', 'idle']

/**
 * The runs an opened session's line lists, from its stored copies: running first (only while the session is running;
 * else a stored running row reads idle), then the latest finished, CHILD_RUNS at most. The folded row is no run.
 */
export function childRunsOf(copies: readonly unknown[], isLive: boolean): ChildRuns {
  const all: ChildRun[] = []
  for (const c of copies) {
    if (typeof c !== 'object' || c === null) continue
    for (const a of rows((c as Record<string, unknown>).agents)) {
      if (a.id === FOLD_ID) continue
      const stored = STATUSES.find(x => x === a.status) ?? 'done'
      all.push({
        description: typeof a.description === 'string' ? a.description : typeof a.type === 'string' ? a.type : '',
        role: typeof a.role === 'string' ? a.role : 'other',
        status: stored === 'running' && !isLive ? 'idle' : stored,
        costUsd: num(a.costUsd),
        startedAt: num(a.startedAt),
        ...(typeof a.endedAt === 'number' ? { endedAt: a.endedAt } : {}),
      })
    }
  }
  const running = all.filter(r => r.status === 'running').sort((x, y) => y.startedAt - x.startedAt)
  const rest = all.filter(r => r.status !== 'running').sort((x, y) => (y.endedAt ?? y.startedAt) - (x.endedAt ?? x.startedAt))
  const listed = [...running, ...rest]
  return { runs: listed.slice(0, CHILD_RUNS), more: Math.max(0, listed.length - CHILD_RUNS) }
}

// Per opened session (record id): its copies' newest save and the runs read from them, so a redraw reads the store
// again only once a copy changed (the scan's figures carry the newest save).
const openedRuns = new Map<string, { savedAt: number; status: string; value: ChildRuns }>()

/**
 * The runs of the spawned sessions whose lines are open, read from their stored copies only when their figures say
 * a copy changed. Never throws: an unreadable copy lists nothing.
 */
export async function openChildRuns($: EngineInterface, kids: readonly ChildSession[], open: readonly string[]): Promise<Record<string, ChildRuns>> {
  const out: Record<string, ChildRuns> = {}
  for (const k of kids) {
    if (!open.includes(k.id) || !k.engineIds?.length) continue
    const kept = openedRuns.get(k.id)
    if (kept && kept.savedAt === k.savedAt && kept.status === k.status) {
      out[k.id] = kept.value
      continue
    }
    try {
      const copies: unknown[] = []
      for (const id of k.engineIds) copies.push(await $.store.get(snapshotKey(id)))
      const value = childRunsOf(copies, k.status === 'running')
      openedRuns.set(k.id, { savedAt: k.savedAt, status: k.status, value })
      out[k.id] = value
    } catch {
      out[k.id] = { runs: [], more: 0 }
    }
  }
  // Closed ones are let go.
  for (const id of openedRuns.keys()) if (!open.includes(id)) openedRuns.delete(id)
  return out
}
