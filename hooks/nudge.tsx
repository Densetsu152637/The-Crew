import type { AgentRun } from '../types'

import type { PaneCtx } from './panectx.ts'

// --- the nudge: an opt-in button on a quiet agent's row (the `nudgeButton` setting, off by default). A first
// press shows the message it would send and where it lands; only Send sends it, through `$.session.send`, which
// resolves once the message is queued: the agent reads it when it next reads its messages.

/** What the nudge's controls add to the tree beside the message text, at most. */
export const NUDGE_CHARS = 700

/**
 * Whether a row carries the nudge: the setting is on, the row is a quiet subagent's.
 *
 * @param c - the pane's context
 * @param a - the row
 * @param quietMs - how long it has been quiet (0 when it is not)
 */
export const hasNudge = (c: PaneCtx, a: AgentRun, quietMs: number): boolean => c.v.isNudgeOn && quietMs > 0 && Boolean(a.agentId)

/** What a row's nudge adds to the tree: nothing without one, its controls, and its message once shown. */
export const nudgeChars = (c: PaneCtx, a: AgentRun, quietMs: number): number =>
  hasNudge(c, a, quietMs) ? NUDGE_CHARS + (c.st.p.nudgeShown === a.agentId ? c.s.nudgeText.length + c.s.nudgeDelivery.length : 0) : 0

/**
 * A quiet row's nudge: its button, or, once pressed, the message, where it lands, and Send and Cancel.
 *
 * @param c - the pane's context
 * @param a - the row
 * @param quietMs - how long it has been quiet (0 when it is not)
 * @returns the controls, or null when the row carries none
 */
export function nudgeControls(c: PaneCtx, a: AgentRun, quietMs: number) {
  const { act, kit: { Box, Text, Button }, s, st } = c
  const agentId = a.agentId ?? ''
  if (!hasNudge(c, a, quietMs)) return null
  if (st.p.nudgeShown !== agentId) {
    return (
      <Box key={`nudge-${a.id}`} flexDirection="row">
        <Button key={`nudge-open-${a.id}`} label={s.nudge} plain onPress={() => act.patch(prev => ({ ...prev, nudgeShown: agentId }))} />
      </Box>
    )
  }
  return (
    <Box key={`nudge-${a.id}`} flexDirection="column">
      <Text dimColor wrap="wrap">{`“${s.nudgeText}” (${s.nudgeDelivery})`}</Text>
      <Box flexDirection="row" gap={2}>
        <Button key={`nudge-send-${a.id}`} label={s.nudgeSend} plain onPress={() => act.nudge(agentId)} />
        <Button key={`nudge-cancel-${a.id}`} label={s.nudgeCancel} plain onPress={() => act.patch(prev => ({ ...prev, nudgeShown: undefined }))} />
      </Box>
    </Box>
  )
}
