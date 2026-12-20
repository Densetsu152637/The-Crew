import { atom, read, update } from 'claude-code'
import type { EngineInterface, HookOf, MatchedHook } from 'claude-code'

import type { AgentRun } from '../types'

import { confirmRevived, isArchived, reviveArchived } from './fold.ts'
import { safely } from './guard.ts'
import { hostAgents, syncTicker } from './liveness.ts'
import { newRoot, newRun, renew } from './runs.ts'
import { noteTool } from './toolmix.ts'
import type { Task } from './runs.ts'
import { REUSE_DOORS, enterCall, heard, isFinished, isRowed, leaveCall, noteFinished, noteRowed, noteRunning } from './track.ts'

const agents = atom({ plugin: 'the-crew', key: 'agents' } as const, [])
const now = atom({ plugin: 'the-crew', key: 'now' } as const, 0)
// The main session's own usage, drawn as the panel's pinned first row.
const root = atom({ plugin: 'the-crew', key: 'root' } as const, null)

/**
 * A finished subagent reused at `at` (ms): it is heard, its row is running again under its new task, first under
 * Running, and the panel's time and ticker follow.
 *
 * @throws when the panel's state cannot be written
 */
export async function markReused($: EngineInterface, agentId: string, at: number, task?: Task): Promise<void> {
  noteRunning(agentId)
  heard(agentId, at)
  await update($, agents, list => renew(list, agentId, at, task))
  await update($, now, () => at)
  await syncTicker($)
}

/**
 * A subagent reused at `at` (ms) whose row was just adopted (see `adoptAgent`), so it already runs, newest: it is
 * heard, and the panel's time and ticker follow.
 *
 * @throws when the panel's state cannot be written
 */
async function markAdoptedReused($: EngineInterface, agentId: string, at: number): Promise<void> {
  noteRunning(agentId)
  heard(agentId, at)
  await update($, now, () => at)
  await syncTicker($)
}

// The agent `to` names in the engine's list (by id or name), or undefined from a host without one.
async function listedId($: EngineInterface, to: string): Promise<string | undefined> {
  try {
    return (await $.agent.list()).find(l => l.id === to || l.name === to)?.id
  } catch {
    // No agent list from this host: the resume's own spawn renews the row.
    return undefined
  }
}

/**
 * A subagent at work with no row (dropped by an older version, folded out of a large stored copy, or spawned
 * before the panel loaded) gets one again, running, so its reuse shows. Its description and type come from the
 * engine's agent list. A loop the list does not name (the engine's own forks for compaction or memory, which carry
 * ids no list names) is no subagent and gets none; a host with no list names none, and the row is then named from
 * its task.
 *
 * @param prompt - the agent's task, for a row the list cannot name
 * @returns true when a row was added
 * @throws when the panel's state cannot be read or written
 */
export async function adoptAgent($: EngineInterface, agentId: string, at: number, prompt?: string): Promise<boolean> {
  // An agent known to have a row needs no read: each model request of a subagent asks.
  if (isRowed(agentId)) return false
  if ((await read($, agents)).some(a => a.agentId === agentId)) {
    noteRowed(agentId)
    return false
  }
  // A run folded out of the live list comes back as its own row, finished, for the caller to mark reused.
  if (isArchived(agentId)) {
    confirmRevived(agentId, await update($, agents, list => reviveArchived(list, agentId)))
    noteRowed(agentId)
    return false
  }
  const host = await hostAgents($)
  const info = host?.find(l => l.id === agentId)
  if (host && !info) return false
  const run = newRun(agentId, at, info, prompt)
  await update($, agents, list => (list.some(a => a.agentId === agentId) ? list : [...list, run]))
  noteRowed(agentId)
  noteRunning(agentId)
  heard(agentId, at)
  return true
}

type ToolCallHook = HookOf<'tool.call'>

/**
 * `tool.call`, any tool: while a subagent's call is in flight (its permission prompt, a long command) the agent is
 * at work, whatever the engine's list says. A call from a finished agent means it is at work again: its row is
 * running, first under Running. Only those read the state; every other call is let go without a read.
 *
 * @param $ - the engine
 * @param e - the event
 * @param next - the rest of the chain
 * @returns the call's own result; the panel's bookkeeping never fails it
 */
