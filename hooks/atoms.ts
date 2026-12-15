// the-crew: a fork of johnnyvizz's savvy-progress (MIT) that adds the main
// session's own row and a costume per workflow profile. Every namespace below
// (state keys, pane, command, tools) is its own, so both mods can load together.
//
// The engine's scan lists the state a module reads and writes from the atoms written in the file that calls
// `read` or `update`, so each such file declares the atoms it uses itself (plugin 'the-crew', keys flow, agents,
// panel, now, root), the panel's from the initial below.

/** The panel's state before anything is written: expanded, the usage chart at its latest window, no pane auto-opened. */
export const PANEL_INITIAL = {
  isCompact: false,
  usageBack: 0,
  autoOpened: [] as string[],
}

/** The progress tool's name as the engine calls it (the plugin's MCP-style prefix and `progress`). */
export const TOOL = 'mcp__the-crew__progress'
/** The step tool's name as the engine calls it. */
export const STEP_TOOL = 'mcp__the-crew__step'
/** The slash command that shows or hides the panel: `/crew`. */
export const COMMAND = 'crew'
/** The agents pane's id. */
export const PANE = 'crew-agents'
