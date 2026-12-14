import { expect, test } from 'claude-code/testing'

import type { AgentRun } from '../types'

import { COSTUMES, PROFILE_COLOR, crab } from './crabs.ts'
import { clock, costRows, costTableSvg, crewStats, ctxBar, sectionSvg, statusMark, tileGrid, HEADER_TILES } from './draw.ts'
import { BUILTIN_ROLE, IDLE_SPANS, PROFILES, STRINGS, activeSpans, clip, effortWord, fmtCost, fmtTokens, isFolded, runTitle, statusWord, totals, withIdle, xml } from './format.ts'
import { FOLD_ID, foldRows, jsonBytes, readIndex, reviveSnapshot } from './keep.ts'
import { stripAlt } from './strip.ts'
import { usageOf } from './usage.ts'

const row = (over: Partial<AgentRun> = {}): AgentRun => ({
  id: 'r1', type: 'general-purpose', role: 'implementer', description: 'Task', model: 'claude-sonnet-5-5', status: 'done',
  startedAt: 1_000, endedAt: 2_000, contextTokens: 0, contextMax: 0, inputTokens: 10, outputTokens: 5, costUsd: 1, steps: 1, round: 1,
  ...over,
})

test('modules: past the idle cap the closest spans merge, so work time between distant spans survives', () => {
  let idle: [number, number][] | undefined
  // Two early spans a long working stretch apart, then a burst of close ones.
  idle = withIdle(idle, [0, 10])
  idle = withIdle(idle, [100_000, 100_010])
  for (let i = 0; i < 8; i++) idle = withIdle(idle, [200_000 + i * 20, 200_000 + i * 20 + 10])
  expect(idle).toHaveLength(IDLE_SPANS)
  expect(idle[0]).toEqual([0, 10])
  expect(idle[1]).toEqual([100_000, 100_010])
  // The run's work between the two early spans is still work.
  const spans = activeSpans(row({ startedAt: 0, endedAt: 300_000, idle }), 300_000)
  expect(spans.some(([a, b]) => a <= 10 && b >= 100_000)).toBe(true)
})

test('modules: xml drops what XML 1.0 cannot carry and keeps what it can', () => {
  expect(xml('a\u001b[31mred\u0000\u000b￾')).toBe('a[31mred')
  expect(xml('lone \ud83d and \ude00 gone')).toBe('lone  and  gone')
  expect(xml('keep\ttab\nnl\rcr 😀 & <b>')).toBe('keep\ttab\nnl\rcr 😀 &amp; &lt;b&gt;')
})

test('modules: clip cuts by character, never through an emoji', () => {
  expect(clip('😀😀😀😀', 3)).toBe('😀😀…')
  expect(clip('short', 10)).toBe('short')
  expect(xml(clip('a😀😀😀', 3))).toBe('a😀…')
})

test('modules: a surrogate pair is four bytes in a stored copy', () => {
  expect(jsonBytes('😀')).toBe(6)
  expect(jsonBytes('é')).toBe(4)
  expect(jsonBytes('€')).toBe(5)
})

test('modules: a revived row never ends before it started, and a row of unknown status ends', () => {
  const stored = { shape: 2, agents: [{ id: 'a', startedAt: 5_000, status: 'running' }, { id: 'b', startedAt: 5_000, status: 'weird' }], root: null }
  const back = reviveSnapshot(stored)
  expect(back?.agents[0]?.status).toBe('failed')
  expect(back?.agents[0]?.endedAt).toBe(5_000)
  expect(back?.agents[1]?.status).toBe('done')
  expect(back?.agents[1]?.endedAt).toBe(5_000)
})

test('modules: a revived row takes only what parses; a stored flow is parsed, not cast', () => {
  const back = reviveSnapshot({
    shape: 2, savedAt: 9_000,
    flow: { title: 7, total: 'x', done: -2, phase: 'nonsense', tasks: 'no', running: 3 },
    agents: [{ id: 'a', startedAt: 1, status: 'done', endedAt: 'soon', idleMs: 'x', stepDone: '3', stepTotal: -1, role: 4, folded: 'n', costUsd: -5 }],
    root: null,
  })
  const a = back?.agents[0]
  expect(a?.endedAt).toBeUndefined()
  expect(a?.idleMs).toBeUndefined()
  expect(a?.stepDone).toBeUndefined()
  expect(a?.stepTotal).toBe(0)
  expect(a?.role).toBeUndefined()
  expect(a?.folded).toBeUndefined()
  expect(a?.costUsd).toBe(0)
  expect(back?.flow).toEqual({ title: '', total: 0, done: 0, running: 0, phase: 'plan', isFinished: false, tasks: [] })
  const kept = reviveSnapshot({ shape: 2, savedAt: 1, flow: { title: 'T', total: 2, done: 1, phase: 'review', isFinished: true, tasks: [{ title: 'x', role: 'critic', after: [1, 'z'] }, null] }, agents: [], root: null })
  expect(kept?.flow?.tasks).toEqual([{ title: 'x', role: 'critic', after: [1] }])
  expect(kept?.flow?.phase).toBe('review')
})

test('modules: an index entry with a negative size reads 0', () => {
  expect(readIndex([{ id: 'a', bytes: -500 }, { id: 'b', bytes: 7 }])).toEqual([{ id: 'a', bytes: 0 }, { id: 'b', bytes: 7 }])
})

