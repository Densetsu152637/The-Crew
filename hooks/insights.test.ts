import type { On } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'

import type { AgentRun } from '../types'
import { chainKey, chainSummary, chainsOf } from './chains.ts'
import { FILLS_KEPT, fmtRunway, runwayTurns, withFill } from './ctxfill.ts'
import { TREE_CHARS, agentSvg } from './draw.ts'
import { CHAIN_LINES, CHILD_LINES, PAGER_COST, chainLineCount, chainLinesShown, childrenShown, layoutDesktop, pageChains } from './pane.ts'
import type { Budget } from './pane.ts'
import { QUIET_MS, dropStep, noteStep, quietFor, resetQuiet, setWaiting } from './quiet.ts'
import { blankRun, reused } from './runs.ts'
import { TOOLS_KEPT, dropMix, fmtTools, mixOf, noteTool, resetMix, toolName } from './toolmix.ts'
import { enterCall, leaveCall } from './track.ts'

// Crew insights: task chains (A3), the main row's context runway (A4), the quiet flag and its nudge (A5) and
// each run's tool mix (A7), as pure rules first, then through the engine and the pane.

const PLUGIN = 'the-crew'
const NOW = Date.parse('2026-12-01T12:00:00Z')
const MODEL = 'claude-opus-5-5'
const USAGE = { model: MODEL, input_tokens: 100, output_tokens: 10, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }
const terminalPane = { title: '', isFocused: false, bodyColumns: 100, placement: 'dock', scroll: { offset: 0, bodyRows: 30 }, view: {} } as const
const desktopPane = { ...terminalPane, bodyColumns: 60 } as const

const run = (over: Partial<AgentRun> = {}): AgentRun => ({
  ...blankRun({ id: 'r', agentId: 'r', type: 'general-purpose', role: 'implementer', description: 'Work', model: MODEL, status: 'done', startedAt: NOW }),
  ...over,
})

// --- A3: the chain key.

test('chains: the key is the task ID before the first slash, else less a trailing -r<N>; no ID, no chain', () => {
  expect(chainKey('Task ID: crew-innov/innov-r2. Role: leaf.')).toBe('crew-innov')
  expect(chainKey('Role: leaf\nTask ID: crew-innov/critic-r1\nProfile: critic')).toBe('crew-innov')
  expect(chainKey('Task ID: foo-r3')).toBe('foo')
  expect(chainKey('Task ID: foo')).toBe('foo')
  expect(chainKey('Task ID: crew-insights/wt-b. Role: leaf. Profile: implementer.')).toBe('crew-insights')
  expect(chainKey('Profile: implementer; no task named')).toBeUndefined()
  expect(chainKey(undefined)).toBeUndefined()
  expect(chainKey('Task ID: ' + 'x'.repeat(200))?.length).toBe(60)
})

test('chains: runs that share a key group, newest chain first; a lone key or no key stays ungrouped', () => {
  const list = [
    run({ id: '1', chain: 'crew-innov', startedAt: NOW, role: 'innovator' }),
    run({ id: '2', chain: 'crew-innov', startedAt: NOW + 10, role: 'critic', costUsd: 0.5, endedAt: NOW + 70 }),
    run({ id: '3', chain: 'solo', startedAt: NOW + 20 }),
    run({ id: '4', startedAt: NOW + 30 }),
    run({ id: '5', chain: 'later', startedAt: NOW + 40 }),
    run({ id: '6', chain: 'later', startedAt: NOW + 50, status: 'running' }),
  ]
  const chains = chainsOf(list)
  expect(chains.map(c => c.key)).toEqual(['later', 'crew-innov'])
  expect(chains[1]?.runs.map(a => a.id)).toEqual(['1', '2'])
  const sum = chainSummary(chains[1]!, NOW + 1000)
  expect(sum.rounds).toBe(2)
  expect(sum.costUsd).toBe(0.5)
  expect(sum.status).toBe('done')
  expect(chainSummary(chains[0]!, NOW + 1000).status).toBe('running')
  // A heading, a line per chain, and a line per run of an open chain.
  expect(chainLineCount(chains, [])).toBe(3)
  expect(chainLineCount(chains, ['crew-innov'])).toBe(5)
  expect(chainLineCount([], ['crew-innov'])).toBe(0)
})

