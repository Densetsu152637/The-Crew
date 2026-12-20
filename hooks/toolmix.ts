// The tool mix: how often each subagent calls each tool, kept whole only while its run is under way, and written
// to its row as the top three at the row's next write (a step or the turn's end), so a call adds no write of its own.
// Pure: imports nothing that runs the engine.

/** A row keeps this many (tool, calls) pairs. */
export const TOOLS_KEPT = 3
/** A tool's name is clipped to this many characters. */
const TOOL_CHARS = 24
/** The panel's own tools are left out of the mix. */
const OWN_PREFIX = 'mcp__the-crew__'

// Per running subagent: its calls by tool, and whether the counts its row stored were added in yet.
type Mix = { counts: Map<string, number>; isSeeded: boolean }
const mixes = new Map<string, Mix>()

/** A tool's short name: an MCP tool by its own name (`mcp__server__tool` reads `tool`), clipped. */
export const toolName = (tool: string): string => (tool.startsWith('mcp__') ? tool.slice(tool.lastIndexOf('__') + 2) : tool).slice(0, TOOL_CHARS)

/** A subagent called `tool`. */
export const noteTool = (agentId: string, tool: string): void => {
  if (!tool || tool.startsWith(OWN_PREFIX)) return
  const mix = mixes.get(agentId) ?? { counts: new Map<string, number>(), isSeeded: false }
  const name = toolName(tool)
  mix.counts.set(name, (mix.counts.get(name) ?? 0) + 1)
  mixes.set(agentId, mix)
}

/** The top TOOLS_KEPT of `counts`, most calls first, ties by name. */
export const topTools = (counts: Iterable<[string, number]>): [string, number][] =>
  [...counts].sort((x, y) => y[1] - x[1] || x[0].localeCompare(y[0])).slice(0, TOOLS_KEPT)

/**
 * The tool mix a subagent's row should carry: its stored pairs, with the calls since added (the stored ones are
 * folded in once, the first time the run's calls are read).
 *
 * @param agentId - the subagent
 * @param stored - what its row carries now
 * @returns the top pairs, or `stored` itself when no call was heard
 */
export const mixOf = (agentId: string, stored: readonly [string, number][] | undefined): [string, number][] | undefined => {
  const mix = mixes.get(agentId)
  if (!mix) return stored ? [...stored] : undefined
  if (!mix.isSeeded) {
    for (const [name, n] of stored ?? []) mix.counts.set(name, (mix.counts.get(name) ?? 0) + n)
    mix.isSeeded = true
  }
  return topTools(mix.counts)
}

/** The subagent's run ended: its whole counts go, its row keeps the top pairs. */
export const dropMix = (agentId: string): void => {
  mixes.delete(agentId)
}

/** What session.start clears. */
export const resetMix = (): void => {
  mixes.clear()
}

/** A mix as a chip reads it: "Bash 12 · Read 5 · Edit 3". */
export const fmtTools = (pairs: readonly [string, number][] | undefined): string => (pairs ?? []).map(([name, n]) => `${name} ${n}`).join(' · ')
