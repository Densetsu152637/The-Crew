import type { On } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'

import { MIN_SPAN_MS, RING, RUNWAY_KEY, addSample, bandRunway, fullAt, mostUrgent, resetMinute, runwayLine, viewOf } from './runway.ts'
import type { Window } from './runway.ts'

const NOW = Date.parse('2026-12-20T12:00:00Z')
const RESET = '2026-12-20T15:00:00Z'
const MIN = 60_000
const five = (percentUsed: number, resetsAt = RESET) => ({ kind: 'five_hour', percentUsed, resetsAt })
// Readings at `NOW + minutes[i]`, each with its per cent.
const series = (points: [minutes: number, percent: number][], resetsAt = RESET): Window =>
  points.reduce<Window | undefined>((w, [m, p]) => addSample(w, five(p, resetsAt), NOW + m * MIN), undefined) as Window
const two = (n: number): string => String(n).padStart(2, '0')
const clock = (ms: number): string => `${two(new Date(ms).getHours())}:${two(new Date(ms).getMinutes())}`

test('runway: no projection before 3 samples spanning 10 minutes', () => {
  // Two samples, however far apart: none.
  expect(fullAt(series([[0, 10], [30, 20]]))).toBeUndefined()
  // Three samples within 10 minutes: none.
  expect(fullAt(series([[0, 10], [4, 12], [9, 14]]))).toBeUndefined()
  // Three over 10 minutes: projected. 5% per 10 min from 20% at +20 min reaches 100% 160 min later.
  const w = series([[0, 10], [10, 15], [20, 20]])
  expect(w.samples.length).toBe(3)
  expect(fullAt(w)).toBe(NOW + 180 * MIN)
  expect(MIN_SPAN_MS).toBe(10 * MIN)
})

test('runway: the line reads per cent, projected fill and reset; red when it fills first', () => {
  const view = viewOf('five_hour', series([[0, 50], [10, 56], [20, 62]]), NOW + 20 * MIN)
  expect(view?.percent).toBe(62)
  const full = NOW + 20 * MIN + Math.round((38 / 6) * 10 * MIN)
  expect(view?.fullAt).toBe(Math.round(full / 1000) * 1000)
  const shown = bandRunway(view, NOW + 20 * MIN)
  expect(shown?.text).toBe(`5h 62% ≈ full ${clock(view?.fullAt ?? 0)} · resets ${clock(Date.parse(RESET))}`)
  expect(shown?.isShort).toBe(true)
  // Filling slowly: past the reset, not short.
  const slow = viewOf('five_hour', series([[0, 50], [10, 51], [20, 52]]), NOW + 20 * MIN)
  expect(slow && bandRunway(slow, NOW + 20 * MIN)?.isShort).toBe(false)
  // Below the floor: per cent and reset only.
  const early = viewOf('five_hour', series([[0, 50]]), NOW)
  expect(early && runwayLine(early, NOW)).toBe(`5h 50% · resets ${clock(Date.parse(RESET))}`)
})

test('runway: a falling per cent or a new window starts the samples again', () => {
  const w = series([[0, 10], [10, 15], [20, 20]])
  // Falling: the window was reset early or rolled.
  expect(addSample(w, five(5), NOW + 30 * MIN).samples).toEqual([[Math.round((NOW + 30 * MIN) / 1000), 5]])
  // A different resetsAt: a new window.
  expect(addSample(w, five(25, '2026-12-20T20:00:00Z'), NOW + 30 * MIN).samples.length).toBe(1)
  // Past resetsAt: a new window even if the engine still names the old reset.
  expect(addSample(w, five(30), Date.parse(RESET) + MIN).samples.length).toBe(1)
  // Rising in the same window: kept, at most RING.
  let r: Window = w
  for (let i = 0; i < RING + 5; i++) r = addSample(r, five(21 + i), NOW + (30 + i * 2) * MIN)
  expect(r.samples.length).toBe(RING)
})

test('runway: a reset reported a second or so apart is the same window, rounded to the minute', () => {
  expect(resetMinute('2026-12-20T15:00:01Z')).toBe('2026-12-20T15:00:00.000Z')
  expect(resetMinute('2026-12-20T14:59:59.600Z')).toBe('2026-12-20T15:00:00.000Z')
  expect(resetMinute(undefined)).toBeUndefined()
  expect(resetMinute('soon')).toBe('soon')
  // Three readings whose resets jitter keep one ring, and reach the floor.
  const w = [[0, 10, '2026-12-20T15:00:01Z'], [10, 15, '2026-12-20T14:59:59Z'], [20, 20, '2026-12-20T15:00:00.500Z']].reduce<Window | undefined>(
    (prev, [m, p, r]) => addSample(prev, five(p as number, r as string), NOW + (m as number) * MIN),
    undefined,
  ) as Window
  expect(w.samples.length).toBe(3)
  expect(w.resetsAt).toBe('2026-12-20T15:00:00.000Z')
  expect(fullAt(w)).toBe(NOW + 180 * MIN)
  // A window stored before resets were rounded carries on too.
  expect(addSample({ resetsAt: '2026-12-20T15:00:01Z', samples: [[Math.round(NOW / 1000), 10]] }, five(12), NOW + 10 * MIN).samples.length).toBe(2)
})

