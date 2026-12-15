// the-crew: a fork of johnnyvizz's savvy-progress (MIT) that adds the main
// session's own row and a costume per workflow profile. Every namespace below
// (state keys, pane, command, tools) is its own, so both mods can load together.
//
// The engine's scan lists the state a module reads and writes from the atoms written in the file that calls
// `read` or `update`, so each such file declares the atoms it uses itself (plugin 'the-crew', keys flow, agents,
// panel, now, root), the panel's from the initial below.
export const PANEL_INITIAL = {
  isCompact: false,
  usageBack: 0,
  autoOpened: [] as string[],
}

export const TOOL = 'mcp__the-crew__progress'
export const STEP_TOOL = 'mcp__the-crew__step'
export const COMMAND = 'crew'
export const PANE = 'crew-agents'
