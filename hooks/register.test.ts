import { expect, test } from 'claude-code/testing'

const PLUGIN = 'the-crew'
const PROGRESS = 'mcp__the-crew__progress'

const band = { hasSurvey: false, isWorking: false, maxRows: 4, bodyColumns: 100, scroll: { offset: 0, bodyRows: 4 }, view: {} }
const pane = { title: '', isFocused: false, bodyColumns: 60, placement: 'dock', scroll: { offset: 0, bodyRows: 30 }, view: {} } as const

const plan = {
  tool: PROGRESS,
  title: 'Ship the thing',
  phase: 'delegate',
  tasks: [
    { title: 'Write the parser', role: 'implementer' },
    { title: 'Wire the CLI', tier: 'light', after: [1] },
  ],
} as const

for (const surface of ['terminal', 'desktop'] as const) {
  test(`${surface}: the band shows what the flow reports`, async ($, on) => {
    // Reporting a plan opens the panel by itself, once per flow.
    const opened: string[] = []
    on('ui.open', (_$, e) => {
      opened.push(e.id)
      return { value: { isPlaced: true } }
    })

    const reported = await $.tool.call(plan as never)
    expect(reported).toMatchObject({ result: 'ok: Tasks 0/2' })

    const ui = await $.ui.mount({ plugin: PLUGIN, surface, component: 'AbovePrompt', props: band })
    // Two planned tasks, none started: the crew button counts both.
    expect((await ui.find({ key: 'crew-agents' }))?.props.label).toBe('×2')

    await $.tool.call({ tool: PROGRESS, done: 1 } as never)
    expect(opened).toEqual(['crew-agents'])
    expect(await $.tool.call({ tool: PROGRESS, finished: true } as never)).toMatchObject({ result: 'ok: Done' })
  })

  // The schema's enum and bounds are advice to the model: a call outside them must still draw.
  test(`${surface}: input outside the tool's schema cannot break the drawing`, async ($, on) => {
    on('ui.open', () => ({ value: { isPlaced: true } }))
    const tasks = [
      { title: 'Odd one', tier: '__proto__' },
      { title: 'Odd two', tier: 'constructor' },
      ...Array.from({ length: 500 }, (_, i) => ({ title: `Task ${i}`, tier: 'light' })),
    ]
    const reported = await $.tool.call({ tool: PROGRESS, title: 'Odd input', phase: 'delegate', tasks, total: 1e9 } as never)
    expect(reported).toMatchObject({ result: 'ok: Tasks 0/200' })

    const bar = await $.ui.mount({ plugin: PLUGIN, surface, component: 'AbovePrompt', props: band })
    expect((await bar.find({ key: 'crew-agents' }))?.props.label).toBe('×200')

    const ui = await $.ui.mount({ plugin: PLUGIN, surface, component: 'Pane', requestId: 'crew-agents', props: pane })
    // The terminal heads the section with text, the desktop with a drawn heading whose alt says it.
    const headed = (await ui.find({ text: /Planned · 200/ })) ?? (await ui.findAll({ type: 'Svg' })).find(el => /Planned · 200/.test(String(el.props.alt)))
    expect(headed).toBeDefined()
    const drawn = (await ui.findAll({ type: 'Svg' })).map(el => String(el.props.source)).join('')
    expect(drawn).not.toContain('native code')
    expect(drawn).not.toContain('[object')
  })

  // The stored title is clipped, so the incoming one is clipped before the two are compared.
  test(`${surface}: a title past the cap is still the same flow`, async ($, on) => {
    on('ui.open', () => ({ value: { isPlaced: true } }))
    const long = 'L'.repeat(500)

    const first = await $.tool.call({ tool: PROGRESS, title: long, phase: 'delegate', total: 4, done: 2 } as never)
    expect(first).toMatchObject({ result: 'ok: Tasks 2/4' })

    // Repeating the long title keeps the counters instead of starting over at 0/0.
    expect(await $.tool.call({ tool: PROGRESS, title: long } as never)).toMatchObject({ result: 'ok: Tasks 2/4' })

    const started = await $.tool.call({ tool: PROGRESS, title: 'Another flow', phase: 'delegate', total: 3 } as never)
    expect(started).toMatchObject({ result: 'ok: Tasks 0/3' })
  })
}

test('a planned task wears its role\'s costume; one sending only a 1.x tier is the plain crab', async ($, on) => {
  on('ui.open', () => ({ value: { isPlaced: true } }))
  await $.tool.call({ tool: PROGRESS, title: 'Plan', phase: 'delegate', tasks: [{ title: 'Review it', role: 'critic' }, { title: 'Old style', tier: 'careful' }] } as never)
  const ui = await $.ui.mount({ plugin: PLUGIN, surface: 'desktop', component: 'Pane', requestId: 'crew-agents', props: pane })
  const drawn = (await ui.findAll({ type: 'Svg' })).map(el => ({ alt: String(el.props.alt), source: String(el.props.source) }))
  const review = drawn.find(d => d.alt.startsWith('1. Review it'))
  const old = drawn.find(d => d.alt.startsWith('2. Old style'))
  expect(review?.source).toContain('class="c-critic"')
  expect(review?.source).toContain('>critic</tspan>')
  expect(old?.source).toContain('class="c-other"')
  await ui.unmount()
})

test('a planned task\'s role is a known profile name, a plugin prefix dropped; anything else is the plain crab', async ($, on) => {
  on('ui.open', () => ({ value: { isPlaced: true } }))
  const tasks = [{ title: 'Prefixed', role: 'my-plugin:critic' }, { title: 'Unknown', role: 'wizard' }, { title: 'Proto', role: '__proto__' }]
  await $.tool.call({ tool: PROGRESS, title: 'Plan', phase: 'delegate', tasks } as never)
  const ui = await $.ui.mount({ plugin: PLUGIN, surface: 'desktop', component: 'Pane', requestId: 'crew-agents', props: pane })
  const drawn = (await ui.findAll({ type: 'Svg' })).map(el => ({ alt: String(el.props.alt), source: String(el.props.source) }))
  const of = (title: string) => drawn.find(d => d.alt.includes(`. ${title}:`))?.source ?? ''
  expect(of('Prefixed')).toContain('class="c-critic"')
  expect(of('Unknown')).toContain('class="c-other"')
  expect(of('Proto')).toContain('class="c-other"')
  await ui.unmount()
})

test('launching a savvy-* agent no longer starts a flow', async ($, on) => {
  on('tool.call', () => ({ result: 'launched' }) as never)
  on('ui.open', () => ({ value: { isPlaced: true } }))
  await $.tool.call({ tool: 'Agent', subagent_type: 'savvy-careful', description: 'Old style', prompt: 'Go.' } as never)
  // A flow puts its title at the head of the header (1.x's launch made one titled savvy-flow); there is none.
  const ui = await $.ui.mount({ plugin: PLUGIN, surface: 'desktop', component: 'Pane', requestId: 'crew-agents', props: pane })
  const header = (await ui.findAll({ type: 'Svg' })).map(el => String(el.props.alt)).find(alt => alt.includes('Estimated cost '))
  expect(header?.startsWith('Estimated cost ')).toBe(true)
  await ui.unmount()
})
