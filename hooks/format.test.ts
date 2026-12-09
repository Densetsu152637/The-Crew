import { expect, test } from 'claude-code/testing'

import { IDLE_SPANS, activeSpans, fmtCost, fmtRate, fmtTokens, withIdle } from './format.ts'

test('format: tokens/s reads whole, rounded to the nearest; the average keeps one decimal', () => {
  expect(fmtRate(83.49, false)).toBe('83')
  expect(fmtRate(83.5, false)).toBe('84')
  expect(fmtRate(0, false)).toBe('0')
  expect(fmtRate(999.6, false)).toBe('1.0k')
  expect(fmtRate(83.44, false, 1)).toBe('83.4')
  expect(fmtRate(12, true)).toBe('12 tok/s')
})

test('format: costs keep two decimals and tokens past 999 two decimals in their unit', () => {
  expect(fmtCost(4.2)).toBe('$4.20')
  expect(fmtCost(999.996)).toBe('$1.00k')
  expect(fmtTokens(999)).toBe('999')
  expect(fmtTokens(1200)).toBe('1.20k')
  expect(fmtTokens(999_999)).toBe('1.00M')
})

const run = (startedAt: number, endedAt: number | undefined, idle?: [number, number][]) => ({ startedAt, endedAt, idle }) as never

test('format: withIdle keeps 8 spans, merging the two oldest past that', () => {
  let idle: [number, number][] | undefined
  for (let i = 0; i < 10; i++) idle = withIdle(idle, [i * 10, i * 10 + 5])
  expect(idle).toHaveLength(IDLE_SPANS)
  expect(idle![0]).toEqual([0, 25])
  expect(idle![1]).toEqual([30, 35])
  expect(idle!.at(-1)).toEqual([90, 95])
})

test('format: activeSpans is the run less its idle spans, or the whole run when nothing is left', () => {
  expect(activeSpans(run(0, 100), 500)).toEqual([[0, 100]])
  expect(activeSpans(run(0, undefined), 500)).toEqual([[0, 500]])
  expect(activeSpans(run(0, 100, [[20, 40], [60, 70]]), 500)).toEqual([[0, 20], [40, 60], [70, 100]])
  expect(activeSpans(run(0, 100, [[0, 100]]), 500)).toEqual([[0, 100]])
})
