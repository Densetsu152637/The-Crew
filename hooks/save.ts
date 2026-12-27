import { atom, read, update } from 'claude-code'
import type { EngineInterface, Timer } from 'claude-code'

import type { ChildSession, Panel } from '../types'

import { PANEL_INITIAL } from './atoms.ts'
import { capLive } from './fold.ts'
import { fitSnapshot, hasTelemetry, reviveSnapshot, snapshotKey, textBytes } from './keep.ts'
import type { Snapshot } from './keep.ts'
import { currentSessionId, projectRoot, setSessionId } from './session.ts'
import { writeSnapshot } from './store.ts'

const flow = atom({ plugin: 'the-crew', key: 'flow' } as const, null)
const agents = atom({ plugin: 'the-crew', key: 'agents' } as const, [])
const panel = atom({ plugin: 'the-crew', key: 'panel' } as const, PANEL_INITIAL)
// The main session's own usage, drawn as the panel's pinned first row.
const root = atom({ plugin: 'the-crew', key: 'root' } as const, null)
// The sessions this one started (see children.ts).
const children = atom({ plugin: 'the-crew', key: 'children' } as const, [])

// --- keeping the panel between runs of a session. The engine holds a plugin's state for the process
// only, so a session resumed later would start with an empty panel. A copy of its telemetry (see keep.ts)
// goes to the plugin's store under the session's id, written a moment after the panel's state changes.
// Conversations are not copied: the engine reads them from the transcript.
// Each write rewrites the plugin's whole store file, so saves are spaced out; a turn of the main session, and the
// session's end, still save at once.
const SAVE_MS = 10_000
/** The state keys whose change schedules a save. */
export const SAVED_KEYS = new Set(['flow', 'agents', 'root', 'panel', 'children'])
let saveTimer: Timer | undefined

let saving: Promise<void> | undefined
let isSaveDue = false
/**
 * Saves the session's copy now. One save runs at a time: a save asked for meanwhile (the timer, a turn's end)
 * runs once more after it, from the state as it is then, so an older state never queues its write last.
 *
 * @returns the save in flight, so a caller that must have its copy written (a turn's end, a session's) waits for
 * that rerun too; it never rejects (a refused write leaves the previous copy)
 * @remarks Side effects: the pending timer is let go; the session id follows the engine's (after a `/clear`).
 */
export function saveSnapshot($: EngineInterface): Promise<void> {
  saveTimer = undefined
  if (saving) {
    isSaveDue = true
    return saving
  }
  const run = (async () => {
    try {
      do {
        isSaveDue = false
        await saveSnapshotOnce($)
      } while (isSaveDue)
    } finally {
      saving = undefined
      isSaveDue = false
    }
  })()
  saving = run
  return run
}

async function saveSnapshotOnce($: EngineInterface): Promise<void> {
  if (!currentSessionId()) return
  // After a `/clear` the process goes on under a new id with no `session.start`: the copy follows the current id,
  // so the cleared session's copy (written at its `session.end`) is not overwritten by what comes after it.
  try {
    setSessionId((await $.session.id()) || currentSessionId())
  } catch {
    // Keep the id we have.
  }
  try {
    const p: Panel = await read($, panel)
    const project = await projectRoot($)
    const snapshot: Snapshot = {
      shape: 2,
      savedAt: await $.clock.now(),
      flow: await read($, flow),
      agents: await read($, agents),
      root: await read($, root),
      panel: { isCompact: p.isCompact },
      ...(project ? { cwd: project } : {}),
      ...(await childrenToKeep($)),
    }
    // A session with nothing on its panel takes no place in the store, so it never pushes a busy one out.
    if (!hasTelemetry(snapshot)) return
    // Serialized once: its size for the index, and its text to skip a write that would store what is stored.
    const fitted = fitSnapshot(snapshot)
    const json = JSON.stringify(fitted)
    const same = `${currentSessionId()}|${json.replace(/"savedAt":\d+,/, '')}`
    if (same === lastSaved) return
    lastSaved = ''
    await writeSnapshot($, fitted, textBytes(json))
    lastSaved = same
  } catch {
    // The store is a convenience: a refusal leaves the panel, and the previous copy, as they are.
  }
}

// The spawned sessions for the copy, when there are any.
async function childrenToKeep($: EngineInterface): Promise<{ children?: ChildSession[] }> {
  const kids: ChildSession[] = await read($, children)
  return kids.length ? { children: kids } : {}
}

// What the last write stored (its session id and text, `savedAt` left out); '' when unknown.
let lastSaved = ''

/** What the last write stored is unknown again, so the next save writes even an unchanged copy. */
export const forgetLastSaved = (): void => {
  lastSaved = ''
}

/** The pending timed save, if any, is cancelled. */
export const cancelSave = (): void => {
  saveTimer?.cancel()
  saveTimer = undefined
}

/**
 * Saves the session's copy SAVE_MS from now, unless a save is already timed or the session has no id.
 *
 * @throws when the engine's clock refuses the timer
 */
export function scheduleSave($: EngineInterface): void {
  if (currentSessionId() && !saveTimer) saveTimer = $.clock.after(SAVE_MS, () => saveSnapshot($))
}

// The session's stored copy, or undefined when there is none or it cannot be read.
async function storedCopy($: EngineInterface): Promise<Snapshot | undefined> {
  try {
    return reviveSnapshot(await $.store.get(snapshotKey(currentSessionId())))
  } catch {
    return undefined
  }
}

/**
 * Loads the stored copy of this session, if any, only into an empty panel (a hot reload keeps the live state,
 * which is newer than the copy).
 *
 * @throws when the panel's state cannot be read or written; an unreadable copy is no copy
 */
export async function loadSnapshot($: EngineInterface): Promise<void> {
  if (!currentSessionId()) return
  const snapshot = await storedCopy($)
  if (!snapshot) return
  const isEmpty = (await read($, agents)).length === 0 && (await read($, flow)) === null && (await read($, root)) === null
  if (!isEmpty) return
  await update($, flow, () => snapshot.flow)
  await update($, agents, () => capLive(snapshot.agents))
  await update($, root, () => snapshot.root)
  if (snapshot.children?.length) await update($, children, () => snapshot.children ?? [])
  await update($, panel, prev => ({ ...prev, ...snapshot.panel }))
}
