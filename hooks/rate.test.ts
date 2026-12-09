import type { On } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'

// The finished section opens on an overview; these tests read each finished run's own row.
const showEach = async (ui: { findAll: (q: never) => Promise<{ props: { label?: unknown } }[]>; press: (q: never) => Promise<unknown> }) => {
  const [done] = await ui.findAll({ type: 'Button', key: 'done' } as never)
  if (done && String(done.props.label).startsWith('▸')) await ui.press({ key: 'done' } as never)
}

const PLUGIN = 'the-crew'
const NOW = Date.parse('2026-10-23T12:00:00Z')
const pane = { title: '', isFocused: false, bodyColumns: 60, placement: 'dock', scroll: { offset: 0, bodyRows: 30 }, view: {} } as const
const MODEL = 'claude-haiku-4-5'

const usage = (out: number) => ({ model: MODEL, input_tokens: 100, output_tokens: out, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 })

// A session that began 65 s ago, one worker `a1` spawned at NOW; `clock` moves time.
const session = async ($: Engine, on: On) => {
  const clock = mock.clock(on, { now: NOW })
  mock.env(on, { LANG: 'en_US.UTF-8' })
  on('settings.read', async () => ({ value: {} }) as never)
  on('tool.register', (_$, e) => ({ value: { tool: `mcp__the-crew__${e.name}` } }))
  on('command.register', (_$, e) => ({ value: { command: e.name } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.usage', () => ({ value: { startedAt: NOW - 65_000, context: { window: 1_000_000 }, rateLimits: [] } }) as never)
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
  await showEach(ui)
  const found = await ui.find({ type: 'Text', text })
  await ui.unmount()
  return found
}

test('rate: a running row reads its output over the last minute of steps', async ($, on) => {
  const clock = await session($, on)
  await clock.advance(20_000)
  await sub($, 2000) // 2000 over the 20 s the run has lived: 100 tok/s
  expect(await shows($, /≈\$0\.01 · 100\.0 tok\/s 0:20/)).toBeDefined()

  await clock.advance(10_000)
  await sub($, 4000) // 6000 over 30 s
  expect(await shows($, /· 200\.0 tok\/s 0:30/)).toBeDefined()

  await clock.advance(40_000)
  await sub($, 600) // at 70 s the first two steps are 50 s and 40 s old, still in the window: 6600 over 60 s
  expect(await shows($, /· 110\.\d tok\/s 1:10/)).toBeDefined()

  await clock.advance(30_000)
  await sub($, 0) // at 100 s only the last step (30 s old) is in the window; the 20 s one has aged out
  await sub($, 300)
  expect(await shows($, /· 15\.\d tok\/s 1:40/)).toBeDefined()
})

test('rate: a first step does not spike; the window has a floor', async ($, on) => {
  await session($, on)
  await sub($, 1000) // the run is 0 s old: counted over the 5 s floor, 200 tok/s
  expect(await shows($, /· 200\.0 tok\/s 0:00/)).toBeDefined()
})

test('rate: a finished row shows its lifetime average', async ($, on) => {
  const clock = await session($, on)
  await clock.advance(20_000)
  await sub($, 2000)
  await clock.advance(20_000)
  await sub($, 2000)
  await $.turn.complete({ agentId: 'a1', reason: 'answer', answer: 'ok', usage: usage(0) } as never)
  await clock.advance(60_000) // time after the end does not dilute it
  // 4000 output over the 40 s the run lived: 100 tok/s.
  expect(await shows($, /· 100\.0 tok\/s 0:40/)).toBeDefined()
})

test('rate: the header adds the main session and the subagents, and reads 0 when nothing runs, beside the session average', async ($, on) => {
  const clock = await session($, on)
  await $.turn.start({ text: 'hi', turnId: 'm1' } as never)
  await main($, 6000) // the session is 65 s old: 6000 over the 60 s window, 100 tok/s
  await clock.advance(20_000)
  await sub($, 2000) // 100 tok/s
  // 8000 out in all; the main row still reads 100 tok/s over its window, the worker 100 tok/s.
  expect(await shows($, /Output 8\.00k$/)).toBeDefined()
  expect(await shows($, /^Time 1:25 · Tokens\/s 200\.0 · Avg tok\/s 94\.\d$/)).toBeDefined()

  await $.turn.complete({ agentId: 'a1', reason: 'answer', answer: 'ok', usage: usage(0) } as never)
  await $.turn.complete({ turnId: 'm1', reason: 'answer', answer: 'ok', durationMs: 1, isAborted: false } as never)
  // Nothing runs: 0 now; the average is 8000 out over the session's 85 s.
  expect(await shows($, /^Time 1:25 · Tokens\/s 0\.0 · Avg tok\/s 94\.\d$/)).toBeDefined()
})
