import { atom, update } from 'claude-code'
import type { EngineInterface, SessionRateLimit } from 'claude-code'

import type { RunwayView } from '../types'

// A1, the rate-limit runway: when a rate-limit window fills at its recent pace, shown as one line in the band.
// The windows are account-wide, so every session's samples go to one store key that all sessions share; the
// view of the most urgent window is this session's `the-crew.runway` atom, which the band draws.

const runway = atom({ plugin: 'the-crew', key: 'runway' } as const, null)

/** The store key of the shared samples: outside `session:*`, so the snapshot sweep leaves it alone. */
export const RUNWAY_KEY = 'runway'
/** The samples kept per window kind, newest last. */
export const RING = 32
/** No projection before this many samples ... */
export const MIN_SAMPLES = 3
/** ... spanning at least this long (ms). */
export const MIN_SPAN_MS = 10 * 60_000
// A reading at the same per cent as the last within this long adds nothing: it is not kept, so N sessions
// measuring at once do not crowd the ring with one moment.
const SAME_MS = 60_000

/** One reading: when (seconds since the epoch, to keep the store small) and the per cent used. */
export type Sample = [t: number, percent: number]
/** One window kind's samples in its current window, which `resetsAt` names. */
export type Window = { resetsAt?: string; samples: Sample[] }
/** Every window kind's samples, by kind (`five_hour`, `seven_day`, `spend_limit`). */
export type Windows = Record<string, Window>

/**
 * A window's reset to the nearest minute, as an ISO string: what names the window in the samples and in the cap's
 * markers, so a reset reported a second apart from one reading to the next is the same window. A value that does
 * not parse is kept as it is.
 *
 * @param resetsAt - the reset as a rate-limit reading reports it
 * @returns the reset to the minute, or undefined for none
 */
export function resetMinute(resetsAt: string | undefined): string | undefined {
  if (!resetsAt) return undefined
  const ms = Date.parse(resetsAt)
  return Number.isFinite(ms) ? new Date(Math.round(ms / 60_000) * 60_000).toISOString() : resetsAt
}

const resetMs = (resetsAt: string | undefined): number | undefined => {
  if (!resetsAt) return undefined
  const ms = Date.parse(resetsAt)
  return Number.isFinite(ms) ? ms : undefined
}

/**
 * The window's samples with a new reading: a new window (a different `resetsAt`, or one whose reset passed) or a
 * falling per cent starts the ring again; at most RING samples, the oldest dropped.
 *
 * @param prev - the kind's samples so far, if any
 * @param r - the reading
 * @param at - now (ms)
 * @returns the kind's samples, a new object
 */
export function addSample(prev: Window | undefined, r: SessionRateLimit, at: number): Window {
  const t = Math.round(at / 1000)
  const resetsAt = resetMinute(r.resetsAt)
  const fresh: Window = { ...(resetsAt ? { resetsAt } : {}), samples: [[t, r.percentUsed]] }
  // A stored window written before resets were rounded is compared rounded too.
  if (!prev || resetMinute(prev.resetsAt) !== resetsAt) return fresh
  const reset = resetMs(prev.resetsAt)
  if (reset !== undefined && at >= reset) return fresh
  const last = prev.samples[prev.samples.length - 1]
  if (!last || r.percentUsed < last[1]) return fresh
  if (r.percentUsed === last[1] && (t - last[0]) * 1000 < SAME_MS) return prev
  return { ...fresh, samples: [...prev.samples, [t, r.percentUsed] as Sample].slice(-RING) }
}

/**
 * When the window fills at its pace so far: a least-squares line through its samples, once there are MIN_SAMPLES
 * spanning MIN_SPAN_MS; undefined before that floor, or when it is not filling.
 *
 * @param w - the window's samples
 * @returns the moment it reaches 100% (ms), or undefined
 */
export function fullAt(w: Window): number | undefined {
  const s = w.samples
  if (s.length < MIN_SAMPLES) return undefined
  const first = s[0]
  const last = s[s.length - 1]
  if (!first || !last || (last[0] - first[0]) * 1000 < MIN_SPAN_MS) return undefined
  if (last[1] >= 100) return last[0] * 1000
  const n = s.length
  const mt = s.reduce((a, [t]) => a + t, 0) / n
  const mp = s.reduce((a, [, p]) => a + p, 0) / n
  const cov = s.reduce((a, [t, p]) => a + (t - mt) * (p - mp), 0)
  const vt = s.reduce((a, [t]) => a + (t - mt) ** 2, 0)
  const slope = vt > 0 ? cov / vt : 0
  if (!(slope > 0)) return undefined
  return Math.round((last[0] + (100 - last[1]) / slope) * 1000)
}

/**
 * The view of one window: its kind, latest per cent, reset and projected fill.
 *
 * @param kind - the window kind
 * @param w - its samples
 * @param at - now (ms)
 * @returns the view, or null once its reset passed or with no sample
 */
