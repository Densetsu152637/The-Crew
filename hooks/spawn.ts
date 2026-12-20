import { atom, read, update } from 'claude-code'
import type { EngineInterface, HookOf, PluginOptions } from 'claude-code'

import type { AgentRun } from '../types'

import { chainKey } from './chains.ts'
import { capLive, confirmRevived, isArchived, reviveArchived } from './fold.ts'
import { norm, roleOfSpawn, windowOf } from './format.ts'
import { safely } from './guard.ts'
import { syncTicker } from './liveness.ts'
import { autoOpen } from './panectl.ts'
import { adoptAgent, markReused } from './reuse.ts'
import { noteStep } from './quiet.ts'
import { blankRun } from './runs.ts'
import { heard, noteFinished, noteRowed, noteRunning } from './track.ts'

const agents = atom({ plugin: 'the-crew', key: 'agents' } as const, [])
const now = atom({ plugin: 'the-crew', key: 'now' } as const, 0)

type SpawnHook = HookOf<'agent.spawn'>
type SpawnEvent = Parameters<SpawnHook>[1]
type SpawnNext = Parameters<SpawnHook>[2]
type SpawnResult = Awaited<ReturnType<SpawnHook>>

/**
 * `agent.spawn`: a fresh spawn adds its running row (or names a row already adopted for it); a resume renews its
 * row before the run starts, as the run may end before the spawn answers, and a refused resume leaves it as it
 * was.
 *
 * @param $ - the engine
 * @param e - the event
 * @param next - the rest of the chain
 * @param options - the plugin's options (`autoOpen`)
 * @returns the spawn's own result
 * @throws what the spawn threw, after a resumed row is put back
 */
export async function onSpawn($: EngineInterface, e: SpawnEvent, next: SpawnNext, options: PluginOptions): Promise<SpawnResult> {
  // A resume renews its row before the run starts, as the run may end before the
  // spawn answers; a refused resume leaves it as it was.
  const resumed = e.resume?.agentId
  const before = resumed
    ? await safely($, 'resume', async () => {
        // A resumed agent whose run was folded out of the live list: its run comes back as its row first.
        if (isArchived(resumed)) confirmRevived(resumed, await update($, agents, list => reviveArchived(list, resumed)))
        const row = (await read($, agents)).find(a => a.agentId === resumed)
        if (row) await markReused($, resumed, await $.clock.now(), { prompt: e.prompt })
        return row
      })
    : undefined
  if (resumed && before) return resumeWithRow($, e, next, before)
  if (resumed) return resumeWithoutRow($, e, next, resumed)
  return spawnFresh($, e, next, options)
}

// A resume whose row was renewed before the run: a refused or failed resume puts the row back as it was.
async function resumeWithRow($: EngineInterface, e: SpawnEvent, next: SpawnNext, before: AgentRun): Promise<SpawnResult> {
  const resumed = before.agentId ?? ''
  const restore = (): Promise<unknown> =>
    safely($, 'resume restore', async () => {
      if (before.status !== 'running') noteFinished(resumed)
      await update($, agents, list => list.map(a => (a.id === before.id && a.status === 'running' && before.status !== 'running' ? before : a)))
      await syncTicker($)
    })
  try {
    const started = await next(e)
    if (started.deny !== undefined) await restore()
    return started
  } catch (err) {
    await restore()
    throw err
  }
}

// A resume of an agent with no row: once it starts, the agent is adopted.
async function resumeWithoutRow($: EngineInterface, e: SpawnEvent, next: SpawnNext, resumed: string): Promise<SpawnResult> {
  const started = await next(e)
  if (started.deny === undefined) {
    await safely($, 'resume adopt', async () => {
      await adoptAgent($, resumed, await $.clock.now(), e.prompt)
      await syncTicker($)
    })
  }
  return started
}

// A fresh spawn: once it starts, its running row, or the row already adopted for it under the spawn's name.
async function spawnFresh($: EngineInterface, e: SpawnEvent, next: SpawnNext, options: PluginOptions): Promise<SpawnResult> {
  const started = await next(e)
  if (started.deny !== undefined) return started

  await safely($, 'spawn', async () => {
    const at = await $.clock.now()
    let isPriorDone = false
    await update($, agents, list => {
      const id = started.agentId ?? e.tool_use_id
      const round = 1 + list.filter(a => a.id !== id && norm(a.description) === norm(e.description) && e.description).length
      const chain = chainKey(e.prompt)
      const run: AgentRun = {
        ...blankRun({
          id,
          agentId: started.agentId,
          type: e.subagentType,
          role: roleOfSpawn(e.subagentType, e.prompt),
          description: e.description,
          model: started.model,
          status: 'running',
          startedAt: at,
        }),
        contextMax: windowOf(started.model),
        round,
        // The task chain is read once, from the brief's `Task ID:`, and kept on the run through reuse.
        ...(chain ? { chain } : {}),
      }
      // The run may have been adopted already (its first step, its brief stored, heard before the spawn
      // answered): that row keeps what it counted and its state, and takes the spawn's name, role and type.
      const prior = list.find(a => a.id === run.id)
      isPriorDone = prior !== undefined && prior.status !== 'running'
      const row: AgentRun = prior
        ? { ...prior, type: run.type, role: run.role, description: run.description, round, model: prior.model || run.model, contextMax: prior.contextMax || run.contextMax, startedAt: Math.min(prior.startedAt, run.startedAt), ...(run.chain ? { chain: prior.chain ?? run.chain } : {}) }
        : run
      // No row is dropped: past the live cap the oldest finished ones fold into one row that keeps their totals.
      return capLive([...list.filter(a => a.id !== run.id), row])
    })
    if (started.agentId) {
      noteRowed(started.agentId)
      if (isPriorDone) noteFinished(started.agentId)
      else noteRunning(started.agentId)
      heard(started.agentId, at)
      if (!isPriorDone) noteStep(started.agentId, at)
    }
    await update($, now, () => at)
    await syncTicker($)
    // `off` keeps the panel shut; `any` is the default, and the engine reads a value the option no longer lists as it.
    if (options.autoOpen !== 'off') await autoOpen($, 'any-agent')
  })
  return started
}