test('runway: the view goes once resetsAt passes', () => {
  const w = series([[0, 10], [10, 15], [20, 20]])
  const view = viewOf('five_hour', w, NOW + 20 * MIN)
  expect(view).not.toBeNull()
  expect(viewOf('five_hour', w, Date.parse(RESET))).toBeNull()
  expect(bandRunway(view, Date.parse(RESET) + 1)).toBeNull()
})

test('runway: the most urgent window is one filling before its reset, else the fullest', () => {
  const calm = series([[0, 70], [10, 70.5], [20, 71]])
  const hot = { ...series([[0, 10], [10, 20], [20, 30]], '2026-12-27T00:00:00Z') }
  expect(mostUrgent({ five_hour: calm, seven_day: hot }, NOW + 20 * MIN)?.kind).toBe('seven_day')
  expect(mostUrgent({ five_hour: calm, seven_day: series([[0, 3]], '2026-12-27T00:00:00Z') }, NOW + 20 * MIN)?.kind).toBe('five_hour')
  expect(mostUrgent({}, NOW)).toBeNull()
})

// A session with a store and a flow, measured by the engine with rate-limit readings.
const BAND = { component: 'AbovePrompt', props: { hasSurvey: false, isWorking: false, maxRows: 10, bodyColumns: 100 } as never } as const
async function session($: Engine, on: On, isFlow: boolean) {
  const time = mock.clock(on, { now: NOW })
  mock.env(on, { LANG: 'en_US.UTF-8' })
  const held = new Map<string, unknown>()
  on('store.get', (_$, e) => ({ value: held.get(e.key) }) as never)
  on('store.set', (_$, e) => { held.set(e.key, JSON.parse(JSON.stringify(e.value))); return { value: undefined } as never })
  on('store.delete', (_$, e) => { held.delete(e.key); return { value: undefined } as never })
  on('store.keys', () => ({ value: [...held.keys()] }) as never)
  on('settings.read', async () => ({ value: {} }) as never)
  on('session.start', async () => ({ cwd: '/repo' }) as never)
  on('session.measure', (_$, e) => ({ changed: e.changed }))
  // The engine's own drawing, beneath the plugin: with nothing to show the band passes the render on to it.
  on('ui.render', () => ({ type: 'engine', ref: 0 }) as never)
  await $.session.start({ source: 'startup', cwd: '/repo', surface: 'terminal', isInteractive: true } as never)
  if (isFlow) await $.tool.call({ tool: 'mcp__the-crew__progress', title: 'Ship it', total: 4, done: 1, phase: 'delegate' } as never)
  const measure = async (percentUsed: number) => {
    await $.session.measure({ context: { window: 1_000_000 }, rateLimits: [five(percentUsed)], changed: ['rateLimits'] } as never)
  }
  return { time, held, measure }
}
const runwayText = async ($: Engine): Promise<string[]> => {
  const ui = await $.ui.mount({ plugin: 'the-crew', surface: 'terminal', ...BAND })
  const found = await ui.findAll({ type: 'Text', text: /^5h / })
  await ui.unmount()
  return found.map(t => String(t.text))
}

test('runway: measures fill the shared samples and the band shows the line under the flow', async ($, on) => {
  const { time, held, measure } = await session($, on, true)
  await measure(50)
  expect(await runwayText($)).toEqual([`5h 50% · resets ${clock(Date.parse(RESET))}`])
  await time.advance(10 * MIN)
  await measure(56)
  await time.advance(10 * MIN)
  await measure(62)
  const [line] = await runwayText($)
  expect(line).toMatch(/^5h 62% ≈ full \d\d:\d\d · resets \d\d:\d\d$/)
  expect(((held.get(RUNWAY_KEY) as Record<string, Window>).five_hour?.samples ?? []).length).toBe(3)
  // The window falls: the projection goes until the floor is met again.
  await time.advance(MIN)
  await measure(4)
  expect(await runwayText($)).toEqual([`5h 4% · resets ${clock(Date.parse(RESET))}`])
})

test('runway: with no flow the band shows only a window that fills before its reset', async ($, on) => {
  const { time, measure } = await session($, on, false)
  await measure(50)
  expect(await runwayText($)).toEqual([])
  await time.advance(10 * MIN)
  await measure(60)
  await time.advance(10 * MIN)
  await measure(70)
  expect((await runwayText($))[0]).toMatch(/^5h 70% ≈ full /)
})

test('runway: a new session start clears the runway shown until its next measure', async ($, on) => {
  const { time, measure } = await session($, on, false)
  await measure(50)
  await time.advance(10 * MIN)
  await measure(60)
  await time.advance(10 * MIN)
  await measure(70)
  expect((await runwayText($)).length).toBe(1)
  await $.session.start({ source: 'clear', cwd: '/repo', surface: 'terminal', isInteractive: true } as never)
  expect(await runwayText($)).toEqual([])
  // The shared samples stay: the next measure shows the line again.
  await time.advance(MIN)
  await measure(71)
  expect((await runwayText($))[0]).toMatch(/^5h 71% ≈ full /)
})
