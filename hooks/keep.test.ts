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

const THREAD = [
  { role: 'user', text: 'Check the build.', toolUses: [] },
  { role: 'assistant', text: 'Looking at the config.', toolUses: [{ tool_use_id: 'u1', tool: 'Read', input: { file_path: '/repo/build.json', offset: 3 } }] },
  { role: 'user', text: '', toolUses: [], toolResults: [{ tool_use_id: 'u1', text: '{}' }] },
  { role: 'assistant', text: 'The build is fine.', toolUses: [] },
]

// A process of the session `sessionId`: subagent `a1` runs one turn and finishes. `messages` answers its thread.
// `at` places it in another folder: where it starts, and its project root.
const process = async ($: Engine, on: On, sessionId: string | (() => string), messages: unknown, at = { cwd: '/repo', root: '/repo' }) => {
  const clock = mock.clock(on, { now: NOW })
  mock.env(on, { LANG: 'en_US.UTF-8' })
  on('session.root', () => ({ value: at.root }) as never)
  on('settings.read', async () => ({ value: {} }) as never)
  on('tool.register', (_$, e) => ({ value: { tool: `mcp__the-crew__${e.name}` } }))
  on('command.register', (_$, e) => ({ value: { command: e.name } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', async () => ({ cwd: '/repo' }) as never)
  on('session.id', () => ({ value: typeof sessionId === 'function' ? sessionId() : sessionId }) as never)
  on('session.messages', () => ({ value: messages }) as never)
  on('agent.spawn', () => ({ model: 'claude-haiku-4-5', agentId: 'a1' }))
  on('turn.start', (_$, e) => ({ turnId: e.turnId }))
  on('turn.complete', () => ({ text: '' }) as never)
  on('turn.step', async function* (_$, e) {
    return { turnId: e.turnId, index: 0, answer: '', toolUses: [], stopReason: 'end_turn', usage: USAGE } as never
  })
  await $.session.start({ source: 'resume', cwd: at.cwd, surface: 'terminal', isInteractive: true } as never)
  return clock
}

// The plugin's store in memory, which the test can read: what it holds is JSON, as the engine keeps it.
// `cap` refuses a write that would take the store past that many characters, as the engine's 4 MiB does.
const memoryStore = (on: On, seed: Record<string, unknown> = {}, cap = Infinity): Map<string, unknown> => {
  const held = new Map<string, unknown>(Object.entries(seed))
  on('store.get', (_$, e) => ({ value: held.get(e.key) }) as never)
  on('store.set', (_$, e) => {
    const next = new Map(held).set(e.key, e.value)
    if (JSON.stringify(Object.fromEntries(next)).length > cap) throw new Error('store over its cap')
    held.set(e.key, JSON.parse(JSON.stringify(e.value)))
    return { value: undefined } as never
  })
  on('store.delete', (_$, e) => {
    held.delete(e.key)
    return { value: undefined } as never
  })
  on('store.keys', () => ({ value: [...held.keys()] }) as never)
  return held
}

const runSubagent = async ($: Engine) => {
  await $.agent.spawn(SPAWN as never)
  const stream = ($.turn.step as (e: unknown) => AsyncIterable<unknown>)({ index: 0, messageCount: 1, turnId: 's1', model: 'claude-haiku-4-5', agentId: 'a1' })
  for await (const _ of stream) void _
  await $.turn.complete({ turnId: 's1', agentId: 'a1', reason: 'answer', answer: 'ok', durationMs: 1, isAborted: false } as never)
  // The main turn that dispatched it ends: the copy is written at once (a subagent's end only schedules it).
  await $.turn.complete({ turnId: 'm1', reason: 'answer', answer: 'ok', durationMs: 1, isAborted: false } as never)
}

const mount = ($: Engine) => $.ui.mount({ plugin: PLUGIN, surface: 'desktop', component: 'Pane', requestId: 'crew-agents', props: pane })

// The copy a first process wrote for session `sess-1`: subagent a1 was still running when it ended.
const COPY = {
  shape: 1,
  savedAt: NOW - 3_600_000,
  flow: null,
  agents: [
    {
      id: 'g1', agentId: 'a1', type: 'general-purpose', role: 'tester', description: 'Side work', model: 'claude-haiku-4-5', status: 'running',
      startedAt: NOW - 3_700_000, contextTokens: 0, contextMax: 0, inputTokens: 1000, outputTokens: 1000, costUsd: 0.01, steps: 1, round: 1,
    },
  ],
  root: null,
  panel: { isCompact: false },
  threads: {
    a1: [
      { role: 'user', text: 'Check the build.', toolUses: [] },
      { role: 'assistant', text: 'The build is fine.', toolUses: [] },
    ],
  },
}

type Copy = { agents: { id: string; agentId?: string; status: string; inputTokens: number; costUsd: number; folded?: number }[]; threads?: unknown }
const ids = (held: Map<string, unknown>): string[] => (held.get('sessions') as { id: string }[]).map(e => e.id)

test('keep: a finished subagent is copied to the store as telemetry, never its conversation', async ($, on) => {
  const held = memoryStore(on)
  await process($, on, 'sess-1', THREAD)
  await runSubagent($)
  const ui = await mount($)
  await showEach(ui)
  await ui.press({ key: 'view-a1' })
  await $.turn.complete({ turnId: 'm1', reason: 'answer', answer: 'ok', durationMs: 1, isAborted: false } as never)
  const copy = held.get('session:sess-1') as Copy
  expect(copy.agents.map(a => a.agentId)).toEqual(['a1'])
  expect(copy.threads).toBeUndefined()
  expect(JSON.stringify(copy)).not.toContain('Looking at the config')
  expect(ids(held)).toEqual(['sess-1'])
})

test('keep: a resumed session shows its subagents again, the run it ended in as failed', async ($, on) => {
  memoryStore(on, { 'session:sess-1': COPY, sessions: ['sess-1'] })
  await process($, on, 'sess-1', THREAD)
  const ui = await mount($)
  await showEach(ui)
  const rows = (await ui.findAll({ type: 'Svg' })).filter(el => String(el.props.alt).replace(/^.* — /, '') === 'Side work: Haiku 4.5, finished')
  // An ended run reads as finished, with the error mark (a red cross) on its row.
  expect(rows).toHaveLength(1)
  expect(String(rows[0]?.props.source)).toContain('stroke="#D0453F"')
})

test("keep: another session's copy is not shown", async ($, on) => {
  memoryStore(on, { 'session:sess-1': COPY, sessions: ['sess-1'] })
  await process($, on, 'sess-2', { deny: 'no agent a1' })
  const ui = await mount($)
  await showEach(ui)
  expect((await ui.findAll({ type: 'Svg' })).map(el => String(el.props.alt)).some(a => a.startsWith('Side work'))).toBe(false)
})

test('keep: many sessions, empty ones included, never push out a busy one', async ($, on) => {
  const old = Array.from({ length: 300 }, (_, i) => `old-${i}`)
  const seed = { sessions: ['busy', ...old], 'session:busy': COPY, ...Object.fromEntries(old.map(id => [`session:${id}`, COPY])) }
  const held = memoryStore(on, seed)
  await process($, on, 'sess-new', THREAD)
  await runSubagent($)
  expect(ids(held)[0]).toBe('sess-new')
  expect(held.has('session:busy')).toBe(true)
  expect(held.has('session:old-299')).toBe(true)
})

test('keep: a session with nothing on its panel is not stored', async ($, on) => {
  const held = memoryStore(on)
  const clock = await process($, on, 'sess-empty', THREAD)
  await $.turn.complete({ turnId: 'm1', reason: 'answer', answer: 'ok', durationMs: 1, isAborted: false } as never)
  await clock.advance(10_500)
  expect(held.has('session:sess-empty')).toBe(false)
  expect(held.has('sessions')).toBe(false)
})

test('keep: a refused write drops the oldest other copies until it lands', async ($, on) => {
  const big = { ...COPY, agents: Array.from({ length: 400 }, (_, i) => ({ ...COPY.agents[0], id: `g${i}`, agentId: `x${i}`, status: 'done' })) }
  const size = JSON.stringify(big).length
  const held = memoryStore(on, { sessions: ['o1', 'o2', 'o3'], 'session:o1': big, 'session:o2': big, 'session:o3': big }, Math.floor(size * 2.5))
  await process($, on, 'sess-new', THREAD)
  await runSubagent($)
  expect(held.has('session:sess-new')).toBe(true)
  expect(held.has('session:o3')).toBe(false)
  expect(held.has('session:o1')).toBe(true)
  expect(ids(held)).toEqual(['sess-new', 'o1', 'o2'])
})

test('keep: copies the index lost are swept at start', async ($, on) => {
  const held = memoryStore(on, { sessions: ['sess-1'], 'session:sess-1': COPY, 'session:orphan': COPY })
  await process($, on, 'sess-1', THREAD)
  expect(held.has('session:orphan')).toBe(false)
  expect(held.has('session:sess-1')).toBe(true)
})

test('keep: a damaged row is let go alone; the rest of the copy comes back', async ($, on) => {
  const damaged = { ...COPY, agents: [...COPY.agents, { id: 7 }, null, { ...COPY.agents[0], id: 'g2', agentId: 'a2', status: 'done', costUsd: 'x' }] }
  memoryStore(on, { 'session:sess-1': damaged, sessions: ['sess-1'] })
  await process($, on, 'sess-1', THREAD)
  const ui = await mount($)
  await showEach(ui)
  // A finished row's alt leads with the badges it earned ("Longest agent — Side work: ...").
  const alts = (await ui.findAll({ type: 'Svg' })).map(el => String(el.props.alt).replace(/^.* — /, ''))
  expect(alts.filter(a => a.startsWith('Side work')).length).toBe(2)
})

test('keep: a change to the panel is copied a moment later, before any turn ends', async ($, on) => {
  const held = memoryStore(on)
  const clock = await process($, on, 'sess-1', THREAD)
  await $.agent.spawn(SPAWN as never)
  expect(held.has('session:sess-1')).toBe(false)
  await clock.advance(10_500)
  expect((held.get('session:sess-1') as typeof COPY).agents.map(a => a.status)).toEqual(['running'])
})

test('keep: a folded copy draws one row for the earlier subagents, its totals in the panel', async ($, on) => {
  const fold = {
    id: 'crew:folded', type: 'folded', role: 'other', description: '9000 earlier subagents', model: '', status: 'done',
    startedAt: NOW - 9_000_000, endedAt: NOW - 8_000_000, contextTokens: 0, contextMax: 0, inputTokens: 1.1e12, outputTokens: 5e9,
    costUsd: 41_000, steps: 90_000, round: 0, folded: 9000, foldedFailed: 12,
  }
  memoryStore(on, { 'session:sess-1': { ...COPY, shape: 2, agents: [fold, ...COPY.agents] }, sessions: ['sess-1'] })
  await process($, on, 'sess-1', THREAD)
  const ui = await mount($)
  await showEach(ui)
  const alts = (await ui.findAll({ type: 'Svg' })).map(el => String(el.props.alt))
  // The folded row is one crab in the finished strip; Side work, the one run that has a span, its own row.
  expect(alts.some(a => /^\d+ agents: .*9000 earlier subagents: finished/.test(a))).toBe(true)
  expect(alts.some(a => a.startsWith('Side work'))).toBe(true)
})

test("keep: the finished overview counts a folded copy's failures", async ($, on) => {
  const fold = {
    id: 'crew:folded', type: 'folded', role: 'other', description: '9000 earlier subagents', model: '', status: 'done',
    startedAt: NOW - 9_000_000, endedAt: NOW - 8_000_000, contextTokens: 0, contextMax: 0, inputTokens: 0, outputTokens: 0,
    costUsd: 0, steps: 0, round: 0, folded: 9000, foldedFailed: 12,
  }
  memoryStore(on, { 'session:sess-1': { ...COPY, shape: 2, agents: [fold, ...COPY.agents] }, sessions: ['sess-1'] })
  await process($, on, 'sess-1', THREAD)
  const ui = await mount($)
  // The folded 9000 with 12 failed, and Side work, running when the old process ended, now failed.
  const alts = (await ui.findAll({ type: 'Svg' })).map(el => String(el.props.alt))
  expect(alts.some(a => a.includes('Completed 8988/9001 · '))).toBe(true)
})

// Stored copies of other sessions: two of this project (/repo), one elsewhere. Their runs ended an hour or two ago.
const otherRun = (id: string, role: string, from: number, to: number) => ({
  id, agentId: id, type: 'general-purpose', role, description: `Other ${id}`, model: 'claude-haiku-4-5', status: 'done',
  startedAt: NOW - from, endedAt: NOW - to, contextTokens: 0, contextMax: 0, inputTokens: 10, outputTokens: 10, costUsd: 0, steps: 1, round: 1,
})
const OTHERS = {
  'session:other-a': { shape: 2, savedAt: NOW - 3_000_000, flow: null, root: null, panel: { isCompact: false }, cwd: '/repo', agents: [otherRun('r1', 'explorer', 7_200_000, 5_400_000)] },
  'session:other-b': {
    shape: 2, savedAt: NOW - 2_000_000, flow: null, root: null, panel: { isCompact: false }, cwd: '/repo',
    agents: [{ ...otherRun('crew:folded', 'other', 9_000_000, 8_000_000), type: 'folded', folded: 5, foldedFailed: 0 }, otherRun('r2', 'critic', 6_000_000, 5_000_000)],
  },
  'session:elsewhere': { shape: 2, savedAt: NOW - 1_000_000, flow: null, root: null, panel: { isCompact: false }, cwd: '/other', agents: [otherRun('r3', 'tester', 6_000_000, 5_000_000)] },
  sessions: ['other-a', 'other-b', 'elsewhere'],
}

test('keep: the usage chart counts this project\'s stored sessions in All sessions, reading each copy once', async ($, on) => {
  const held = new Map<string, unknown>(Object.entries(OTHERS))
  const reads = new Map<string, number>()
  on('store.get', (_$, e) => {
    reads.set(e.key, (reads.get(e.key) ?? 0) + 1)
    return { value: held.get(e.key) } as never
  })
  on('store.set', (_$, e) => {
    held.set(e.key, JSON.parse(JSON.stringify(e.value)))
    return { value: undefined } as never
  })
  on('store.delete', (_$, e) => {
    held.delete(e.key)
    return { value: undefined } as never
  })
  on('store.keys', () => ({ value: [...held.keys()] }) as never)
  await process($, on, 'sess-1', THREAD)
  await runSubagent($)
  const others = () => ['session:other-a', 'session:other-b', 'session:elsewhere'].map(k => reads.get(k) ?? 0)
  const chart = async (ui: { findAll: (q: never) => Promise<{ props: Record<string, unknown> }[]> }) =>
    (await ui.findAll({ type: 'Svg' } as never)).map(el => String(el.props.alt)).find(alt => alt.startsWith('Subagent usage'))
  let ui = await mount($)
  // This session: its own run only, and no other copy read.
  expect(await chart(ui)).toBe('Subagent usage, Day: 1 agents, max 1')
  expect(others()).toEqual([0, 0, 0])
  await ui.press({ key: 'usage-scope-all' })
  // All sessions: this one and the two of /repo (their runs overlap for ten minutes, so two at once); the folded
  // runs are counted in a note, the copy elsewhere left out.
  expect(await chart(ui)).toBe('Subagent usage, Day, 3 sessions: 3 agents, max 2')
  expect(await ui.find({ type: 'Text', text: /^5 earlier runs not charted$/ })).toBeDefined()
  await ui.unmount()
  for (let i = 0; i < 5; i++) {
    ui = await mount($)
    expect(await chart(ui)).toBe('Subagent usage, Day, 3 sessions: 3 agents, max 2')
    await ui.unmount()
  }
  expect(others()).toEqual([1, 1, 1])
})

// A Windows project, `C:\Repo`, whose session starts in a subfolder of it.
const WIN = { cwd: 'C:\\Repo\\src', root: 'C:\\Repo' }
const stored = (agents: unknown[], cwd?: string) => ({
  shape: 2, savedAt: NOW - 2_000_000, flow: null, root: null, panel: { isCompact: false }, ...(cwd ? { cwd } : {}), agents,
})
const usageAlt = async (ui: { findAll: (q: never) => Promise<{ props: Record<string, unknown> }[]> }) =>
  (await ui.findAll({ type: 'Svg' } as never)).map(el => String(el.props.alt)).find(alt => alt.startsWith('Subagent usage'))

test('keep: All sessions matches this project\'s copies by project root, however its folder is written', async ($, on) => {
  const held = memoryStore(on, {
    'session:v2-slash': stored([otherRun('r1', 'explorer', 7_200_000, 5_400_000)], 'c:/repo/'),
    'session:v2-raw': stored([otherRun('r2', 'critic', 6_000_000, 5_000_000)], 'C:\\Repo'),
    'session:v2-far': stored([otherRun('r3', 'tester', 6_000_000, 5_000_000)], 'D:\\Other'),
    // Saved before 2.0: no folder, so left out.
    'session:old': stored([otherRun('r4', 'tester', 6_000_000, 5_000_000)]),
    sessions: ['v2-slash', 'v2-raw', 'v2-far', 'old'],
  })
  await process($, on, 'sess-1', THREAD, WIN)
  await runSubagent($)
  const ui = await mount($)
  await ui.press({ key: 'usage-scope-all' })
  expect(await usageAlt(ui)).toBe('Subagent usage, Day, 3 sessions: 3 agents, max 2')
  // This session's own copy carries its project root, written one way.
  await $.turn.complete({ turnId: 'm1', reason: 'answer', answer: 'ok', durationMs: 1, isAborted: false } as never)
  expect((held.get('session:sess-1') as { cwd?: string }).cwd).toBe('c:/repo')
})

test('keep: an All sessions read the store refused is not kept: the next drawing reads again', async ($, on) => {
  const held = new Map<string, unknown>(Object.entries({ 'session:v2': stored([otherRun('r1', 'explorer', 7_200_000, 5_400_000)], 'C:/Repo'), sessions: ['v2'] }))
  let isRefusing = false
  on('store.get', (_$, e) => {
    if (isRefusing && e.key === 'sessions') throw new Error('store busy')
    return { value: held.get(e.key) } as never
  })
  on('store.set', (_$, e) => {
    held.set(e.key, JSON.parse(JSON.stringify(e.value)))
    return { value: undefined } as never
  })
  on('store.delete', () => ({ value: undefined }) as never)
  on('store.keys', () => ({ value: [...held.keys()] }) as never)
  await process($, on, 'sess-1', THREAD, WIN)
  await runSubagent($)
  let ui = await mount($)
  isRefusing = true
  await ui.press({ key: 'usage-scope-all' })
  expect(await usageAlt(ui)).toBe('Subagent usage, Day, 1 sessions: 1 agents, max 1')
  await ui.unmount()
  isRefusing = false
  ui = await mount($)
  expect(await usageAlt(ui)).toBe('Subagent usage, Day, 2 sessions: 2 agents, max 1')
})

test('keep: All sessions with no other session of this project saved says so under the chart', async ($, on) => {
  memoryStore(on, {
    'session:v2-far': stored([otherRun('r3', 'tester', 6_000_000, 5_000_000)], 'D:\\Other'),
    'session:old': stored([otherRun('r4', 'tester', 6_000_000, 5_000_000)]),
    sessions: ['v2-far', 'old'],
  })
  await process($, on, 'sess-1', THREAD, WIN)
  await runSubagent($)
  const ui = await mount($)
  const note = /^No other session of this project saved since 2\.0$/
  expect((await ui.findAll({ type: 'Text', text: note })).length).toBe(0)
  await ui.press({ key: 'usage-scope-all' })
  expect(await usageAlt(ui)).toBe('Subagent usage, Day, 1 sessions: 1 agents, max 1')
  expect(await ui.find({ type: 'Text', text: note })).toBeDefined()
})

// `/clear` goes on under a new id without a `session.start`: the cleared session keeps its copy, and what follows is
// copied under the new id instead of over it.
test('keep: after /clear the copy follows the new session id', async ($, on) => {
  const held = memoryStore(on)
  let id = 'sess-1'
  await process($, on, () => id, THREAD)
  await runSubagent($)
  const cleared = JSON.stringify(held.get('session:sess-1'))
  id = 'sess-2'
  await $.turn.complete({ turnId: 'm2', reason: 'answer', answer: 'ok', durationMs: 1, isAborted: false } as never)
  expect(held.has('session:sess-2')).toBe(true)
  expect(JSON.stringify(held.get('session:sess-1'))).toBe(cleared)
})

test('keep: a save that would store what is stored writes nothing', async ($, on) => {
  const held = memoryStore(on)
  await process($, on, 'sess-1', THREAD)
  await runSubagent($)
  const first = held.get('session:sess-1')
  await $.turn.complete({ turnId: 'm2', reason: 'answer', answer: 'ok', durationMs: 1, isAborted: false } as never)
  expect(held.get('session:sess-1')).toBe(first)
})

// A subagent's first step can be heard before its spawn answers: the spawn names the row it adopted, keeping its counts.
test('keep: a spawn answering after its run was adopted keeps what the row counted', async ($, on) => {
  const held = memoryStore(on)
  await process($, on, 'sess-1', THREAD)
  const stream = ($.turn.step as (e: unknown) => AsyncIterable<unknown>)({ index: 0, messageCount: 1, turnId: 's1', model: 'claude-haiku-4-5', agentId: 'a1' })
  for await (const _ of stream) void _
  await $.agent.spawn(SPAWN as never)
  await $.turn.complete({ turnId: 'm2', reason: 'answer', answer: 'ok', durationMs: 1, isAborted: false } as never)
  const copy = held.get('session:sess-1') as { agents: { agentId?: string; description: string; steps: number; status: string }[] }
  expect(copy.agents).toHaveLength(1)
  expect(copy.agents[0]).toMatchObject({ agentId: 'a1', description: 'Side work', steps: 1, status: 'running' })
})
