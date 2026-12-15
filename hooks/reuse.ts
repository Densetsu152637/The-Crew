import { atom, read, update } from 'claude-code'
import type { EngineInterface, HookOf, MatchedHook } from 'claude-code'

import type { AgentRun } from '../types'

import { safely } from './guard.ts'
import { hostAgents, syncTicker } from './liveness.ts'
import { newRoot, newRun, renew } from './runs.ts'
import type { Task } from './runs.ts'
import { REUSE_DOORS, enterCall, heard, isFinished, isRowed, leaveCall, noteFinished, noteRowed, noteRunning } from './track.ts'

const agents = atom({ plugin: 'the-crew', key: 'agents' } as const, [])
const now = atom({ plugin: 'the-crew', key: 'now' } as const, 0)
// The main session's own usage, drawn as the panel's pinned first row.
const root = atom({ plugin: 'the-crew', key: 'root' } as const, null)

// A finished subagent reused at `at`: its row is running again under its new task, first under Running, unless
// the caller just adopted it (`isAdopted`). Whatever the event it was heard in, the same four steps.
export async function markReused($: EngineInterface, agentId: string, at: number, task?: Task, isAdopted = false): Promise<void> {
  noteRunning(agentId)
  heard(agentId, at)
  if (!isAdopted) await update($, agents, list => renew(list, agentId, at, task))
  await update($, now, () => at)
  await syncTicker($)
}

// A subagent at work with no row (dropped by an older version, folded out of a large stored copy, or
// spawned before the panel loaded) gets one again, running, so its reuse shows. Its description and type
// come from the engine's agent list. A loop the list does not name (the engine's own forks for compaction or
// memory, which carry ids no list names) is no subagent and gets none; a host with no list names none, and
// the row is then named from its task. True when a row was added.
export async function adoptAgent($: EngineInterface, agentId: string, at: number, prompt?: string): Promise<boolean> {
  // An agent known to have a row needs no read: each model request of a subagent asks.
  if (isRowed(agentId)) return false
  if ((await read($, agents)).some(a => a.agentId === agentId)) {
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

// A subagent's tool call: while it is in flight (its permission prompt, a long command) the agent is at work,
// whatever the engine's list says. A call from a finished agent means it is at work again: its row is running,
// first under Running. Only those read the state; every other call is let go without a read.
type ToolCallHook = HookOf<'tool.call'>

export async function onToolCall($: EngineInterface, e: Parameters<ToolCallHook>[1], next: Parameters<ToolCallHook>[2]): Promise<Awaited<ReturnType<ToolCallHook>>> {
  const agentId = e.agentId
  if (!agentId) return next(e)
  const call = enterCall(agentId)
  try {
    if (isFinished(agentId)) {
      await safely($, 'tool call', async () => {
        const at = await $.clock.now()
        noteRunning(agentId)
        heard(agentId, at)
        await markReused($, agentId, at, undefined, await adoptAgent($, agentId, at))
      })
    }
    return await next(e)
  } finally {
    leaveCall(agentId, call)
  }
}

// A message to a finished subagent resumes it with a new task: its row is renewed
// before the send, as a resumed run may end before the call answers.
type SendMessageHook = MatchedHook<'tool.call', { tool: 'SendMessage' }>

export async function onSendMessage($: EngineInterface, e: Parameters<SendMessageHook>[1], next: Parameters<SendMessageHook>[2]): Promise<Awaited<ReturnType<SendMessageHook>>> {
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

// A turn starts: the main loop's row walks while it runs, and a subagent's finished
// row, its agent reused, is running again.
type TurnStartHook = HookOf<'turn.start'>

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
      await markReused($, agentId, at, undefined, true)
    } else if ((await read($, agents)).some(a => a.agentId === agentId && a.status !== 'running')) {
      await markReused($, agentId, at, { prompt: e.text })
    }
  })
  return started
}

// Each row a subagent's conversation keeps (its reply, a tool call's result, a message sent to it):
// a row of a finished subagent means it was reused: its row is running again. Any other agent's rows
// are let go without a state read.
type AppendHook = HookOf<'session.append'>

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
      await markReused($, agentId, at, { prompt }, await adoptAgent($, agentId, at, prompt))
    })
  }
  return stored
}
