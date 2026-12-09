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
  expect(await shows($, /^Cost ≈\$1\.25k · /)).toBeDefined()
  expect(await shows($, /^Time 4d 04:01 · /)).toBeDefined()
})

test('extras: the cost breakdown lists each role, costliest first', async ($, on) => {
  await session($, on)
  await sub($, 2_000_000) // $10 for the worker
  const ui = await $.ui.mount({ plugin: PLUGIN, surface: 'terminal', component: 'Pane', requestId: 'crew-agents', props: pane })
  await ui.press({ key: 'cost' })
  expect(await ui.find({ type: 'Text', text: /general-purpose ×1 {2}≈\$10\.00 {2}100%/ })).toBeDefined()
  await ui.unmount()
})

test('extras: collapsed, every agent is a crab in one strip, the main session first, with no counts beside it', async ($, on) => {
  await session($, on)
  const ui = await $.ui.mount({ plugin: PLUGIN, surface: 'desktop', component: 'Pane', requestId: 'crew-agents', props: pane })
  await ui.press({ key: 'compact' })
  const strip = (await ui.findAll({ type: 'Svg' })).find(el => /^\d+ agents: /.test(String(el.props.alt)))
  expect(String(strip?.props.alt)).toBe('2 agents: Main session: idle; Rated work: running')
  expect(await ui.find({ type: 'Text', text: /running ·|· \d+ finished/ })).toBeUndefined()
  await ui.unmount()
})

test('extras: one finished subagent is counted in the header and drawn as its own row, with no toggle', async ($, on) => {
  const clock = await session($, on)
  await sub($, 100)
  await clock.advance(90_000)
  await $.turn.complete({ agentId: 'a1', reason: 'answer', answer: 'ok', usage: usage(0) } as never)
  const ui = await $.ui.mount({ plugin: PLUGIN, surface: 'desktop', component: 'Pane', requestId: 'crew-agents', props: pane })
  const alts = (await ui.findAll({ type: 'Svg' })).map(el => String(el.props.alt))
  // The header's third row: completed of finished, the most at once, and how parallel they ran.
  expect(alts.some(alt => alt.endsWith('; Completed 1/1 · Peak subagents 1 · Avg parallelism 2.0×'))).toBe(true)
  expect(await ui.find({ type: 'Button', key: 'done' })).toBeUndefined()
  expect(alts.some(alt => /^Rated work: .*, finished$/.test(alt))).toBe(true)
  expect(await ui.find({ type: 'Text', text: /^Longest agent/ })).toBeUndefined()
  await ui.unmount()
})

test('extras: a failed subagent counts against the completed and its row says why', async ($, on) => {
  await session($, on)
  await $.turn.complete({ agentId: 'a1', reason: 'error', answer: 'API Error: 529 overloaded', usage: usage(0) } as never)
  expect(await shows($, /^Completed 0\/1 · Peak subagents 1 · Avg parallelism /)).toBeDefined()
  expect(await shows($, /API error: API Error: 529 overloaded/)).toBeDefined()
})

