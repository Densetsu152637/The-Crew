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

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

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
    process.exit(2)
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

// The SVGs already written; an output folder not made yet has none.
const listing = (dir, ext) => {
  try {
    return readdirSync(dir).filter(name => name.endsWith(ext))
  } catch {
    return []
  }
}

// The fixtures are what the check compares against: a folder that cannot be read, or holds none, checks nothing.
const isCheck = argv.includes('--check')
let fixtureFiles = []
try {
  fixtureFiles = readdirSync(FIXTURES).filter(name => name.endsWith('.json'))
} catch (e) {
  console.error(`cannot read the fixtures folder ${shown(FIXTURES)}: ${e instanceof Error ? e.message : e}`)
  process.exit(1)
}
if (isCheck && !fixtureFiles.length) {
  console.error(`no fixtures in ${shown(FIXTURES)}/: nothing to check`)
  process.exit(1)
}

const wanted = new Map()
for (const file of fixtureFiles) {
  let fixture
  try {
    fixture = JSON.parse(readFileSync(join(FIXTURES, file), 'utf8'))
  } catch (e) {
    console.error(`${shown(join(FIXTURES, file))}: ${e instanceof Error ? e.message : e}`)
    process.exit(2)
  }
  const draw = DRAWERS[fixture.drawer]
  if (!draw) {
    console.error(`${shown(join(FIXTURES, file))}: unknown drawer "${fixture.drawer}" (want ${Object.keys(DRAWERS).join(', ')})`)
    process.exit(2)
  }
  wanted.set(`${file.slice(0, -'.json'.length)}.svg`, draw(fixture.width, fixture.args ?? {}))
}
const present = listing(OUT, '.svg')

if (isCheck) {
  const problems = [
    ...[...wanted].filter(([name, svg]) => {
      try {
        return readFileSync(join(OUT, name), 'utf8').replace(/\r\n/g, '\n') !== svg
      } catch {
        return true
      }
    }).map(([name]) => `missing or stale: ${shown(join(OUT, name))}`),
    ...present.filter(name => !wanted.has(name)).map(name => `no such fixture: ${shown(join(OUT, name))}`),
  ]
  for (const p of problems) console.error(p)
  if (problems.length) {
    console.error('Run `node tools/render-panel.mjs` and commit the result.')
    process.exit(1)
  }
  console.log(`ok: ${wanted.size} panel SVGs match their fixtures`)
} else if (wanted.size) {
  mkdirSync(OUT, { recursive: true })
  for (const [name, svg] of wanted) writeFileSync(join(OUT, name), svg)
  console.log(`wrote ${wanted.size} SVGs to ${shown(OUT)}/`)
} else {
  console.log(`no fixtures in ${shown(FIXTURES)}/; nothing to render`)
}