test('chains: a reused run keeps its chain whatever its new task says; one with none takes the new brief\'s', () => {
  const kept = reused(run({ chain: 'crew-innov', endedAt: NOW + 10 }), NOW + 20, { summary: 'Fix the findings', prompt: 'Task ID: other/fix-r1' })
  expect(kept.description).toBe('Fix the findings')
  expect(kept.chain).toBe('crew-innov')
  const taken = reused(run({ endedAt: NOW + 10 }), NOW + 20, { summary: 'Next', prompt: 'Task ID: newer/x' })
  expect(taken.chain).toBe('newer')
})

// --- A4: the runway.

test('runway: hidden before three turns, then the turns left at the average growth; a fall starts over', () => {
  expect(runwayTurns({ fills: [10_000, 20_000], contextMax: 100_000 })).toBeNull()
  expect(runwayTurns({ fills: [10_000, 20_000, 30_000], contextMax: 100_000 })).toBe(7)
  expect(fmtRunway({ fills: [10_000, 20_000, 30_000], contextMax: 100_000 }, 'turns')).toBe('≈7 turns')
  // No growth, no runway; a slow one caps at 99+.
  expect(runwayTurns({ fills: [5, 5, 5], contextMax: 100 })).toBeNull()
  expect(fmtRunway({ fills: [0, 1, 2], contextMax: 1_000_000 }, 'turns')).toBe('≈99+ turns')
  // The record keeps the last FILLS_KEPT turns, and a fill below the last (a compaction) starts it over.
  let fills: number[] = []
  for (let i = 1; i <= 8; i++) fills = withFill(fills, i * 1000)
  expect(fills).toHaveLength(FILLS_KEPT)
  expect(withFill(fills, 500)).toEqual([500])
})

// --- A5: the quiet rule.

test('quiet: flagged after ten minutes with no step; never while waiting or with a call of its own in flight', () => {
  resetQuiet()
  const a = run({ agentId: 'q1', status: 'running' })
  noteStep('q1', NOW)
  expect(quietFor(a, NOW + QUIET_MS - 1)).toBe(0)
  expect(quietFor(a, NOW + QUIET_MS + 60_000)).toBe(QUIET_MS + 60_000)
  // A Bash command (or a permission prompt) in flight holds it.
  const call = enterCall('q1')
  expect(quietFor(a, NOW + QUIET_MS + 60_000)).toBe(0)
  leaveCall('q1', call)
  // The engine's list calls it waiting.
  setWaiting(['q1'])
  expect(quietFor(a, NOW + QUIET_MS + 60_000)).toBe(0)
  setWaiting([])
  // Finished, or never heard to step: not quiet.
  expect(quietFor({ ...a, status: 'done' }, NOW + QUIET_MS * 2)).toBe(0)
  dropStep('q1')
  expect(quietFor(a, NOW + QUIET_MS * 2)).toBe(0)
})

// --- A7: the tool mix.

test('tools: a run keeps its top three tools, the calls before a reuse folded in once', () => {
  resetMix()
  const calls = { Bash: 5, Read: 4, Edit: 3, Grep: 2, Write: 1, mcp__the_crew__x: 0 }
  for (const [tool, n] of Object.entries(calls)) for (let i = 0; i < n; i++) noteTool('t1', tool)
  // The panel's own tools are not counted; an MCP tool reads by its own name.
  noteTool('t1', 'mcp__the-crew__step')
  noteTool('t1', 'mcp__github__create_issue')
  const top = mixOf('t1', undefined)
  expect(top).toEqual([['Bash', 5], ['Read', 4], ['Edit', 3]])
  expect(top).toHaveLength(TOOLS_KEPT)
  expect(toolName('mcp__github__create_issue')).toBe('create_issue')
  expect(fmtTools(top)).toBe('Bash 5 · Read 4 · Edit 3')
  // Reused: its stored pairs seed the new run's counts once.
  dropMix('t1')
  noteTool('t1', 'Grep')
  expect(mixOf('t1', [['Bash', 5], ['Read', 4], ['Edit', 3]])).toEqual([['Bash', 5], ['Read', 4], ['Edit', 3]])
  for (let i = 0; i < 6; i++) noteTool('t1', 'Grep')
  expect(mixOf('t1', [['Bash', 5], ['Read', 4], ['Edit', 3]])).toEqual([['Grep', 7], ['Bash', 5], ['Read', 4]])
  // No call heard: the row keeps what it had.
  expect(mixOf('none', [['Bash', 1]])).toEqual([['Bash', 1]])
  expect(mixOf('none', undefined)).toBeUndefined()
})

