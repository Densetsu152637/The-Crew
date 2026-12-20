import type { EngineInterface } from 'claude-code'

// Archived sessions' copies are let go as soon as the panel learns of the archive. The engine raises no
// event for it: the Claude desktop app archives a session by marking its own record of it
// (`claude-code-sessions/**/local_<id>.json`, `isArchived: true`), which names the engine's session id as
// `cliSessionId` (and `lastAssistantCliSessionId`). The panel reads those records; a record unchanged since
// the last scan is not read again. Everything here is best effort: no desktop app, an unreadable record or
// a format that moved on means nothing is discarded, never that anything else is.

/** Where the desktop app may keep its session records, by platform, from the environment. */
export function recordRoots(env: { LOCALAPPDATA?: string; APPDATA?: string; HOME?: string; USERPROFILE?: string }): string[] {
  const slash = (p: string) => p.replace(/\\/g, '/').replace(/\/+$/, '')
  const home = slash(env.HOME || env.USERPROFILE || '')
  const roots: string[] = []
  if (env.LOCALAPPDATA) roots.push(`${slash(env.LOCALAPPDATA)}/Claude-Data`)
  if (env.APPDATA) roots.push(`${slash(env.APPDATA)}/Claude`)
  if (home) roots.push(`${home}/Library/Application Support/Claude`, `${home}/.config/Claude`)
  return roots
}

/** The engine session ids an archived record names; none for a record that is not archived. */
export function archivedIds(record: unknown): string[] {
  if (typeof record !== 'object' || record === null) return []
  const r = record as Record<string, unknown>
  if (r.isArchived !== true) return []
  return [r.cliSessionId, r.lastAssistantCliSessionId].filter((x, i, all): x is string => typeof x === 'string' && x !== '' && all.indexOf(x) === i)
}

/** How many folders deep a scan for records goes. */
const MAX_DEPTH = 4

/** The entries of folder `dir`, or none when it cannot be listed (a folder that is not there, or not readable). */
async function listDir($: EngineInterface, dir: string) {
  try {
    return await $.fs.list(dir)
  } catch {
    return null
  }
}

/** Every `local_*.json` under `dir`, a few levels deep. */
async function records($: EngineInterface, dir: string, depth = 0): Promise<string[]> {
  if (depth > MAX_DEPTH) return []
  const entries = await listDir($, dir)
  if (!entries) return []
  const out: string[] = []
  for (const e of entries) {
    const path = `${dir}/${e.name}`
    if (e.kind === 'dir') out.push(...(await records($, path, depth + 1)))
    else if (e.kind === 'file' && /^local_.*\.json$/.test(e.name)) out.push(path)
  }
  return out
}

/** The `claude-code-sessions` folders the desktop app keeps, under any of its data folders. */
export async function sessionFolders($: EngineInterface, roots: readonly string[]): Promise<string[]> {
  const out: string[] = []
  for (const root of roots) {
    const entries = await listDir($, root)
    if (!entries) continue
    for (const e of entries) {
      if (e.kind !== 'dir') continue
      if (e.name === 'claude-code-sessions') out.push(`${root}/${e.name}`)
      else {
        // The Windows store build nests its data one folder down (`Claude-Data/<package>/`).
        // Not a data folder when it cannot be listed.
        const inner = await listDir($, `${root}/${e.name}`)
        if (inner?.some(x => x.kind === 'dir' && x.name === 'claude-code-sessions')) out.push(`${root}/${e.name}/claude-code-sessions`)
      }
    }
  }
  return out
}

/** Every `local_*.json` under `dir`, a few levels deep (for the scan of spawned sessions). */
export function recordsUnder($: EngineInterface, dir: string): Promise<string[]> {
  return records($, dir)
}

/** Per record: its last-seen change time, so an unchanged one is not read again in this process. */
const seen = new Map<string, number>()

/** Forgets which records the scan has read, so the next scan reads them all again (for tests). */
export const resetArchiveScan = (): void => seen.clear()

/**
 * The engine session ids of every session the desktop app has archived, as its records stand now, and a
 * `commit` that marks the records read as seen. The caller commits once it has acted on the ids, so a record
 * whose copies could not be discarded is read again at the next scan.
 */
export async function scanArchived($: EngineInterface, roots: readonly string[]): Promise<{ ids: Set<string>; commit: () => void }> {
  const ids = new Set<string>()
  const read = new Map<string, number>()
  for (const folder of await sessionFolders($, roots)) {
    for (const path of await records($, folder)) {
      let mtime = 0
      try {
        mtime = (await $.fs.stat(path)).mtimeMs
      } catch {
        continue
      }
      if (seen.get(path) === mtime) continue
      try {
        for (const id of archivedIds(JSON.parse((await $.fs.read(path)) as string))) ids.add(id)
        read.set(path, mtime)
      } catch {
        // Unreadable or mid-write: tried again next scan.
      }
    }
  }
  return { ids, commit: () => read.forEach((mtime, path) => seen.set(path, mtime)) }
}
