import { expect, test } from 'claude-code/testing'

import type { AgentRun } from '../types'
import { blank, isNewFlow, merge, parseProgress, parseStep, plannedOf } from './flow.ts'

const run = (description: string): AgentRun => ({ id: description, type: 'general-purpose', role: 'other', description, model: '', status: 'running', startedAt: 0, contextTokens: 0, contextMax: 0, inputTokens: 0, outputTokens: 0, costUsd: 0, steps: 0, round: 1 })

test('flow: a progress call is checked where it enters; wrong types are dropped, not drawn', () => {
  const input = parseProgress({ title: 42, total: 'many', done: '3 of 5', phase: 'nap', finished: 'yes', tasks: [null, 'x', { title: 7 }, { title: ' A ', role: {}, after: [1, '2', NaN, 3] }] })
  expect(input).toEqual({
    title: undefined,
    total: undefined,
    done: undefined,
    phase: undefined,
    finished: undefined,
    tasks: [{ title: undefined, role: undefined, after: undefined }, { title: 'A', role: undefined, after: [1, 3] }],
  })
  const flow = merge(null, input)
  // Nothing of it reaches the counters as NaN.
  expect(flow).toMatchObject({ total: 1, done: 0, phase: 'plan' })
  expect(flow.tasks).toEqual([{ title: 'A', role: '', after: [1, 3] }])
  expect(parseProgress(undefined)).toEqual({ title: undefined, total: undefined, done: undefined, phase: undefined, finished: undefined, tasks: undefined })
})

test('flow: a blank title names no flow, in isNewFlow and in merge alike', () => {
  const prev = merge(null, parseProgress({ title: 'Ship it', total: 4, done: 2, phase: 'delegate' }))
  for (const title of ['', '   ', '\n']) {
    const input = parseProgress({ title, done: 3 })
    expect(isNewFlow(prev, input)).toBe(false)
    expect(merge(prev, input)).toMatchObject({ title: 'Ship it', total: 4, done: 3 })
  }
  expect(isNewFlow(prev, parseProgress({ title: ' Ship it ' }))).toBe(false)
  expect(isNewFlow(prev, parseProgress({ title: 'Another' }))).toBe(true)
  expect(isNewFlow(null, parseProgress({}))).toBe(true)
  expect(merge(blank(), parseProgress({ finished: true })).phase).toBe('close')
})

test('flow: a step call keeps finite numbers and a trimmed note only', () => {
  expect(parseStep({ done: 'two', total: Infinity, note: 5 })).toEqual({ done: undefined, total: undefined, note: undefined })
  expect(parseStep({ done: 2, total: 5, note: '  parsing  ' })).toEqual({ done: 2, total: 5, note: 'parsing' })
  expect(parseStep(null)).toEqual({ done: undefined, total: undefined, note: undefined })
})

test('flow: a started run takes one planned task of its title, not every one', () => {
  const flow = merge(null, parseProgress({ title: 'Plan', tasks: [{ title: 'Review it' }, { title: 'Review it' }, { title: 'Ship' }] }))
  expect(plannedOf(flow, []).map(p => p.n)).toEqual([1, 2, 3])
  expect(plannedOf(flow, [run('review it')]).map(p => p.n)).toEqual([2, 3])
  expect(plannedOf(flow, [run('Review it'), run('Review it!')]).map(p => p.n)).toEqual([3])
  expect(plannedOf(flow, [run('Ship')]).map(p => p.n)).toEqual([1, 2])
})
