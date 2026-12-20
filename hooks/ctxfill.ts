// The context runway: how many more turns the main session's window holds at the pace it filled over its last
// few turns. Pure: imports nothing that runs the engine.

import type { AgentRun } from '../types'

/** The main row keeps its fill after this many of its latest turns. */
export const FILLS_KEPT = 5
/** No runway is shown before this many turns were measured. */
export const FILLS_MIN = 3
/** A runway past this many turns reads as this many and more. */
const RUNWAY_MAX = 99

/**
 * The fills with one more turn's added: kept to the latest FILLS_KEPT. A fill below the last one (the window
 * was compacted or cleared) starts the record over, as the pace before it no longer says anything.
 *
 * @param fills - the fills so far, oldest first
 * @param tokens - the window's fill after this turn
 */
export const withFill = (fills: readonly number[] | undefined, tokens: number): number[] => {
  const prior = fills ?? []
  const last = prior.at(-1)
  if (last !== undefined && tokens < last) return [tokens]
  return [...prior, tokens].slice(-FILLS_KEPT)
}

/**
 * The turns the window holds at its average growth over the fills kept: null before FILLS_MIN turns, while the
 * window does not grow, or with no window size.
 *
 * @param a - the main session's row
 * @returns whole turns left (at most RUNWAY_MAX + 1, read as "99+"), or null
 */
export const runwayTurns = (a: Pick<AgentRun, 'fills' | 'contextMax'>): number | null => {
  const fills = a.fills ?? []
  if (fills.length < FILLS_MIN || !a.contextMax) return null
  const first = fills[0] ?? 0
  const last = fills.at(-1) ?? 0
  const growth = (last - first) / (fills.length - 1)
  if (growth <= 0) return null
  return Math.min(RUNWAY_MAX + 1, Math.max(0, Math.floor((a.contextMax - last) / growth)))
}

/** A runway as the main row reads it: "≈9 turns", "≈99+ turns", or '' when there is none. */
export const fmtRunway = (a: Pick<AgentRun, 'fills' | 'contextMax'>, turnsWord: string): string => {
  const n = runwayTurns(a)
  return n === null ? '' : `≈${n > RUNWAY_MAX ? `${RUNWAY_MAX}+` : n} ${turnsWord}`
}
