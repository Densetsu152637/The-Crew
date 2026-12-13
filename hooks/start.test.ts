import { expect, mock, test } from 'claude-code/testing'

const startSession = async ($: any, on: any) => {
  mock.clock(on, { now: Date.parse('2026-10-23T12:00:00Z') })
  mock.env(on, { LANG: 'en_US.UTF-8' })
  on('settings.read', async () => ({ value: {} }) as never)
  on('tool.register', (_$: any, e: any) => ({ value: { tool: `mcp__the-crew__${e.name}` } }))
  on('command.register', (_$: any, e: any) => ({ value: { command: e.name } }))
  on('session.usage', () => ({ value: { startedAt: 0, context: { window: 1_000_000 }, rateLimits: [] } }) as never)
  on('session.start', async () => ({ cwd: '/repo' }) as never)
  const opened: string[] = []
  on('ui.open', (_$: any, e: any) => {
    opened.push(e.id)
    return { value: { isPlaced: true } }
  })
  await $.session.start({ source: 'startup', cwd: '/repo', surface: 'terminal', isInteractive: true } as never)
  return opened
}

test('openAtStart on (default): the panel opens when the session starts', async ($, on) => {
  const opened = await startSession($, on)
  expect(opened).toEqual(['crew-agents'])
})

test('openAtStart off: the panel does not open at session start', { options: { openAtStart: 'off' } }, async ($, on) => {
  const opened = await startSession($, on)
  expect(opened).toEqual([])
})

// A subagent starting, with autoOpen as given: the panel ids opened by it (and by anything after, for the caller).
const spawnOne = async ($: any, on: any) => {
  on('agent.spawn', () => ({ model: 'claude-opus-5-5', agentId: 'a1' }))
  const opened = await startSession($, on)
  opened.length = 0
  await $.agent.spawn({ tool_use_id: 't1', prompt: 'p', description: 'Work', subagentType: 'general-purpose', provider: 'engine', parentModel: 'claude-opus-5-5', background: false, fork: false } as never)
  return opened
}

test('autoOpen any (default): a subagent starting opens the panel', { options: { openAtStart: 'off' } }, async ($, on) => {
  expect(await spawnOne($, on)).toEqual(['crew-agents'])
})

// The engine reads a value the option no longer lists as its default, so a stored `savvy` opens as `any` does.
test('autoOpen savvy, kept from 1.x, behaves as any', { options: { openAtStart: 'off', autoOpen: 'savvy' } }, async ($, on) => {
  expect(await spawnOne($, on)).toEqual(['crew-agents'])
})

test('autoOpen off: neither a subagent nor a plan opens the panel', { options: { openAtStart: 'off', autoOpen: 'off' } }, async ($, on) => {
  const opened = await spawnOne($, on)
  expect(opened).toEqual([])
  await $.tool.call({ tool: 'mcp__the-crew__progress', title: 'Plan', tasks: [{ title: 'One' }] } as never)
  expect(opened).toEqual([])
})

// Each reason opens the pane once: a closed pane is not reopened by reasons taking turns.
test('autoOpen: each reason opens the panel once, however they alternate', async ($, on) => {
  on('agent.spawn', (_$: any, e: any) => ({ model: 'claude-opus-5-5', agentId: `a-${e.tool_use_id}` }))
  const opened = await startSession($, on)
  const spawn = (id: string) => $.agent.spawn({ tool_use_id: id, prompt: 'p', description: 'Work', subagentType: 'general-purpose', provider: 'engine', parentModel: 'claude-opus-5-5', background: false, fork: false } as never)
  await spawn('t1')
  await $.tool.call({ tool: 'mcp__the-crew__progress', title: 'Plan', tasks: [{ title: 'One' }] } as never)
  await spawn('t2')
  await spawn('t3')
  // Start, the first subagent, the plan: three reasons, three opens; the later subagents open nothing.
  expect(opened).toEqual(['crew-agents', 'crew-agents', 'crew-agents'])
})
