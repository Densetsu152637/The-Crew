import type { On } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'

const PLUGIN = 'the-crew'
const NOW = Date.parse('2026-10-23T12:00:00Z')
const pane = { title: '', isFocused: false, bodyColumns: 60, placement: 'dock', scroll: { offset: 0, bodyRows: 30 }, view: {} } as const

// The engine beneath the plugin: one subagent `a1`. Its conversation is never read by the panel.
const session = async ($: Engine, on: On) => {
  mock.clock(on, { now: NOW })
  mock.env(on, { LANG: 'en_US.UTF-8' })
  on('settings.read', async () => ({ value: {} }) as never)
  on('tool.register', (_$, e) => ({ value: { tool: `mcp__the-crew__${e.name}` } }))
  on('command.register', (_$, e) => ({ value: { command: e.name } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', async () => ({ cwd: '/repo' }) as never)
  on('agent.spawn', () => ({ model: 'claude-haiku-4-5', agentId: 'a1' }))
  await $.session.start({ source: 'startup', cwd: '/repo', surface: 'terminal', isInteractive: true } as never)
  await $.agent.spawn({
    tool_use_id: 't1',
    prompt: 'Role: leaf; Profile: tester',
    description: 'Side work',
    subagentType: 'general-purpose',
    provider: { plugin: 'engine', tier: 'core' },
    parentModel: 'claude-opus-5-5',
    background: false,
    fork: false,
  } as never)
}

const mount = ($: Engine, surface: 'terminal' | 'desktop') =>
  $.ui.mount({ plugin: PLUGIN, surface, component: 'Pane', requestId: 'crew-agents', props: pane })

test("view: a subagent row's title is the pressable, not drawn in the row", async ($, on) => {
  await session($, on)
  const ui = await mount($, 'desktop')
  expect((await ui.find({ type: 'Button', key: 'view-a1' }))?.props.label).toBe('Side work')
  // ElementQuery has no `alt`: pick the row's drawing by its alt prop.
  const row = (await ui.findAll({ type: 'Svg' })).find(el => /^Side work:/.test(String(el.props.alt)))
  expect(String(row?.props.source)).not.toContain('>Side work<')
})

test("view: the terminal panel's rows open nothing", async ($, on) => {
  await session($, on)
  const ui = await mount($, 'terminal')
  expect(await ui.findAll({ type: 'Button', key: 'view-a1' })).toHaveLength(0)
})

test("view: pressing a run's name opens its transcript in the app's own view", async ($, on) => {
  const asked: unknown[] = []
  on('ui.view', (_$, e) => {
    asked.push(e)
    return { value: {} } as never
  })
  await session($, on)
  const ui = await mount($, 'desktop')
  await ui.press({ key: 'view-a1' })
  expect(asked).toEqual([{ agentId: 'a1' }])
  // The pane keeps the agents and draws no thread of its own.
  expect(await ui.findAll({ type: 'Markdown' })).toHaveLength(0)
  expect(await ui.find({ type: 'Button', key: 'view-a1' })).toBeDefined()
  await ui.unmount()
})

test('view: where the app refuses the view, the pane keeps the agents and draws no thread', async ($, on) => {
  on('ui.view', () => ({ value: { deny: 'no transcript' } }) as never)
  const read: unknown[] = []
  on('session.messages', (_$, e) => {
    read.push(e)
    return { value: [] } as never
  })
  await session($, on)
  const ui = await mount($, 'desktop')
  await ui.press({ key: 'view-a1' })
  expect(read).toHaveLength(0)
  expect(await ui.findAll({ type: 'Markdown' })).toHaveLength(0)
  expect(await ui.find({ type: 'Button', key: 'back' })).toBeUndefined()
  expect(await ui.find({ type: 'Button', key: 'view-a1' })).toBeDefined()
  await ui.unmount()
})
