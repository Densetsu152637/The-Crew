import type { On } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import { textWidth } from './format.ts'

// The finished section opens on an overview; these tests read each finished run's own row.
const showEach = async (ui: { findAll: (q: never) => Promise<{ props: { label?: unknown } }[]>; press: (q: never) => Promise<unknown> }) => {
  const [done] = await ui.findAll({ type: 'Button', key: 'done' } as never)
  if (done && String(done.props.label).startsWith('▸')) await ui.press({ key: 'done' } as never)
}

const PLUGIN = 'the-crew'
const NOW = Date.parse('2026-11-09T12:00:00Z')
const pane = { title: '', isFocused: false, bodyColumns: 60, placement: 'dock', scroll: { offset: 0, bodyRows: 30 }, view: {} } as const
// The engine refuses a tree past 100,000 characters serialized, and the desktop then shows the pane empty.
const TREE_BOUND = 100_000
const PROFILES = ['implementer', 'explorer', 'tester', 'critic', 'researcher', 'debugger', 'auditor', 'navigator']

const session = async ($: Engine, on: On, messages: unknown = []) => {
  mock.clock(on, { now: NOW })
  mock.env(on, { LANG: 'en_US.UTF-8' })
  on('settings.read', async () => ({ value: {} }) as never)
  on('tool.register', (_$, e) => ({ value: { tool: `mcp__the-crew__${e.name}` } }))
  on('command.register', (_$, e) => ({ value: { command: e.name } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', async () => ({ cwd: '/repo' }) as never)
  on('agent.spawn', (_$, e) => ({ model: 'claude-opus-5-5', agentId: `a-${e.tool_use_id}` }))
  on('turn.start', (_$, e) => ({ turnId: e.turnId }))
  on('turn.complete', () => ({ text: '' }) as never)
  on('session.messages', () => ({ value: messages }) as never)
  await $.session.start({ source: 'startup', cwd: '/repo', surface: 'desktop', isInteractive: true } as never)
  await $.turn.start({ turnId: 'm1', text: 'go' } as never)
}

// `count` subagents of mixed profiles, the first `done` of them finished.
const crowd = async ($: Engine, count: number, done: number) => {
  for (let i = 0; i < count; i++) {
    await $.agent.spawn({
      tool_use_id: `t${i}`,
      prompt: `Role: leaf; Profile: ${PROFILES[i % PROFILES.length]}`,
      description: `Task ${i}: a description of the work as long as the workflow writes them`,
      subagentType: 'general-purpose',
      provider: { plugin: 'engine', tier: 'core' },
      parentModel: 'claude-opus-5-5',
      background: true,
      fork: false,
    } as never)
  }
  for (let i = 0; i < done; i++) {
    await $.turn.complete({ turnId: `s${i}`, agentId: `a-t${i}`, reason: 'answer', answer: 'ok', durationMs: 1, isAborted: false } as never)
  }
}

// The runs the finished strip shows, read from its alt on every page: Next until there is none.
type Ui = Awaited<ReturnType<typeof mount>>
const stripRuns = async (ui: Ui): Promise<number> => {
  let n = 0
  for (;;) {
    // A page's alt leads with its count; the page holding the folded crab names it first ("162 earlier subagents").
    const alt = (await ui.findAll({ type: 'Svg' })).map(el => String(el.props.alt)).find(a => /^\d+ agents: /.test(a))
    n += Number(/^(\d+) agents: /.exec(alt ?? '')?.[1] ?? 0)
    if (!(await ui.find({ type: 'Button', key: 'strip-pages-next' }))) return n
    await ui.press({ key: 'strip-pages-next' })
  }
}

const mount = ($: Engine) => $.ui.mount({ plugin: PLUGIN, surface: 'desktop', component: 'Pane', requestId: 'crew-agents', props: pane })

test('size: a session with many subagents stays within the tree bound and lists every agent', async ($, on) => {
  await session($, on)
  await crowd($, 40, 30)
  const ui = await mount($)
  await showEach(ui)
  expect(JSON.stringify(await ui.drawn()).length).toBeLessThan(TREE_BOUND)
  // The running ones come first and are drawn whole.
  const alts = (await ui.findAll({ type: 'Svg' })).map(el => String(el.props.alt))
  expect(alts).toContain('Task 39: a description of the work as long as the workflow writes them: Opus 5.5, running')
  // Every agent is shown: running and highlighted runs as rows (each opening its thread), the rest in the finished strip.
  const rows = (await ui.findAll({ type: 'Button' })).filter(b => String(b.key).startsWith('view-')).length
  expect(rows + (await stripRuns(ui))).toBe(40)
  // The ten running cards are drawn whole: they come before the chart, which gives way on a pane this full.
  expect(alts.filter(a => /^Task \d+: .*running$/.test(a))).toHaveLength(10)
  await ui.unmount()
})

// 200 spawns and 190 turn ends take several seconds on a slow machine, near the kit's 5 s default.
test('size: a long session\'s finished runs are all on the strip\'s pages, within the tree bound', { timeoutMs: 30_000 } as never, async ($, on) => {
  await session($, on)
  await crowd($, 200, 190)
  const ui = await mount($)
  expect(JSON.stringify(await ui.drawn()).length).toBeLessThan(TREE_BOUND)
  const alts = (await ui.findAll({ type: 'Svg' })).map(el => String(el.props.alt))
  const rows = (await ui.findAll({ type: 'Button' })).filter(b => String(b.key).startsWith('view-')).length
  expect(alts.some(alt => /^\d+ agents: Task /.test(alt))).toBe(true)
  expect(rows + (await stripRuns(ui))).toBe(200)
  expect(await ui.find({ type: 'Text', text: /more not shown/ })).toBeUndefined()
  await ui.unmount()
})

// Failed crabs carry a mark each, the costliest kind: hundreds of them, every costume, still within the bound.
test('size: hundreds of failed subagents keep both strips within the tree bound', { timeoutMs: 90_000 } as never, async ($, on) => {
  await session($, on)
  await crowd($, 700, 0)
  for (let i = 0; i < 700; i++) {
    await $.turn.complete({ turnId: `s${i}`, agentId: `a-t${i}`, reason: 'error', answer: 'API Error: 529', durationMs: 1, isAborted: false } as never)
  }
  const ui = await mount($)
  expect(JSON.stringify(await ui.drawn()).length).toBeLessThan(TREE_BOUND)
  await ui.press({ key: 'compact' })
  expect(JSON.stringify(await ui.drawn()).length).toBeLessThan(TREE_BOUND)
  await ui.unmount()
})

// The desktop keeps every drawing clear of the pane's right edge (the scroll bar's gutter), and a row's stats inside its text column.
for (const columns of [20, 30, 40, 60]) {
  test(`size: at ${columns} columns every drawing is inside the gutter and each row's stats fit its column`, async ($, on) => {
    await session($, on)
    await crowd($, 2, 1)
    const ui = await $.ui.mount({ plugin: PLUGIN, surface: 'desktop', component: 'Pane', requestId: 'crew-agents', props: { ...pane, bodyColumns: columns } })
    await showEach(ui)
    const svgs = await ui.findAll({ type: 'Svg' })
    expect(svgs.length).toBeGreaterThan(0)
    for (const el of svgs) expect(Number(el.props.width)).toBeLessThanOrEqual(columns * 8 - 28)
    // No text in any drawing runs past its own width.
    for (const el of svgs) {
      for (const m of String(el.props.source).matchAll(/<text ([^>]*)>(.*?)<\/text>/g)) {
        const attrs = m[1] ?? ''
        const x = Number(/ ?x="([-\d.]+)"/.exec(attrs)?.[1])
        const size = Number(/font-size="([\d.]+)"/.exec(attrs)?.[1] ?? 11)
        const width = textWidth((m[2] ?? '').replace(/<[^>]*>/g, ''), size)
        const anchor = /text-anchor="(\w+)"/.exec(attrs)?.[1]
        const left = anchor === 'end' ? x - width : anchor === 'middle' ? x - width / 2 : x
        expect(left).toBeGreaterThanOrEqual(-0.5)
        expect(left + width).toBeLessThanOrEqual(Number(el.props.width) + 0.5)
      }
    }
    let rows = 0
    for (const el of svgs) {
      const src = String(el.props.source)
      const m = /<text class="s" x="([\d.]+)" y="49" text-anchor="end"[^>]*font-size="11"[^>]*>([^<]*)<\/text>/.exec(src)
      if (!m) continue
      rows++
      const x = Number(m[1])
      expect(x - textWidth(m[2] ?? '', 11)).toBeGreaterThanOrEqual(0)
      expect(x).toBeLessThanOrEqual(Number(el.props.width))
    }
    // The main session's row, the running agent's and the finished one's.
    expect(rows).toBeGreaterThanOrEqual(2)
    await ui.unmount()
  })
}

// A wide pane lays running and finished agents side by side; a finished run is one short row; a spacer ends the
// pane so the engine's row count reaches the true end of what the desktop draws.
test('layout: a wide pane draws two columns, finished runs as short rows, and ends on a spacer', async ($, on) => {
  await session($, on)
  // One finished run, with none to compare it to, is drawn as its own row.
  await crowd($, 4, 1)
  for (const columns of [60, 140]) {
    const ui = await $.ui.mount({ plugin: PLUGIN, surface: 'desktop', component: 'Pane', requestId: 'crew-agents', props: { ...pane, bodyColumns: columns } })
    await showEach(ui)
    expect(Boolean(await ui.find({ type: 'Box', key: 'columns' }))).toBe(columns >= 112)
    const svgs = await ui.findAll({ type: 'Svg' })
    expect(svgs.every(el => Number(el.props.width) <= columns * 8 - 28)).toBe(true)
    const short = svgs.filter(el => /, finished$/.test(String(el.props.alt).replace(/^.* — /, '')))
    expect(short.length).toBeGreaterThan(0)
    for (const el of short) expect(Number(el.props.height)).toBe(34)
    expect(String(svgs.at(-1)?.props.alt)).toBe('end of the agents')
    await ui.unmount()
  }
})

// A busy session still shows its breakdown by role: the table is small and is placed before the rows spend the budget.
test('size: the breakdown by role opens and folds on a busy session', { timeoutMs: 30_000 } as never, async ($, on) => {
  await session($, on)
  await crowd($, 60, 20)
  const ui = await mount($)
  const table = async () => (await ui.findAll({ type: 'Svg' })).some(el => String(el.props.alt).startsWith('By role: '))
  expect(String((await ui.find({ type: 'Button', key: 'roles' }))?.props.label).startsWith('▾')).toBe(true)
  expect(await table()).toBe(true)
  await ui.press({ key: 'roles' })
  expect(String((await ui.find({ type: 'Button', key: 'roles' }))?.props.label).startsWith('▸')).toBe(true)
  expect(await table()).toBe(false)
  await ui.press({ key: 'roles' })
  expect(await table()).toBe(true)
  expect(JSON.stringify(await ui.drawn()).length).toBeLessThan(TREE_BOUND)
  await ui.unmount()
})

// The running agents' cards are drawn whole while they fit, whatever the finished section and the breakdown by
// role would take: a session of ten running beside twenty finished, as a busy workflow runs.
test('size: every running card is drawn whole beside a busy finished section', { timeoutMs: 30_000 } as never, async ($, on) => {
  await session($, on)
  await crowd($, 30, 20)
  const ui = await mount($)
  const alts = (await ui.findAll({ type: 'Svg' })).map(el => String(el.props.alt))
  const cards = alts.filter(a => /^Task \d+: .*running$/.test(a))
  expect(cards).toHaveLength(10)
  expect(alts.some(a => a.startsWith('By role: '))).toBe(true)
  expect(JSON.stringify(await ui.drawn()).length).toBeLessThan(TREE_BOUND)
  await ui.unmount()
})

// The usage chart counts every agent at work at once, past any lane limit: all 40 started together.
test('size: the chart counts thirty agents that worked at once', { timeoutMs: 30_000 } as never, async ($, on) => {
  await session($, on)
  await crowd($, 30, 30)
  const ui = await mount($)
  expect((await ui.findAll({ type: 'Svg' })).map(el => String(el.props.alt))).toContain('Subagent usage, Day: 30 agents, max 30')
  await ui.unmount()
})
