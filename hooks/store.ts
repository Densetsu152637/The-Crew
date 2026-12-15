import type { EngineInterface, Timer } from 'claude-code'

import { recordRoots, resetArchiveScan, scanArchived } from './archive.ts'
import { INDEX_KEY, promote, readIndex, snapshotKey, touchIndex } from './keep.ts'
import type { Snapshot } from './keep.ts'
import { currentSessionId } from './session.ts'

// Stores `snapshot` and the index. A refusal (the store full of older copies) drops the least recently
// saved other sessions one at a time and tries again; the session's previous copy stays until a new one lands.
// The store's index is read, changed and written back by more than one writer (a save, the archive scan):
// they run one at a time, so neither writes over the other's change.
let storeChain: Promise<unknown> = Promise.resolve()
const inOrder = <T,>(f: () => Promise<T>): Promise<T> => {
  const run = storeChain.then(f, f)
  storeChain = run.catch(() => undefined)
  return run
}

/**
 * Stores `snapshot` under the session's id, and the index with it, in order with the other writers.
 *
 * @param bytes - the copy's serialized size, for the index
 * @throws the store's error when the write fails even after dropping MAX_EVICTIONS other sessions' copies
 */
export function writeSnapshot($: EngineInterface, snapshot: Snapshot, bytes: number): Promise<void> {
  return inOrder(() => writeSnapshotNow($, snapshot, bytes))
}
// The engine's store names no capacity refusal apart from any other write error, so one write drops at most this
// many other sessions' copies: a transient error does not empty the store.
const MAX_EVICTIONS = 3
async function writeSnapshotNow($: EngineInterface, snapshot: Snapshot, bytes: number): Promise<void> {
  const { index, dropped } = touchIndex(await $.store.get(INDEX_KEY), currentSessionId(), bytes)
  for (const id of dropped) await $.store.delete(snapshotKey(id))
  const others = index.slice(1)
  for (let evicted = 0; ; evicted++) {
    try {
      await $.store.set(snapshotKey(currentSessionId()), snapshot)
      await $.store.set(INDEX_KEY, [index[0], ...others])
      return
    } catch (err) {
      const oldest = evicted < MAX_EVICTIONS ? others.pop() : undefined
      if (!oldest) throw err
      await $.store.delete(snapshotKey(oldest.id))
    }
  }
}

/**
 * Lets go of copies left behind by an index that lost them (a write cut short, an older version), so they never
 * count against the store's cap unseen. Runs in order with the writers, the index read inside: a save landing
 * between the index and the keys would otherwise have its fresh copy let go as unknown.
 *
 * @throws the store's error when it cannot be listed or read
 */
export function sweepStore($: EngineInterface): Promise<void> {
  return inOrder(async () => {
    const known = new Set(readIndex(await $.store.get(INDEX_KEY)).map(e => snapshotKey(e.id)))
    for (const key of await $.store.keys()) if (key.startsWith('session:') && !known.has(key)) await $.store.delete(key)
  })
}

/**
 * Moves the session first in the index: one opened again, in use, is the last to be dropped, however old.
 *
 * @throws the store's error when the index cannot be read or written
 */
export function promoteSession($: EngineInterface): Promise<void> {
  return inOrder(async () => {
    const index = promote(await $.store.get(INDEX_KEY), currentSessionId())
    if (index) await $.store.set(INDEX_KEY, index)
  })
}

// Copies of sessions the desktop app has archived are let go at once (see archive.ts); the open session's never.
const ARCHIVE_SCAN_MS = 5 * 60_000
let archiveTimer: Timer | undefined
let isScanning = false
async function discardArchived($: EngineInterface): Promise<void> {
  if (isScanning) return
  isScanning = true
  try {
    const roots = recordRoots({
      LOCALAPPDATA: await $.env.get('LOCALAPPDATA'),
      APPDATA: await $.env.get('APPDATA'),
      HOME: await $.env.get('HOME'),
      USERPROFILE: await $.env.get('USERPROFILE'),
    })
    const { ids, commit } = await scanArchived($, roots)
    // This session's own copy is never discarded while it runs; its record is read again later (after a
    // `/clear`, this process goes on as another session and may discard it then).
    const own = currentSessionId()
    const isOwn = ids.has(own)
    const archived = new Set([...ids].filter(id => id !== own))
    if (archived.size > 0) {
      await inOrder(async () => {
        const index = readIndex(await $.store.get(INDEX_KEY))
        for (const e of index) if (archived.has(e.id)) await $.store.delete(snapshotKey(e.id))
        // Read again just before the write: a save between the two keeps its entry.
        const now = readIndex(await $.store.get(INDEX_KEY))
        const kept = now.filter(e => !archived.has(e.id))
        if (kept.length !== now.length) await $.store.set(INDEX_KEY, kept)
      })
    }
    if (!isOwn) commit()
  } catch {
    // Tried again at the next scan.
  } finally {
    isScanning = false
  }
}

/**
 * The archive scan starts over: one scan now, then one every ARCHIVE_SCAN_MS, the previous timer cancelled.
 * Copies of sessions the desktop app archived are let go at each; the open session's never.
 *
 * @throws when the engine's clock refuses the timer (the scan already started is let run)
 */
export function startArchiveScan($: EngineInterface): void {
  archiveTimer?.cancel()
  resetArchiveScan()
  void discardArchived($)
  archiveTimer = $.clock.every(ARCHIVE_SCAN_MS, () => discardArchived($))
}
