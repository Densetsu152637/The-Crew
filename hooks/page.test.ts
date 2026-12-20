import type { On } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import { TREE_CHARS } from './draw.ts'
import { LIVE_KEEP, LIVE_SLACK } from './fold.ts'

// A long session's finished runs page instead of being cut: the strip, its list and the collapsed strip
// each hold what fits the tree, with Previous and Next to reach the rest.

const PLUGIN = 'the-crew'
const NOW = Date.parse('2026-12-01T12:00:00Z')
const pane = { title: '', isFocused: false, bodyColumns: 60, placement: 'dock', scroll: { offset: 0, bodyRows: 30 }, view: {} } as const
type Ui = Awaited<ReturnType<typeof mount>>

const session = async ($: Engine, on: On) => {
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
  on('session.messages', () => ({ value: [] }) as never)
  await $.session.start({ source: 'startup', cwd: '/repo', surface: 'desktop', isInteractive: true } as never)
  await $.turn.start({ turnId: 'm1', text: 'go' } as never)
}

// How many finished runs stay live after `n` finish: past LIVE_KEEP + LIVE_SLACK the oldest fold, LIVE_KEEP kept.
const liveAfter = (n: number): number => (n <= LIVE_KEEP + LIVE_SLACK ? n : LIVE_KEEP + ((n - LIVE_KEEP - LIVE_SLACK - 1) % (LIVE_SLACK + 1)))
const PROFILES = ['implementer', 'explorer', 'tester', 'critic', 'researcher', 'debugger', 'auditor', 'navigator']
// `count` subagents of mixed profiles, the first `done` of them finished and the rest still running.
const finished = async ($: Engine, count: number, done = count) => {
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

const mount = ($: Engine) => $.ui.mount({ plugin: PLUGIN, surface: 'desktop', component: 'Pane', requestId: 'crew-agents', props: pane })
// The finished strip's alt starts with a subagent's name; the collapsed strip's with the main session.
const strip = async (ui: Ui, of: RegExp) => (await ui.findAll({ type: 'Svg' })).find(el => of.test(String(el.props.alt)))
const DONE = /^\d+ agents: Task /
const ALL = /^\d+ agents: /
// The runs a strip draws, each crab titled with its run's name and state ("Task 3: …: finished").
const named = (source: string): string[] => [...source.matchAll(/<title>([^<]*)<\/title>/g)].map(m => String(m[1]).slice(0, String(m[1]).lastIndexOf(': ')))

// Calls `each` on every page from the one shown, pressing Next until there is none; returns how many pages.
const eachPage = async (ui: Ui, each: () => Promise<void>): Promise<number> => {
  let pages = 1
  for (;;) {
    expect(JSON.stringify(await ui.drawn()).length).toBeLessThan(TREE_CHARS)
    await each()
    if (!(await ui.find({ type: 'Button', key: 'strip-pages-next' }))) return pages
    await ui.press({ key: 'strip-pages-next' })
    pages++
  }
}

test('page: 400 finished runs: the strip holds the live runs and one folded crab, the list reaches every run', { timeoutMs: 120_000 } as never, async ($, on) => {
  await session($, on)
  await finished($, 400)
  const ui = await mount($)
  // The runs drawn as rows (the ones that stand out), then every page of the strip.
  const seen = new Set((await ui.findAll({ type: 'Button' })).filter(b => String(b.key).startsWith('view-')).map(b => String(b.key).slice(5)))
  const runs = new Set<string>()
  const pages = await eachPage(ui, async () => {
    const el = await strip(ui, DONE)
    expect(String(el?.props.source)).not.toMatch(/>\+\d+<\/text>/)
    for (const name of named(String(el?.props.source))) runs.add(name)
  })
  // The live runs, each a row or a crab of its own, and one crab for the runs folded out of the live list.
  expect(pages).toBeGreaterThanOrEqual(1)
  expect(seen.size + runs.size).toBe(liveAfter(400) + 1)
  expect(await ui.find({ type: 'Text', text: /more not shown/ })).toBeUndefined()

  // List on opens on its first page, its rows in place of the strip, and pages through every run.
  await ui.press({ key: 'strip-list' })
  expect(await strip(ui, DONE)).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /^1–\d+ of \d+$/ })).toBeDefined()
  const listed = new Set<string>()
  const listPages = await eachPage(ui, async () => {
    const lite = (await ui.findAll({ type: 'Box' })).filter(b => String(b.key).startsWith('lite-'))
    expect(lite.length).toBeGreaterThan(0)
    for (const b of lite) listed.add(String(b.key).slice(5))
  })
  // Opened, the list reads the archived runs too: every run, the folded crab opened up.
  expect(listPages).toBeGreaterThan(1)
  expect(listed.has('crew:folded')).toBe(false)
  expect(seen.size + listed.size).toBe(400)
  // List off returns to the strip, the archived runs left unread again.
  await ui.press({ key: 'strip-list' })
  expect(await strip(ui, DONE)).toBeDefined()
  await ui.unmount()
})

