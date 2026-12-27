import type { On } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'

// The panel's bookkeeping around events it only observes, and the inputs a model can send it: each test is a
// failure the panel used to let through to the user's own tool call, or to the drawing.

const PLUGIN = 'the-crew'
const PROGRESS = 'mcp__the-crew__progress'
const STEP = 'mcp__the-crew__step'
const NOW = Date.parse('2026-12-14T12:00:00Z')
const pane = { title: '', isFocused: false, bodyColumns: 60, placement: 'dock', scroll: { offset: 0, bodyRows: 30 }, view: {} } as const
const band = { hasSurvey: false, isWorking: false, maxRows: 4, bodyColumns: 100, scroll: { offset: 0, bodyRows: 4 }, view: {} }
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

type Handles = { fail: { state: boolean; open: boolean }; opened: string[] }

// The engine beneath the plugin, with switches for what the test makes fail. `id` is the session's id.
const engine = async ($: Engine, on: On, id: () => string = () => 'sess-1', options: { start?: boolean } = {}): Promise<Handles> => {
  const handles: Handles = { fail: { state: false, open: false }, opened: [] }
  mock.clock(on, { now: NOW })
  mock.env(on, { LANG: 'en_US.UTF-8' })
  // A refused write of the panel's state: what its bookkeeping of an event would hit.
  on('state.set', { plugin: 'the-crew' }, (_$, e, next) => {
    if (handles.fail.state) throw new Error('state refused')
    return next(e)
  })
  on('settings.read', async () => ({ value: {} }) as never)
  on('tool.register', (_$, e) => ({ value: { tool: `mcp__the-crew__${e.name}` } }))
  on('command.register', (_$, e) => ({ value: { command: e.name } }))
  on('ui.open', (_$, e) => {
    if (handles.fail.open) throw new Error('host refused')
    handles.opened.push(e.id)
    return { value: { isPlaced: true } }
  })
  on('session.start', async () => ({ cwd: '/repo' }) as never)
  // The engine's own SendMessage tool.
  on('tool.call', () => ({ result: 'sent' }) as never)
  on('session.id', () => ({ value: id() }) as never)
  on('agent.spawn', () => ({ model: 'claude-haiku-4-5', agentId: 'a1' }))
  on('turn.start', (_$, e) => ({ turnId: e.turnId }))
  on('turn.complete', () => ({ text: '' }) as never)
  on('turn.step', async function* (_$, e) {
    return { turnId: e.turnId, index: 0, answer: '', toolUses: [], stopReason: 'end_turn', usage: USAGE } as never
  })
  if (options.start !== false) await $.session.start({ source: 'startup', cwd: '/repo', surface: 'terminal', isInteractive: true } as never)
  return handles
}

// A subagent runs and ends, then the main turn that dispatched it ends, which writes the copy at once.
const finishAgent = async ($: Engine, reason = 'answer') => {
  await $.agent.spawn(SPAWN as never)
  await $.turn.complete({ turnId: 's1', agentId: 'a1', reason, answer: 'ok', durationMs: 1, isAborted: false } as never)
  await $.turn.complete({ turnId: 'm1', reason: 'answer', answer: 'ok', durationMs: 1, isAborted: false } as never)
}

const crewCount = async ($: Engine) => {
  const ui = await $.ui.mount({ plugin: PLUGIN, surface: 'terminal', component: 'AbovePrompt', props: band })
  const label = (await ui.find({ key: 'crew-agents' }))?.props.label
  await ui.unmount()
  return label
}

// The plugin's store in memory. `refuse` names the keys a write to refuses; `gate` holds `keys()`.
const memoryStore = (on: On, seed: Record<string, unknown> = {}) => {
  const held = new Map<string, unknown>(Object.entries(seed))
  const control: { refuse: (key: string) => boolean; keysHit: boolean; gate?: Promise<void>; deletes: string[] } = { refuse: () => false, keysHit: false, deletes: [] }
  on('store.get', (_$, e) => ({ value: held.get(e.key) }) as never)
  on('store.set', (_$, e) => {
    if (control.refuse(e.key)) throw new Error('store refused')
    held.set(e.key, JSON.parse(JSON.stringify(e.value)))
    return { value: undefined } as never
  })
  on('store.delete', (_$, e) => {
    control.deletes.push(e.key)
    held.delete(e.key)
    return { value: undefined } as never
  })
  on('store.keys', async () => {
    control.keysHit = true
    if (control.gate) await control.gate
    return { value: [...held.keys()] } as never
  })
  return { held, control }
}

test('fixes: a host that refuses to open the panel does not use up the reason, and the spawn goes on', { options: { openAtStart: 'off' } }, async ($, on) => {
  const h = await engine($, on)
  h.fail.open = true
  await expect($.agent.spawn(SPAWN as never)).resolves.toMatchObject({ agentId: 'a1' })
  expect(h.opened).toEqual([])
  h.fail.open = false
  await $.agent.spawn({ ...SPAWN, tool_use_id: 't2' } as never)
  expect(h.opened).toEqual(['crew-agents'])
})

test('fixes: a panel whose state refuses writes does not stop the user\'s own events', async ($, on) => {
  const h = await engine($, on)
  await finishAgent($)
  h.fail.state = true
  // The turn's start, a message to the finished agent, a spawn and the turn's end all still answer.
  await expect($.turn.start({ text: 'again', turnId: 's2', agentId: 'a1' } as never)).resolves.toMatchObject({ turnId: 's2' })
  await expect($.tool.call({ tool: 'SendMessage', to: 'a1', message: 'more' } as never)).resolves.toMatchObject({ result: 'sent' })
  await expect($.agent.spawn({ ...SPAWN, tool_use_id: 't2' } as never)).resolves.toMatchObject({ agentId: 'a1' })
  await expect($.turn.complete({ turnId: 's2', agentId: 'a1', reason: 'answer', answer: 'ok', durationMs: 1, isAborted: false } as never)).resolves.toMatchObject({ text: '' })
})

