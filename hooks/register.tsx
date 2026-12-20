import type { Register } from 'claude-code'

import type { COMMAND as COMMAND_NAME, PANE as PANE_ID, STEP_TOOL as STEP_TOOL_NAME, TOOL as TOOL_NAME } from './atoms.ts'
import { onAbovePrompt } from './band.tsx'
import { onCommand, onCompact, onMeasure, onSessionEnd, onSessionStart, onStateSet } from './lifecycle.ts'
import { drawPane } from './panerender.ts'
import { onProgress, onStep } from './report-tools.ts'
import { onAppend, onSendMessage, onToolCall, onTurnStart } from './reuse.ts'
import { onSpawn } from './spawn.ts'
import { onTurnComplete, onTurnStep } from './turns.ts'

// The matchers' values, written here: the engine's scan reads a matcher only from a const of this file. Each is
// typed as the name in atoms.ts, so the two cannot drift apart.
const TOOL: typeof TOOL_NAME = 'mcp__the-crew__progress'
const STEP_TOOL: typeof STEP_TOOL_NAME = 'mcp__the-crew__step'
const COMMAND: typeof COMMAND_NAME = 'crew'
const PANE: typeof PANE_ID = 'crew-agents'

/**
 * The plugin's entry, loaded by hooks.json: wires its hooks, in an order the engine keeps (first outermost), to
 * the handlers that keep the panel's state, register the progress and step tools and `/crew`, and draw the pane
 * and the band. Called once per load; each handler that needs the plugin's options is handed them.
 */
export const register: Register = (on, options) => {
  on('session.end', onSessionEnd)
  on('session.start', ($, e, next) => onSessionStart($, e, next, options))
  on('command.run', { command: COMMAND }, onCommand)
  on('tool.call', onToolCall)
  on('tool.call', { tool: TOOL }, ($, e) => onProgress($, e, options))
  on('tool.call', { tool: STEP_TOOL }, onStep)
  on('tool.call', { tool: 'SendMessage' }, onSendMessage)
  on('agent.spawn', ($, e, next) => onSpawn($, e, next, options))
  on('turn.start', onTurnStart)
  on('turn.step', onTurnStep)
  on('session.append', onAppend)
  on('turn.complete', onTurnComplete)
  on('state.set', { plugin: 'the-crew' }, onStateSet)
  on('session.measure', onMeasure)
  on('ui.render', { component: 'Pane', requestId: PANE }, ($, e) => drawPane($, e, options))
  on('ui.render', { component: 'AbovePrompt' }, onAbovePrompt)
  // Crew insights (wt-b): a compaction of the main conversation marks the main row and restarts its runway.
  on('session.compact', onCompact)
}
