import { atom, update } from 'claude-code'
import type { EngineInterface, HookOf } from 'claude-code'

import type { AgentRun } from '../types'

import { capLive } from './fold.ts'
import { costOf, sampled, windowOf } from './format.ts'
import { safely } from './guard.ts'
import { hostAgents, recheck, syncTicker, touchNow } from './liveness.ts'
import { adoptAgent } from './reuse.ts'
import { dropStep, noteStep, noteWaiting } from './quiet.ts'
import { failReasonOf, inputOf, isTeammate, newRoot, renew } from './runs.ts'
import { saveSnapshot, cancelSave } from './save.ts'
import { dropMix, mixOf } from './toolmix.ts'
import { dropCalls, heard, isFinished, noteAborted, noteFinished, noteRunning } from './track.ts'

const agents = atom({ plugin: 'the-crew', key: 'agents' } as const, [])
const now = atom({ plugin: 'the-crew', key: 'now' } as const, 0)
// The main session's own usage, drawn as the panel's pinned first row.
const root = atom({ plugin: 'the-crew', key: 'root' } as const, null)

type TurnStepHook = HookOf<'turn.step'>

/**
 * `turn.step`, each model request: the live context, tokens and cost of a subagent or of the main loop. A step of
 * a finished subagent whose turn's start went unheard runs its row again.
 *
 * @param $ - the engine
 * @param e - the event
 * @param next - the rest of the chain
 * @returns the request's own result, its chunks passed through unchanged
 */
export async function* onTurnStep($: EngineInterface, e: Parameters<TurnStepHook>[1], next: Parameters<TurnStepHook>[2]): ReturnType<TurnStepHook> {
  const result = yield* next(e)
  const agentId = e.agentId
  const usage = result.usage
  if (!usage) return result
  await safely($, 'turn step', async () => {
    if (!agentId) {
      const model = usage.model || e.model
      const at = await $.clock.now()
      await update($, root, prev => {
        const r = prev ?? newRoot(at)
        return {
          ...r,
          model,
          effort: typeof e.effort === 'string' ? e.effort : r.effort,
          // The input side, as the status line counts the window (SessionContextUsage.tokens).
          contextTokens: inputOf(usage),
          contextMax: r.contextMax || windowOf(model),
          inputTokens: (r.inputTokens || 0) + inputOf(usage),
          outputTokens: (r.outputTokens || 0) + (usage.output_tokens || 0),
          rate: sampled(r, at, usage.output_tokens || 0),
          costUsd: r.costUsd + costOf(model, usage, true),
          steps: r.steps + 1,
        }
      })
      await touchNow($, at)
      return
    }

    const model = usage.model || e.model
    const at = await $.clock.now()
    heard(agentId, at)
    noteStep(agentId, at)
    await adoptAgent($, agentId, at)
    // A step of a finished agent whose turn's start went unheard: running again, first under Running, as a
    // turn's start would have put it.
    if (isFinished(agentId)) {
      noteRunning(agentId)
      await update($, agents, list => renew(list, agentId, at))
    }
    const stepped = await update($, agents, list =>
      list.map((a): AgentRun =>
        a.agentId !== agentId
          ? a
          : {
              ...a,
              model,
              effort: typeof e.effort === 'string' ? e.effort : a.effort,
              status: 'running',
              endedAt: undefined,
              contextTokens: inputOf(usage) + (usage.output_tokens || 0),
              contextMax: windowOf(model),
              inputTokens: (a.inputTokens || 0) + inputOf(usage),
              outputTokens: (a.outputTokens || 0) + (usage.output_tokens || 0),
              rate: sampled(a, at, usage.output_tokens || 0),
              costUsd: a.costUsd + costOf(model, usage, true),
              steps: a.steps + 1,
              ...withTools(a, agentId),
            },
      ),
    )
    await touchNow($, at)
    await syncTicker($, stepped)
  })
  return result
}

type TurnCompleteHook = HookOf<'turn.complete'>

// The row's tool mix as the calls since its last write leave it (see toolmix.ts); nothing when it has none.
const withTools = (a: AgentRun, agentId: string): Pick<AgentRun, 'tools'> => {
  const tools = mixOf(agentId, a.tools)
  return tools?.length ? { tools } : {}
}