export function viewOf(kind: string, w: Window, at: number): RunwayView | null {
  const last = w.samples[w.samples.length - 1]
  if (!last) return null
  const reset = resetMs(w.resetsAt)
  if (reset !== undefined && at >= reset) return null
  const full = fullAt(w)
  return { kind, percent: last[1], ...(reset !== undefined ? { resetsAt: reset } : {}), ...(full !== undefined ? { fullAt: full } : {}) }
}

/** The window fills before it resets. */
export const isShort = (v: RunwayView): boolean => v.fullAt !== undefined && (v.resetsAt === undefined || v.fullAt < v.resetsAt)

/**
 * The window most worth showing: one that fills before its reset (the soonest first), else the fullest.
 *
 * @param windows - every kind's samples
 * @param at - now (ms)
 * @returns its view, or null with none current
 */
export function mostUrgent(windows: Windows, at: number): RunwayView | null {
  const views = Object.entries(windows).map(([kind, w]) => viewOf(kind, w, at)).filter((v): v is RunwayView => v !== null)
  const short = views.filter(isShort).sort((a, b) => (a.fullAt ?? 0) - (b.fullAt ?? 0))
  return short[0] ?? views.sort((a, b) => b.percent - a.percent)[0] ?? null
}

const two = (n: number): string => String(n).padStart(2, '0')
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
// A moment as the line names it: its clock time, with its weekday when it is more than 20 hours from now.
const momentOf = (ms: number, at: number): string => {
  const d = new Date(ms)
  const clock = `${two(d.getHours())}:${two(d.getMinutes())}`
  return Math.abs(ms - at) > 20 * 3_600_000 ? `${WEEKDAYS[d.getDay()]} ${clock}` : clock
}
const KIND_LABELS: Record<string, string> = { five_hour: '5h', seven_day: '7d', spend_limit: 'spend' }

/**
 * The band's line: `5h 62% ≈ full 14:20 · resets 15:00`; the projection only past the sampling floor and while
 * it lands before the reset or within a day.
 *
 * @param v - the window's view
 * @param at - now (ms)
 * @returns the line
 */
export function runwayLine(v: RunwayView, at: number): string {
  const label = KIND_LABELS[v.kind] ?? v.kind
  const full = v.fullAt !== undefined && (isShort(v) || v.fullAt - at < 24 * 3_600_000) ? ` ≈ full ${v.fullAt <= at ? 'now' : momentOf(v.fullAt, at)}` : ''
  const reset = v.resetsAt !== undefined ? ` · resets ${momentOf(v.resetsAt, at)}` : ''
  return `${label} ${Math.round(v.percent)}%${full}${reset}`
}

/**
 * What the band shows of a view at `at`: its line and whether it fills before its reset; null once its reset passed.
 *
 * @param v - the view, if any
 * @param at - now (ms)
 * @returns the line and its urgency, or null
 */
export function bandRunway(v: RunwayView | null, at: number): { text: string; isShort: boolean } | null {
  if (!v || (v.resetsAt !== undefined && at >= v.resetsAt)) return null
  return { text: runwayLine(v, at), isShort: isShort(v) }
}

// Reads the shared samples; anything not of the shape is no samples.
const windowsOf = (value: unknown): Windows => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  const out: Windows = {}
  for (const [kind, w] of Object.entries(value as Record<string, unknown>)) {
    const samples = (w as Window | undefined)?.samples
    if (!Array.isArray(samples)) continue
    const ok = samples.filter((s): s is Sample => Array.isArray(s) && typeof s[0] === 'number' && typeof s[1] === 'number').slice(-RING)
    const resetsAt = (w as Window).resetsAt
    out[kind] = { ...(typeof resetsAt === 'string' ? { resetsAt } : {}), samples: ok }
  }
  return out
}

/**
 * Adds the readings to the shared samples and sets this session's view of the most urgent window.
 *
 * @param rateLimits - the readings of one measure
 * @param at - now (ms)
 * @throws the store's error when it cannot be read or written
 */
export async function recordRunway($: EngineInterface, rateLimits: readonly SessionRateLimit[], at: number): Promise<void> {
  if (rateLimits.length === 0) return
  const held = windowsOf(await $.store.get(RUNWAY_KEY))
  const windows: Windows = {}
  // Kinds no longer reported are let go once their reset passed; the rest are kept for other sessions.
  for (const [kind, w] of Object.entries(held)) if (viewOf(kind, w, at)) windows[kind] = w
  for (const r of rateLimits) {
    if (typeof r.percentUsed !== 'number' || !Number.isFinite(r.percentUsed)) continue
    windows[r.kind] = addSample(held[r.kind], r, at)
  }
  await $.store.set(RUNWAY_KEY, windows)
  const view = mostUrgent(windows, at)
  await update($, runway, () => view)
}

/**
 * Clears this session's view of the runway (a new session starts with none); the shared samples stay for the next measure.
 *
 * @throws the engine's error when the view cannot be written
 */
export async function resetRunway($: EngineInterface): Promise<void> {
  await update($, runway, () => null)
}
