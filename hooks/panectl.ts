import { atom, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'

import { PANE, PANEL_INITIAL } from './atoms.ts'
import { tr } from './format.ts'

const panel = atom({ plugin: 'the-crew', key: 'panel' } as const, PANEL_INITIAL)
const now = atom({ plugin: 'the-crew', key: 'now' } as const, 0)

/**
 * Puts a run's transcript in the app's main view, as picking it from the tasks list does. Where the app will not
 * show one, or `agentId` is '', nothing happens; never throws.
 */
export async function openThread($: EngineInterface, agentId: string): Promise<void> {
  if (!agentId) return
  try {
    await $.ui.view({ agentId })
  } catch {
    // A host without the view: nothing to open.
  }
}

/**
 * Opens the agents pane, or closes it when it is up. Opening writes the panel's time first, so it draws current.
 *
 * @returns true when it ends up open
 * @throws when the engine refuses to list, open or close panes
 */
export async function togglePane($: EngineInterface): Promise<boolean> {
  const isOpen = (await $.ui.panes()).some(p => p.id === PANE)
  if (isOpen) {
    await $.ui.close({ id: PANE })
    return false
  }
  const at = await $.clock.now()
  await update($, now, () => at)
  await $.ui.open({ id: PANE, title: tr().pane })
  return true
}

/**
 * Opens the agents pane once for the reason `key` (a flow's title, `any-agent`, `session-start`). The keys already
 * used are kept in the panel's state, so a closed pane is not reopened by a different reason taking turns with an
 * earlier one.
 *
 * @throws when the panel's state cannot be written
 */
export async function autoOpen($: EngineInterface, key: string): Promise<void> {
  // The key is taken in the same update that checks it, so two callers at once do not both open; a refused open
  // gives it back, and a later call tries again.
  let isTaken = false
  await update($, panel, prev => {
    const used = prev.autoOpened ?? []
    isTaken = !used.includes(key)
    return isTaken ? { ...prev, autoOpened: [...used, key] } : prev
  })
  if (!isTaken) return
  try {
    await $.ui.open({ id: PANE, title: tr().pane })
  } catch {
    await update($, panel, prev => ({ ...prev, autoOpened: (prev.autoOpened ?? []).filter(k => k !== key) }))
  }
}
