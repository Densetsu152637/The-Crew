// Renders the panel's drawings from JSON fixtures, so CI can check that what the code
// draws is what the repository shows. Node 22.18+ (type stripping) imports the .ts directly.
//
//   node tools/render-panel.mjs          write media/panel/<name>.svg for each tools/fixtures/<name>.json
//   node tools/render-panel.mjs --check  exit 1 when a file is missing, stale or extra
//   --fixtures <dir> --out <dir>         use other folders (for trying the tool outside the repository)
//
// A fixture is { "drawer": "header" | "row" | "strip" | "usage", "width": number, "args": {...} }.

// The usage chart's axis labels read local time (Date getters). Fix the zone to UTC so the output
// does not depend on the machine. This must run before the drawing modules load, so they are
// imported dynamically below (static imports would be hoisted above this line).
process.env.TZ = 'UTC'

import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const { EXIT_BAD_INPUT, EXIT_STALE, checkSvgs, writeSvgs } = await import('./lib/svg-sync.mjs')
const { CRAB_COL, MARK_COL, headerSvg, agentSvg, agentCrabSvg, agentMarkSvg } = await import('../hooks/draw.ts')
const { stripIcon, stripSvg } = await import('../hooks/strip.ts')
const { usageOf, usageSvg } = await import('../hooks/usage.ts')

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const argv = process.argv.slice(2)
const option = name => {
  const i = argv.indexOf(name)
  if (i < 0) return undefined
  if (!argv[i + 1]) {
    console.error(`${name} needs a folder`)
    process.exit(EXIT_BAD_INPUT)
  }
  return resolve(argv[i + 1])
}
const FIXTURES = option('--fixtures') ?? join(ROOT, 'tools', 'fixtures')
const OUT = option('--out') ?? join(ROOT, 'media', 'panel')
const shown = path => (path.startsWith(ROOT) ? path.slice(ROOT.length + 1).replace(/\\/g, '/') : path)

// A row as the pane lays it out: its three drawings (crab, text, status mark) side by side in one SVG.
const at = (x, source) => source.replace('<svg ', `<svg x="${x}" `)
const rowSvg = (w, run, now) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="66" viewBox="0 0 ${w} 66">${at(0, agentCrabSvg(run))}${at(CRAB_COL, agentSvg(w, run, now, true, false))}${at(w - MARK_COL, agentMarkSvg(run))}</svg>`

// One call per drawer: (width, args) -> SVG source.
//   header: { title, totals: { cost, input, output, time }, rate, avg, crew?: { finished, completed, peak, parallel } }
//   row:    { run: AgentRun, at }
//   strip:  { runs: AgentRun[], room? }
//   usage:  { runs: AgentRun[], at, mode: day | week | total, back?, cols?, metric?: agents | cost | tokens }
// The usage chart's columns default as the desktop pane picks them (the window's own, or one per 4 px in total).
const DRAWERS = {
  header: (w, a) => headerSvg(w, a.title ?? '', a.totals, a.rate, a.avg, false, a.crew ?? null),
  row: (w, a) => rowSvg(w, a.run, a.at),
  strip: (w, a) => stripSvg(w, a.runs.map(stripIcon), a.room ?? 60_000).source,
  usage: (w, a) => {
    const back = a.back ?? 0
    const cols = a.cols ?? (a.mode === 'total' ? Math.max(24, Math.floor((w - 4) / 4)) : undefined)
    return usageSvg(w, usageOf(a.runs, a.at, a.mode, back, cols, a.metric ?? 'agents'), back === 0)
  },
}

/** A line for a fixture that cannot be used, and the exit status that goes with it. */
const reject = (message, status = EXIT_BAD_INPUT) => ({ message, status })

/**
 * One fixture drawn: its SVG file name and source.
 * @returns {{ entry: [string, string] } | { message: string, status: number }}
 */
const drawFixture = file => {
  const where = shown(join(FIXTURES, file))
  let fixture
  try {
    fixture = JSON.parse(readFileSync(join(FIXTURES, file), 'utf8'))
  } catch (e) {
    return reject(`${where}: ${e instanceof Error ? e.message : e}`)
  }
  const draw = DRAWERS[fixture.drawer]
  if (!draw) return reject(`${where}: unknown drawer "${fixture.drawer}" (want ${Object.keys(DRAWERS).join(', ')})`)
  return { entry: [`${file.slice(0, -'.json'.length)}.svg`, draw(fixture.width, fixture.args ?? {})] }
}

/** Writes or checks the panel's SVGs; returns the exit status. */
const main = () => {
  const isCheck = argv.includes('--check')
  // The fixtures are what the check compares against: a folder that cannot be read, or holds none, checks nothing.
  const fixtureFiles = (() => {
    try {
      return readdirSync(FIXTURES).filter(name => name.endsWith('.json'))
    } catch (e) {
      console.error(`cannot read the fixtures folder ${shown(FIXTURES)}: ${e instanceof Error ? e.message : e}`)
      return null
    }
  })()
  if (!fixtureFiles) return EXIT_STALE
  if (isCheck && !fixtureFiles.length) {
    console.error(`no fixtures in ${shown(FIXTURES)}/: nothing to check`)
    return EXIT_STALE
  }
  const drawn = fixtureFiles.map(drawFixture)
  const bad = drawn.find(d => 'message' in d)
  if (bad && 'message' in bad) {
    console.error(bad.message)
    return bad.status
  }
  const wanted = new Map(drawn.flatMap(d => ('entry' in d ? [d.entry] : [])))
  if (isCheck) {
    return checkSvgs({
      wanted,
      dir: OUT,
      show: shown,
      orphan: 'no such fixture',
      rerun: 'node tools/render-panel.mjs',
      okMessage: `ok: ${wanted.size} panel SVGs match their fixtures`,
    })
  }
  if (!wanted.size) {
    console.log(`no fixtures in ${shown(FIXTURES)}/; nothing to render`)
    return 0
  }
  writeSvgs(wanted, OUT)
  console.log(`wrote ${wanted.size} SVGs to ${shown(OUT)}/`)
  return 0
}
process.exitCode = main()
