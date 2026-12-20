// Task chains: runs grouped by the task ID their briefs carry, so the rounds of one task (an innovator and its
// critic, an implementer and its fixes) read as one line. Pure: imports nothing that runs the engine.

import type { AgentRun, AgentStatus } from '../types'
import { elapsed, isFolded, roleLabel } from './format.ts'

/** A brief's `Task ID:` field: the first word after it, on any line. */
const TASK_ID = /\bTask ID:\s*(\S+)/i
/** Characters a task ID's word may end with that belong to the sentence, not the ID. */
const TRAILING = /[.,;:)\]]+$/
/** A round suffix on an ID with no `/`: `foo-r3`. */
const ROUND_SUFFIX = /-r\d+$/i
/** A chain key is clipped to this many characters, so a stored copy stays small whatever a brief says. */
const KEY_CHARS = 60
/** A chain is drawn once this many runs share its key. */
export const CHAIN_MIN = 2

/**
 * The chain a brief's run joins: its `Task ID:` before the first `/` (`crew-innov/innov-r2` joins `crew-innov`),
 * or, with no `/`, the ID less a trailing `-r<N>` (`foo-r3` joins `foo`).
 *
 * @param prompt - the run's brief
 * @returns the key, or undefined for a brief with no task ID (the run stays ungrouped)
 */
export const chainKey = (prompt: string | undefined): string | undefined => {
  const id = TASK_ID.exec(prompt ?? '')?.[1]?.replace(TRAILING, '') ?? ''
  const slash = id.indexOf('/')
  const key = slash >= 0 ? id.slice(0, slash) : id.replace(ROUND_SUFFIX, '')
  return key ? key.slice(0, KEY_CHARS) : undefined
}

/** The runs that share a chain key, oldest first. */
export type Chain = { key: string; runs: AgentRun[] }

/**
 * The chains of a list: every key at least CHAIN_MIN runs share, newest chain first (by its latest start). A
 * folded row and a run with no key join none.
 */
export const chainsOf = (list: readonly AgentRun[]): Chain[] => {
  const groups = new Map<string, AgentRun[]>()
  for (const a of list) {
    if (!a.chain || isFolded(a)) continue
    const runs = groups.get(a.chain)
    if (runs) runs.push(a)
    else groups.set(a.chain, [a])
  }
  const latest = (c: Chain): number => c.runs.reduce((m, a) => Math.max(m, a.startedAt), 0)
  return [...groups]
    .filter(([, runs]) => runs.length >= CHAIN_MIN)
    .map(([key, runs]): Chain => ({ key, runs: [...runs].sort((x, y) => x.startedAt - y.startedAt) }))
    .sort((x, y) => latest(y) - latest(x))
}

/** A chain as its one line reads it: rounds, roles (with counts), estimated cost, time from first start to now or last end, and state. */
export type ChainSummary = { rounds: number; roles: string; costUsd: number; timeMs: number; status: AgentStatus }

/**
 * What a chain's line says. Its state is running while any run runs, else its latest run's.
 *
 * @param c - the chain
 * @param at - now (ms)
 */
export const chainSummary = (c: Chain, at: number): ChainSummary => {
  const counts = new Map<string, number>()
  for (const a of c.runs) counts.set(roleLabel(a), (counts.get(roleLabel(a)) ?? 0) + 1)
  const roles = [...counts].map(([r, n]) => (n > 1 ? `${r}×${n}` : r)).join(' ')
  const isRunning = c.runs.some(a => a.status === 'running')
  const first = c.runs.reduce((m, a) => Math.min(m, a.startedAt), Infinity)
  const last = isRunning ? Math.max(at, first) : c.runs.reduce((m, a) => Math.max(m, a.endedAt ?? a.startedAt + elapsed(a, at)), first)
  const latest = c.runs.at(-1)
  return {
    rounds: c.runs.length,
    roles,
    costUsd: c.runs.reduce((n, a) => n + a.costUsd, 0),
    timeMs: Math.max(0, last - first),
    status: isRunning ? 'running' : (latest?.status ?? 'done'),
  }
}