test('fixes: a message with a structured body reaches a finished agent and renews its row', async ($, on) => {
  await engine($, on)
  await finishAgent($)
  const sent = await $.tool.call({ tool: 'SendMessage', to: 'a1', summary: { odd: true }, message: { type: 'shutdown_request' } } as never)
  expect(sent).toMatchObject({ result: 'sent' })
  const ui = await $.ui.mount({ plugin: PLUGIN, surface: 'desktop', component: 'Pane', requestId: 'crew-agents', props: pane })
  const alts = (await ui.findAll({ type: 'Svg' })).map(el => String(el.props.alt))
  await ui.unmount()
  expect(alts.some(alt => alt.startsWith('Side work:') && alt.endsWith(', running'))).toBe(true)
})

test('fixes: a blank title in a progress call keeps the flow and its finished agents', async ($, on) => {
  await engine($, on)
  await $.tool.call({ tool: PROGRESS, title: 'Plan', total: 2, phase: 'delegate' } as never)
  await finishAgent($)
  expect(await crewCount($)).toBe('×1')
  expect(await $.tool.call({ tool: PROGRESS, title: '   ', done: 1 } as never)).toMatchObject({ result: 'ok: Tasks 1/2' })
  expect(await crewCount($)).toBe('×1')
})

test('fixes: numbers and notes of the wrong type in a progress or step call are ignored, not drawn or thrown', async ($, on) => {
  await engine($, on)
  expect(await $.tool.call({ tool: PROGRESS, title: 'Plan', total: 2, done: '3 of 5', phase: 'delegate' } as never)).toMatchObject({ result: 'ok: Tasks 0/2' })
  expect(await $.tool.call({ tool: PROGRESS, tasks: [null, { title: 5 }, { title: 'Real', after: 'x' }] } as never)).toMatchObject({ result: 'ok: Tasks 0/1' })
  await $.agent.spawn(SPAWN as never)
  expect(await $.tool.call({ tool: STEP, agentId: 'a1', done: 'one', total: null, note: 123 } as never)).toMatchObject({ result: 'ok' })
  const ui = await $.ui.mount({ plugin: PLUGIN, surface: 'desktop', component: 'Pane', requestId: 'crew-agents', props: pane })
  const drawn = (await ui.findAll({ type: 'Svg' })).map(el => String(el.props.source)).join('')
  await ui.unmount()
  expect(drawn).not.toContain('NaN')
})

test('fixes: a turn that ends for a reason the panel does not know says so, not "API error"', async ($, on) => {
  const { held } = memoryStore(on)
  await engine($, on)
  await finishAgent($, 'overloaded')
  const copy = held.get('session:sess-1') as { agents: { failReason?: string }[] }
  expect(copy.agents[0]?.failReason).toBe('overloaded: ok')
})

test('fixes: the band on a terminal that reports no width still draws a bar', async ($, on) => {
  await engine($, on)
  await $.tool.call({ tool: PROGRESS, title: 'Plan', total: 4, done: 2, phase: 'delegate' } as never)
  const ui = await $.ui.mount({ plugin: PLUGIN, surface: 'terminal', component: 'AbovePrompt', props: { ...band, bodyColumns: undefined } as never })
  expect(await ui.find({ type: 'Text', text: /[█░]/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /NaN/ })).toBeUndefined()
  await ui.unmount()
})

const others = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `other-${i}`, bytes: 100 }))
const copies = (n: number) => Object.fromEntries(others(n).map(o => [`session:${o.id}`, { shape: 2 }]))

test('fixes: one failed write drops at most three other sessions\' copies, not the whole store', async ($, on) => {
  const { held, control } = memoryStore(on, { sessions: others(8), ...copies(8) })
  control.refuse = key => key === 'session:sess-1'
  await engine($, on)
  await finishAgent($)
  const dropped = control.deletes.filter(k => k.startsWith('session:other-'))
  expect(dropped.length).toBe(3)
  expect([...held.keys()].filter(k => k.startsWith('session:other-')).length).toBe(5)
})

test('fixes: a save that lands while the store is swept keeps its fresh copy', async ($, on) => {
  const { held, control } = memoryStore(on)
  let id = 'sess-1'
  await engine($, on, () => id)
  await finishAgent($)
  expect(held.has('session:sess-1')).toBe(true)
  // The session goes on as another one (a reload under a new id); its sweep is held on the store's keys.
  id = 'sess-2'
  let release = (): void => undefined
  control.gate = new Promise<void>(resolve => (release = resolve))
  control.keysHit = false
  const starting = $.session.start({ source: 'startup', cwd: '/repo', surface: 'terminal', isInteractive: true } as never)
  for (let i = 0; i < 5000 && !control.keysHit; i++) await Promise.resolve()
  expect(control.keysHit).toBe(true)
  // A save in the middle of the sweep: it waits its turn and is not let go as a stray copy.
  const saving = $.turn.complete({ turnId: 'm2', reason: 'answer', answer: 'ok', durationMs: 1, isAborted: false } as never)
  // Time for an unordered save to land before the sweep goes on.
  for (let i = 0; i < 5000; i++) await Promise.resolve()
  release()
  await Promise.all([starting, saving])
  expect(held.has('session:sess-2')).toBe(true)
  expect(JSON.stringify(held.get('sessions'))).toContain('sess-2')
})
