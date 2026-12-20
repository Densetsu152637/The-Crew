import type { On } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'

import type { ChildSession } from '../types'

import { CHILD_SCAN_MS, STALE_MS, descendants, linkOf, mergeChildren, summarize } from './children.ts'

const PLUGIN = 'the-crew'
const NOW = Date.parse('2026-12-20T12:00:00Z')
const pane = { title: '', isFocused: false, bodyColumns: 80, placement: 'dock', scroll: { offset: 0, bodyRows: 30 }, view: {} } as const

const row = (id: string, status: string, costUsd: number, over: Record<string, unknown> = {}) => ({
  id, agentId: id, type: 'general-purpose', role: 'tester', description: `Work ${id}`, model: 'claude-haiku-4-5', status,
  startedAt: NOW - 60_000, ...(status === 'running' ? {} : { endedAt: NOW }), contextTokens: 0, contextMax: 0, inputTokens: 100, outputTokens: 50, costUsd, steps: 1, round: 1, ...over,
})
const COPY = (agents: unknown[], rootCost = 1) => ({
  shape: 2, savedAt: NOW, flow: null, panel: { isCompact: false }, agents,
  root: { ...row('root', 'idle', rootCost), model: 'claude-opus-5-5' },
})

test('children: a record names its session, its engine ids and the session that started it', () => {
  expect(linkOf({ sessionId: 'local_a', cliSessionId: 'e1', lastAssistantCliSessionId: 'e1', spawnedFrom: { sessionId: 'local_p' }, title: 'T', isArchived: true }))
    .toEqual({ id: 'local_a', engineIds: ['e1'], parent: 'local_p', title: 'T', isArchived: true })
  expect(linkOf({ sessionId: 'local_b', cliSessionId: 'e2' })).toEqual({ id: 'local_b', engineIds: ['e2'], title: '', isArchived: false })
  expect(linkOf('not a record')).toBeNull()
  expect(linkOf({ cliSessionId: 'e3' })).toBeNull()
})

test('children: descendants are found at every depth, a loop cut where it closes', () => {
  const links = [
    { id: 'r', engineIds: ['own'], title: 'root', isArchived: false },
    { id: 'k1', engineIds: ['e1'], parent: 'r', title: 'kid 1', isArchived: false },
    { id: 'k2', engineIds: ['e2'], parent: 'r', title: 'kid 2', isArchived: false },
    { id: 'g1', engineIds: ['e3'], parent: 'k1', title: 'grandkid', isArchived: false },
    { id: 'x', engineIds: ['e4'], parent: 'elsewhere', title: 'not ours', isArchived: false },
    // A record naming the root as its child: the loop stops at the root.
    { id: 'r2', engineIds: ['e5'], parent: 'g1', title: 'loop', isArchived: false },
  ]
  const found = descendants(links, 'own').map(d => `${d.link.id}@${d.depth}`)
  expect(found).toEqual(['k1@1', 'k2@1', 'g1@2', 'r2@3'])
  expect(descendants(links, 'nobody')).toEqual([])
})

test('children: a copy sums its main session and subagents, folded runs counted, running kept running', () => {
  const link = { id: 'k', engineIds: ['e'], title: 'Kid', isArchived: false, lastActivityAt: NOW }
  const copy = COPY([row('a', 'running', 0.5), row('b', 'failed', 0.25), { ...row('crew:folded', 'done', 2), folded: 40, foldedFailed: 3 }], 1)
  const s = summarize([copy], link, 1, NOW)
  expect(s).toEqual({
    id: 'k', engineIds: ['e'], title: 'Kid', depth: 1, status: 'running', model: 'claude-opus-5-5',
    agents: 42, running: 1, failed: 4, costUsd: 3.75, inputTokens: 400, outputTokens: 200, savedAt: NOW,
  })
  expect(summarize([{ ...copy, agents: [] }], { ...link, isArchived: true }, 2, NOW)?.status).toBe('archived')
  expect(summarize([null], link, 1, NOW)).toBeNull()
  expect(summarize([{ shape: 9 }], link, 1, NOW)).toBeNull()
})

test('children: a record that went on after /clear adds up both engine sessions\' copies', () => {
  const link = { id: 'k', engineIds: ['before', 'after'], title: 'Kid', isArchived: false, lastActivityAt: NOW }
  const s = summarize([COPY([row('a', 'done', 1)], 1), COPY([row('b', 'done', 2)], 1)], link, 1, NOW)
  expect([s?.agents, s?.costUsd, s?.id]).toEqual([2, 5, 'k'])
  // One of them gone: the other alone.
  expect(summarize([undefined, COPY([row('b', 'done', 2)], 1)], link, 1, NOW)?.agents).toBe(1)
})

