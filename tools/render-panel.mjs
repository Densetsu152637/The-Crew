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

const { headerSvg, agentSvg } = await import('../hooks/draw.ts')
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

// One call per drawer: (width, args) -> SVG source.
const DRAWERS = {
  header: (w, a) => headerSvg(w, a.title, a.totals, a.rate, a.avg, false, a.crew ?? null),
  row: (w, a) => agentSvg(w, a.run, a.at, true, false),
  strip: (w, a) => stripSvg(w, a.runs.map(stripIcon), a.room).source,
  usage: (w, a) => usageSvg(w, usageOf(a.runs, a.at, a.mode, a.back), a.isNow),
}

const listing = (dir, ext) => {
  try {
    return readdirSync(dir).filter(name => name.endsWith(ext))
  } catch {
    return []
  }
}

const wanted = new Map()
for (const file of listing(FIXTURES, '.json')) {
  const fixture = JSON.parse(readFileSync(join(FIXTURES, file), 'utf8'))
  const draw = DRAWERS[fixture.drawer]
  if (!draw) {
    console.error(`${shown(join(FIXTURES, file))}: unknown drawer "${fixture.drawer}" (want ${Object.keys(DRAWERS).join(', ')})`)
    process.exit(2)
  }
  wanted.set(`${file.slice(0, -'.json'.length)}.svg`, draw(fixture.width, fixture.args ?? {}))
}
const present = listing(OUT, '.svg')

if (argv.includes('--check')) {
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