// How a turn's end leaves a row: unchanged while the engine holds its loop, else done or failed with the reason.
function endOf(e: Parameters<TurnCompleteHook>[1], at: number, isHeld: boolean): Partial<AgentRun> {
  if (isHeld) return {}
  if (e.reason === 'answer') return { status: 'done', endedAt: at, failReason: undefined }
  return { status: 'failed', endedAt: at, failReason: failReasonOf(e.reason, e.answer, e.reason === 'refusal' ? e.refusal : undefined) }
}

// A subagent's row at its turn's end (see `endOf`). A run whose steps went unseen still gets the turn's own sum,
// added to the turns before it when the agent was reused.
function finishRow(a: AgentRun, e: Parameters<TurnCompleteHook>[1], at: number, isHeld: boolean): AgentRun {
  const usage = a.steps === 0 ? e.usage : undefined
  return {
    ...a,
    ...endOf(e, at, isHeld),
    ...(a.agentId ? withTools(a, a.agentId) : {}),
    ...(usage
      ? {
          model: usage.model || a.model,
          inputTokens: (a.inputTokens || 0) + inputOf(usage),
          outputTokens: (a.outputTokens || 0) + (usage.output_tokens || 0),
          costUsd: a.costUsd + costOf(usage.model || a.model, usage, false),
        }
      : {}),
  }
}

/**
 * `turn.complete`: a subagent's row finishes (done, or failed with the reason) unless the engine holds its loop on
 * work it owns; the main loop's row rests. The list is read again a moment later. A main turn's end saves the copy
 * now, as the process may end next; a subagent's leaves it to the timed save its row's change scheduled, since each
 * write rewrites the whole store and a busy crew ends turns often.
 *
 * @param $ - the engine
 * @param e - the event
 * @param next - the rest of the chain
 * @returns the rest of the chain's result
 */
export async function onTurnComplete($: EngineInterface, e: Parameters<TurnCompleteHook>[1], next: Parameters<TurnCompleteHook>[2]): Promise<Awaited<ReturnType<TurnCompleteHook>>> {
  await safely($, 'turn complete', async () => {
    const agentId = e.agentId
    if (agentId) {
      const at = await $.clock.now()
      // A turn ended, but the engine may hold the agent's loop on work it owns (a background command, an Agent
      // call, a plan's approval): it is still at work, and its row stays running until the list says it ended.
      // Not for a teammate, whose listed status may be stale, nor after an interruption.
      const host = e.reason === 'aborted' ? undefined : (await hostAgents($))?.find(h => h.id === agentId)
      const isHeld = host !== undefined && !isTeammate(host) && host.status === 'waiting'
      // The turn is over: a tool call it left unanswered (a permission prompt cancelled) no longer holds the row.
      dropCalls(agentId)
      if (isHeld) {
        heard(agentId, at)
        noteWaiting(agentId)
      } else noteFinished(agentId)
      // An interrupted run is woken by an event of its own, not by a list that may not have caught up.
      if (e.reason === 'aborted') noteAborted(agentId)
      // A row follows its events alone; its conversation is not read.
      // Past the live cap, the oldest finished rows fold into one (see `capLive`).
      await update($, agents, list => capLive(list.map(a => (a.agentId === agentId ? finishRow(a, e, at, isHeld) : a))))
      // The run is over: what was kept for it while it ran goes (its row keeps its top tools).
      if (!isHeld) {
        dropMix(agentId)
        dropStep(agentId)
      }
      await update($, now, () => at)
      await syncTicker($)
      recheck($, at)
    } else {
      // The main loop's turn ended: its row rests until the next prompt.
      const at = await $.clock.now()
      await update($, root, (prev): AgentRun => ({ ...(prev ?? newRoot(at)), status: 'idle' }))
      await update($, now, () => at)
      await syncTicker($)
    }
  })
  // A main turn is over: write the copy now rather than after the usual wait, as the process may end next.
  if (!e.agentId) {
    cancelSave()
    await saveSnapshot($)
  }
  return next(e)
}