test('cards: a desktop card draws the quiet flag, its tool chip and, on the main row, the runway', () => {
  const card = agentSvg(600, run({ status: 'running', tools: [['Bash', 4], ['Read', 2]] }), NOW, true, false, { quietMs: 12 * 60_000 })
  expect(card).toContain('quiet 12m')
  expect(card).toContain('Bash 4 · Read 2')
  expect(agentSvg(600, run({ status: 'running' }), NOW)).not.toContain('quiet')
  const main = agentSvg(600, run({ role: 'root', contextTokens: 30_000, contextMax: 100_000, fills: [10_000, 20_000, 30_000], compacts: 1 }), NOW)
  expect(main).toContain('ctx 30% ↺1 ≈7 turns')
})

// --- the layout: chains after the running cards, within the tree.

type Row = { id: number }
const budget = (over: Partial<Budget<Row, { title: string }>> = {}): Budget<Row, { title: string }> => ({
  header: 1000,
  details: 0,
  main: 0,
  running: [],
  standouts: [],
  planned: [],
  restCount: 0,
  isStripShown: true,
  floorWanted: 0,
  tableChars: 0,
  chart: null,
  rowChars: () => 2000,
  plannedChars: () => 2000,
  ...over,
})

test('layout: chains take a row each after the running cards; past the room they page, never over the tree', () => {
  const few = layoutDesktop(budget({ running: Array.from({ length: 3 }, (_, id) => ({ id })), chainLines: 6 }))
  expect(few.shownChainLines).toBe(6)
  expect(few.chainPages).toEqual({ page: 0, pages: 1, from: 0, shown: 5 })
  expect(few.hidden).toBe(0)
  // Dozens of running cards page; the chains get a page of rows from what the page leaves, the rest a page away.
  const many = layoutDesktop(budget({ running: Array.from({ length: 80 }, (_, id) => ({ id })), chainLines: 400, floorWanted: 5000 }))
  expect(many.runningPages.pages).toBeGreaterThan(1)
  expect(many.chainPages.pages).toBeGreaterThan(1)
  expect(many.shownChainLines).toBe(1 + many.chainPages.shown)
  expect(many.hidden).toBe(0)
  const used = 1000 + 3000 + many.runningPages.shown * 2000 + many.shownChainLines * 500 + 2 * PAGER_COST
  expect(used).toBeLessThan(TREE_CHARS)
  // The last page holds what the others left, and a page past the last reads as the last.
  const last = layoutDesktop(budget({ running: Array.from({ length: 80 }, (_, id) => ({ id })), chainLines: 400, floorWanted: 5000, chainPage: 999 }))
  expect(last.chainPages.page).toBe(many.chainPages.pages - 1)
  expect(last.chainPages.from + last.chainPages.shown).toBe(399)
  // The spawned sessions list at most CHILD_LINES, the rest counted.
  expect(childrenShown(Array.from({ length: 30 }, (_, i) => i))).toEqual({ shown: Array.from({ length: CHILD_LINES }, (_, i) => i), more: 30 - CHILD_LINES })
})