test('children: a session whose record saw no activity for a while is idle, whatever its copy says', () => {
  const copy = COPY([row('a', 'running', 1)], 1)
  const quiet = { id: 'k', engineIds: ['e'], title: 'Kid', isArchived: false, lastActivityAt: NOW - STALE_MS - 1 }
  expect(summarize([copy], quiet, 1, NOW)).toMatchObject({ status: 'idle', running: 0, agents: 1 })
  expect(summarize([copy], { ...quiet, lastActivityAt: NOW - 1000 }, 1, NOW)).toMatchObject({ status: 'running', running: 1 })
})

test('children: a session whose copy is gone keeps its last figures, archived when its record says so', () => {
  const kid = (id: string, over: Partial<ChildSession> = {}): ChildSession => ({
    id, title: id, depth: 1, status: 'running', model: '', agents: 3, running: 1, failed: 0, costUsd: 2, inputTokens: 1, outputTokens: 1, savedAt: NOW, ...over,
  })
  const merged = mergeChildren([kid('a'), kid('b')], [kid('b', { agents: 9 })], new Set(['a']))
  expect(merged.map(c => [c.id, c.status, c.agents, c.running])).toEqual([['a', 'archived', 3, 0], ['b', 'running', 9, 1]])
})

// A desktop process of session `own` over records (file name to JSON) and a store.
const process = async ($: Engine, on: On, own: string, records: Record<string, unknown>, store: Record<string, unknown>) => {
  const clock = mock.clock(on, { now: NOW })
  mock.env(on, { LANG: 'en_US.UTF-8', LOCALAPPDATA: String.raw`C:\Users\me\AppData\Local` })
  const SESSIONS = 'C:/Users/me/AppData/Local/Claude-Data/pkg/claude-code-sessions'
  const files = new Map(Object.entries(records).map(([name, v]) => [`${SESSIONS}/acct/org/${name}`, { text: JSON.stringify(v), mtime: 1 }]))
  const norm = (p: string) => {
    const s = p.replace(/\\/g, '/')
    const at = s.indexOf('Users/me')
    return at < 0 ? s : `C:/${s.slice(at)}`
  }
  on('fs.list', (_$, e) => {
    const dir = norm(e.path)
    const kids = new Map<string, 'file' | 'dir'>()
    for (const f of files.keys()) {
      if (!f.startsWith(`${dir}/`)) continue
      const [first, ...rest] = f.slice(dir.length + 1).split('/')
      if (first) kids.set(first, rest.length > 0 ? 'dir' : 'file')
    }
    if (kids.size === 0) throw new Error(`ENOENT ${dir}`)
    return { value: [...kids].map(([name, kind]) => ({ name, kind, size: 1 })) } as never
  })
  on('fs.stat', (_$, e) => {
    const f = files.get(norm(e.path))
    if (!f) throw new Error('ENOENT')
    return { value: { kind: 'file', size: f.text.length, mtimeMs: f.mtime, isLink: false } } as never
  })
  on('fs.read', (_$, e) => {
    const f = files.get(norm(e.path))
    if (!f) throw new Error('ENOENT')
    return { value: f.text } as never
  })
  on('settings.read', async () => ({ value: {} }) as never)
  on('tool.register', (_$, e) => ({ value: { tool: `mcp__the-crew__${e.name}` } }))
  on('command.register', (_$, e) => ({ value: { command: e.name } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', async () => ({ cwd: '/repo' }) as never)
  on('session.id', () => ({ value: own }) as never)
  const held = new Map<string, unknown>(Object.entries(store))
  on('store.get', (_$, e) => ({ value: held.get(e.key) }) as never)
  on('store.set', (_$, e) => { held.set(e.key, JSON.parse(JSON.stringify(e.value))); return { value: undefined } as never })
  on('store.delete', (_$, e) => { held.delete(e.key); return { value: undefined } as never })
  on('store.keys', () => ({ value: [...held.keys()] }) as never)
  await $.session.start({ source: 'startup', cwd: '/repo', surface: 'desktop', isInteractive: true } as never)
  await clock.advance(10)
  return { clock, held, files, SESSIONS }
}

const texts = async ($: Engine): Promise<string[]> => {
  const ui = await $.ui.mount({ plugin: PLUGIN, surface: 'desktop', component: 'Pane', requestId: 'crew-agents', props: pane })
  const all = [...(await ui.findAll({ type: 'Text' })).map(el => String(el.text)), ...(await ui.findAll({ type: 'Button' })).map(el => String(el.props.label))]
  await ui.unmount()
  return all
}

test('children: the panel lists the sessions this one started, at every depth, with their agents and cost', { timeoutMs: 30_000 } as never, async ($, on) => {
  const { clock, held, files, SESSIONS } = await process($, on, 'live', {
    'local_root.json': { sessionId: 'local_root', cliSessionId: 'live', title: 'Root' },
    'local_kid.json': { sessionId: 'local_kid', cliSessionId: 'kid', spawnedFrom: { sessionId: 'local_root' }, title: 'Side quest', lastActivityAt: NOW },
    'local_grand.json': { sessionId: 'local_grand', cliSessionId: 'grand', spawnedFrom: { sessionId: 'local_kid' }, title: 'Deeper' },
    'local_other.json': { sessionId: 'local_other', cliSessionId: 'other', title: 'Unrelated' },
  }, {
    // Every session's copy is in the store's index (one it does not name is swept).
    sessions: ['kid', 'grand', 'other'],
    'session:kid': COPY([row('a', 'running', 0.5), row('b', 'done', 0.5)], 1),
    'session:grand': COPY([row('c', 'done', 0.25)], 0.25),
    'session:other': COPY([row('d', 'done', 9)], 9),
  })
  // The first scan runs at start, alongside the rest of it; one more has surely finished.
  await clock.advance(CHILD_SCAN_MS + 10)
  const shown = await texts($)
  expect(shown).toContain('▾ Spawned sessions · 2 · 3 agents · ≈$2.50')
  expect(shown).toContain('▸ Side quest · running · 2 agents (1 running) · ≈$2.00')
  expect(shown).toContain('▸   Deeper · idle · 1 agents · ≈$0.50')
  expect(shown.some(t => t.includes('Unrelated'))).toBe(false)

  // The desktop app archives the side quest and lets its copy go: its figures stay, marked archived.
  held.delete('session:kid')
  files.set(`${SESSIONS}/acct/org/local_kid.json`, { text: JSON.stringify({ sessionId: 'local_kid', cliSessionId: 'kid', spawnedFrom: { sessionId: 'local_root' }, title: 'Side quest', isArchived: true }), mtime: 2 })
  await clock.advance(CHILD_SCAN_MS + 10)
  expect(await texts($)).toContain('▸ Side quest · archived · 2 agents · ≈$2.00')
  // Kept in this session's own copy, so they outlive it too.
  await clock.advance(3000)
  const own = held.get('session:live') as { children?: { id: string }[] } | undefined
  expect(own?.children?.map(c => c.id)).toEqual(['local_kid', 'local_grand'])
})

test("children: a session's line opens to list its runs, running first, and the heading folds the section", { timeoutMs: 30_000 } as never, async ($, on) => {
  const { clock } = await process($, on, 'live', {
    'local_root.json': { sessionId: 'local_root', cliSessionId: 'live', title: 'Root' },
    'local_kid.json': { sessionId: 'local_kid', cliSessionId: 'kid', spawnedFrom: { sessionId: 'local_root' }, title: 'Side quest', lastActivityAt: NOW },
  }, {
    sessions: ['kid'],
    'session:kid': COPY([
      { ...row('a', 'done', 0.5), description: 'Read the docs', endedAt: NOW - 1000 },
      { ...row('b', 'running', 0.25), description: 'Write the fix' },
      { ...row('crew:folded', 'done', 3), folded: 30 },
    ], 1),
  })
  await clock.advance(CHILD_SCAN_MS + 10)
  const ui = await $.ui.mount({ plugin: PLUGIN, surface: 'desktop', component: 'Pane', requestId: 'crew-agents', props: pane })
  const lines = async () => [...(await ui.findAll({ type: 'Text' })).map(el => String(el.text)), ...(await ui.findAll({ type: 'Button' })).map(el => String(el.props.label))]
  // Closed: no runs listed.
  expect((await lines()).some(t => t.includes('Write the fix'))).toBe(false)
  await ui.press({ key: 'kid-local_kid' })
  const open = await lines()
  expect(open).toContain('▾ Side quest · running · 32 agents (1 running) · ≈$4.75')
  const runs = open.filter(t => t.startsWith('    tester · '))
  // Running first, then the latest finished; the folded row is no run.
  expect(runs).toEqual(['    tester · Write the fix · running · ≈$0.25', '    tester · Read the docs · finished · ≈$0.50'])
  // The heading folds the whole section to itself.
  await ui.press({ key: 'h-kids' })
  const folded = await lines()
  expect(folded).toContain('▸ Spawned sessions · 1 · 32 agents · ≈$4.75')
  expect(folded.some(t => t.includes('Side quest'))).toBe(false)
  await ui.unmount()
})
