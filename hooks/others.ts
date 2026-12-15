import type { EngineInterface } from 'claude-code'

import type { AgentRun } from '../types'

import { isFolded } from './format.ts'
import { INDEX_KEY, projectKey, readIndex, reviveSnapshot, snapshotKey } from './keep.ts'
import type { OtherSessions } from './pane.ts'
import { currentSessionId, projectRoot, startFolder } from './session.ts'

// Other stored sessions of this project, read for the usage chart's All sessions scope: once, when that scope is
// first drawn, and again after the scope is chosen anew. `null` until a read is complete.
let otherSessions: OtherSessions | null = null
// Counts the times `otherSessions` was dropped: a read that began before a drop is stale and is not kept.
let otherGeneration = 0

// Copies saved before 2.0 name no folder and stay out. `isComplete` is false when the project or the store
// could not be read: the result is drawn but not kept, so the next drawing reads again.
async function readOtherSessions($: EngineInterface): Promise<OtherSessions & { isComplete: boolean }> {
  const out = { runs: [] as AgentRun[], sessions: 0, folded: 0, isComplete: false }
  const keys = new Set([await projectRoot($), startFolder()].filter(Boolean))
  if (keys.size === 0) return out
  try {
    for (const e of readIndex(await $.store.get(INDEX_KEY))) {
      if (e.id === currentSessionId()) continue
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

/** The other sessions are read again at their next drawing; a read under way when this is called is not kept. */
export const dropOthers = (): void => {
  otherSessions = null
  otherGeneration++
}

const NO_OTHERS: OtherSessions = { runs: [], sessions: 0, folded: 0 }

/**
 * This project's other stored sessions, for All sessions: read once and kept until the scope is chosen again.
 *
 * @param $ - the engine, for the store
 * @param isAllSessions - whether the chart's scope is All sessions; otherwise nothing is read
 * @returns their runs and counts; empty for this session's scope. Never throws: an unreadable store answers what
 * was read, and the next drawing reads again.
 */
export async function readOthers($: EngineInterface, isAllSessions: boolean): Promise<OtherSessions> {
  if (!isAllSessions) return NO_OTHERS
  if (otherSessions) return otherSessions
  const generation = otherGeneration
  const result = await readOtherSessions($)
  if (result.isComplete && generation === otherGeneration) otherSessions = result
  return result
}
