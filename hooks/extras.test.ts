import type { On } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'

const PLUGIN = 'the-crew'
const NOW = Date.parse('2026-10-23T12:00:00Z')
const pane = { title: '', isFocused: false, bodyColumns: 60, placement: 'dock', scroll: { offset: 0, bodyRows: 30 }, view: {} } as const
const MODEL = 'claude-haiku-4-5'

const usage = (out: number) => ({ model: MODEL, input_tokens: 100, output_tokens: out, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 })

// A session that began `age` ago (65 s by default), one worker `a1` spawned at NOW; `clock` moves time.
const session = async ($: Engine, on: On, age = 65_000) => {
  const clock = mock.clock(on, { now: NOW })
  mock.env(on, { LANG: 'en_US.UTF-8' })
  on('settings.read', async () => ({ value: {} }) as never)
  on('tool.register', (_$, e) => ({ value: { tool: `mcp__the-crew__${e.name}` } }))
  on('command.register', (_$, e) => ({ value: { command: e.name } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.usage', () => ({ value: { startedAt: NOW - age, context: { window: 1_000_000 }, rateLimits: [] } }) as never)
  on('session.start', async () => ({ cwd: '/repo' }) as never)
  on('turn.start', (_$, e) => ({ turnId: e.turnId }))
  on('turn.complete', () => ({ text: '' }) as never)
  on('session.measure', (_$, e) => ({ changed: e.changed }))
  on('agent.spawn', () => ({ model: MODEL, agentId: 'a1' }))
  on('turn.step', async function* (_$, e) {
    return { turnId: e.turnId, index: 0, answer: '', toolUses: [], stopReason: 'end_turn', usage: (e as { usage?: unknown }).usage ?? null } as never
  })
  await $.session.start({ source: 'startup', cwd: '/repo', surface: 'terminal', isInteractive: true } as never)
  await $.agent.spawn({ tool_use_id: 't1', prompt: 'p', description: 'Rated work', subagentType: 'general-purpose', provider: 'engine', parentModel: MODEL, background: false, fork: false } as never)
  return clock
}

const step = async ($: Engine, e: Record<string, unknown>) => {
  const stream = ($.turn.step as (e: unknown) => AsyncIterable<unknown>)({ index: 0, messageCount: 1, ...e })
  for await (const _ of stream) void _
}

const sub = ($: Engine, out: number) => step($, { turnId: 'turn', model: MODEL, agentId: 'a1', usage: usage(out) })
const main = ($: Engine, out: number) => step($, { turnId: 'm1', model: MODEL, usage: usage(out) })

const shows = async ($: Engine, text: RegExp) => {
  const ui = await $.ui.mount({ plugin: PLUGIN, surface: 'terminal', component: 'Pane', requestId: 'crew-agents', props: pane })
  const found = await ui.find({ type: 'Text', text })
  await ui.unmount()
  return found
}

test('extras: a failed run says why, in the terminal and in the row', async ($, on) => {
  await session($, on)
  await sub($, 100)
  await $.turn.complete({ agentId: 'a1', reason: 'error', answer: 'Working on it\n\nAPI Error: 529 overloaded', usage: usage(0) } as never)
  expect(await shows($, /API error: API Error: 529 overloaded/)).toBeDefined()
})

test('extras: a refused run gives the API explanation', async ($, on) => {
  await session($, on)
  await $.turn.complete({ agentId: 'a1', reason: 'refusal', refusal: { category: 'cyber', explanation: 'Declined by policy' }, answer: '', usage: usage(0) } as never)
  expect(await shows($, /refused: Declined by policy/)).toBeDefined()
})

test('extras: long times read in days and large costs in thousands', async ($, on) => {
  await session($, on, 100 * 3600_000 + 60_000) // the main session began 100 h 1 min ago
  await sub($, 250_000_000) // Haiku 4.5 at $5/M out: $1250
  expect(await shows($, /≈\$1\.25k · .* · 4d 04:01 · /)).toBeDefined()
})

test('extras: the cost breakdown lists each role, costliest first', async ($, on) => {
  await session($, on)
  await sub($, 2_000_000) // $10 for the worker
  const ui = await $.ui.mount({ plugin: PLUGIN, surface: 'terminal', component: 'Pane', requestId: 'crew-agents', props: pane })
  await ui.press({ key: 'cost' })
  expect(await ui.find({ type: 'Text', text: /general-purpose ×1 {2}≈\$10\.0 {2}100%/ })).toBeDefined()
  await ui.unmount()
})

test('extras: collapsed, the panel counts its subagents by state', async ($, on) => {
  await session($, on)
  const ui = await $.ui.mount({ plugin: PLUGIN, surface: 'terminal', component: 'Pane', requestId: 'crew-agents', props: pane })
  await ui.press({ key: 'compact' })
  expect(await ui.find({ type: 'Text', text: /1 running · 0 finished/ })).toBeDefined()
  await ui.unmount()
})

test('extras: finished subagents read as an overview until the section is opened', async ($, on) => {
  const clock = await session($, on)
  await sub($, 100)
  await clock.advance(90_000)
  await $.turn.complete({ agentId: 'a1', reason: 'answer', answer: 'ok', usage: usage(0) } as never)
  const ui = await $.ui.mount({ plugin: PLUGIN, surface: 'desktop', component: 'Pane', requestId: 'crew-agents', props: pane })
  const isRow = (alt: string) => /^Rated work: .*, finished$/.test(alt)
  const alts = async () => (await ui.findAll({ type: 'Svg' })).map(el => String(el.props.alt))
  expect((await ui.find({ type: 'Button', key: 'done' }))?.props.label).toBe('▸ Finished · 1')
  // The figures are tiles: runs, cost, tokens in and out, agent time, wall time, and how parallel it ran.
  const tiles = (await alts()).find(alt => alt.startsWith('Runs '))
  expect(tiles).toMatch(/^Runs 1 · Cost ≈\$[\d.]+ · In \/ out \S+ \/ \S+ · Agent time 1:30 · Wall time 1:30 · Parallel 1\.0×$/)
  expect((await alts()).some(alt => /^Timeline: 1 agents over 1:30$/.test(alt))).toBe(true)
  expect((await alts()).some(isRow)).toBe(false)
  await ui.press({ key: 'done' })
  expect((await alts()).some(isRow)).toBe(true)
  expect((await alts()).some(alt => alt.startsWith('Runs '))).toBe(false)
  await ui.unmount()
})

test('extras: a failed subagent stays listed in the overview', async ($, on) => {
  await session($, on)
  await $.turn.complete({ agentId: 'a1', reason: 'error', answer: 'API Error: 529 overloaded', usage: usage(0) } as never)
  // The terminal labels each figure; the failures are noted beside the runs.
  expect(await shows($, /^Runs 1 \(1 failed\) · Cost ≈/)).toBeDefined()
  expect(await shows($, /API error: API Error: 529 overloaded/)).toBeDefined()
})

test('extras: desktop drawings leave a gutter at the right for the scroll bar', async ($, on) => {
  await session($, on)
  const ui = await $.ui.mount({ plugin: PLUGIN, surface: 'desktop', component: 'Pane', requestId: 'crew-agents', props: pane })
  const widths = (await ui.findAll({ type: 'Svg' })).map(el => Number(el.props.width))
  // 60 columns at 8 px less the pane's own 8 px: 472 px of body, of which 20 stay free.
  expect(widths.length).toBeGreaterThan(0)
  expect(Math.max(...widths)).toBeLessThanOrEqual(452)
  await ui.unmount()
})

test('extras: on a narrow pane a tile drops its note before its label, and the alt keeps both', async ($, on) => {
  const clock = await session($, on)
  await clock.advance(5_000)
  await $.turn.complete({ agentId: 'a1', reason: 'error', answer: 'API Error: 529 overloaded', usage: usage(0) } as never)
  const ui = await $.ui.mount({ plugin: PLUGIN, surface: 'desktop', component: 'Pane', requestId: 'crew-agents', props: { ...pane, bodyColumns: 20 } })
  const tiles = (await ui.findAll({ type: 'Svg' })).find(el => String(el.props.alt).startsWith('Runs '))
  expect(String(tiles?.props.alt)).toMatch(/^Runs 1 \(1 failed\) · /)
  expect(String(tiles?.props.source)).not.toContain('1 failed')
  expect(String(tiles?.props.source)).toMatch(/>Run[^<]*</)
  await ui.unmount()
})
