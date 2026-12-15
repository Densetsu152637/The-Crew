import type { EngineInterface } from 'claude-code'

import { projectKey } from './keep.ts'

let sessionId = ''
// The folder the session started in (its start event's), as projectKey writes it: the project when the engine
// cannot say its root, and what a 2.0.0 copy stored.
let sessionCwd = ''

/** The session's id, '' before the session started or when the engine gave none. */
export const currentSessionId = (): string => sessionId
/** The session's id is now `id`. */
export const setSessionId = (id: string): void => {
  sessionId = id
}
/** The folder the session started in, as projectKey writes it; '' when unknown. */
export const startFolder = (): string => sessionCwd
/** The session started in `cwd` (already as projectKey writes it). */
export const setStartFolder = (cwd: string): void => {
  sessionCwd = cwd
}

/**
 * The session's project root as projectKey writes it, asked of the engine (it moves with `/cd` or a worktree);
 * the folder it started in when the engine cannot say. Stored with its copy so All sessions can find this project's.
 *
 * @returns the root, or the start folder ('' when that is unknown too); never throws
 */
export async function projectRoot($: EngineInterface): Promise<string> {
  try {
    const root = projectKey(await $.session.root())
    if (root) return root
  } catch {
    // An engine without the accessor: the start folder.
  }
  return sessionCwd
}