test('layout: the chains\' rows page by what fits beside their heading and pager; none when not one row fits', () => {
  // Every row fits: one page.
  expect(pageChains(5, 5 * 500, 3)).toEqual({ page: 0, pages: 1, from: 0, shown: 4 })
  // 20 rows, room for the pager, the heading and 4 rows: five pages of 4; the third starts at row 8.
  expect(pageChains(21, PAGER_COST + 5 * 500, 2)).toEqual({ page: 2, pages: 5, from: 8, shown: 4 })
  // Not one row beside the heading and the pager: none drawn.
  expect(pageChains(21, PAGER_COST + 500, 0).shown).toBe(0)
  expect(pageChains(0, 10_000, 0).shown).toBe(0)
})

test('terminal: the chains list at most CHAIN_LINES lines; a chain cut short is named so its runs show as glyphs', () => {
  const chain = (key: string, n: number) => ({ key, runs: Array.from({ length: n }, (_, i) => run({ id: `${key}-${i}`, agentId: `${key}-${i}` })) })
  const chains = [chain('a', 3), chain('b', 20), chain('c', 2)]
  const closed = chainLinesShown(chains, [])
  expect(closed.shown.length).toBe(3)
  expect(closed.more).toBe(0)
  expect(closed.cut).toEqual([])
  // Open, b's runs pass the cap: b is cut short, and c, past it, too.
  const opened = chainLinesShown(chains, ['a', 'b'])
  expect(opened.shown.length).toBe(CHAIN_LINES)
  expect(opened.more).toBe(1 + 3 + 1 + 20 + 1 - CHAIN_LINES)
  expect(opened.cut.map(c => c.key)).toEqual(['b', 'c'])
})

// --- through the engine.

