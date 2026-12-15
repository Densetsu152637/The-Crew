import { atom, read, update } from 'claude-code'
import type { EngineInterface, HookOf, PluginOptions } from 'claude-code'

import type { AgentRun } from '../types'

import { norm, roleOfSpawn, windowOf } from './format.ts'
import { safely } from './guard.ts'
import { syncTicker } from './liveness.ts'
import { autoOpen } from './panectl.ts'
import { adoptAgent, markReused } from './reuse.ts'
import { heard, noteFinished, noteRowed, noteRunning } from './track.ts'

const agents = atom({ plugin: 'the-crew', key: 'agents' } as const, [])
const now = atom({ plugin: 'the-crew', key: 'now' } as const, 0)

type SpawnArgs = Parameters<HookOf<'agent.spawn'>>

/**
 * `agent.spawn`: a fresh spawn adds its running row (or names a row already adopted for it); a resume renews its
 * row before the run starts, as the run may end before the spawn answers, and a refused resume leaves it as it
 * was.
 * @param $ - the engine
 * @param e - the event
 * @param next - the rest of the chain
 * @param options - the plugin's options (`autoOpen`)
 * @returns the spawn's own result
 * @throws what the spawn threw, after a resumed row is put back
 */
export async function onSpawn($: EngineInterface, e: SpawnArgs[1], next: SpawnArgs[2], options: PluginOptions): Promise<Awaited<ReturnType<HookOf<'agent.spawn'>>>> {
  // A resume renews its row before the run starts, as the run may end before the
  // spawn answers; a refused resume leaves it as it was.
  const resumed = e.resume?.agentId
  const before = resumed
    ? await safely($, 'resume', async () => {
        const row = (await read($, agents)).find(a => a.agentId === resumed)
        if (row) await markReused($, resumed, await $.clock.now(), { prompt: e.prompt })
        return row
      })
    : undefined
  if (resumed && before) {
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
  if (resumed) {
    const started = await next(e)
    if (started.deny === undefined) {
      await safely($, 'resume adopt', async () => {
        await adoptAgent($, resumed, await $.clock.now(), e.prompt)
        await syncTicker($)
      })
    }
    return started
  }

  const started = await next(e)
  if (started.deny !== undefined) return started

  await safely($, 'spawn', async () => {
    const at = await $.clock.now()
    let isPriorDone = false
    await update($, agents, list => {
      const id = started.agentId ?? e.tool_use_id
      const round = 1 + list.filter(a => a.id !== id && norm(a.description) === norm(e.description) && e.description).length
      const run: AgentRun = {
        id,
        agentId: started.agentId,
        type: e.subagentType,
        role: roleOfSpawn(e.subagentType, e.prompt),
        description: e.description,
        model: started.model,
        status: 'running',
        startedAt: at,
        contextTokens: 0,
        contextMax: windowOf(started.model),
        inputTokens: 0,
        outputTokens: 0,
        costUsd: 0,
        steps: 0,
        round,
      }
      // The run may have been adopted already (its first step, its brief stored, heard before the spawn
      // answered): that row keeps what it counted and its state, and takes the spawn's name, role and type.
      const prior = list.find(a => a.id === run.id)
      isPriorDone = prior !== undefined && prior.status !== 'running'
      const row: AgentRun = prior
        ? { ...prior, type: run.type, role: run.role, description: run.description, round, model: prior.model || run.model, contextMax: prior.contextMax || run.contextMax, startedAt: Math.min(prior.startedAt, run.startedAt) }
        : run
      // Every row is kept: a cap dropped the oldest ones, their totals with them, and a reused one never showed running.
      return [...list.filter(a => a.id !== run.id), row]
    })
    if (started.agentId) {
      noteRowed(started.agentId)
      if (isPriorDone) noteFinished(started.agentId)
      else noteRunning(started.agentId)
      heard(started.agentId, at)
    }
    await update($, now, () => at)
    await syncTicker($)
    // `off` keeps the panel shut; `any` is the default, and the engine reads a value the option no longer lists as it.
    if (options.autoOpen !== 'off') await autoOpen($, 'any-agent')
  })
  return started
}
