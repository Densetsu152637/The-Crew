import type { On } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'

// The finished section opens on an overview; these tests read each finished run's own row.
const showEach = async (ui: { findAll: (q: never) => Promise<{ props: { label?: unknown } }[]>; press: (q: never) => Promise<unknown> }) => {
  const [done] = await ui.findAll({ type: 'Button', key: 'done' } as never)
  if (done && String(done.props.label).startsWith('▸')) await ui.press({ key: 'done' } as never)
}

const PLUGIN = 'the-crew'
const NOW = Date.parse('2026-10-24T12:00:00Z')
const pane = { title: '', isFocused: false, bodyColumns: 60, placement: 'dock', scroll: { offset: 0, bodyRows: 30 }, view: {} } as const
const USAGE = { model: 'claude-haiku-4-5', input_tokens: 1000, output_tokens: 1000, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }

const SPAWN = {
  tool_use_id: 't1',
  prompt: 'Role: leaf; Profile: tester',
  description: 'Side work',
  subagentType: 'general-purpose',
  provider: { plugin: 'engine', tier: 'core' },
  parentModel: 'claude-opus-5-5',
  background: false,
  fork: false,
}

// The engine beneath the plugin: subagent `a1` has run one turn and finished; `during` runs inside that turn.
const finished = async ($: Engine, on: On, during?: (clock: ReturnType<typeof mock.clock>) => Promise<unknown>) => {
  const clock = mock.clock(on, { now: NOW })
  mock.env(on, { LANG: 'en_US.UTF-8' })
  on('settings.read', async () => ({ value: {} }) as never)
  on('tool.register', (_$, e) => ({ value: { tool: `mcp__the-crew__${e.name}` } }))
  on('command.register', (_$, e) => ({ value: { command: e.name } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', async () => ({ cwd: '/repo' }) as never)
  on('agent.spawn', () => ({ model: 'claude-haiku-4-5', agentId: 'a1' }))
  on('turn.start', (_$, e) => ({ turnId: e.turnId }))
  on('turn.complete', () => ({ text: '' }) as never)
  on('turn.step', async function* (_$, e) {
    return { turnId: e.turnId, index: 0, answer: '', toolUses: [], stopReason: 'end_turn', usage: USAGE } as never
  })
  await $.session.start({ source: 'startup', cwd: '/repo', surface: 'terminal', isInteractive: true } as never)
  await $.agent.spawn(SPAWN as never)
  const stream = ($.turn.step as (e: unknown) => AsyncIterable<unknown>)({ index: 0, messageCount: 1, turnId: 's1', model: 'claude-haiku-4-5', agentId: 'a1' })
  for await (const _ of stream) void _
  await during?.(clock)
  await $.turn.complete({ turnId: 's1', agentId: 'a1', reason: 'answer', answer: 'ok', durationMs: 1, isAborted: false } as never)
  return clock
}

// The subagent's row as the desktop panel draws it: its alt names its state.
const row = async ($: Engine, title = 'Side work') => {
  const ui = await $.ui.mount({ plugin: PLUGIN, surface: 'desktop', component: 'Pane', requestId: 'crew-agents', props: pane })
  await showEach(ui)
  const svgs = await ui.findAll({ type: 'Svg' })
  await ui.unmount()
  const alts = svgs.map(el => String(el.props.alt)).filter(alt => /: [A-Z]\w+ [\d.]+, (running|finished)$/.test(alt))
  const found = svgs.find(el => String(el.props.alt).startsWith(`${title}:`))
  return { alt: String(found?.props.alt), source: String(found?.props.source), rows: alts.length, order: alts }
}

test('resume: a finished subagent reads as finished', async ($, on) => {
  await finished($, on)
  expect((await row($)).alt).toBe('Side work: Haiku 4.5, finished')
})

test('resume: a subagent resumed by a message is running again on its new task, its totals kept', async ($, on) => {
  await finished($, on)
  const before = await row($)
  await $.agent.spawn({ ...SPAWN, tool_use_id: 't2', prompt: 'One more thing.\nDetails follow.', resume: { agentId: 'a1' } } as never)
  const after = await row($, 'One more thing.')
  expect(after.alt).toBe('One more thing.: Haiku 4.5, running')
  expect(after.rows).toBe(1)
  // The cost of its first run stays on the row.
  expect(after.source).toContain(/≈\$[0-9.]+/.exec(before.source)?.[0] ?? 'no cost')
})

test('resume: a turn starting in a finished subagent puts it back to running', async ($, on) => {
  await finished($, on)
  await $.turn.start({ text: 'again', turnId: 's2', agentId: 'a1' } as never)
  expect((await row($, 'again')).alt).toBe('again: Haiku 4.5, running')
  await $.turn.complete({ turnId: 's2', agentId: 'a1', reason: 'answer', answer: 'ok', durationMs: 1, isAborted: false } as never)
  expect((await row($, 'again')).alt).toBe('again: Haiku 4.5, finished')
})

test('resume: SendMessage to a finished subagent renews its row with the summary before the send answers', async ($, on) => {
  let during = ''
  on('tool.call', { tool: 'SendMessage' }, async () => {
    during = (await row($, 'Check the edge cases')).alt
    return { result: { success: true } } as never
  })
  await finished($, on, () => $.tool.call({ tool: 'mcp__the-crew__step', agentId: 'a1', done: 2, total: 2, note: 'old task' } as never))
  await $.tool.call({ tool: 'SendMessage', to: 'a1', summary: 'Check the edge cases', message: 'Role: leaf; Profile: debugger\nLook again.' } as never)
  expect(during).toBe('Check the edge cases: Haiku 4.5, running')
  const after = await row($, 'Check the edge cases')
  expect(after.source).not.toContain('old task')
  expect(after.source).toContain('debugger')
})

test('resume: a SendMessage by name finds the agent through the engine list', async ($, on) => {
  on('agent.list', () => ({ value: [{ id: 'a1', name: 'scout', description: 'Side work', type: 'general-purpose', status: 'completed' }] }) as never)
  on('tool.call', { tool: 'SendMessage' }, () => ({ result: { success: true } }) as never)
  await finished($, on)
  await $.tool.call({ tool: 'SendMessage', to: 'scout', message: 'Next: the docs.' } as never)
  expect((await row($, 'Next: the docs.')).alt).toBe('Next: the docs.: Haiku 4.5, running')
})

test('resume: a refused SendMessage leaves the row finished', async ($, on) => {
  on('tool.call', { tool: 'SendMessage' }, () => ({ deny: 'nobody by that name' }) as never)
  await finished($, on)
  await $.tool.call({ tool: 'SendMessage', to: 'a1', summary: 'New task', message: 'Go.' } as never)
  expect((await row($)).alt).toBe('Side work: Haiku 4.5, finished')
})

// A row as the engine stores it for a reused agent's loop, by the door it came in by.
const stored = ($: Engine, door: string, text: string) =>
  ($.session.append as (a: unknown) => Promise<unknown>)({ message: { type: 'user', content: [{ type: 'text', text }] }, agentId: 'a1', door, origin: { kind: 'engine' }, uuid: `u-${door}` })

test("resume: a prompt or delivery stored in a finished subagent's conversation puts it back to running, with no polling", async ($, on) => {
  let listed = 0
  on('agent.list', () => {
    listed++
    return { value: [] } as never
  })
  mock.session(on)
  const clock = await finished($, on)
  await clock.advance(60_000)
  expect((await row($)).alt).toBe('Side work: Haiku 4.5, finished')
  // Reads at start and around the turn's end are done; the reuse itself reads no list.
  listed = 0
  await stored($, 'delivery', 'One more thing.')
  expect((await row($, 'One more thing.')).alt).toBe('One more thing.: Haiku 4.5, running')
  expect(listed).toBe(0)
})

test('resume: a response or tool result stored after the turn completed leaves the agent finished', async ($, on) => {
  mock.session(on)
  await finished($, on)
  await stored($, 'response', 'Late words.')
  await stored($, 'tool-result', 'Late result.')
  await stored($, 'note', 'A note.')
  expect((await row($)).alt).toBe('Side work: Haiku 4.5, finished')
})

// The engine beneath the plugin, each spawn its own agent `a-<tool_use_id>`; `list` answers `$.agent.list()`.
const engine = async ($: Engine, on: On, list: unknown[] = []) => {
  mock.clock(on, { now: NOW })
  mock.env(on, { LANG: 'en_US.UTF-8' })
  on('settings.read', async () => ({ value: {} }) as never)
  on('tool.register', (_$, e) => ({ value: { tool: `mcp__the-crew__${e.name}` } }))
  on('command.register', (_$, e) => ({ value: { command: e.name } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', async () => ({ cwd: '/repo' }) as never)
  on('agent.spawn', (_$, e) => ({ model: 'claude-haiku-4-5', agentId: `a-${e.tool_use_id}` }))
  on('agent.list', () => ({ value: list }) as never)
  on('session.append', (_$, e, next) => next(e))
  on('turn.start', (_$, e) => ({ turnId: e.turnId }))
  on('turn.complete', () => ({ text: '' }) as never)
  on('turn.step', async function* (_$, e) {
    return { turnId: e.turnId, index: 0, answer: '', toolUses: [], stopReason: 'end_turn', usage: USAGE } as never
  })
  await $.session.start({ source: 'startup', cwd: '/repo', surface: 'terminal', isInteractive: true } as never)
}

test('resume: past 200 subagents every row stays, and the first one reused shows running', { timeoutMs: 60_000 } as never, async ($, on) => {
  await engine($, on)
  for (let i = 0; i < 250; i++) {
    await $.agent.spawn({ ...SPAWN, tool_use_id: `t${i}`, description: `Task ${i}` } as never)
    await $.turn.complete({ turnId: `s${i}`, agentId: `a-t${i}`, reason: 'answer', answer: 'ok', durationMs: 1, isAborted: false } as never)
  }
  await $.turn.start({ text: 'Back to the first task', turnId: 'again', agentId: 'a-t0' } as never)
  const ui = await $.ui.mount({ plugin: PLUGIN, surface: 'desktop', component: 'Pane', requestId: 'crew-agents', props: pane })
  await showEach(ui)
  const alts = (await ui.findAll({ type: 'Svg' })).map(el => String(el.props.alt))
  expect(alts).toContain('Back to the first task: Haiku 4.5, running')
  // The header counts the finished runs: all but the one running again.
  expect(alts.some(alt => alt.includes('Completed 249/249'))).toBe(true)
  // Every finished run is still shown, as a highlighted row or in the strip.
  const strip = alts.find(alt => /^\d+ agents: Task /.test(alt)) ?? ''
  // A run's labels stack a line each: count the runs they name.
  const named = (await ui.findAll({ type: 'Text', text: /^(Longest agent|Most expensive agent|Most context used|Latest failure): \S/ })).map(el => el.text.slice(el.text.indexOf(': ') + 2))
  const highlighted = new Set(named).size
  expect(Number(/^(\d+)/.exec(strip)?.[1]) + highlighted).toBe(249)
})

test('resume: a subagent at work with no row gets one, running, named from the engine', async ($, on) => {
  await engine($, on, [{ id: 'ghost', description: 'Ghost task', type: 'general-purpose', status: 'running' }])
  const stream = ($.turn.step as (e: unknown) => AsyncIterable<unknown>)({ index: 0, messageCount: 1, turnId: 'g1', model: 'claude-haiku-4-5', agentId: 'ghost' })
  for await (const _ of stream) void _
  expect((await row($, 'Ghost task')).alt).toBe('Ghost task: Haiku 4.5, running')
})

test('resume: a message stored for a subagent with no row puts one up, running', async ($, on) => {
  // The engine lists it, idle until the message wakes it.
  await engine($, on, [{ id: 'lost', description: '', type: 'general-purpose', status: 'idle' }])
  await $.session.append({ agentId: 'lost', door: 'delivery', message: { type: 'user', content: [{ type: 'text', text: 'Pick this back up' }] } } as never)
  const ui = await $.ui.mount({ plugin: PLUGIN, surface: 'desktop', component: 'Pane', requestId: 'crew-agents', props: pane })
  await showEach(ui)
  const alts = (await ui.findAll({ type: 'Svg' })).map(el => String(el.props.alt))
  expect(alts.some(a => a.startsWith('Pick this back up') && a.endsWith('running'))).toBe(true)
})

test("resume: a loop the engine's list does not name (its own fork for compaction or memory) gets no row", async ($, on) => {
  await engine($, on)
  await $.turn.start({ text: 'Summarize the conversation so far.', turnId: 'f1', agentId: 'fork-1' } as never)
  await $.session.append({ agentId: 'fork-1', door: 'prompt', message: { type: 'user', content: [{ type: 'text', text: 'Summarize.' }] } } as never)
  const ui = await $.ui.mount({ plugin: PLUGIN, surface: 'desktop', component: 'Pane', requestId: 'crew-agents', props: pane })
  await showEach(ui)
  const alts = (await ui.findAll({ type: 'Svg' })).map(el => String(el.props.alt))
  await ui.unmount()
  expect(alts.filter(a => /, (running|finished)$/.test(a))).toEqual([])
})

// The terminal panel's usage chart: one block character per column.
const chartText = async ($: Engine) => {
  const ui = await $.ui.mount({ plugin: PLUGIN, surface: 'terminal', component: 'Pane', requestId: 'crew-agents', props: pane })
  const text = await ui.find({ type: 'Text', text: /^[ ▁▂▃▄▅▆▇█]+$/ })
  await ui.unmount()
  return String(text?.text ?? '')
}

test('resume: the usage chart leaves out the hour a reused subagent sat finished', async ($, on) => {
  // It works for twenty minutes, sits finished for an hour, then works twenty minutes more.
  const clock = await finished($, on, c => c.advance(1_200_000))
  expect((await chartText($)).trim().length).toBeGreaterThan(0)
  await clock.advance(3_600_000)
  await $.turn.start({ text: 'again', turnId: 's2', agentId: 'a1' } as never)
  await clock.advance(1_200_000)
  await $.turn.complete({ turnId: 's2', agentId: 'a1', reason: 'answer', answer: 'ok', durationMs: 1, isAborted: false } as never)
  // Work, a gap where it sat finished (an hour spans more than two of the day's columns), work again.
  expect(await chartText($)).toMatch(/[▁▂▃▄▅▆▇█] +[▁▂▃▄▅▆▇█]/)
})
