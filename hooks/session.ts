import type { EngineInterface } from 'claude-code'

import { projectKey } from './keep.ts'

let sessionId = ''
// The folder the session started in (its start event's), as projectKey writes it: the project when the engine
// cannot say its root, and what a 2.0.0 copy stored.
let sessionCwd = ''

export const currentSessionId = (): string => sessionId
export const setSessionId = (id: string): void => {
  sessionId = id
}
export const startFolder = (): string => sessionCwd
export const setStartFolder = (cwd: string): void => {
  sessionCwd = cwd
}

// The session's project root as projectKey writes it, asked of the engine (it moves with `/cd` or a worktree);
// the folder it started in when the engine cannot say. Stored with its copy so All sessions can find this project's.
export async function projectRoot($: EngineInterface): Promise<string> {
  try {
    const root = projectKey(await $.session.root())
    if (root) return root
  } catch {
    // An engine without the accessor: the start folder.
  }
  return sessionCwd
}
