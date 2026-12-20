// The quiet flag: a running subagent with no step for QUIET_MS that is not held on anything the engine knows of
// (a tool call of its own in flight, a Bash command or a permission prompt among them, or `waiting` in the agent
// list). Read on each redraw the liveness tick drives; no timer of its own. Pure: imports nothing that runs the engine.

import type { AgentRun } from '../types'
import { isHeldAt } from './track.ts'

/** A running subagent with no step for this long is flagged quiet (ms). */
export const QUIET_MS = 10 * 60_000

// Per running subagent: when its last step (or its spawn) was heard.
const stepAt = new Map<string, number>()
// The subagents the engine's list last called `waiting` (held on background work, a plan's approval or an Agent call).
const waiting = new Set<string>()

/** A step of the subagent's (or its spawn) at `at` (ms). */
export const noteStep = (agentId: string, at: number): void => {
  stepAt.set(agentId, at)
}

/** The subagent's run ended: its time goes. */
export const dropStep = (agentId: string): void => {
  stepAt.delete(agentId)
  waiting.delete(agentId)
}

/** The engine's list was read: these subagents are `waiting`, and no other. */
export const setWaiting = (agentIds: Iterable<string>): void => {
  waiting.clear()
  for (const id of agentIds) waiting.add(id)
}

/** The engine held the subagent's loop as `waiting` at its turn's end. */
export const noteWaiting = (agentId: string): void => {
  waiting.add(agentId)
}

/** What session.start clears. */
export const resetQuiet = (): void => {
  stepAt.clear()
  waiting.clear()
}

/**
 * How long a running subagent has been quiet: no step for QUIET_MS while nothing holds it.
 *
 * @param a - the row
 * @param at - now (ms)
 * @returns the quiet time (ms), or 0 when it is not quiet (finished, held, waiting, or no step heard this process)
 */
export const quietFor = (a: AgentRun, at: number): number => {
  if (a.status !== 'running' || !a.agentId) return 0
  const since = stepAt.get(a.agentId)
  if (since === undefined || at - since < QUIET_MS) return 0
  if (waiting.has(a.agentId) || isHeldAt(at)(a.agentId)) return 0
  return at - since
}
