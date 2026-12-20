import type { AgentInfo, AgentStatus as HostStatus, SessionContextUsage, TurnCompleteReason } from 'claude-code'

import type { AgentRun } from '../types'

import { chainKey } from './chains.ts'
import { PROFILES, PROFILE_TAG, ROOT_ID, clip, roleOfSpawn, tr, withIdle } from './format.ts'
import type { Usage } from './format.ts'

/** A task's title is clipped to this many characters. */
const TITLE_CHARS = 80
/** A quoted detail (a turn's last line, a refusal's explanation) is clipped to this many characters. */
const DETAIL_CHARS = 160

/** `text` with every run of white space as one space, clipped to `max` characters. */
const oneLine = (text: string, max: number): string => clip(text.replace(/\s+/g, ' '), max)

/**
 * A finished run reused (resumed by a message, a turn started in its loop) is running again: its totals stay,
 * and the time it sat finished is left out of its elapsed time.
 *
 * @param a - the row
 * @param at - when it was reused (ms)
 * @returns the running row; `a` itself when it already runs
 */
export const reactivated = (a: AgentRun, at: number): AgentRun =>
  a.status === 'running'
    ? a
    : {
        ...a,
        status: 'running',
        endedAt: undefined,
        idleMs: (a.idleMs ?? 0) + (a.endedAt === undefined ? 0 : Math.max(0, at - a.endedAt)),
        ...(a.endedAt !== undefined && at > a.endedAt ? { idle: withIdle(a.idle, [a.endedAt, at]) } : {}),
      }

/**
 * What a reused agent is handed: SendMessage's `summary` and its message, or the message alone a resume or a
 * waking turn carries.
 */
export type Task = { summary?: string; prompt?: string }

/**
 * A task's title: its summary, else its message's first line, on one line and clipped to 80 characters.
 *
 * @returns the title, or '' when the task says nothing
 */
export const taskTitle = (t: Task): string =>
  oneLine((t.summary?.trim() || (t.prompt ?? '').split('\n').find(l => l.trim()) || '').trim(), TITLE_CHARS)

/**
 * A finished row given a new task is running again under the task's title: its role follows a new brief's
 * `Profile:` tag and its reported steps start over. A running row is left as it is: a message to a busy agent
 * waits behind its task.
 *
 * @param a - the row
 * @param at - when it was reused (ms)
 * @param task - what it was handed; without a title the row only runs again
 * @returns the renewed row, or `a` when it runs
 */
export const reused = (a: AgentRun, at: number, task: Task = {}): AgentRun => {
  if (a.status === 'running') return a
  const title = taskTitle(task)
  if (!title) return reactivated(a, at)
  const tag = PROFILE_TAG.exec(task.prompt ?? '')?.[1]?.toLowerCase() ?? ''
  // A run keeps the chain it was spawned in, whatever the new task's title; one with none takes the new brief's.
  const chain = a.chain ?? chainKey(task.prompt)
  return {
    ...reactivated(a, at),
    ...(chain ? { chain } : {}),
    description: title,
    role: PROFILES.includes(tag) ? roleOfSpawn(a.type, task.prompt ?? '') : a.role,
    stepDone: undefined,
    stepTotal: undefined,
    stepNote: undefined,
  }
}

/**
 * The list with one agent's row renewed (see `reused`) and moved last, the newest under Running.
 *
 * @returns a new list, or `list` itself when the agent has no row or its row runs
 */
export const renew = (list: AgentRun[], agentId: string, at: number, task?: Task): AgentRun[] => {
  const row = list.find(a => a.agentId === agentId)
  if (!row || row.status === 'running') return list
  return [...list.filter(a => a !== row), reused(row, at, task)]
}

// --- the engine's own word on its agents. `$.agent.list()` gives each agent loop of the session with where it
// stands (AgentInfo.status); no event says when that changes. The rows follow the events, and the list settles
// what they miss: a loop the engine holds after its turn ended, one stopped without a turn's end, one woken unheard.

/** How often the list is read while a subagent's row is running (ms). */
export const HOST_MS = 5000
/** The list may lag an event: within this time of one (ms), a row keeps what the event said. */
export const HOST_GRACE_MS = 2000
/**
 * Whether the list calls a loop at work: not yet started, running a turn, or waiting (held on background work
 * it owns, a plan's approval or an Agent call). Idle between turns, or ended, is not.
 */
export const isHostWorking = (s: HostStatus): boolean => s === 'pending' || s === 'running' || s === 'waiting'
const hostEnd = (s: HostStatus): 'done' | 'failed' => (s === 'failed' || s === 'killed' ? 'failed' : 'done')

// A turn's last non-empty line, collapsed to one line and kept short.
const lastLine = (text: string): string => oneLine(text.split('\n').map(l => l.trim()).filter(Boolean).at(-1) ?? '', DETAIL_CHARS)

/**
 * Why a turn that did not answer ended, in a few words, with what the API or the turn said of it.
 *
 * @param reason - how the turn ended
 * @param answer - the turn's text; its last line is quoted for an interruption or an API error
 * @param refusal - the refusal's category and explanation, for a refusal
 * @returns the reason in words, '' for an answer
 */