// Four workers a1-a4, spawned together; `work` bills one, `end` ends one.
const crew = async ($: Engine, on: On) => {
  const clock = mock.clock(on, { now: NOW })
  mock.env(on, { LANG: 'en_US.UTF-8' })
  on('settings.read', async () => ({ value: {} }) as never)
  on('tool.register', (_$, e) => ({ value: { tool: `mcp__the-crew__${e.name}` } }))
  on('command.register', (_$, e) => ({ value: { command: e.name } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', async () => ({ cwd: '/repo' }) as never)
  on('turn.complete', () => ({ text: '' }) as never)
  on('turn.step', async function* (_$, e) {
    return { turnId: e.turnId, index: 0, answer: '', toolUses: [], stopReason: 'end_turn', usage: (e as { usage?: unknown }).usage ?? null } as never
  })
  let n = 0
  on('agent.spawn', () => ({ model: MODEL, agentId: `a${++n}` }))
  await $.session.start({ source: 'startup', cwd: '/repo', surface: 'terminal', isInteractive: true } as never)
  for (const d of ['Long', 'Expensive', 'Broken', 'Plain']) {
    await $.agent.spawn({ tool_use_id: d, prompt: 'p', description: d, subagentType: 'general-purpose', provider: 'engine', parentModel: MODEL, background: true, fork: false } as never)
  }
  const work = (id: string, out: number) => step($, { turnId: `t-${id}`, model: MODEL, agentId: id, usage: usage(out) })
  const end = (id: string, reason = 'answer') =>
    $.turn.complete({ agentId: id, reason, answer: reason === 'error' ? 'API Error: 529' : 'ok', usage: usage(0) } as never)
  return { clock, work, end }
}

test('extras: the runs that stand out are named, each over its own row, and a run standing out twice is drawn once', async ($, on) => {
  const { clock, work, end } = await crew($, on)
  await work('a2', 500_000)
  await work('a4', 10)
  await clock.advance(30_000)
  await end('a2')
  await end('a4')
  await clock.advance(30_000)
  await end('a3', 'error')
  await clock.advance(300_000)
  await end('a1')
  for (const surface of ['desktop', 'terminal'] as const) {
    const ui = await $.ui.mount({ plugin: PLUGIN, surface, component: 'Pane', requestId: 'crew-agents', props: pane })
    const labels = (await ui.findAll({ type: 'Text', text: /^(Longest agent|Most expensive agent|Most context used|Latest failure).*: \S/ })).map(el => el.text)
    expect(labels[0]).toBe('Longest agent: Long')
    // Most expensive and fullest are the same run: its labels stack, one line each, over its one row.
    expect(labels[1]).toBe('Most expensive agent: Expensive')
    expect(labels.at(-1)).toBe('Latest failure: Broken')
    expect(labels.slice(2, -1)).toEqual(labels.length === 4 ? ['Most context used: Expensive'] : [])
    if (surface === 'desktop') {
      const alts = (await ui.findAll({ type: 'Svg' })).map(el => String(el.props.alt))
      const rows = alts.filter(alt => /, finished$/.test(alt))
      expect(rows.map(alt => alt.slice(0, alt.indexOf(':')))).toEqual(['Long', 'Expensive', 'Broken'])
      // The usage chart comes first in the section, before the runs that stand out: the last day, all four counted.
      const graph = alts.findIndex(alt => alt === 'Subagent usage, Day: 4 agents, max 4')
      expect(graph).toBeGreaterThan(-1)
      expect(graph).toBeLessThan(alts.findIndex(alt => alt.startsWith('Long:')))
      // The run that stands out for nothing is a crab in the strip under them.
      expect(alts).toContain('1 agents: Plain: finished')
      expect(alts.some(alt => alt.endsWith('; Completed 3/4 · Peak subagents 4 · Avg parallelism 2.3×'))).toBe(true)
    }
    if (surface === 'terminal') expect(await ui.find({ type: 'Text', text: /^[ ▁▂▃▄▅▆▇█]+$/ })).toBeDefined()
    await ui.unmount()
  }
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

test('extras: the header tiles line up in columns from row to row', async ($, on) => {
  const clock = await session($, on)
  await sub($, 2_000_000)
  await clock.advance(90_000)
  await $.turn.complete({ agentId: 'a1', reason: 'answer', answer: 'ok', usage: usage(0) } as never)
  const ui = await $.ui.mount({ plugin: PLUGIN, surface: 'desktop', component: 'Pane', requestId: 'crew-agents', props: pane })
  const header = String((await ui.findAll({ type: 'Svg' })).find(el => String(el.props.alt).startsWith('Cost '))?.props.source)
  const tiles = [...header.matchAll(/<rect class="tile" x="([\d.]+)" y="([\d.]+)" width="([\d.]+)"/g)].map(m => ({ x: m[1], y: Number(m[2]), w: m[3] }))
  const rows = [...new Set(tiles.map(t => t.y))].map(y => tiles.filter(t => t.y === y).map(t => `${t.x}+${t.w}`))
  expect(rows).toHaveLength(3)
  expect(rows[1]).toEqual(rows[0])
  expect(rows[2]).toEqual(rows[0])
  await ui.unmount()
})

test('extras: the usage chart switches between day, week and total, and pages back and forward', async ($, on) => {
  const clock = await session($, on)
  await sub($, 100)
  await clock.advance(90_000)
  await $.turn.complete({ agentId: 'a1', reason: 'answer', answer: 'ok', usage: usage(0) } as never)
  const ui = await $.ui.mount({ plugin: PLUGIN, surface: 'desktop', component: 'Pane', requestId: 'crew-agents', props: pane })
  const chart = async () => (await ui.findAll({ type: 'Svg' })).map(el => String(el.props.alt)).find(alt => alt.startsWith('Subagent usage'))
  const label = async (key: string) => (await ui.find({ type: 'Button', key }))?.props.label
  expect(await chart()).toBe('Subagent usage, Day: 1 agents, max 1')
  expect(await label('usage-day')).toBe('[Day]')
  expect(await label('usage-later')).toBeUndefined()
  // A day back: nothing ran then, and a way forward appears.
  await ui.press({ key: 'usage-earlier' })
  expect(await chart()).toBe('Subagent usage, Day: 0 agents, max 0')
  expect(await label('usage-later')).toBe('Later ›')
  await ui.press({ key: 'usage-later' })
  expect(await chart()).toBe('Subagent usage, Day: 1 agents, max 1')
  await ui.press({ key: 'usage-week' })
  expect(await chart()).toBe('Subagent usage, Week: 1 agents, max 1')
  // Total has no pages.
  await ui.press({ key: 'usage-total' })
  expect(await chart()).toBe('Subagent usage, Total: 1 agents, max 1')
  expect(await label('usage-earlier')).toBeUndefined()
  await ui.unmount()
})