type Setup = { list?: unknown[]; gate?: Promise<void>; store?: Record<string, unknown>; sent?: unknown[] }
// A session with the engine beneath it: spawns are `a-<tool_use_id>`, the agent list answers `list`, a Bash call
// waits on `gate`, a message sent is pushed to `sent`, and the store holds `store`.
const session = async ($: Engine, on: On, setup: Setup = {}) => {
  const clock = mock.clock(on, { now: NOW })
  mock.env(on, { LANG: 'en_US.UTF-8' })
  on('settings.read', async () => ({ value: {} }) as never)
  on('tool.register', (_$, e) => ({ value: { tool: `mcp__the-crew__${e.name}` } }))
  on('command.register', (_$, e) => ({ value: { command: e.name } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', async () => ({ cwd: '/repo' }) as never)
  on('session.id', () => ({ value: 'live' }) as never)
  on('session.measure', (_$, e) => ({ changed: e.changed }))
  on('session.compact', (_$, e) => ({ messages: e.messages.slice(0, 1) }) as never)
  on('session.send', (_$, e) => {
    setup.sent?.push(e)
    return { isDelivered: true } as never
  })
  on('agent.spawn', (_$, e) => ({ model: MODEL, agentId: `a-${e.tool_use_id}` }))
  on('agent.list', () => ({ value: setup.list ?? [] }) as never)
  on('tool.call', async (_$, e) => {
    if ((e as { tool?: string }).tool === 'Bash' && setup.gate) await setup.gate
    return { result: 'ok' } as never
  })
  on('turn.start', (_$, e) => ({ turnId: e.turnId }))
  on('turn.complete', () => ({ text: '' }) as never)
  on('turn.step', async function* (_$, e) {
    return { turnId: e.turnId, index: 0, answer: '', toolUses: [], stopReason: 'end_turn', usage: USAGE } as never
  })
  const held = new Map<string, unknown>(Object.entries(setup.store ?? {}))
  on('store.get', (_$, e) => ({ value: held.get(e.key) }) as never)
  on('store.set', (_$, e) => {
    held.set(e.key, JSON.parse(JSON.stringify(e.value)))
    return { value: undefined } as never
  })
  on('store.delete', (_$, e) => {
    held.delete(e.key)
    return { value: undefined } as never
  })
  on('store.keys', () => ({ value: [...held.keys()] }) as never)
  await $.session.start({ source: 'startup', cwd: '/repo', surface: 'terminal', isInteractive: true } as never)
  return clock
}

const spawn = (id: string, prompt: string, description = `Work ${id}`) =>
  ({ tool_use_id: id, prompt, description, subagentType: 'general-purpose', provider: { plugin: 'engine', tier: 'core' }, parentModel: MODEL, background: true, fork: false }) as never
const finish = ($: Engine, id: string) => $.turn.complete({ turnId: `s-${id}`, agentId: `a-${id}`, reason: 'answer', answer: 'ok', durationMs: 1, isAborted: false } as never)
const step = async ($: Engine, agentId?: string) => {
  const stream = ($.turn.step as (e: unknown) => AsyncIterable<unknown>)({ index: 0, messageCount: 1, turnId: 'x', model: MODEL, ...(agentId ? { agentId } : {}) })
  for await (const _ of stream) void _
}
const texts = async ($: Engine, props: object = terminalPane, surface = 'terminal'): Promise<string[]> => {
  const ui = await $.ui.mount({ plugin: PLUGIN, surface, component: 'Pane', requestId: 'crew-agents', props } as never)
  const all = (await ui.findAll({ type: 'Text' })).map(el => String(el.text))
  await ui.unmount()
  return all
}

test('chains: a chain keeps its key through a SendMessage re-title, and lists its rounds in the pane', { timeoutMs: 30_000 } as never, async ($, on) => {
  await session($, on)
  await $.agent.spawn(spawn('t1', 'Task ID: crew-innov/innov-r1\nProfile: innovator'))
  await finish($, 't1')
  await $.agent.spawn(spawn('t2', 'Task ID: crew-innov/critic-r1\nProfile: critic'))
  await finish($, 't2')
  await $.agent.spawn(spawn('t3', 'No task ID here'))
  await finish($, 't3')
  // The innovator is sent round 2 under a new title, with no task ID in the message.
  await $.tool.call({ tool: 'SendMessage', to: 'a-t1', summary: 'Round 2 of the ideas', message: 'Revise per the critic.' } as never)
  const shown = await texts($)
  // The heading is the section's fold toggle.
  const ui0 = await $.ui.mount({ plugin: PLUGIN, surface: 'terminal', component: 'Pane', requestId: 'crew-agents', props: terminalPane } as never)
  expect(String((await ui0.find({ type: 'Button', key: 'h-chain' }))?.props.label)).toBe('▾ Task chains · 1')
  await ui0.unmount()
  const line = shown.find(t => t.includes('2 rounds'))
  expect(line).toBeDefined()
  expect(line).toContain('innovator')
  expect(line).toContain('critic')
})

test('runway: the main row shows no runway before three turns, then "≈N turns"; a compaction is marked', { timeoutMs: 30_000 } as never, async ($, on) => {
  await session($, on)
  const measure = (tokens: number) => $.session.measure({ context: { window: 100_000, tokens }, rateLimits: [], changed: ['context'] } as never)
  await measure(10_000)
  await measure(20_000)
  expect((await texts($)).some(t => t.includes('turns'))).toBe(false)
  await measure(30_000)
  expect((await texts($)).some(t => t.includes('ctx 30% ≈7 turns'))).toBe(true)
  await $.session.compact({ trigger: 'manual', messages: [{ role: 'user', text: 'the plan', toolUses: [] }] } as never)
  await measure(12_000)
  const after = await texts($)
  expect(after.some(t => t.includes('ctx 12% ↺1'))).toBe(true)
  expect(after.some(t => t.includes('turns'))).toBe(false)
})

test('quiet: an agent with no step for ten minutes is flagged, with no nudge button by default', { timeoutMs: 60_000 } as never, async ($, on) => {
  const clock = await session($, on)
  await $.agent.spawn(spawn('t1', 'Profile: implementer'))
  await clock.advance(QUIET_MS + 60_000)
  const ui = await $.ui.mount({ plugin: PLUGIN, surface: 'terminal', component: 'Pane', requestId: 'crew-agents', props: terminalPane })
  expect(await ui.find({ type: 'Text', text: /quiet 11m/ })).toBeDefined()
  expect((await ui.findAll({ type: 'Button' })).some(b => String(b.key).startsWith('nudge-'))).toBe(false)
  await ui.unmount()
})

test('quiet: a waiting agent is not flagged', { timeoutMs: 60_000 } as never, async ($, on) => {
  const list = [{ id: 'a-t1', description: 'Work t1', type: 'general-purpose', status: 'waiting' }]
  const clock = await session($, on, { list })
  await $.agent.spawn(spawn('t1', 'Profile: implementer'))
  await clock.advance(QUIET_MS + 60_000)
  expect((await texts($)).some(t => t.includes('quiet'))).toBe(false)
})

test('quiet: an agent with a Bash call in flight is not flagged', { timeoutMs: 60_000 } as never, async ($, on) => {
  let release = (): void => undefined
  const gate = new Promise<void>(resolve => {
    release = resolve
  })
  const clock = await session($, on, { gate })
  await $.agent.spawn(spawn('t1', 'Profile: implementer'))
  const pending = $.tool.call({ tool: 'Bash', agentId: 'a-t1', command: 'make test' } as never)
  await clock.advance(QUIET_MS + 60_000)
  expect((await texts($)).some(t => t.includes('quiet'))).toBe(false)
  release()
  await pending
})

test('quiet: with nudgeButton on, the nudge shows its message first and sends only on Send', { options: { nudgeButton: 'on' }, timeoutMs: 60_000 } as never, async ($, on) => {
  const sent: unknown[] = []
  const clock = await session($, on, { sent })
  await $.agent.spawn(spawn('t1', 'Profile: implementer'))
  await clock.advance(QUIET_MS + 60_000)
  const ui = await $.ui.mount({ plugin: PLUGIN, surface: 'terminal', component: 'Pane', requestId: 'crew-agents', props: terminalPane })
  await ui.press({ key: 'nudge-open-a-t1' })
  expect(await ui.find({ type: 'Text', text: /delivered when it next reads messages/ })).toBeDefined()
  expect(sent).toHaveLength(0)
  await ui.press({ key: 'nudge-send-a-t1' })
  expect(sent).toHaveLength(1)
  expect(JSON.stringify(sent[0])).toContain('a-t1')
  await ui.unmount()
})

test('quiet: a double press of Send sends the nudge once', { options: { nudgeButton: 'on' }, timeoutMs: 60_000 } as never, async ($, on) => {
  const sent: unknown[] = []
  const clock = await session($, on, { sent })
  await $.agent.spawn(spawn('t1', 'Profile: implementer'))
  await clock.advance(QUIET_MS + 60_000)
  const ui = await $.ui.mount({ plugin: PLUGIN, surface: 'terminal', component: 'Pane', requestId: 'crew-agents', props: terminalPane })
  await ui.press({ key: 'nudge-open-a-t1' })
  // Both presses land on the drawing that shows Send; the second may find it gone.
  await Promise.all([ui.press({ key: 'nudge-send-a-t1' }), ui.press({ key: 'nudge-send-a-t1' }).catch(() => undefined)])
  expect(sent).toHaveLength(1)
  // The message is put away: Send is gone, the nudge button back.
  expect(await ui.find({ type: 'Button', key: 'nudge-send-a-t1' })).toBeUndefined()
  expect(await ui.find({ type: 'Button', key: 'nudge-open-a-t1' })).toBeDefined()
  await ui.unmount()
})

test('tools: a run\'s card names its top three tools after its next step', { timeoutMs: 30_000 } as never, async ($, on) => {
  await session($, on)
  await $.agent.spawn(spawn('t1', 'Profile: implementer'))
  for (const tool of ['Read', 'Read', 'Bash', 'Edit', 'Grep', 'Read', 'Bash']) await $.tool.call({ tool, agentId: 'a-t1' } as never)
  await step($, 'a-t1')
  expect((await texts($)).some(t => t.includes('Read 3 · Bash 2 · Edit 1'))).toBe(true)
})

test('pane: chains, a dozen-plus spawned sessions and paged running cards stay within the tree', { timeoutMs: 120_000 } as never, async ($, on) => {
  const kids = Array.from({ length: 30 }, (_, i) => ({ id: `local_kid${i}`, title: `Side quest ${i} with a title as long as they get`, depth: 1 + (i % 3), status: 'idle', model: MODEL, agents: 4, running: 0, failed: 1, costUsd: 1.25, inputTokens: 1000, outputTokens: 100, savedAt: NOW }))
  const copy = { shape: 2, savedAt: NOW, flow: null, agents: [], root: { id: 'crew-root', type: 'root', role: 'root', description: '', model: MODEL, status: 'idle', startedAt: NOW, contextTokens: 0, contextMax: 0, inputTokens: 0, outputTokens: 0, costUsd: 0, steps: 0, round: 1 }, panel: { isCompact: false }, children: kids }
  await session($, on, { store: { sessions: ['live'], 'session:live': copy } })
  // Twelve chains of five rounds each, finished, then sixty running agents in chains of their own.
  for (let c = 0; c < 12; c++) {
    for (let r = 0; r < 5; r++) {
      const id = `c${c}r${r}`
      await $.agent.spawn(spawn(id, `Task ID: chain-${c}/round-r${r}\nProfile: ${r % 2 ? 'critic' : 'innovator'}`, `Chain ${c} round ${r}: a description as long as the workflow writes`))
      await finish($, id)
    }
  }
  for (let i = 0; i < 60; i++) await $.agent.spawn(spawn(`run${i}`, `Task ID: live-${i % 6}/w-r${i}\nProfile: implementer`, `Running ${i}: a description as long as the workflow writes them`))
  const ui = await $.ui.mount({ plugin: PLUGIN, surface: 'desktop', component: 'Pane', requestId: 'crew-agents', props: desktopPane })
  expect(JSON.stringify(await ui.drawn()).length).toBeLessThan(TREE_CHARS)
  // Open every chain: still within the tree, the rows past it counted.
  // Each press redraws, and an opened chain may push the ones after it past the room: press those still drawn.
  const keys = (await ui.findAll({ type: 'Button' })).map(b => String(b.key)).filter(k => k.startsWith('chain-toggle-'))
  expect(keys.length).toBeGreaterThan(0)
  for (const key of keys) if (await ui.find({ type: 'Button', key })) await ui.press({ key })
  const drawn = JSON.stringify(await ui.drawn())
  expect(drawn.length).toBeLessThan(TREE_CHARS)
  expect(drawn).toContain(`+${30 - CHILD_LINES} more`)
  // The six running chains, and the finished chains whose runs are still live (older runs fold out of the list).
  expect(drawn).toMatch(/Task chains · (\d+)/)
  expect(Number(/Task chains · (\d+)/.exec(drawn)?.[1])).toBeGreaterThan(6)
  // Every page of running cards too.
  while (await ui.find({ type: 'Button', key: 'running-pages-next' })) {
    await ui.press({ key: 'running-pages-next' })
    expect(JSON.stringify(await ui.drawn()).length).toBeLessThan(TREE_CHARS)
  }
  await ui.unmount()
})

test('pane: thirty chained finished runs beside six running cards are each reachable through List and the chains pager', { timeoutMs: 180_000 } as never, async ($, on) => {
  await session($, on)
  const ids: string[] = []
  for (let c = 0; c < 6; c++) {
    for (let r = 0; r < 5; r++) {
      const id = `c${c}r${r}`
      ids.push(id)
      await $.agent.spawn(spawn(id, `Task ID: chain-${c}/round-r${r}\nProfile: ${r % 2 ? 'critic' : 'implementer'}`, `Chain ${c} round ${r}: a description as long as the workflow writes`))
      await finish($, id)
    }
  }
  for (let i = 0; i < 6; i++) await $.agent.spawn(spawn(`run${i}`, `Task ID: live-${i}\nProfile: implementer`, `Running ${i}: a description as long as the workflow writes them`))
  const ui = await $.ui.mount({ plugin: PLUGIN, surface: 'desktop', component: 'Pane', requestId: 'crew-agents', props: desktopPane })
  // The finished runs whose ids end a key of a button drawn now (a row's view button, or a chain run's), the tree checked each time.
  const reached = async (into: Set<string>, prefix: string) => {
    expect(JSON.stringify(await ui.drawn()).length).toBeLessThan(TREE_CHARS)
    for (const b of await ui.findAll({ type: 'Button' })) {
      const key = String(b.key)
      if (key.startsWith(prefix)) for (const id of ids) if (key.endsWith(id)) into.add(id)
    }
  }
  // Through List: every page of the opened list.
  const listed = new Set<string>()
  await ui.press({ key: 'strip-list' })
  await reached(listed, 'view-')
  while (await ui.find({ type: 'Button', key: 'strip-pages-next' })) {
    await ui.press({ key: 'strip-pages-next' })
    await reached(listed, 'view-')
  }
  expect([...listed].sort()).toEqual([...ids].sort())
  await ui.press({ key: 'strip-list' })
  // Through the chains: open every chain, page by page, then read every page of their rows from the first.
  const chained = new Set<string>()
  // Every group of chains (CHAIN_GROUP at a time): open each chain in it, then read every page of its rows.
  for (let group = 0; group < 50; group++) {
    for (let guard = 0; guard < 200; guard++) {
      const closed = (await ui.findAll({ type: 'Button' })).find(b => String(b.key).startsWith('chain-toggle-') && b.text.startsWith('▸'))
      if (closed) await ui.press({ key: String(closed.key) })
      else if (await ui.find({ type: 'Button', key: 'chain-pages-next' })) await ui.press({ key: 'chain-pages-next' })
      else break
    }
    while (await ui.find({ type: 'Button', key: 'chain-pages-prev' })) await ui.press({ key: 'chain-pages-prev' })
    await reached(chained, 'chain-view-')
    while (await ui.find({ type: 'Button', key: 'chain-pages-next' })) {
      await ui.press({ key: 'chain-pages-next' })
      await reached(chained, 'chain-view-')
    }
    if (!(await ui.find({ type: 'Button', key: 'chain-groups-next' }))) break
    await ui.press({ key: 'chain-groups-next' })
  }
  expect([...chained].sort()).toEqual([...ids].sort())
  await ui.unmount()
})

test('chains: the section folds to its heading, and its chains page ten at a time', { timeoutMs: 60_000 } as never, async ($, on) => {
  await session($, on)
  // Twelve chains of two runs: within the live cap, so none of them is folded away.
  for (let i = 0; i < 12; i++) {
    await $.agent.spawn(spawn(`c${i}`, `Task ID: chain-${String(i).padStart(2, '0')}/impl-r1\nProfile: implementer`))
    await finish($, `c${i}`)
    // A chain is two or more runs sharing a key: an implementer and its critic.
    await $.agent.spawn(spawn(`k${i}`, `Task ID: chain-${String(i).padStart(2, '0')}/critic-r1
Profile: critic`))
    await finish($, `k${i}`)
  }
  const ui = await $.ui.mount({ plugin: PLUGIN, surface: 'desktop', component: 'Pane', requestId: 'crew-agents', props: desktopPane })
  const toggles = async () => (await ui.findAll({ type: 'Button' })).filter(b => String(b.key).startsWith('chain-toggle-')).length
  const heading = async () => String((await ui.find({ type: 'Button', key: 'h-chain' }))?.props.label)
  expect(await heading()).toBe('▾ Task chains · 12')
  expect(await toggles()).toBe(10)
  expect(await ui.find({ type: 'Text', text: '1–10 of 12' })).toBeDefined()
  await ui.press({ key: 'chain-groups-next' })
  expect(await toggles()).toBe(2)
  expect(await ui.find({ type: 'Text', text: '11–12 of 12' })).toBeDefined()
  expect(await ui.find({ type: 'Button', key: 'chain-groups-next' })).toBeUndefined()
  // Folded: the heading alone, no chains and no pager; unfolded again on the group it was on.
  await ui.press({ key: 'h-chain' })
  expect(await heading()).toBe('▸ Task chains · 12')
  expect(await toggles()).toBe(0)
  expect(await ui.find({ type: 'Button', key: 'chain-groups-prev' })).toBeUndefined()
  await ui.press({ key: 'h-chain' })
  expect(await toggles()).toBe(2)
  expect(JSON.stringify(await ui.drawn()).length).toBeLessThan(TREE_CHARS)
  await ui.unmount()
})
