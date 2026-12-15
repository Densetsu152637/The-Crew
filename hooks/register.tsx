import { atom, update } from 'claude-code'
import type { Register } from 'claude-code'

import { PANEL_INITIAL } from './atoms.ts'
import type { COMMAND as COMMAND_NAME, PANE as PANE_ID, STEP_TOOL as STEP_TOOL_NAME, TOOL as TOOL_NAME } from './atoms.ts'
import { onAbovePrompt } from './band.tsx'
import { drawDesktop } from './desktop.tsx'
import { tr } from './format.ts'
import { onCommand, onMeasure, onSessionEnd, onSessionStart, onStateSet } from './lifecycle.ts'
import { memo } from './memo.ts'
import { dropOthers } from './others.ts'
import { deriveView } from './pane.ts'
import type { PaneActions, PaneCtx } from './panectx.ts'
import { openThread } from './panectl.ts'
import { readPane } from './readpane.ts'
import { onProgress, onStep } from './report-tools.ts'
import { onAppend, onSendMessage, onToolCall, onTurnStart } from './reuse.ts'
import { onSpawn } from './spawn.ts'
import { drawTerminal } from './terminal.tsx'
import { onTurnComplete, onTurnStep } from './turns.ts'

// The matchers' values, written here: the engine's scan reads a matcher only from a const of this file. Each is
// typed as the name in atoms.ts, so the two cannot drift apart.
const TOOL: typeof TOOL_NAME = 'mcp__the-crew__progress'
const STEP_TOOL: typeof STEP_TOOL_NAME = 'mcp__the-crew__step'
const COMMAND: typeof COMMAND_NAME = 'crew'
const PANE: typeof PANE_ID = 'crew-agents'

const panel = atom({ plugin: 'the-crew', key: 'panel' } as const, PANEL_INITIAL)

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
  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const ui = $.ui.resolve(e)
    const isDesktop = e.surface === 'desktop' && 'Svg' in ui
    const st = await readPane($, options, { surface: e.surface, isDesktop })
    const act: PaneActions = {
      patch: change => update($, panel, change),
      open: agentId => openThread($, agentId),
      chooseScope: scope => {
        dropOthers()
        return update($, panel, prev => ({ ...prev, usageScope: scope, usageBack: 0 }))
      },
    }
    const c: PaneCtx = { act, kit: ui, s: tr(), st, v: deriveView(st, options) }
    memo.begin()
    if (e.surface === 'desktop' && 'Svg' in ui) return drawDesktop(c, ui.Svg, e.props.bodyColumns)
    return drawTerminal(c, e.props.bodyColumns)
  })
  on('ui.render', { component: 'AbovePrompt' }, onAbovePrompt)
}
