import { expect, test } from 'claude-code/testing'

import { DAY_MS, axisValues, createChartCache, chartTop, fmtMetric, legendFigure, usageGutter, usageMarks, usageScale, usageSvg, usageText } from './usage.ts'
import type { UsageChart, UsageMetric } from './usage.ts'

const chart = (counts: number[], metric: UsageMetric, max = Math.max(0, ...counts), start = 0, end = DAY_MS): UsageChart => ({
  mode: 'day',
  metric,
  start,
  end,
  cols: counts.length,
  types: [{ role: 'r', color: '#000', counts, runs: 1, total: 0 }],
  max,
})

test('usage: a cost under a dollar still fills the tallest column of the terminal chart', () => {
  expect(usageText(chart([0.002, 0.004, 0], 'cost'))).toBe('▄█ ')
  expect(usageText(chart([1, 4, 0], 'agents'))).toBe('▂█ ')
  expect(usageText(chart([0, 0], 'agents'))).toBe('  ')
})

test('usage: count lines never repeat a label, below a cent or a token, and a broken max draws none', () => {
  // Under a cent every line would read $0.00: none is drawn.
  expect(axisValues(chart([0.004], 'cost'))).toEqual([])
  const cents = axisValues(chart([0.04], 'cost')).map(v => fmtMetric(v, 'cost'))
  expect(cents).toEqual(['≈$0.01', '≈$0.02', '≈$0.03', '≈$0.04'])
  expect(axisValues(chart([2], 'tokens'))).toEqual([1, 2])
  expect(axisValues(chart([0.5], 'tokens'))).toEqual([])
  expect(axisValues(chart([1], 'agents', Number.NaN))).toEqual([])
  expect(axisValues(chart([1], 'agents', Number.POSITIVE_INFINITY))).toEqual([])
})

test('usage: the terminal marker line puts a | at each marker and labels that fit, under the blocks', () => {
  const start = new Date(2026, 9, 23, 0, 0, 0, 0).getTime()
  const u = chart(new Array<number>(48).fill(1), 'agents', 1, start, start + DAY_MS)
  expect(usageScale(u)).toBe('1')
  expect(usageGutter(u)).toBe(2)
  const line = usageMarks(u, false, usageGutter(u))
  // Under the scale's gutter, blank; then one | every three hours.
  expect(line.startsWith('  ')).toBe(true)
  expect(line.length).toBeLessThanOrEqual(u.cols + 2)
  expect((line.match(/\|/g) ?? []).length).toBe(8)
  const labels = line.match(/\d\d:00/g) ?? []
  expect(labels[0]).toBe('03:00')
  expect(labels.length).toBeGreaterThanOrEqual(3)
  // No two labels touch: each is bounded by a blank or a marker.
  expect(line).not.toMatch(/\d\d:00[^ |]/)
  expect(line).not.toMatch(/[^ |]\d\d:00/)
  // Too narrow for any label: the markers stay.
  const narrow = usageMarks(chart(new Array<number>(8).fill(1), 'agents', 1, start, start + DAY_MS), false)
  expect(narrow).not.toMatch(/\d/)
  expect((narrow.match(/\|/g) ?? []).length).toBeGreaterThan(0)
})

test("usage: every cost figure carries ≈, in the legend and the terminal scale too", () => {
  const u = chart([0.04, 2], "cost")
  expect(fmtMetric(1.5, "cost")).toBe("≈$1.50")
  expect(usageScale(u)).toMatch(/^≈\$/)
  expect(usageGutter(u)).toBe(usageScale(u).length + 1)
  expect(legendFigure(u.types[0]!, "cost")).toMatch(/^≈\$/)
})

test('usage: cost and tokens draw one running-total line per type, agents stacked bars', () => {
  const twoTypes = (metric: UsageMetric): UsageChart => ({
    ...chart([0, 1, 0, 2], metric),
    types: [
      { role: 'a', color: '#111', counts: [0, 1, 0, 2], runs: 1, total: 3 },
      { role: 'b', color: '#222', counts: [2, 0, 0, 0], runs: 1, total: 2 },
    ],
  })
  // The top is the largest running total, not the tallest column.
  expect(chartTop(twoTypes('cost'))).toBe(3)
  expect(chartTop(twoTypes('agents'))).toBe(2)
  const lines = usageSvg(240, twoTypes('cost'), true)
  expect(lines).not.toMatch(/<path fill="#/)
  expect(lines.match(/<path fill="none" stroke="#\d{3}"/g)).toHaveLength(2)
  // A line never falls: each point is level with or above the one before it (y grows downwards).
  for (const d of lines.match(/ d="([^"]+)"/g) ?? []) {
    const ys = [...d.matchAll(/[ML][\d.]+ ([\d.]+)/g)].map(m => Number(m[1]))
    ys.slice(1).forEach((y, i) => expect(y).toBeLessThanOrEqual(ys[i]!))
  }
  const bars = usageSvg(240, twoTypes('agents'), true)
  expect(bars).toMatch(/<path fill="#111"/)
  expect(bars).not.toMatch(/stroke="#111"/)
})

test('usage: the chart cache hands back a remembered chart and drops the oldest one past its limit', () => {
  const cached = createChartCache(2)
  const first = cached([], 1_000_000, 'day', 0)
  const second = cached([], 2_000_000, 'day', 0)
  expect(cached([], 1_000_000, 'day', 0)).toBe(first)
  cached([], 3_000_000, 'day', 0)
  // The first went in earliest: it is dropped, the second kept.
  expect(cached([], 2_000_000, 'day', 0)).toBe(second)
  expect(cached([], 1_000_000, 'day', 0)).not.toBe(first)
})