export const failReasonOf = (reason: TurnCompleteReason, answer: string, refusal?: { category: string | null; explanation: string | null }): string => {
  const s = tr()
  const said = (word: string, detail: string): string => (detail ? `${word}: ${oneLine(detail, DETAIL_CHARS)}` : word)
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
/**
 * Whether a listed agent is a teammate. A teammate's status in a terminal pane of its own is the word it last
 * wrote in its team's roster, which a pane that closed or died leaves standing: the list is no word on it, and
 * its row follows its events alone.
 */
export const isTeammate = (h: AgentInfo): boolean => h.teammateId !== undefined || h.type === 'teammate'
/** The agents of the list whose status the rows follow: every one but a teammate. */
export const trusted = (host: readonly AgentInfo[]): AgentInfo[] => host.filter(h => !isTeammate(h))

/** Which rows `settle` leaves as their events said: `isHeld`, and those `isWakeable` (all by default) refuses to wake. */
export type SettleRules = {
  isHeld: (agentId: string) => boolean
  isWakeable?: (agentId: string) => boolean
}

// One row against the listed agents: the row as settled, whether the list ended it, and whether the list wakes it.
type SettledRow = { row: AgentRun; isEnded: boolean; isWoken: boolean }

const settleRow = (a: AgentRun, byId: ReadonlyMap<string, AgentInfo>, at: number, rules: SettleRules): SettledRow => {
  const { isHeld, isWakeable = () => true } = rules
  const h = a.agentId ? byId.get(a.agentId) : undefined
  if (!h || !a.agentId) return { row: a, isEnded: false, isWoken: false }
  if (isHostWorking(h.status)) {
    const isWoken = a.status !== 'running' && at - (a.endedAt ?? 0) >= HOST_GRACE_MS && isWakeable(a.agentId)
    return { row: a, isEnded: false, isWoken }
  }
  if (a.status !== 'running' || isHeld(a.agentId)) return { row: a, isEnded: false, isWoken: false }
  const status = hostEnd(h.status)
  return { row: { ...a, status, endedAt: at, ...(status === 'failed' ? { failReason: `${tr().stopped} (${h.status})` } : {}) }, isEnded: true, isWoken: false }
}

/**
 * The rows as the engine's list has them. A finished row whose loop is at work there is running again, moved
 * first under Running, unless `rules.isWakeable` refuses it (a turn that ended by interruption, which the list may
 * lag); a running row whose loop has ended or gone idle is finished. A row the list does not name, or names as
 * a teammate, keeps what its events said, and so does one `rules.isHeld` names (a tool call of its own in flight,
 * an event heard within HOST_GRACE_MS).
 *
 * @param list - the rows
 * @param host - the engine's list
 * @param at - now (ms)
 * @param rules - which rows keep what their events said
 * @returns the settled rows, woken ones renewed in the order they stand; `list` itself when nothing changed
 */
export const settle = (list: AgentRun[], host: readonly AgentInfo[], at: number, rules: SettleRules): AgentRun[] => {
  const byId = new Map(trusted(host).map(h => [h.id, h]))
  const settled = list.map(a => settleRow(a, byId, at, rules))
  const woken = settled.flatMap(r => (r.isWoken && r.row.agentId ? [r.row.agentId] : []))
  const isChanged = settled.some(r => r.isEnded)
  return woken.reduce((out, id) => renew(out, id, at), isChanged ? settled.map(r => r.row) : list)
}

/** What names a new row: everything but its counts, which start at nothing. */
export type RowHead = Pick<AgentRun, 'id' | 'agentId' | 'type' | 'role' | 'description' | 'model' | 'status' | 'startedAt'>

/**
 * A new row: `head`, then counts that start at nothing (no window, tokens, cost or steps; its first round). The
 * fields keep one order, so rows serialize alike.
 */
export const blankRun = (head: RowHead): AgentRun => ({
  ...head,
  contextTokens: 0,
  contextMax: 0,
  inputTokens: 0,
  outputTokens: 0,
  costUsd: 0,
  steps: 0,
  round: 1,
})

/** A fresh, idle row for the main session, counted from `startedAt` (SessionUsage.startedAt, ms). */
export const newRoot = (startedAt: number): AgentRun =>
  blankRun({ id: `crew-${ROOT_ID}`, type: ROOT_ID, role: ROOT_ID, description: '', model: '', status: 'idle', startedAt })

/** The row with its live window as the engine measures it (SessionContextUsage): its fill and its size. */
export const withContext = (r: AgentRun, c: SessionContextUsage): AgentRun => ({
  ...r,
  contextTokens: c.tokens ?? r.contextTokens,
  contextMax: c.window || r.contextMax,
})

/** A request's prompt-side tokens, cache reads and writes included, as the status line counts the window. */
export const inputOf = (u: Usage): number => (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0)

/** The main session's row as drawn, under its title; null before the session started. */
export const rootRow = (r: AgentRun | null): AgentRun | null => (r ? { ...r, description: tr().main } : null)

/**
 * A running row for an agent that had none, named from the engine's list or, without it, from its task.
 *
 * @param agentId - the agent's id, also the row's
 * @param at - when it was found at work (ms)
 * @param info - what the engine's list says of it, if anything
 * @param prompt - its task, for its role and, without a listed name, its title
 */
export const newRun = (agentId: string, at: number, info?: { description?: string; type?: string; name?: string }, prompt?: string): AgentRun => {
  const type = info?.type || 'general-purpose'
  const chain = chainKey(prompt)
  const run = blankRun({
    id: agentId,
    agentId,
    type,
    role: roleOfSpawn(type, prompt ?? ''),
    description: info?.description || info?.name || taskTitle({ prompt }) || agentId,
    model: '',
    status: 'running',
    startedAt: at,
  })
  return chain ? { ...run, chain } : run
}