test('page: the collapsed strip opens on the main session, with the live runs and the folded crab', { timeoutMs: 120_000 } as never, async ($, on) => {
  await session($, on)
  await finished($, 400)
  const ui = await mount($)
  await ui.press({ key: 'compact' })
  // Collapsing opens on the first page, whatever page the finished strip was on.
  expect(named(String((await strip(ui, ALL))?.props.source))[0]).toBe('Main session')
  const runs = new Set<string>()
  const pages = await eachPage(ui, async () => {
    const el = await strip(ui, ALL)
    expect(String(el?.props.source)).not.toMatch(/>\+\d+<\/text>/)
    for (const name of named(String(el?.props.source))) runs.add(name)
  })
  expect(pages).toBeGreaterThanOrEqual(1)
  // The main session, the live finished runs and one crab for the runs folded out of the live list.
  expect(runs.size).toBe(1 + liveAfter(400) + 1)
  await ui.unmount()
})

test('page: the usage chart\'s controls are three rows: window and paging, metric, scope', async ($, on) => {
  await session($, on)
  await finished($, 3)
  const ui = await mount($)
  const keysIn = async (key: string) => {
    const box = await ui.find({ type: 'Box', key })
    return [...JSON.stringify(box).matchAll(/"key":"(usage-[a-z-]+)"/g)].map(m => String(m[1])).filter(k => k !== key)
  }
  expect(await keysIn('usage-window')).toEqual(['usage-day', 'usage-week', 'usage-total'])
  expect(await keysIn('usage-metrics')).toEqual(['usage-metric-agents', 'usage-metric-cost', 'usage-metric-tokens'])
  expect(await keysIn('usage-scopes')).toEqual(['usage-scope-session', 'usage-scope-all'])
  expect((await keysIn('usage-controls')).filter(k => ['usage-window', 'usage-metrics', 'usage-scopes'].includes(k))).toEqual(['usage-window', 'usage-metrics', 'usage-scopes'])
  await ui.unmount()
})

// What the pane's tree takes, as the engine is sent it.
const treeOf = async (ui: Ui) => JSON.stringify(await ui.drawn()).length
// How many runs the strip's page shows, from its label "1–24 of 160".
const onPage = async (ui: Ui) => {
  // The strip's own pager: running cards that page have one of their own.
  const label = await ui.find({ type: 'Box', key: 'strip-pages' })
  const [, from, to] = JSON.stringify(label).match(/(\d+)–(\d+) of \d+/) ?? []
  return Number(to) - Number(from) + 1
}

test('page: with a few running, every page of the strip and of its list stays in the tree budget', { timeoutMs: 120_000 } as never, async ($, on) => {
  await session($, on)
  await finished($, 153, 150)
  const ui = await mount($)
  // eachPage checks each page's whole tree against TREE_CHARS; the strip's alt names only its page's runs.
  const runs = new Set<string>()
  await eachPage(ui, async () => {
    const el = await strip(ui, DONE)
    const names = named(String(el?.props.source))
    // The folded crab counts the runs it stands for.
    expect(Number(/^(\d+) agents: /.exec(String(el?.props.alt))?.[1])).toBeGreaterThanOrEqual(names.length)
    for (const name of names) runs.add(name)
  })
  expect(runs.size).toBeGreaterThan(100)
  await ui.press({ key: 'strip-list' })
  expect(await eachPage(ui, async () => {})).toBeGreaterThan(1)
  await ui.unmount()
})

test('page: many running agents are whole cards, and the finished strip still keeps a page of crabs', { timeoutMs: 120_000 } as never, async ($, on) => {
  await session($, on)
  await finished($, 200, 160)
  const ui = await mount($)
  expect(await treeOf(ui)).toBeLessThan(TREE_CHARS)
  const crabs = named(String((await strip(ui, DONE))?.props.source)).length
  expect(crabs).toBeGreaterThanOrEqual(15)
  expect(await onPage(ui)).toBe(crabs)
  // Listed, its page holds several rows.
  await ui.press({ key: 'strip-list' })
  expect(await treeOf(ui)).toBeLessThan(TREE_CHARS)
  expect(await onPage(ui)).toBeGreaterThanOrEqual(5)
  await ui.unmount()
})

const collapsedPages = async ($: Engine, on: On, done: number) => {
  const running = 300 - done
  await session($, on)
  await finished($, 300, done)
  const ui = await mount($)
  await ui.press({ key: 'compact' })
  const runs = new Set<string>()
  // eachPage checks each page's whole tree against TREE_CHARS.
  await eachPage(ui, async () => {
    for (const name of named(String((await strip(ui, ALL))?.props.source))) runs.add(name)
  })
  // The main session, the running, the live finished runs and the one folded crab.
  expect(runs.size).toBe(1 + running + liveAfter(done) + 1)
  await ui.unmount()
}
test('page: every page of the collapsed strip of 300 runs stays in the tree budget', { timeoutMs: 120_000 } as never, async ($, on) => {
  await collapsedPages($, on, 300)
})
test('page: every page of the collapsed strip stays in the tree budget with agents running', { timeoutMs: 120_000 } as never, async ($, on) => {
  await collapsedPages($, on, 260)
})