test('modules: the folded row is told by its id, and its words are built at draw time', () => {
  const one = foldRows([row({ id: 'x' })])
  expect(one.folded).toBe(1)
  expect(isFolded(one)).toBe(true)
  expect(isFolded(row({ folded: 5 }))).toBe(false)
  expect(one.description).toBe('')
  expect(runTitle(one)).toBe('1 earlier subagent')
  expect(runTitle({ ...one, folded: 9000 })).toBe('9000 earlier subagents')
  // A copy kept before this stored the English words; they are let go on read.
  const back = reviveSnapshot({ shape: 2, savedAt: 1, agents: [{ id: FOLD_ID, startedAt: 0, status: 'done', folded: 4, description: '4 früher', type: 'folded' }], root: null })
  expect(back?.agents[0]?.description).toBe('')
  expect(stripAlt(back?.agents ?? [])).toBe('4 earlier subagents: finished')
})

test('modules: every status has a word and a mark, and counts a folded row once', () => {
  for (const s of ['running', 'done', 'failed', 'idle'] as const) {
    expect(statusWord(s)).not.toBe('')
    expect(statusMark(0, 0, s, '#000')).toContain('<')
  }
  expect(statusMark(0, 0, 'planned', '#000')).toContain('<circle')
  const stats = crewStats([foldRows([row({ id: 'p' }), row({ id: 'q', status: 'failed' })]), row({ id: 'run', status: 'running', endedAt: undefined })], 5_000)
  expect(stats?.finished).toBe(2)
  expect(stats?.completed).toBe(1)
})

test('modules: a figure that is not a number draws as zero, never NaN', () => {
  expect(fmtTokens(Number.NaN)).toBe('0')
  expect(fmtCost(Number.NaN)).toBe('$0.00')
  expect(totals([row({ costUsd: Number.NaN }), row({ id: 'b', costUsd: 2 })], 3_000).cost).toBe(2)
  const chart = usageOf([row({ costUsd: Number.NaN, startedAt: 0, endedAt: 1_000 }), row({ id: 'b', costUsd: 3, startedAt: 0, endedAt: 1_000 })], 1_000, 'total', 0, 4, 'cost')
  expect(Number.isFinite(chart.max)).toBe(true)
  expect(chart.max).toBeGreaterThan(0)
})

test('modules: a negative time draws as zero and a narrow pane draws no negative width', () => {
  expect(clock(100, 20, 11, -1_500, '')).toBe(clock(100, 20, 11, 0, ''))
  expect(clock(100, 20, 11, -1_500, '')).not.toContain('--')
  const grid = tileGrid(10, 0, [[{ k: 'Time', v: '12:34' }, { k: 'Rate', v: '5' }, { k: 'Avg', v: '4' }]], HEADER_TILES, 0)
  expect(grid).not.toMatch(/width="-/)
})

test('modules: a share past the whole or below nothing clamps instead of throwing', () => {
  expect(() => costRows([{ label: 'a', n: 1, cost: 9, color: '#000' }], 3)).not.toThrow()
  expect(costRows([{ label: 'a', n: 1, cost: 9, color: '#000' }], 3)[0]).toContain('██████████')
  expect(ctxBar(-20, 10)).toBe('░░░░░░░░░░')
  expect(ctxBar(250, 10)).toBe('██████████')
  const table = costTableSvg(300, [{ label: 'a', n: 1, cost: 9, color: '#000' }], 3)
  expect(table).not.toMatch(/width="-/)
})

test('modules: the section heading is measured as drawn, in capitals with their letter spacing', () => {
  const dotX = (label: string) => Number(/<circle cx="([\d.]+)"/.exec(sectionSvg(300, label, ['#000']))?.[1])
  // Capitals and spacing are wider than the label as typed.
  expect(dotX('Running')).toBeGreaterThan(40)
  expect(dotX('Running')).toBeGreaterThan(dotX('running') - 1)
})

test('modules: an effort or costume that is no key of the table draws as itself or as the plain crab', () => {
  expect(effortWord('constructor')).toBe('constructor')
  expect(effortWord('high')).toBe('high')
  expect(crab(0, 0, 'constructor')).toBe(crab(0, 0, 'other'))
  expect(crab(0, 0, 'constructor')).not.toContain('constructor')
})

test('modules: every profile and built-in role has a costume, a colour and a word', () => {
  const roles = ['root', ...PROFILES, ...Object.values(BUILTIN_ROLE)]
  for (const r of roles) {
    expect(Object.hasOwn(COSTUMES, r), `costume ${r}`).toBe(true)
    expect(Object.hasOwn(PROFILE_COLOR, r), `colour ${r}`).toBe(true)
    expect(Object.hasOwn(STRINGS.en.role, r), `word ${r}`).toBe(true)
  }
  // And nothing drawn or coloured that no role names: a costume with no colour draws grey.
  for (const c of Object.keys(COSTUMES)) expect(c === 'other' || Object.hasOwn(PROFILE_COLOR, c), `colour ${c}`).toBe(true)
  for (const c of Object.keys(PROFILE_COLOR)) expect(Object.hasOwn(COSTUMES, c), `costume ${c}`).toBe(true)
})
