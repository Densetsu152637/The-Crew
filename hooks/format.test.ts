import { expect, test } from 'claude-code/testing'

import { fmtCost, fmtRate, fmtTokens } from './format.ts'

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
