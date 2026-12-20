import { atom, update } from 'claude-code'
import type { EngineInterface, MatchedHook, PluginOptions } from 'claude-code'

import { PANEL_INITIAL } from './atoms.ts'
import type { PANE } from './atoms.ts'
import { drawDesktop } from './desktop.tsx'
import { tr } from './format.ts'
import { safely } from './guard.ts'
import { memo } from './memo.ts'
import { dropOthers } from './others.ts'
import { deriveView } from './pane.ts'
import type { PaneActions, PaneCtx } from './panectx.ts'
import { openThread } from './panectl.ts'
import { readPane } from './readpane.ts'
import { drawTerminal } from './terminal.tsx'

const panel = atom({ plugin: 'the-crew', key: 'panel' } as const, PANEL_INITIAL)

// The agents a nudge is on its way to: a second press of Send before the first is through sends nothing.
const sending = new Set<string>()

type PaneHook =MatchedHook<'ui.render', { component: 'Pane'; requestId: typeof PANE }>

/**
 * Draws the agents pane for one redraw: reads its state, builds the actions its buttons call, and hands both to
 * the renderer of the surface asking (the desktop's drawings, or text rows anywhere else).
 *
 * @param $ - the engine, used for the state reads and kept only by the actions' closures
 * @param e - the render event: its surface and `bodyColumns` pick the renderer and its width
 * @param options - the plugin's options (`showChart` and the layout's choices)
 * @returns the pane's element tree
 * @remarks Side effects: the first draw on a surface registers it and may restart the ticker (see `readPane`);
 * the drawing memo starts a new generation before the draw.
 */
export async function drawPane($: EngineInterface, e: Parameters<PaneHook>[1], options: PluginOptions): Promise<Awaited<ReturnType<PaneHook>>> {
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
    // Resolves once the message is queued: the agent reads it when it next reads its messages. Sent once per press
    // of a shown nudge: the message is put away before the send is awaited, and a second press while it is on its
    // way (or after it was put away) sends nothing.
    nudge: agentId =>
      safely($, 'nudge', async () => {
        if (sending.has(agentId)) return
        sending.add(agentId)
        try {
          let isShown = false
          await update($, panel, prev => {
            isShown = prev.nudgeShown === agentId
            return isShown ? { ...prev, nudgeShown: undefined } : prev
          })
          if (isShown) await $.session.send({ to: { agentId }, text: tr().nudgeText })
        } finally {
          sending.delete(agentId)
        }
      }),
  }
  const c: PaneCtx = { act, kit: ui, s: tr(), st, v: deriveView(st, options) }
  memo.begin()
  if (e.surface === 'desktop' && 'Svg' in ui) return drawDesktop(c, ui.Svg, e.props.bodyColumns)
  return drawTerminal(c, e.props.bodyColumns)
}
