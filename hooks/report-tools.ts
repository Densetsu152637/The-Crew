import { atom, read, update } from 'claude-code'
import type { EngineInterface, MatchedHook, PluginOptions } from 'claude-code'

import { COMMAND, STEP_TOOL, TOOL } from './atoms.ts'
import { blank, isNewFlow, label, merge, parseProgress, parseStep, PHASES, withWorking } from './flow.ts'
import { PROFILES } from './format.ts'
import { syncTicker } from './liveness.ts'
import { autoOpen } from './panectl.ts'
import { forget } from './track.ts'

const flow = atom({ plugin: 'the-crew', key: 'flow' } as const, null)
const agents = atom({ plugin: 'the-crew', key: 'agents' } as const, [])

type ToolDescriptor = Parameters<EngineInterface['tool']['register']>[0]
type CommandDescriptor = Parameters<EngineInterface['command']['register']>[0]

/** The progress tool's descriptor for `$.tool.register`, built fresh for each registration. */
export const progressTool = (): ToolDescriptor => ({
  name: 'progress',
  description:
    'Report the progress of an orchestrated plan to the progress bar above the prompt and the agents panel. ' +
    'Call it after presenting the plan (title, total, tasks, phase "delegate"), each time a task is accepted (done), ' +
    'when switching phase or re-planning (tasks), and once at the end with finished: true. Fields left out keep their previous value. ' +
    'For the main session only: a call from a subagent is ignored (workers report with `step`).',
  inputSchema: {
    type: 'object',
    properties: {
      title: { type: 'string', description: 'Short name of the overall task, a few words.' },
      total: { type: 'integer', minimum: 0, description: 'Number of planned worker tasks.' },
      done: { type: 'integer', minimum: 0, description: 'Number of tasks accepted after review.' },
      phase: { type: 'string', enum: [...PHASES] },
      finished: { type: 'boolean', description: 'True once the flow is closed.' },
      tasks: {
        type: 'array',
        description:
          'The planned worker tasks in order, numbered from 1. Each title must equal the Agent tool `description` the task will be delegated with, so the panel can match runs to tasks.',
        items: {
          type: 'object',
          properties: {
            title: { type: 'string', description: 'A few words; reused verbatim as the Agent description.' },
            role: { type: 'string', enum: [...PROFILES], description: 'The profile the task will be delegated as; drawn in its costume.' },
            after: { type: 'array', items: { type: 'integer' }, description: 'Numbers of the tasks this one waits for.' },
          },
          required: ['title'],
        },
      },
    },
  },
})

/** The step tool's descriptor for `$.tool.register`: not deferred, so every worker has it. */
export const stepTool = (): ToolDescriptor => ({
  name: 'step',
  description:
    'For subagents: report progress on your own task to the agents panel. ' +
    'Right after reading the brief, call it with `total` (your plan in 3-8 steps) and `done: 0`; ' +
    'call it again as each step finishes. Cheap and silent: it only draws a bar.',
  inputSchema: {
    type: 'object',
    properties: {
      done: { type: 'integer', minimum: 0, description: 'Steps finished so far.' },
      total: { type: 'integer', minimum: 1, description: 'Steps planned; may change if the plan changes.' },
      note: { type: 'string', description: 'The step in progress, a few words.' },
    },
    required: ['done'],
  },
  // In every agent's tool list, not behind ToolSearch: workers do not go looking for it.
  isDeferred: false,
})

/** The `/crew` command's descriptor for `$.command.register`. */
export const crewCommand = (): CommandDescriptor => ({
  name: COMMAND,
  description: 'Show or hide the crew panel: the main session plus running, finished and planned subagents, with model, context, cost and time',
  argumentHint: 'open',
})

type ProgressHook = MatchedHook<'tool.call', { tool: typeof TOOL }>

/**
 * The progress tool: the main session reports its orchestrated flow. A new flow clears the finished rows; a plan
 * with tasks opens the pane once per flow.
 *
 * @param $ - the engine
 * @param e - the call, its input parsed by `parseProgress`
 * @param options - the plugin's options (`autoOpen`)
 * @returns the tool's result text: the flow's label, or why a subagent's call was ignored
 */
export async function onProgress($: EngineInterface, e: Parameters<ProgressHook>[1], options: PluginOptions): Promise<Awaited<ReturnType<ProgressHook>>> {
  // The flow is the main session's: a call from a worker's loop carries its agentId
  // and changes nothing, or any subagent could rename, finish or reset the flow.
  if (e.agentId) return { result: 'ignored: only the main session reports the flow' }
  const input = parseProgress(e)
  const prev = await read($, flow)
  if (isNewFlow(prev, input) && input.title !== undefined) {
    // A new flow starts with a clean list; agents still running stay. What was kept for the rows let go goes too.
    const before = await read($, agents)
    const kept = await update($, agents, list => list.filter(a => a.status === 'running'))
    const left = new Set(kept.map(a => a.agentId))
    for (const a of before) if (a.agentId && !left.has(a.agentId)) forget(a.agentId)
    await syncTicker($)
  }
  const next = await update($, flow, p => merge(p, input))
  if (next && input.tasks?.length && options.autoOpen !== 'off') await autoOpen($, next.title)
  return { result: `ok: ${label(withWorking(next ?? blank(), await read($, agents)))}` }
}

type StepHook = MatchedHook<'tool.call', { tool: typeof STEP_TOOL }>

/**
 * The step tool: a worker's own progress. The call runs in the worker's loop, so its agentId names the row.
 *
 * @param $ - the engine
 * @param e - the call, its input parsed by `parseStep`
 * @returns the tool's result text: ok, or why it was ignored
 */
export async function onStep($: EngineInterface, e: Parameters<StepHook>[1]): Promise<Awaited<ReturnType<StepHook>>> {
  const input = parseStep(e)
  const agentId = e.agentId
  if (!agentId) return { result: 'ignored: only subagents report steps' }
  let matched = false
  await update($, agents, list =>
    list.map(a => {
      if (a.agentId !== agentId) return a
      matched = true
      const total = Math.max(0, Math.round(input.total ?? a.stepTotal ?? 0))
      const done = Math.max(0, Math.round(input.done ?? a.stepDone ?? 0))
      return { ...a, stepTotal: total, stepDone: total ? Math.min(total, done) : done, stepNote: input.note }
    }),
  )
  return { result: matched ? 'ok' : `ignored: no panel row for agent ${agentId}` }
}
