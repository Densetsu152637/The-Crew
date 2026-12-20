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
  expect(await shows($, /^Cost \(est\.\) ≈\$1\.25k · /)).toBeDefined()
  expect(await shows($, /^Time 4d 04:01 · /)).toBeDefined()
})

test('extras: the cost breakdown lists each role, costliest first', async ($, on) => {
  await session($, on)
  await sub($, 2_000_000) // $10 for the worker
  const ui = await $.ui.mount({ plugin: PLUGIN, surface: 'terminal', component: 'Pane', requestId: 'crew-agents', props: pane })
  await ui.press({ key: 'cost' })
  // Aligned columns: the role, its runs, its cost, a bar of its share and the share in per cent.
  expect(await ui.find({ type: 'Text', text: /general-purpose {2}×1 {2}≈\$10\.00 {2}█{10} {2}100%/ })).toBeDefined()
  await ui.unmount()
  // On the desktop, a table in a tile above the main session's row, shown without a toggle: a header row, a row per
  // role with its colour and share bar, and a total.
  const desk = await $.ui.mount({ plugin: PLUGIN, surface: 'desktop', component: 'Pane', requestId: 'crew-agents', props: pane })
  expect(await desk.find({ type: 'Button', key: 'cost' })).toBeUndefined()
  const svgs = await desk.findAll({ type: 'Svg' })
  const at = svgs.findIndex(el => String(el.props.alt).startsWith('By role: '))
  expect(String(svgs[at]?.props.alt)).toMatch(/^By role: general-purpose ×1 {2}≈\$10\.00 {2}100%/)
  expect(String(svgs[at + 1]?.props.alt)).toBe('root crab')
  const src = String(svgs[at]?.props.source)
  for (const word of ['>Role<', '>Runs<', '>Est. cost<', '>Total<', '>≈$10.00<', '>100%<']) expect(src).toContain(word)
  await desk.unmount()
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
  on('session.messages', () => ({ value: [] }) as never)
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
    // The terminal names them a line each over the row; the desktop as badges on the row, its alt leading with them.
    const labels =
      surface === 'terminal'
        ? (await ui.findAll({ type: 'Text', text: /^(Longest agent|Most expensive agent|Most context used|Latest failure).*: \S/ })).map(el => el.text)
        : (await ui.findAll({ type: 'Svg' }))
            .map(el => String(el.props.alt))
            .filter(alt => alt.includes(' — '))
            .flatMap(alt => alt.slice(0, alt.indexOf(' — ')).split(', ').map(l => `${l}: ${alt.slice(alt.indexOf(' — ') + 3, alt.indexOf(': '))}`))
    expect(labels[0]).toBe('Longest agent: Long')
    // Most expensive and fullest are the same run: its labels stack, one line each, over its one row.
    expect(labels[1]).toBe('Most expensive agent: Expensive')
    expect(labels.at(-1)).toBe('Latest failure: Broken')
    expect(labels.slice(2, -1)).toEqual(labels.length === 4 ? ['Most context used: Expensive'] : [])
    if (surface === 'desktop') {
      const alts = (await ui.findAll({ type: 'Svg' })).map(el => String(el.props.alt).replace(/^.* — /, ''))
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
    if (surface === 'terminal') expect(await ui.find({ type: 'Text', text: /^ *4 [ ▁▂▃▄▅▆▇█]+$/ })).toBeDefined()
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

test('extras: the cost reads as an estimate, on the breakdown by role, which folds to its button', async ($, on) => {
  await session($, on)
  await sub($, 2_000_000)
  const ui = await $.ui.mount({ plugin: PLUGIN, surface: 'desktop', component: 'Pane', requestId: 'crew-agents', props: pane })
  // The header row leaves the cost out; its alt still reads the estimated cost.
  const header = (await ui.findAll({ type: 'Svg' })).find(el => /estimated cost ≈\$/i.test(String(el.props.alt)))
  expect(String(header?.props.alt)).toMatch(/^Estimated cost ≈\$[\d.]+k? · Input /)
  expect(String(header?.props.source)).not.toContain('>Cost (est.)</text>')
  // The breakdown's button carries the session's cost and folds the table away, and back.
  const label = async () => String((await ui.find({ type: 'Button', key: 'roles' }))?.props.label)
  const table = async () => (await ui.findAll({ type: 'Svg' })).find(el => String(el.props.alt).startsWith('By role: '))
  expect(await label()).toMatch(/^▾ By role · ≈\$\d+\.\d\d$/)
  expect(String((await table())?.props.source)).toContain('>Est. cost<')
  await ui.press({ key: 'roles' })
  expect(await label()).toMatch(/^▸ By role · ≈\$\d+\.\d\d$/)
  expect(await table()).toBeUndefined()
  await ui.press({ key: 'roles' })
  expect(await table()).toBeDefined()
  await ui.unmount()
})

test('extras: Details opens only the figures the header row leaves out, its tiles lined up in columns', async ($, on) => {
  const clock = await session($, on)
  await sub($, 2_000_000)
  await clock.advance(90_000)
  await $.turn.complete({ agentId: 'a1', reason: 'answer', answer: 'ok', usage: usage(0) } as never)
  const ui = await $.ui.mount({ plugin: PLUGIN, surface: 'desktop', component: 'Pane', requestId: 'crew-agents', props: pane })
  // The header is one row of key figures; Details opens the rest under it.
  expect((await ui.findAll({ type: 'Svg' })).some(el => String(el.props.alt).startsWith('Session details'))).toBe(false)
  await ui.press({ key: 'details' })
  const el = (await ui.findAll({ type: 'Svg' })).find(e => String(e.props.alt).startsWith('Session details: '))
  expect(String(el?.props.alt)).toMatch(/^Session details: Input \S+ · Output \S+ · Avg tok\/s \S+; Peak subagents 1 · Avg parallelism \S+×$/)
  const header = String(el?.props.source)
  // Nothing the header row shows is repeated: no cost, time, Tokens/s or Completed.
  for (const label of ['>Cost (est.)<', '>Time<', '>Tokens/s<', '>Completed<']) expect(header).not.toContain(label)
  const tiles = [...header.matchAll(/<rect class="tile" x="([\d.]+)" y="([\d.]+)" width="([\d.]+)"/g)].map(m => ({ x: m[1], y: Number(m[2]), w: m[3] }))
  const rows = [...new Set(tiles.map(t => t.y))].map(y => tiles.filter(t => t.y === y).map(t => `${t.x}+${t.w}`))
  expect(rows).toHaveLength(2)
  expect(rows[1]).toEqual(rows[0]!.slice(0, 2))
  await ui.unmount()
})

test('extras: the usage chart switches between day, week and total, and pages back and forward', async ($, on) => {
  const clock = await session($, on)
  await sub($, 100)
  await clock.advance(90_000)
  await $.turn.complete({ agentId: 'a1', reason: 'answer', answer: 'ok', usage: usage(0) } as never)
  const ui = await $.ui.mount({ plugin: PLUGIN, surface: 'desktop', component: 'Pane', requestId: 'crew-agents', props: pane })
  const svg = async () => (await ui.findAll({ type: 'Svg' })).find(el => String(el.props.alt).startsWith('Subagent usage'))
  const chart = async () => String((await svg())?.props.alt)
  const label = async (key: string) => (await ui.find({ type: 'Button', key }))?.props.label
  expect(await chart()).toBe('Subagent usage, Day: 1 agents, max 1')
  expect(await label('usage-day')).toBe('[Day]')
  // Nothing ran before this day: no way back, and none forward from now.
  expect(await label('usage-earlier')).toBeUndefined()
  expect(await label('usage-later')).toBeUndefined()
  await ui.press({ key: 'usage-week' })
  expect(await chart()).toBe('Subagent usage, Week: 1 agents, max 1')
  await ui.press({ key: 'usage-total' })
  expect(await chart()).toBe('Subagent usage, Total: 1 agents, max 1')
  expect(await label('usage-earlier')).toBeUndefined()
  await ui.unmount()
})

test('extras: a day paged back shows the run it held, names its day, and pages forward again', async ($, on) => {
  const clock = await session($, on)
  await sub($, 100)
  await clock.advance(90_000)
  await $.turn.complete({ agentId: 'a1', reason: 'answer', answer: 'ok', usage: usage(0) } as never)
  // A day and an hour on, the run is before today's window.
  await clock.advance(25 * 3600_000)
  const ui = await $.ui.mount({ plugin: PLUGIN, surface: 'desktop', component: 'Pane', requestId: 'crew-agents', props: pane })
  const svg = async () => (await ui.findAll({ type: 'Svg' })).find(el => String(el.props.alt).startsWith('Subagent usage'))
  const label = async (key: string) => (await ui.find({ type: 'Button', key }))?.props.label
  expect(String((await svg())?.props.alt)).toBe('Subagent usage, Day: 0 agents, max 0')
  expect(String((await svg())?.props.source)).toContain('>now</text>')
  expect(await label('usage-earlier')).toBe('‹ Earlier')
  await ui.press({ key: 'usage-earlier' })
  expect(String((await svg())?.props.alt)).toBe('Subagent usage, Day: 1 agents, max 1')
  // Its end names its day: a weekday, a date and a time.
  const source = String((await svg())?.props.source)
  expect(source.match(/>(Sun|Mon|Tue|Wed|Thu|Fri|Sat) \d{1,2} \d\d:\d\d</g)).toHaveLength(1)
  expect(await label('usage-earlier')).toBeUndefined()
  expect(await label('usage-later')).toBe('Later ›')
  await ui.press({ key: 'usage-later' })
  expect(String((await svg())?.props.alt)).toBe('Subagent usage, Day: 0 agents, max 0')
  await ui.unmount()
})

// Fourteen types, each starting and ending at its own time, over a wide pane's total window: the stacks rarely
// merge, and the chart must still be drawn, its columns coarser if need be, within the tree's bound.
test('extras: a chart of many types and a wide pane is drawn coarser, not left out', { timeoutMs: 60_000 } as never, async ($, on) => {
  const clock = mock.clock(on, { now: NOW })
  mock.env(on, { LANG: 'en_US.UTF-8' })
  on('settings.read', async () => ({ value: {} }) as never)
  on('tool.register', (_$, e) => ({ value: { tool: `mcp__the-crew__${e.name}` } }))
  on('command.register', (_$, e) => ({ value: { command: e.name } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', async () => ({ cwd: '/repo' }) as never)
  on('turn.complete', () => ({ text: '' }) as never)
  let n = 0
  on('agent.spawn', () => ({ model: MODEL, agentId: `a${++n}` }))
  await $.session.start({ source: 'startup', cwd: '/repo', surface: 'terminal', isInteractive: true } as never)
  const roles = ['explorer', 'implementer', 'validator', 'critic', 'documenter', 'tester', 'manager', 'researcher', 'debugger', 'analyst', 'architect', 'auditor', 'navigator', 'inspector']
  for (let i = 0; i < 120; i++) {
    const role = roles[i % roles.length]
    await $.agent.spawn({ tool_use_id: `t${i}`, prompt: `Role: leaf; Profile: ${role}`, description: `${role} ${i}`, subagentType: 'general-purpose', provider: 'engine', parentModel: MODEL, background: true, fork: false } as never)
    await clock.advance(7_000 + (i % 5) * 3_000)
    if (i >= 6) await $.turn.complete({ agentId: `a${i - 5 - (i % 3)}`, reason: 'answer', answer: 'ok', usage: null } as never)
  }
  const ui = await $.ui.mount({ plugin: PLUGIN, surface: 'desktop', component: 'Pane', requestId: 'crew-agents', props: { ...pane, bodyColumns: 120 } })
  await ui.press({ key: 'usage-total' })
  const chart = (await ui.findAll({ type: 'Svg' })).find(el => String(el.props.alt).startsWith('Subagent usage, Total:'))
  expect(chart).toBeDefined()
  expect(await ui.find({ type: 'Button', key: 'usage-total' })).toBeDefined()
  expect(JSON.stringify(await ui.drawn()).length).toBeLessThan(100_000)
  await ui.unmount()
})

test('extras: the usage axis marks every three hours in a day, each midnight in a week and eight points in total', async ($, on) => {
  const clock = await session($, on)
  await sub($, 100)
  await clock.advance(90_000)
  await $.turn.complete({ agentId: 'a1', reason: 'answer', answer: 'ok', usage: usage(0) } as never)
  const ui = await $.ui.mount({ plugin: PLUGIN, surface: 'desktop', component: 'Pane', requestId: 'crew-agents', props: pane })
  const source = async () => String((await ui.findAll({ type: 'Svg' })).find(el => String(el.props.alt).startsWith('Subagent usage'))?.props.source)
  const markers = (src: string) => (src.match(/<line class="ln" /g) ?? []).length
  const texts = (src: string) => (src.match(/<text class="m" [^>]*>[^<]*</g) ?? []).map(t => t.slice(t.lastIndexOf('>') + 1, -1))
  // 24 hours at three-hour steps back from now: eight, every one labelled, the last "now".
  const day = await source()
  expect(markers(day)).toBe(8)
  const dayLabels = texts(day)
  expect(dayLabels).toHaveLength(8)
  expect(dayLabels.at(-1)).toBe('now')
  for (const label of dayLabels.slice(0, -1)) expect(label).toMatch(/^\d\d:\d\d$/)
  await ui.press({ key: 'usage-week' })
  // Eight days' marks across seven days, each named by its weekday and date, the last "now".
  const week = await source()
  expect(markers(week)).toBe(8)
  const weekLabels = texts(week)
  expect(weekLabels).toHaveLength(8)
  for (const label of weekLabels.slice(0, -1)) expect(label).toMatch(/^(Sun|Mon|Tue|Wed|Thu|Fri|Sat) \d{1,2}$/)
  await ui.press({ key: 'usage-total' })
  const total = await source()
  expect(markers(total)).toBe(8)
  expect(total).toContain('>now</text>')
  expect(texts(total)).toHaveLength(8)
  await ui.unmount()
})

test('extras: the usage chart has dashed count lines at round steps, labelled at the left', async ($, on) => {
  const { clock, end } = await crew($, on)
  await clock.advance(60_000)
  for (const id of ['a1', 'a2', 'a3', 'a4']) await end(id)
  const ui = await $.ui.mount({ plugin: PLUGIN, surface: 'desktop', component: 'Pane', requestId: 'crew-agents', props: pane })
  const src = String((await ui.findAll({ type: 'Svg' })).find(el => String(el.props.alt).startsWith('Subagent usage'))?.props.source)
  // Four at once: a line at each of 1 to 4, each labelled, and 0 at the base.
  expect((src.match(/<line class="yl" /g) ?? []).length).toBe(4)
  for (const v of ['0', '1', '2', '3', '4']) expect(src).toContain(`>${v}</text>`)
  await ui.unmount()
})

test('extras: the terminal chart has its scale at the left and a marker line under its blocks', async ($, on) => {
  const clock = await session($, on)
  await sub($, 2_000_000)
  await clock.advance(90_000)
  await $.turn.complete({ agentId: 'a1', reason: 'answer', answer: 'ok', usage: usage(0) } as never)
  const ui = await $.ui.mount({ plugin: PLUGIN, surface: 'terminal', component: 'Pane', requestId: 'crew-agents', props: pane })
  const lines = async () => {
    const texts = (await ui.findAll({ type: 'Text' })).map(el => String(el.text))
    const at = texts.findIndex(t => /^ *\S+ [ ▁▂▃▄▅▆▇█]+$/.test(t))
    // The block line's own parts (scale, blocks) are Texts inside it; the marker line is the next with a |.
    return { bars: texts[at] ?? '', marks: texts.slice(at + 1).find(t => t.includes('|')) ?? '' }
  }
  // One agent at most: the scale reads 1, its column a full block; a | every three hours, labelled where they fit.
  let { bars, marks } = await lines()
  expect(bars).toMatch(/^1 [ ▁▂▃▄▅▆▇█]*█[ ▁▂▃▄▅▆▇█]*$/)
  expect(marks.startsWith('  ')).toBe(true)
  expect((marks.match(/\|/g) ?? []).length).toBe(8)
  expect((marks.match(/\d\d:\d\d/g) ?? []).length).toBeGreaterThanOrEqual(3)
  // Both lines fit the pane's width.
  expect(bars.length).toBeLessThanOrEqual(pane.bodyColumns)
  expect(marks.length).toBeLessThanOrEqual(pane.bodyColumns)
  // In cost the scale is the run's $10.00, its blocks shifted right to leave it room.
  await ui.press({ key: 'usage-metric-cost' })
  ;({ bars, marks } = await lines())
  expect(bars).toMatch(/^≈\$10\.00 [ ▁▂▃▄▅▆▇█]*█/)
  expect(marks.startsWith('        ')).toBe(true)
  expect(bars.length).toBeLessThanOrEqual(pane.bodyColumns)
  await ui.unmount()
})

test('extras: on a narrow pane the total chart still ends on now', async ($, on) => {
  const clock = await session($, on)
  await sub($, 100)
  await clock.advance(90_000)
  await $.turn.complete({ agentId: 'a1', reason: 'answer', answer: 'ok', usage: usage(0) } as never)
  // Three days on, the total's labels are weekdays and times, wide for a narrow pane.
  await clock.advance(3 * 24 * 3600_000)
  const ui = await $.ui.mount({ plugin: PLUGIN, surface: 'desktop', component: 'Pane', requestId: 'crew-agents', props: { ...pane, bodyColumns: 20 } })
  await ui.press({ key: 'usage-total' })
  const src = String((await ui.findAll({ type: 'Svg' })).find(el => String(el.props.alt).startsWith('Subagent usage'))?.props.source)
  expect(src).toContain('>now</text>')
  expect((src.match(/<line class="ln" /g) ?? []).length).toBe(8)
  await ui.unmount()
})

test('extras: the usage chart stacks agents, estimated cost or tokens, labelled in each metric\'s unit', async ($, on) => {
  const clock = await session($, on)
  await sub($, 2_000_000) // Haiku 4.5 at $5/M out: $10
  await clock.advance(90_000)
  await $.turn.complete({ agentId: 'a1', reason: 'answer', answer: 'ok', usage: usage(0) } as never)
  const ui = await $.ui.mount({ plugin: PLUGIN, surface: 'desktop', component: 'Pane', requestId: 'crew-agents', props: pane })
  const chart = async () => (await ui.findAll({ type: 'Svg' })).find(el => String(el.props.alt).startsWith('Subagent usage'))
  expect(String((await chart())?.props.alt)).toBe('Subagent usage, Day: 1 agents, max 1')
  await ui.press({ key: 'usage-metric-cost' })
  // The run's 90 s sit in one 15-minute column, so it holds the whole of its cost.
  expect(String((await chart())?.props.alt)).toBe('Subagent usage, Day, Cost: 1 agents, max ≈$10.00, each run spread evenly over its time')
  expect(String((await chart())?.props.source)).toMatch(/>≈\$\d+\.\d\d</)
  await ui.press({ key: 'usage-metric-tokens' })
  expect(String((await chart())?.props.alt)).toMatch(/^Subagent usage, Day, Tokens: 1 agents, max 2\.00M, each run spread evenly over its time$/)
  await ui.unmount()
})

test('extras: each crab in the finished strip names its run on hover, and List shows the strip\'s runs as rows', async ($, on) => {
  const { clock, work, end } = await crew($, on)
  await work('a2', 500_000)
  await clock.advance(30_000)
  for (const id of ['a2', 'a4', 'a1']) await end(id)
  await end('a3', 'error')
  const ui = await $.ui.mount({ plugin: PLUGIN, surface: 'desktop', component: 'Pane', requestId: 'crew-agents', props: pane })
  const strip = (await ui.findAll({ type: 'Svg' })).find(el => /^\d+ agents: /.test(String(el.props.alt)) && !String(el.props.alt).includes('Main session'))
  // Every crab in the strip carries its run's name and state, as the strip's alt lists them.
  const listed = String(strip?.props.alt).replace(/^\d+ agents: /, '').split('; ')
  expect(listed.length).toBeGreaterThan(0)
  for (const run of listed) expect(String(strip?.props.source)).toContain(`<title>${run}</title>`)
  expect((await ui.find({ type: 'Button', key: 'strip-list' }))?.props.label).toBe('▸ List')
  await ui.press({ key: 'strip-list' })
  expect((await ui.find({ type: 'Button', key: 'strip-list' }))?.props.label).toBe('▾ List')
  // Each listed run is a one-line row whose name opens its transcript.
  const names = listed.map(run => run.slice(0, run.lastIndexOf(': ')))
  const buttons = (await ui.findAll({ type: 'Button' })).map(b => String(b.props.label))
  for (const name of names) expect(buttons).toContain(name)
  // Pressing one asks the app for its transcript; the pane keeps the list.
  const first = (await ui.findAll({ type: 'Button' })).find(b => String(b.props.label) === names[0])
  await ui.press({ key: String(first?.key) })
  expect(await ui.find({ type: 'Button', key: 'back' })).toBeUndefined()
  expect((await ui.find({ type: 'Button', key: 'strip-list' }))?.props.label).toBe('▾ List')
  await ui.unmount()
})

// Four finished runs, three of them standing out: the setup the section settings are read against.
const crewDone = async ($: Engine, on: On) => {
  const { clock, work, end } = await crew($, on)
  await work('a2', 500_000)
  await clock.advance(30_000)
  for (const id of ['a2', 'a4', 'a1']) await end(id)
  await end('a3', 'error')
  return $.ui.mount({ plugin: PLUGIN, surface: 'desktop', component: 'Pane', requestId: 'crew-agents', props: pane })
}
const alts = async (ui: { findAll: (q: never) => Promise<{ props: Record<string, unknown> }[]> }) =>
  (await ui.findAll({ type: 'Svg' } as never)).map(el => String(el.props.alt))

test('settings: defaultWindow opens the usage chart on its window', { options: { defaultWindow: 'week' } }, async ($, on) => {
  const ui = await crewDone($, on)
  expect((await alts(ui)).some(alt => alt.startsWith('Subagent usage, Week: '))).toBe(true)
  expect((await ui.find({ type: 'Button', key: 'usage-week' }))?.props.label).toBe('[Week]')
  await ui.unmount()
})

test('settings: startCollapsed on starts a new panel collapsed', { options: { startCollapsed: 'on' } }, async ($, on) => {
  await session($, on)
  const ui = await $.ui.mount({ plugin: PLUGIN, surface: 'desktop', component: 'Pane', requestId: 'crew-agents', props: pane })
  expect((await ui.find({ type: 'Button', key: 'compact' }))?.props.label).toBe('Expand')
  expect((await alts(ui)).some(alt => alt.startsWith('2 agents: Main session'))).toBe(true)
  await ui.unmount()
})

test('settings: showChart off leaves out the usage chart and its controls', { options: { showChart: 'off' } }, async ($, on) => {
  const ui = await crewDone($, on)
  expect((await alts(ui)).some(alt => alt.startsWith('Subagent usage'))).toBe(false)
  expect(await ui.find({ type: 'Button', key: 'usage-day' })).toBeUndefined()
  await ui.unmount()
})

test('settings: showHighlights off names no run; every finished run is in the strip', { options: { showHighlights: 'off' } }, async ($, on) => {
  const ui = await crewDone($, on)
  expect(await ui.find({ type: 'Text', text: /^(Longest agent|Most expensive agent|Latest failure): / })).toBeUndefined()
  expect((await alts(ui)).some(alt => alt.startsWith('4 agents: '))).toBe(true)
  await ui.unmount()
})

test('settings: showStrip off counts the runs it would draw', { options: { showStrip: 'off' } }, async ($, on) => {
  const ui = await crewDone($, on)
  expect((await alts(ui)).some(alt => /^\d+ agents: /.test(alt) && !alt.includes('Main session'))).toBe(false)
  expect(await ui.find({ type: 'Button', key: 'strip-list' })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /^\+1 more not shown$/ })).toBeDefined()
  await ui.unmount()
})

test('settings: startCollapsed off leaves a collapsed panel with nothing on it collapsed at session start', async ($, on) => {
  mock.clock(on, { now: NOW })
  mock.env(on, { LANG: 'en_US.UTF-8' })
  on('settings.read', async () => ({ value: {} }) as never)
  on('tool.register', (_$, e) => ({ value: { tool: `mcp__the-crew__${e.name}` } }))
  on('command.register', (_$, e) => ({ value: { command: e.name } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', async () => ({ cwd: '/repo' }) as never)
  on('session.messages', () => ({ value: [] }) as never)
  const mount = () => $.ui.mount({ plugin: PLUGIN, surface: 'desktop', component: 'Pane', requestId: 'crew-agents', props: pane })
  const ui = await mount()
  await ui.press({ key: 'compact' })
  expect((await ui.find({ type: 'Button', key: 'compact' }))?.props.label).toBe('Expand')
  await ui.unmount()
  await $.session.start({ source: 'startup', cwd: '/repo', surface: 'terminal', isInteractive: true } as never)
  const again = await mount()
  expect((await again.find({ type: 'Button', key: 'compact' }))?.props.label).toBe('Expand')
  await again.unmount()
})

test('extras: List on does not count runs the strip draws as hidden', { timeoutMs: 30_000 } as never, async ($, on) => {
  mock.clock(on, { now: NOW })
  mock.env(on, { LANG: 'en_US.UTF-8' })
  on('settings.read', async () => ({ value: {} }) as never)
  on('tool.register', (_$, e) => ({ value: { tool: `mcp__the-crew__${e.name}` } }))
  on('command.register', (_$, e) => ({ value: { command: e.name } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', async () => ({ cwd: '/repo' }) as never)
  on('session.messages', () => ({ value: [] }) as never)
  on('turn.complete', () => ({ text: '' }) as never)
  let n = 0
  on('agent.spawn', () => ({ model: MODEL, agentId: `a${++n}` }))
  await $.session.start({ source: 'startup', cwd: '/repo', surface: 'terminal', isInteractive: true } as never)
  // Far more finished runs than the list has room for, all of them drawn as crabs in the strip.
  for (let i = 1; i <= 160; i++) {
    await $.agent.spawn({ tool_use_id: `t${i}`, prompt: 'p', description: `Run ${i}`, subagentType: 'general-purpose', provider: 'engine', parentModel: MODEL, background: true, fork: false } as never)
    await $.turn.complete({ agentId: `a${i}`, reason: 'answer', answer: 'ok', usage: usage(0) } as never)
  }
  const ui = await $.ui.mount({ plugin: PLUGIN, surface: 'desktop', component: 'Pane', requestId: 'crew-agents', props: pane })
  await ui.press({ key: 'strip-list' })
  expect(await ui.find({ type: 'Text', text: /^\+\d+ more not shown$/ })).toBeUndefined()
  await ui.unmount()
})