export async function onToolCall($: EngineInterface, e: Parameters<ToolCallHook>[1], next: Parameters<ToolCallHook>[2]): Promise<Awaited<ReturnType<ToolCallHook>>> {
  const agentId = e.agentId
  if (!agentId) return next(e)
  // Counted in memory only; the row takes its top tools at its next write (see toolmix.ts).
  noteTool(agentId, e.tool)
  const call = enterCall(agentId)
  try {
    if (isFinished(agentId)) {
      await safely($, 'tool call', async () => {
        const at = await $.clock.now()
        noteRunning(agentId)
        heard(agentId, at)
        if (await adoptAgent($, agentId, at)) await markAdoptedReused($, agentId, at)
        else await markReused($, agentId, at)
      })
    }
    return await next(e)
  } finally {
    leaveCall(agentId, call)
  }
}

type SendMessageHook = MatchedHook<'tool.call', { tool: 'SendMessage' }>

/**
 * `tool.call` of SendMessage: a message to a finished subagent resumes it with a new task, so its row is renewed
 * before the send, as a resumed run may end before the call answers. A refused or failed send puts the row back.
 *
 * @param $ - the engine
 * @param e - the event
 * @param next - the rest of the chain
 * @returns the send's own result
 * @throws what the send threw, after the row is put back
 */
export async function onSendMessage($: EngineInterface, e: Parameters<SendMessageHook>[1], next: Parameters<SendMessageHook>[2]): Promise<Awaited<ReturnType<SendMessageHook>>> {
  // The model's input: a text is taken as one, anything else (a structured message) is no task for the row.
  const input: Readonly<Record<string, unknown>> = { ...e }
  const text = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined)
  const to = typeof input.to === 'string' ? input.to.replace(/\s*\[[^\]]*\]$/, '').trim() : ''
  // The row this message resumes, renewed before the send (null when it resumes none).
  const row = await safely($, 'message', async (): Promise<AgentRun | null> => {
    let list = await read($, agents)
    if (!to || (!list.some(a => a.agentId && a.status !== 'running') && !isArchived(to))) return null
    const id = list.some(a => a.agentId === to) || isArchived(to) ? to : await listedId($, to)
    // A run folded out of the live list comes back as its own row before it is renewed.
    if (id && isArchived(id) && !list.some(a => a.agentId === id)) {
      list = await update($, agents, rows => reviveArchived(rows, id))
      confirmRevived(id, list)
      noteRowed(id)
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
      noteFinished(agentId)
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
}

type TurnStartHook = HookOf<'turn.start'>

/**
 * `turn.start`: the main loop's row walks while it runs, and a subagent's finished row, its agent reused, is
 * running again (a row is adopted for an agent that has none).
 *
 * @param $ - the engine
 * @param e - the event
 * @param next - the rest of the chain
 * @returns the turn's own start
 */
export async function onTurnStart($: EngineInterface, e: Parameters<TurnStartHook>[1], next: Parameters<TurnStartHook>[2]): Promise<Awaited<ReturnType<TurnStartHook>>> {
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
      await markAdoptedReused($, agentId, at)
    } else if ((await read($, agents)).some(a => a.agentId === agentId && a.status !== 'running')) {
      await markReused($, agentId, at, { prompt: e.text })
    }
  })
  return started
}

type AppendHook = HookOf<'session.append'>

/**
 * `session.append`: each row a subagent's conversation keeps (its reply, a tool call's result, a message sent to
 * it). A new input (REUSE_DOORS) for a finished subagent, or one with no row, means it was reused: its row is
 * running again. Any other row is let go without a state read.
 *
 * @param $ - the engine
 * @param e - the event
 * @param next - the rest of the chain
 * @returns the append's own result
 */
export async function onAppend($: EngineInterface, e: Parameters<AppendHook>[1], next: Parameters<AppendHook>[2]): Promise<Awaited<ReturnType<AppendHook>>> {
  const stored = await next(e)
  const agentId = e.agentId
  if (!agentId || stored.deny !== undefined) return stored
  // A new input for an agent that is finished, or that has no row: it is at work again. Only these doors
  // read the state; every other row is let go without one.
  if (REUSE_DOORS.has(e.door)) {
    await safely($, 'appended row', async () => {
      if (!isFinished(agentId) && (await read($, agents)).some(a => a.agentId === agentId && a.status === 'running')) return
      const at = await $.clock.now()
      // The row carries the new task's brief.
      const content = e.message.content as unknown
      const text = Array.isArray(content) ? content.map(b => (b as { text?: unknown }).text).find(t => typeof t === 'string') : content
      const prompt = typeof text === 'string' ? text : undefined
      if (await adoptAgent($, agentId, at, prompt)) await markAdoptedReused($, agentId, at)
      else await markReused($, agentId, at, { prompt })
    })
  }
  return stored
}
