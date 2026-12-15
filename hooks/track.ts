import { HOST_GRACE_MS } from './runs.ts'

// Subagents (by agent id) known to have a row, so a model request of one reads no state to find out. Filled as
// rows are found or made; an agent whose row is let go is dropped (see `forget`).
const rowedAgents = new Set<string>()
// Finished subagents (by agent id): a row stored in the conversation of one of these means it was reused.
const finishedAgents = new Set<string>()
// A reused subagent always starts from a new input: a brief (`prompt`) or a message sent to it (`delivery`).
// Its replies and tool results after it finished are not reuse.
export const REUSE_DOORS = new Set(['prompt', 'delivery'])
// Per subagent: when an event last showed it at work, and how many of its tool calls are in flight (a
// permission prompt and a long command included). Either holds its row running against the engine's list.
const heardAt = new Map<string, number>()
// Calls are kept one by one, so a call its turn left behind (dropped at the turn's end) cannot take a later one's place.
const inTool = new Map<string, Set<object>>()
export const isHeldAt = (at: number) => (agentId: string): boolean =>
  (inTool.get(agentId)?.size ?? 0) > 0 || at - (heardAt.get(agentId) ?? -Infinity) < HOST_GRACE_MS
// Agents whose last turn ended by interruption: the list may still call them at work for a while, so only an
// event of their own (a turn, a step, a tool call, a message or a resume) wakes them, not the list.
const abortedAgents = new Set<string>()
// An event showed the agent at work.
export const heard = (agentId: string, at: number): void => {
  heardAt.set(agentId, at)
  abortedAgents.delete(agentId)
}
// An agent whose row was let go: nothing kept for it stays behind, however long the session runs. (The size cap
// folds rows only in the stored copy, which is loaded after `session.start` has cleared all of these.)
export const forget = (agentId: string): void => {
  rowedAgents.delete(agentId)
  finishedAgents.delete(agentId)
  heardAt.delete(agentId)
  inTool.delete(agentId)
  abortedAgents.delete(agentId)
}

export const isRowed = (agentId: string): boolean => rowedAgents.has(agentId)
export const noteRowed = (agentId: string): void => {
  rowedAgents.add(agentId)
}

export const isFinished = (agentId: string): boolean => finishedAgents.has(agentId)
export const noteFinished = (agentId: string): void => {
  finishedAgents.add(agentId)
}
export const noteRunning = (agentId: string): void => {
  finishedAgents.delete(agentId)
}
export const setFinished = (agentIds: Iterable<string>): void => {
  finishedAgents.clear()
  for (const id of agentIds) finishedAgents.add(id)
}

export const isAborted = (agentId: string): boolean => abortedAgents.has(agentId)
export const noteAborted = (agentId: string): void => {
  abortedAgents.add(agentId)
}

export const enterCall = (agentId: string): object => {
  const call = {}
  const calls = inTool.get(agentId) ?? new Set<object>()
  calls.add(call)
  inTool.set(agentId, calls)
  return call
}
export const leaveCall = (agentId: string, call: object): void => {
  const left = inTool.get(agentId)
  left?.delete(call)
  if (left?.size === 0) inTool.delete(agentId)
}
export const dropCalls = (agentId: string): void => {
  inTool.delete(agentId)
}

// What session.start clears: every set but `finishedAgents`, which it rebuilds from the panel's state.
export const resetTracking = (): void => {
  heardAt.clear()
  inTool.clear()
  abortedAgents.clear()
  rowedAgents.clear()
}
