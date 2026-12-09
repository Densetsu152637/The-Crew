import { atom, read, update } from 'claude-code'
import type { AgentInfo, AgentStatus as HostStatus, EngineInterface, Register, SessionContextUsage, SessionMessage, SessionUsage, Timer } from 'claude-code'

import type { AgentRun, Flow, Panel, Phase, PlannedTask } from '../types'

import { INDEX_KEY, fitSnapshot, hasTelemetry, jsonBytes, promote, readIndex, reviveSnapshot, snapshotKey, touchIndex } from './keep'
import { recordRoots, resetArchiveScan, scanArchived } from './archive'
import type { Snapshot } from './keep'
import { CLAY, COSTUMES, CRAB_BOX, CRAB_CSS, CRAB_SCALE, crab, crabCss, colorOf, TIER_COLOR } from './crabs'

// the-crew: a fork of johnnyvizz's savvy-progress (MIT) that adds the main
// session's own row and a costume per workflow profile. Every namespace below
// (state keys, pane, command, tools) is its own, so both mods can load together.
const flow = atom({ plugin: 'the-crew', key: 'flow' } as const, null)
const agents = atom({ plugin: 'the-crew', key: 'agents' } as const, [])
const panel = atom({ plugin: 'the-crew', key: 'panel' } as const, {
  isCompact: false,
  usage: 'day' as const,
  usageBack: 0,
  autoOpenedFor: '',
  viewing: '',
})
const now = atom({ plugin: 'the-crew', key: 'now' } as const, 0)
// The main session's own usage, drawn as the panel's pinned first row.
const root = atom({ plugin: 'the-crew', key: 'root' } as const, null)
// Counts the rows the viewed subagent's conversation has kept: the open thread reads it, so a new row redraws the pane.
const threadRows = atom({ plugin: 'the-crew', key: 'threadRows' } as const, 0)

const TOOL = 'mcp__the-crew__progress'
const STEP_TOOL = 'mcp__the-crew__step'
const COMMAND = 'crew'
const ROOT_ID = 'root'
// Added to the end of each savvy worker's brief. Their system prompt words step
// reporting as a condition ("if the step tool appears among your tools") and they
// skip it even with the tool listed; the same request in the brief is followed.
const STEP_BRIEF = `

Progress reporting: before any other work, call \`${STEP_TOOL}\` with \`total\` (your plan in 3-8 steps) and \`done: 0\`; call it again with \`done\` and a few-word \`note\` as each step finishes. It only draws a progress bar.`
const PANE = 'crew-agents'
const PHASES: readonly Phase[] = ['plan', 'design', 'delegate', 'review', 'close']
const TIERS: readonly string[] = ['fable', 'heavy', 'careful', 'medium', 'light']
// Workflow profiles a dispatched agent can carry; `root` is the main session's row alone.
const PROFILES: readonly string[] = [
  'explorer', 'implementer', 'validator', 'critic', 'documenter', 'tester', 'manager',
  'researcher', 'debugger', 'analyst', 'architect', 'auditor', 'navigator', 'inspector',
]
// Claude Code's built-in subagent types, drawn as the profile costume they overlap with,
// or as a costume of their own (`generalist`, `guide`, `statusline`).
const BUILTIN_ROLE: Readonly<Record<string, string>> = {
  Explore: 'explorer', explore: 'explorer', Plan: 'architect', plan: 'architect', 'web-fetch': 'researcher',
  'general-purpose': 'generalist', claude: 'generalist', 'claude-code-guide': 'guide', 'statusline-setup': 'statusline',
}
// The brief's tag line, e.g. `Role: leaf; Profile: implementer`: the first match counts.
const PROFILE_TAG = /\bProfile:\s*([a-z-]+)/i
// The tools' schemas are advice to the model, not a check: what a call may ask
// the band and the panel to draw is bounded here.
const MAX_TASKS = 200
const MAX_AFTER = 20
const MAX_TITLE = 120
const ACCENT = '#8f8cf4'
const DONE = '#5fbf8f'

type ProgressInput = {
  title?: string
  total?: number
  done?: number
  phase?: Phase
  finished?: boolean
  tasks?: { title?: string; tier?: string; after?: number[] }[]
}

// ---------------------------------------------------------------------------
// The panel's words, English only (Russian and Hebrew were removed in 0.14.1).

const STRINGS = {
  en: {
    pane: 'Agents',
    cost: 'Cost',
    input: 'Input',
    output: 'Output',
    rate: 'Tokens/s',
    avgRate: 'Avg tok/s',
    time: 'Time',
    collapse: 'Collapse',
    expand: 'Expand',
    running: 'Running',
    finished: 'Finished',
    planned: 'Planned',
    empty: 'No subagents yet.',
    round: 'round',
    failed: 'error',
    after: 'after',
    agentsCount: 'agents',
    isRunning: 'running',
    isFinished: 'finished',
    isPlanned: 'planned',
    opened: 'Agents panel opened.',
    closed: 'Agents panel closed.',
    done: 'Done',
    plan: 'Plan',
    design: 'Design',
    tasks: 'Tasks',
    review: 'Review',
    busy: 'running',
    ctx: 'ctx',
    main: 'Main session',
    isIdle: 'idle',
    backToAgents: 'Agents',
    noThread: 'No messages yet.',
    hidden: 'more not shown',
    costByRole: 'Cost by role',
    ofTotal: 'of total',
    interrupted: 'interrupted',
    apiError: 'API error',
    refused: 'refused',
    stopped: 'stopped by the engine',
    failedCount: 'failed',
    completed: 'Completed',
    peakSubagents: 'Peak subagents',
    avgParallel: 'Avg parallelism',
    usage: 'Subagent usage',
    day: 'Day',
    week: 'Week',
    total: 'Total',
    earlier: '‹ Earlier',
    later: 'Later ›',
    now: 'now',
    maxWord: 'max',
    longestAgent: 'Longest agent',
    costliestAgent: 'Most expensive agent',
    fullestAgent: 'Most context used',
    latestFailure: 'Latest failure',
    tier: {
      light: 'light', medium: 'medium', careful: 'careful', heavy: 'heavy', fable: 'fable', other: 'other',
      root: 'root', manager: 'manager', explorer: 'explorer', implementer: 'implementer', validator: 'validator',
      critic: 'critic', documenter: 'documenter', tester: 'tester', researcher: 'researcher', debugger: 'debugger',
      analyst: 'analyst', architect: 'architect', auditor: 'auditor', navigator: 'navigator', inspector: 'inspector',
      generalist: 'generalist', guide: 'guide', statusline: 'statusline',
    },
    effort: { low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max' },
  },
} as const

const tr = () => STRINGS.en

// Tier and effort words as shown; anything unknown shows as it came.
const tierWord = (tier: string): string => (tr().tier as Record<string, string>)[tier] ?? tier
const effortWord = (effort: string): string => (tr().effort as Record<string, string>)[effort] ?? effort

const blank = (): Flow => ({
  title: 'savvy-flow',
  total: 0,
  done: 0,
  running: 0,
  phase: 'plan',
  isFinished: false,
  tasks: [],
})

const isNewFlow = (prev: Flow | null, input: ProgressInput): boolean =>
  !prev || prev.isFinished || (input.title !== undefined && clip(input.title.trim(), MAX_TITLE) !== prev.title)

// Only a known tier is kept: the name is later a key into the tier tables.
const tierName = (v: string): string => {
  const t = v.replace(/^savvy-/, '').trim().toLowerCase()
  return TIERS.includes(t) ? t : ''
}

const cleanTasks = (tasks: ProgressInput['tasks']): PlannedTask[] | undefined =>
  tasks
    ?.filter(t => t.title?.trim())
    .slice(0, MAX_TASKS)
    .map(t => ({
      title: (t.title ?? '').trim(),
      tier: tierName(t.tier ?? ''),
      after: (t.after ?? []).filter(n => Number.isInteger(n) && n > 0).slice(0, MAX_AFTER),
    }))

const merge = (prev: Flow | null, input: ProgressInput): Flow => {
  // A new title means a new flow: never carry counters over from an earlier one.
  const base = isNewFlow(prev, input) || !prev ? blank() : { ...blank(), ...prev }
  const tasks = cleanTasks(input.tasks) ?? base.tasks
  const total = Math.min(MAX_TASKS, Math.max(0, Math.round(input.total ?? (input.tasks ? tasks.length : base.total))))
  const done = Math.min(total || Infinity, Math.max(0, Math.round(input.done ?? base.done)))
  const phase = input.phase && PHASES.includes(input.phase) ? input.phase : base.phase
  return {
    ...base,
    title: clip(input.title?.trim() || base.title, MAX_TITLE),
    total,
    done,
    phase: input.finished ? 'close' : phase,
    isFinished: input.finished === true,
    tasks,
  }
}

const label = (f: Flow): string => {
  const s = tr()
  if (f.isFinished) return s.done
  if (f.phase === 'plan') return s.plan
  if (f.phase === 'design') return s.design
  const count = f.total ? `${f.done}/${f.total}` : `${f.running} ${s.busy}`
  return `${f.phase === 'review' ? s.review : s.tasks} ${count}`
}

// The flow with its running count as the rows have it: the subagents at work now, whatever their type and
// whether their Agent call has answered (a background one answers as soon as it starts).
const withWorking = (f: Flow, list: readonly AgentRun[]): Flow => ({ ...f, running: list.filter(a => a.status === 'running').length })

const ratio = (f: Flow): number => (f.isFinished ? 1 : f.total ? f.done / f.total : 0)

// Deterministic noise so the dither does not shimmer between redraws.
const noise = (x: number, y: number): number => {
  const s = Math.sin(x * 12.9898 + y * 78.233) * 43758.5453
  return s - Math.floor(s)
}

// The whole row is one SVG: the desktop wraps sibling elements onto new lines,
// so title, bar, percent and the crab live in one drawing; only the count and
// the dismiss are Buttons beside it.
const H = 22
const BAR_H = 16
const CRAB_W = 26
const CELL = 3
const FONT = "-apple-system,BlinkMacSystemFont,'SF Pro Text','Segoe UI',sans-serif"

const xml = (s: string): string =>
  s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] ?? c)

const clip = (s: string, max: number): string => (s.length > max ? s.slice(0, Math.max(1, max - 1)) + '…' : s)

// CJK, fullwidth forms and emoji advance about 1em; at 0.56em a Chinese title was sized at half its width and the bar drew over it.
// 中日韩文字、全角标点和 emoji 约占 1em；按 0.56em 算时中文标题宽度被低估近一半，进度条会压到标题上。
const WIDE =
  /[\u1100-\u115F\u2E80-\u303E\u3041-\u33FF\u3400-\u4DBF\u4E00-\u9FFF\uA960-\uA97F\uAC00-\uD7A3\uF900-\uFAFF\uFE30-\uFE4F\uFF01-\uFF60\uFFE0-\uFFE6\u{1F300}-\u{1FAFF}\u{20000}-\u{3FFFD}]/u

// Rough advance of system UI text, in em; good enough to size the title's slot.
const charEm = (ch: string): number =>
  WIDE.test(ch) ? 1 : /[\s.,:;'|!il1()[\]]/.test(ch) ? 0.3 : /[A-ZА-ЯЁmwшщжюМШЩЖЮ@%]/.test(ch) ? 0.72 : 0.56

const textWidth = (s: string, size: number): number => [...s].reduce((w, ch) => w + charEm(ch) * size, 0)

// Cuts `s` to fit `maxW` pixels, with an ellipsis when it had to cut.
const fitText = (s: string, size: number, maxW: number): string => {
  if (textWidth(s, size) <= maxW) return s
  let out = ''
  for (const ch of s) {
    if (textWidth(out + ch + '…', size) > maxW) break
    out += ch
  }
  return out + '…'
}

// Pixels twinkle in four out-of-phase groups while the bar's work runs. A drawing that is loaded again
// starts its animations over, so each group's delay is set from the clock at the time of drawing: the
// restart then lands where the cycle would have been, and the twinkle does not jump. Per group: its
// period and its offset, in seconds.
const BAR_GROUPS: [period: number, offset: number][] = [[2.2, 0], [2.8, 0.7], [1.9, 1.3], [3.3, 0.4]]
const barMotionCss = (at: number): string =>
  `${BAR_GROUPS.map(([period, offset], i) => `.t${i}{animation:tw ${period}s ease-in-out -${(((at / 1000 + offset) % period)).toFixed(2)}s infinite}`).join('')}
@keyframes tw{0%,100%{opacity:1}50%{opacity:.3}}
@media (prefers-reduced-motion: reduce){.t0,.t1,.t2,.t3{animation:none}}
`

const rowSvg = (f: Flow, W: number, isWorking: boolean, at: number): string => {
  // The title takes what it needs, up to 40% of the row; the bar takes the rest.
  const title = fitText(f.title, 13, Math.max(60, W * 0.4))
  const BAR_X = Math.round(16 + textWidth(title, 13) + 12)
  const BAR_W = Math.max(60, W - BAR_X - 46 - CRAB_W)
  const color = f.isFinished ? DONE : ACCENT
  const y0 = (H - BAR_H) / 2
  const fillW = Math.round(BAR_W * ratio(f))
  const runW = f.total ? Math.round((BAR_W * Math.min(f.total, f.done + f.running)) / f.total) : 0
  // Only a bar with work under way moves; a finished or waiting one is still, with no animation at all.
  const isMoving = isWorking && !f.isFinished
  // The pixels twinkle in four out-of-phase groups, so four elements animate, not hundreds of rects.
  const dots: string[][] = [[], [], [], []]
  const faint: string[][] = [[], [], [], []]
  const group = (rects: string[][], fill: string, extra = ''): string =>
    rects
      .map((r, i) => (r.length ? `<g${isMoving ? ` class="t${i}"` : ''} fill="${fill}"${extra}>${r.join('')}</g>` : ''))
      .join('')

  // Dithered fill: sparse at the start, dense toward the head.
  const cols = Math.floor(fillW / CELL)
  const rows = Math.floor(BAR_H / CELL)
  for (let c = 0; c < cols; c++) {
    const density = 0.35 + 0.6 * Math.pow(c / Math.max(1, cols), 1.2)
    for (let r = 0; r < rows; r++) {
      if (noise(c, r) < density) dots[Math.floor(noise(r, c) * 4)]?.push(`<rect x="${c * CELL + 1}" y="${r * CELL + 1}" width="2" height="2"/>`)
    }
  }
  // Handed to workers, not yet accepted: a faint second layer.
  for (let c = cols; c < Math.floor(runW / CELL); c++) {
    for (let r = 0; r < rows; r++) {
      if (noise(c + 7, r + 3) < 0.2) faint[Math.floor(noise(r + 5, c) * 4)]?.push(`<rect x="${c * CELL + 1}" y="${r * CELL + 1}" width="1.7" height="1.7"/>`)
    }
  }

  const ticks: string[] = []
  for (let i = 1; i < f.total; i++) {
    const x = Math.round((BAR_W * i) / f.total)
    if (x > fillW + 4) ticks.push(`<rect x="${x}" y="${BAR_H / 2 - 4}" width="1.5" height="8" rx="0.75"/>`)
  }

  const text = label(f)
  const pillW = Math.round(18 + text.length * 6.6)
  const pillX = Math.max(0, Math.min(BAR_W - pillW, fillW - pillW))
  const percent = `${Math.round(ratio(f) * 100)}%`
  const titleAt = 'x="16"'
  const percentAt = `x="${W - CRAB_W - 6}" y="${H / 2 + 4.5}" text-anchor="end"`
  const crabW = CRAB_BOX * 0.8

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
<style>
.t{fill:#1f1f1f}.m{fill:#8a8a8a}.k{fill:#e4e4e2}.tk{fill:#b4b4b0}
@media (prefers-color-scheme: dark){.t{fill:#ececec}.m{fill:#9a9a9a}.k{fill:#2c2c2c}.tk{fill:#5a5a5a}}
${isMoving ? barMotionCss(at) : ''}</style>
<defs><clipPath id="c"><rect x="0" y="0" width="${BAR_W}" height="${BAR_H}" rx="${BAR_H / 2}"/></clipPath></defs>
<circle cx="5" cy="${H / 2}" r="4" fill="${color}"/>
<text class="t" ${titleAt} y="${H / 2 + 4.5}" font-family="${FONT}" font-size="13" font-weight="500">${xml(title)}</text>
<g transform="translate(${BAR_X},${y0})">
<rect class="k" width="${BAR_W}" height="${BAR_H}" rx="${BAR_H / 2}"/>
<g clip-path="url(#c)">
${group(dots, color)}
${group(faint, color, ' opacity="0.45"')}
<g class="tk">${ticks.join('')}</g>
</g>
<rect x="${pillX}" width="${pillW}" height="${BAR_H}" rx="${BAR_H / 2}" fill="${color}"/>
<text x="${pillX + pillW / 2}" y="${BAR_H / 2 + 4}" text-anchor="middle" font-family="${FONT}" font-size="11" font-weight="600" fill="#ffffff">${xml(text)}</text>
</g>
<text class="m" ${percentAt} font-family="${FONT}" font-size="12.5" font-variant-numeric="tabular-nums">${percent}</text>
${isWorking ? CRAB_CSS : ''}${crab(W - CRAB_W + 1, 0, 'other', false, isWorking, 0.8)}
</svg>`
}

const barText = (f: Flow, width: number): string => {
  const filled = Math.round(width * ratio(f))
  return '█'.repeat(filled) + '░'.repeat(Math.max(0, width - filled))
}

// ---------------------------------------------------------------------------
// Agents panel: every subagent of the session, plus the tasks the flow planned.

const TIER_MODEL: Record<string, [model: string, effort: string]> = {
  fable: ['Fable', 'high'],
  heavy: ['Opus', 'xhigh'],
  careful: ['Opus', 'high'],
  medium: ['Opus', 'medium'],
  light: ['Opus', 'low'],
}

// "Opus · xhigh", with the effort word; '' for an unknown tier.
const tierModel = (tier: string): string => {
  const m = TIER_MODEL[tier]
  return m ? `${m[0]} · ${effortWord(m[1])}` : ''
}

// "Opus 5.5 · low" for a run, or just the model when no effort was seen.
const runModel = (a: AgentRun): string => (a.effort ? `${modelName(a.model)} · ${effortWord(a.effort)}` : modelName(a.model))

// USD per million tokens: input, output, cache read, cache write. The first row that
// matches a model id wins, so a release sits above its family.
// The engine reports tokens, not money, so the panel's cost is an estimate. It reports
// one cache-write count with no split by lifetime; writes are priced at the 1-hour
// rate (2x input), which is what Claude Code writes on a subscription.
type Price = [input: number, output: number, cacheRead: number, cacheWrite: number]

const PRICES: [RegExp, Price][] = [
  [/(fable|mythos)-5-2/, [8, 40, 0.2, 16]],
  [/(fable|mythos)-5-1/, [10, 50, 0.25, 20]],
  [/fable|mythos/, [10, 50, 1, 20]],
  [/opus-5-5/, [4, 20, 0.2, 8]],
  [/opus/, [5, 25, 0.5, 10]],
  [/sonnet-5-5/, [2, 10, 0.1, 4]],
  [/sonnet-5/, [2, 10, 0.2, 4]],
  [/sonnet/, [3, 15, 0.3, 6]],
  [/haiku-5-5/, [0.1, 0.5, 0.01, 0.2]],
  [/haiku/, [1, 5, 0.1, 2]],
]

// Haiku 5.5 is priced by prompt length: a request whose prompt (input, cache reads and
// cache writes together) is over 100,000 tokens pays these prices instead.
const HAIKU_LONG_PROMPT = 100_000
const HAIKU_LONG: Price = [0.5, 2.5, 0.05, 1]

type Usage = {
  input_tokens: number
  output_tokens: number
  cache_read_input_tokens: number
  cache_creation_input_tokens: number
}

const priceOf = (model: string, prompt: number): Price => {
  const id = model.toLowerCase()
  if (prompt > HAIKU_LONG_PROMPT && /haiku-5-5/.test(id)) return HAIKU_LONG
  return PRICES.find(([re]) => re.test(id))?.[1] ?? [4, 20, 0.2, 8]
}

// `isRequest` says the usage is one model request, which is what a prompt-length price
// is set by; a turn's sum is priced at the model's ordinary prices.
const costOf = (model: string, u: Usage, isRequest: boolean): number => {
  const prompt = isRequest ? (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0) : 0
  const [i, o, r, w] = priceOf(model, prompt)
  return (
    ((u.input_tokens || 0) * i +
      (u.output_tokens || 0) * o +
      (u.cache_read_input_tokens || 0) * r +
      (u.cache_creation_input_tokens || 0) * w) /
    1e6
  )
}

// Haiku 4.5 and the Claude 3 models have a 200K window; the rest, Haiku 5.5 included, 1M.
const windowOf = (model: string): number => (/haiku-4|claude-3/i.test(model) ? 200_000 : 1_000_000)

// `savvy-careful`, or `savvy-flow:savvy-careful` when the agents ship in a plugin.
const tierOf = (type: string): string => {
  const bare = type.replace(/^[^:]*:/, '')
  const t = bare.replace(/^savvy-/, '').toLowerCase()
  return Object.hasOwn(TIER_COLOR, t) && bare.startsWith('savvy-') ? t : 'other'
}

// The role a dispatched agent is drawn as, first match wins: (a) its type names a
// profile (`implementer`, or `plugin:implementer`); (b) its brief carries a tag line
// such as `Role: leaf; Profile: implementer`, the first `Profile:` counting; (c) a
// built-in type (`Explore`, `general-purpose`, ...); (d) a `savvy-*` tier; else `other`. A tag naming no known profile falls through to (c).
const roleOfSpawn = (type: string, prompt: string): string => {
  const bare = type.replace(/^[^:]*:/, '').trim().toLowerCase()
  if (PROFILES.includes(bare)) return bare
  const tag = PROFILE_TAG.exec(prompt)?.[1]?.toLowerCase() ?? ''
  if (PROFILES.includes(tag)) return tag
  const builtin = Object.hasOwn(BUILTIN_ROLE, type.replace(/^[^:]*:/, '').trim()) ? BUILTIN_ROLE[type.replace(/^[^:]*:/, '').trim()] : undefined
  return builtin ?? tierOf(type)
}

// A run's role: what the spawn detected, else (runs stored before roles were) its tier.
const roleOf = (a: AgentRun): string => a.role ?? tierOf(a.type)

// A run's costume: its role's, else the plain crab (savvy tiers have none since 0.4.0).
const costumeOf = (a: AgentRun): string => {
  const role = roleOf(a)
  return Object.hasOwn(COSTUMES, role) ? role : 'other'
}

// The word under a run's title: its role, or its type when it has none.
const roleLabel = (a: AgentRun): string => {
  const role = roleOf(a)
  const bare = a.type.replace(/^[^:]*:/, '').trim()
  // A built-in type shows its own name, so it is not mistaken for the profile it borrows.
  if (role === 'other' || (Object.hasOwn(BUILTIN_ROLE, bare) && BUILTIN_ROLE[bare] === role)) return a.type
  return tierWord(role)
}

const modelName = (id: string): string => {
  const m = /(fable|mythos|opus|sonnet|haiku)-(\d+)(?:-(\d{1,2})(?!\d))?/i.exec(id)
  const [, family = '', major = '', minor] = m ?? []
  if (!family) return id.replace(/^claude-/, '').replace(/\[.*\]$/, '') || '—'
  return `${family.charAt(0).toUpperCase()}${family.slice(1).toLowerCase()} ${major}${minor ? '.' + minor : ''}`
}

const norm = (s: string): string => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()

// Past 999, two decimals in the unit: "999", "1.20k", "12.35M", "2.34B". The unit is chosen after rounding, so
// 999,999 reads "1.00M", not "1000.00k".
const TOKEN_UNITS: [number, string][] = [[1e3, 'k'], [1e6, 'M'], [1e9, 'B'], [1e12, 'T']]
const fmtTokens = (n: number): string => {
  if (Math.round(n) < 1e3) return `${Math.round(n)}`
  for (const [u, unit] of TOKEN_UNITS) {
    const v = (n / u).toFixed(2)
    if (Number(v) < 1e3 || unit === 'T') return `${v}${unit}`
  }
  return `${n}`
}

// Tokens per second, one decimal: "0.0 tok/s", "42.0 tok/s", "1.2k tok/s"; `unit: false` leaves the unit to a label.
const fmtRate = (n: number, unit = true): string => {
  const v = Number.isFinite(n) && n > 0 ? n : 0
  // Chosen after rounding: 999.96 reads "1.0k", not "1000.0".
  const num = Number(v.toFixed(1)) >= 1e3 ? `${(v / 1e3).toFixed(1)}k` : v.toFixed(1)
  return unit ? `${num} tok/s` : num
}

// Always two decimals: "$4.21", "$42.10", "$421.00"; past $1000 in thousands, "$1.23k", "$12.35k".
const fmtCost = (usd: number): string => (Number(usd.toFixed(2)) >= 1e3 ? `$${(usd / 1e3).toFixed(2)}k` : `$${usd.toFixed(2)}`)

const fmtTime = (ms: number): string => {
  const s = Math.max(0, Math.round(ms / 1000))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const ss = String(s % 60).padStart(2, '0')
  // From a day on, days and hours:minutes ("4d 06:12"): "100:00:00" would not fit its tile.
  if (h >= 24) return `${Math.floor(h / 24)}d ${String(h % 24).padStart(2, '0')}:${String(m).padStart(2, '0')}`
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`
}

const elapsed = (a: AgentRun, at: number): number => (a.endedAt ?? Math.max(at, a.startedAt)) - a.startedAt - (a.idleMs ?? 0)

// Output tokens per second. A running run is read over a rolling window of its recent steps (`rate`:
// [time, output tokens] per step), counted over the window or, early on, over the run's age with a
// floor, so a first step does not spike. A finished or idle run shows its lifetime average.
const RATE_WINDOW_MS = 60_000
const RATE_FLOOR_MS = 5_000
const RATE_SAMPLES = 200

// The run's samples with one more, the window's worth and at most RATE_SAMPLES kept.
const sampled = (a: AgentRun, at: number, out: number): [number, number][] =>
  out > 0 ? [...(a.rate ?? []).filter(([t]) => at - t < RATE_WINDOW_MS), [at, out] as [number, number]].slice(-RATE_SAMPLES) : (a.rate ?? [])

// The main session resting between turns produces nothing: its rate is 0, not its lifetime average.
const rateOf = (a: AgentRun, at: number): number => {
  const ms = elapsed(a, at)
  if (a.status === 'idle') return 0
  if (a.status !== 'running') return ms > 0 ? ((a.outputTokens || 0) * 1000) / ms : 0
  const sum = (a.rate ?? []).reduce((n, [t, out]) => (at - t < RATE_WINDOW_MS ? n + out : n), 0)
  return (sum * 1000) / Math.max(RATE_FLOOR_MS, Math.min(RATE_WINDOW_MS, ms))
}

// The session's rate now: what the running runs produce, 0 when none runs.
const sessionRate = (list: readonly AgentRun[], at: number): number =>
  list.filter(a => a.status === 'running').reduce((n, a) => n + rateOf(a, at), 0)

// The session's average over its whole timeline: every output token over the time from its first start.
const averageRate = (t: ReturnType<typeof totals>): number => (t.time > 0 ? (t.output * 1000) / t.time : 0)

// A finished run reused (resumed by a message, a turn started in its loop) is running
// again: its totals stay, and the time it sat finished is left out of its elapsed time.
const reactivated = (a: AgentRun, at: number): AgentRun =>
  a.status === 'running'
    ? a
    : { ...a, status: 'running', endedAt: undefined, idleMs: (a.idleMs ?? 0) + (a.endedAt === undefined ? 0 : Math.max(0, at - a.endedAt)) }

// What a reused agent is handed: SendMessage's `summary` and its message, or the
// message alone a resume or a waking turn carries.
type Task = { summary?: string; prompt?: string }

// A task's title: its summary, else its message's first line.
const taskTitle = (t: Task): string =>
  clip((t.summary?.trim() || (t.prompt ?? '').split('\n').find(l => l.trim()) || '').trim().replace(/\s+/g, ' '), 80)

// A finished row given a new task is running again under the task's title: its role
// follows a new brief's `Profile:` tag and its reported steps start over. A running
// row is left as it is: a message to a busy agent waits behind its task.
const reused = (a: AgentRun, at: number, task: Task = {}): AgentRun => {
  if (a.status === 'running') return a
  const title = taskTitle(task)
  if (!title) return reactivated(a, at)
  const tag = PROFILE_TAG.exec(task.prompt ?? '')?.[1]?.toLowerCase() ?? ''
  return {
    ...reactivated(a, at),
    description: title,
    role: PROFILES.includes(tag) ? roleOfSpawn(a.type, task.prompt ?? '') : a.role,
    stepDone: undefined,
    stepTotal: undefined,
    stepNote: undefined,
  }
}

// The list with one agent's row renewed and moved last, the newest under Running.
const renew = (list: AgentRun[], agentId: string, at: number, task?: Task): AgentRun[] => {
  const row = list.find(a => a.agentId === agentId)
  if (!row || row.status === 'running') return list
  return [...list.filter(a => a !== row), reused(row, at, task)]
}

// --- the engine's own word on its agents. `$.agent.list()` gives each agent loop of the session with where it
// stands (AgentInfo.status); no event says when that changes. The rows follow the events, and the list settles
// what they miss: a loop the engine holds after its turn ended, one stopped without a turn's end, one woken unheard.
// How often the list is read while a subagent's row is running.
const HOST_MS = 5000
// The list may lag an event: within this time of one, a row keeps what the event said.
const HOST_GRACE_MS = 2000
// At work: not yet started, running a turn, or waiting (held on background work it owns, a plan's approval or
// an Agent call). Idle between turns, or ended, is not.
const isHostWorking = (s: HostStatus): boolean => s === 'pending' || s === 'running' || s === 'waiting'
const hostEnd = (s: HostStatus): 'done' | 'failed' => (s === 'failed' || s === 'killed' ? 'failed' : 'done')

// A turn's last non-empty line, collapsed to one line and kept short.
const lastLine = (text: string): string =>
  clip((text.split('\n').map(l => l.trim()).filter(Boolean).at(-1) ?? '').replace(/\s+/g, ' '), 160)

// Why a turn that did not answer ended, in a few words, with what the API or the turn said of it.
const failReasonOf = (reason: string, answer: string, refusal?: { category: string | null; explanation: string | null }): string => {
  const s = tr()
  const word = reason === 'aborted' ? s.interrupted : reason === 'refusal' ? s.refused : s.apiError
  const detail = reason === 'refusal' ? (refusal?.explanation || refusal?.category || '') : lastLine(answer)
  return detail ? `${word}: ${clip(detail.replace(/\s+/g, ' '), 160)}` : word
}
// A teammate's status in a terminal pane of its own is the word it last wrote in its team's roster, which a pane
// that closed or died leaves standing: the list is no word on it, and its row follows its events alone.
const isTeammate = (h: AgentInfo): boolean => h.teammateId !== undefined || h.type === 'teammate'
// The agents of the list whose status the rows follow: every one but a teammate.
const trusted = (host: readonly AgentInfo[]): AgentInfo[] => host.filter(h => !isTeammate(h))

// The rows as the engine's list has them. A finished row whose loop is at work there is running again, moved
// first under Running, unless `isWakeable` refuses it (a turn that ended by interruption, which the list may
// lag); a running row whose loop has ended or gone idle is finished. A row the list does not name, or names as
// a teammate, keeps what its events said, and so does one `isHeld` names (a tool call of its own in flight, an
// event heard within HOST_GRACE_MS). The same list comes back when nothing changed.
const settle = (
  list: AgentRun[],
  host: readonly AgentInfo[],
  at: number,
  isHeld: (agentId: string) => boolean,
  isWakeable: (agentId: string) => boolean = () => true,
): AgentRun[] => {
  const byId = new Map(trusted(host).map(h => [h.id, h]))
  const woken: string[] = []
  let isChanged = false
  const ended = list.map((a): AgentRun => {
    const h = a.agentId ? byId.get(a.agentId) : undefined
    if (!h || !a.agentId) return a
    if (isHostWorking(h.status)) {
      if (a.status !== 'running' && at - (a.endedAt ?? 0) >= HOST_GRACE_MS && isWakeable(a.agentId)) woken.push(a.agentId)
      return a
    }
    if (a.status !== 'running' || isHeld(a.agentId)) return a
    isChanged = true
    const status = hostEnd(h.status)
    return { ...a, status, endedAt: at, ...(status === 'failed' ? { failReason: `${tr().stopped} (${h.status})` } : {}) }
  })
  return woken.reduce((out, id) => renew(out, id, at), isChanged ? ended : list)
}

type Planned = PlannedTask & { n: number }

const plannedOf = (f: Flow | null, list: AgentRun[]): Planned[] => {
  if (!f || f.isFinished) return []
  const started = new Set(list.map(a => norm(a.description)))
  return (f.tasks ?? []).map((t, i) => ({ ...t, n: i + 1 })).filter(t => !started.has(norm(t.title)))
}

const totals = (list: AgentRun[], at: number) => {
  const cost = list.reduce((s, a) => s + a.costUsd, 0)
  // `|| 0`: a row kept from before the split has neither count.
  const input = list.reduce((s, a) => s + (a.inputTokens || 0), 0)
  const output = list.reduce((s, a) => s + (a.outputTokens || 0), 0)
  // A loop, not a spread: a spread of tens of thousands of rows overflows the call stack.
  let start = Infinity
  let end = -Infinity
  for (const a of list) {
    if (a.startedAt < start) start = a.startedAt
    const e = a.endedAt ?? Math.max(at, a.startedAt)
    if (e > end) end = e
  }
  return { cost, input, output, time: list.length ? end - start : 0 }
}

// --- desktop drawings: each row is one SVG, as the band above the prompt is.

// Room kept free at the pane's right edge: the desktop's scroll bar is drawn over the body when the content is
// taller than the pane, and the 8 px a column is reckoned at can run a little wide, so drawings stop short of it.
const PANE_GUTTER = 20

// The pane's backdrop: a dotted grid as tall as the content laid over it; the
// row SVGs are transparent, so it shows through between their marks.
const GRID_STEP = 16
// A Text or Button row on the desktop is about 20px; the grid errs taller.
const LINE_H = 24
// The engine refuses an Svg taller than 4096px, so a long grid is stacked from
// tiles of at most this height; a multiple of GRID_STEP keeps the dots aligned.
const GRID_TILE = 4096
const gridTiles = (H: number) => Array.from({ length: Math.ceil(H / GRID_TILE) }, (_, i) => Math.min(GRID_TILE, H - i * GRID_TILE))
const gridSvg = (W: number, H: number) => `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
<style>.d{fill:#d9d8d4}@media (prefers-color-scheme: dark){.d{fill:#3a3a38}}</style>
<defs><pattern id="g" width="${GRID_STEP}" height="${GRID_STEP}" patternUnits="userSpaceOnUse"><circle class="d" cx="${GRID_STEP / 2}" cy="${GRID_STEP / 2}" r="1"/></pattern></defs>
<rect width="${W}" height="${H}" fill="url(#g)"/>
</svg>`

// Per class: the property it sets, its light colour and its dark one. A drawing carries the rules of the
// classes it uses, as every character of the pane counts against its tree's bound (TREE_CHARS).
const PANE_CLASSES: [cls: string, prop: string, light: string, dark: string][] = [
  ['t', 'fill', '#1f1f1f', '#ececec'],
  ['s', 'fill', '#6b6b68', '#a8a8a4'],
  ['m', 'fill', '#9a9a96', '#7d7d79'],
  ['k', 'fill', '#ecebe8', '#2c2c2b'],
  ['ln', 'stroke', '#e4e4e1', '#333331'],
  ['yl', 'stroke', '#8a8a86', '#8f8f8b'],
  ['tile', 'fill', '#f4f3f0', '#262625'],
]
const paneCss = (body: string): string => {
  const used = PANE_CLASSES.filter(([cls]) => body.includes(`class="${cls}"`) || body.includes(`class="${cls} `))
  if (!used.length) return ''
  const rules = (dark: boolean) => used.map(([cls, prop, light, night]) => `.${cls}{${prop}:${dark ? night : light}}`).join('')
  return `<style>${rules(false)}@media (prefers-color-scheme: dark){${rules(true)}}</style>`
}

// Only a drawing with a running mark carries this; finished and idle drawings hold no animation.
const LIVE_CSS = `<style>.live{animation:p 1.6s ease-in-out infinite}@keyframes p{50%{opacity:.3}}
@media (prefers-reduced-motion: reduce){.live{animation:none}}</style>`

const statusMark = (x: number, y: number, status: string, color: string): string => {
  if (status === 'running') return `<circle class="live" cx="${x}" cy="${y}" r="3.5" fill="${color}"/>`
  if (status === 'done') return `<path d="M${x - 5} ${y}l3.5 3.5 6.5-7" fill="none" stroke="#3B9C5F" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>`
  if (status === 'failed') return `<path d="M${x - 4} ${y - 4}l8 8M${x + 4} ${y - 4}l-8 8" stroke="#D0453F" stroke-width="1.8" stroke-linecap="round"/>`
  // The main session between turns: a quiet ring in its own colour.
  if (status === 'idle') return `<circle cx="${x}" cy="${y}" r="3.5" fill="none" stroke="${color}" stroke-width="1.4"/>`
  return `<circle cx="${x}" cy="${y}" r="5" fill="none" stroke="#9a9a96" stroke-width="1.4"/><path d="M${x} ${y - 2.5}v2.8l1.8 1.2" fill="none" stroke="#9a9a96" stroke-width="1.4" stroke-linecap="round"/>`
}

// Text that starts at x, and text that ends at x (right-aligned).
const startText = (x: number, y: number): string => `x="${x}" y="${y}"`
const endText = (x: number, y: number): string => `x="${x}" y="${y}" text-anchor="end"`

// A running time that counts by itself. The desktop loads a drawing anew whenever its markup changes, and
// a time written as text changed it every second: a new image a second per running row, which the app
// kept. Each place of the time is instead a strip of glyphs moved by a stepped CSS animation whose delay is
// set from the elapsed time at drawing, so the markup holds while the run goes on and is redrawn once a
// minute (DESKTOP_MS) to correct a strip that was loaded again. Per strip: its glyphs, and the seconds
// each shows for.
type Strip = { glyphs: string[]; unit: number }
const DIGITS = [...'0123456789']
// The minutes' tens with the hours before them, over ten hours: nothing under ten minutes, then 1–5, then 1:0 on.
const HEAD = Array.from({ length: 60 }, (_, i) => {
  const h = Math.floor(i / 6)
  const t = i % 6
  return h ? `${h}:${t}` : t ? String(t) : ''
})
// The head strip turns over at ten hours; a longer run is written as text.
const CLOCK_MAX = 10 * 3600_000 - 120_000
const SECONDS: Strip = { glyphs: DIGITS, unit: 1 }
const TENS: Strip = { glyphs: DIGITS.slice(0, 6), unit: 10 }
const MINUTES: Strip = { glyphs: DIGITS, unit: 60 }
const HEADS: Strip = { glyphs: HEAD, unit: 600 }

const digitW = (size: number): number => size * 0.6
const colonW = (size: number): number => size * 0.32

// The time's width as it will be by the next redraw, so it does not grow into the text before it.
const clockWidth = (ms: number, size: number): number => {
  const s = Math.floor((ms + 2 * DESKTOP_MS) / 1000)
  const dw = digitW(size)
  return 3 * dw + colonW(size) + (s >= 3600 ? 2 * dw + colonW(size) : s >= 600 ? dw : 0)
}

// The time `ms` ending at x, on the baseline y; `attrs` styles its glyphs as the text around it.
const clock = (x: number, y: number, size: number, ms: number, attrs: string): string => {
  const dw = digitW(size)
  const lh = Math.ceil(size * 1.4)
  const base = Math.ceil(size)
  const rules: string[] = []
  const cell = (right: number, w: number, s: Strip): string => {
    const n = s.glyphs.length
    const period = n * s.unit
    rules.push(`.q${rules.length}{animation:q${n}x${lh} ${period}s steps(${n}) -${((ms / 1000) % period).toFixed(2)}s infinite}`)
    // The glyphs inherit the strip's styling: written on each of them, a running row's clock was ~18k characters.
    // A strip slower than the minute's redraw carries only the glyphs it can reach before then.
    const at = Math.floor(((ms / 1000) % period) / s.unit)
    const isNear = (i: number) => s.unit < DESKTOP_MS / 1000 || (i - at + n) % n <= 2
    const glyphs = s.glyphs.map((g, i) => (g && isNear(i) ? `<text x="${w}" y="${base + i * lh}">${g}</text>` : '')).join('')
    return `<svg x="${right - w}" y="${y - base}" width="${w}" height="${lh}" overflow="hidden"><g text-anchor="end"${attrs}><g class="q${rules.length - 1}">${glyphs}</g></g></svg>`
  }
  const colon = x - 2 * dw - colonW(size) / 2
  const cells = [
    cell(x, dw, SECONDS),
    cell(x - dw, dw, TENS),
    `<text x="${colon}" y="${y}" text-anchor="middle"${attrs}>:</text>`,
    cell(x - 2 * dw - colonW(size), dw, MINUTES),
    cell(x - 3 * dw - colonW(size), 2 * dw + colonW(size), HEADS),
  ].join('')
  const frames = [10, 6, 60].map(n => `@keyframes q${n}x${lh}{to{transform:translateY(-${n * lh}px)}}`).join('')
  return `<g class="clk" aria-label="${fmtTime(ms)}"><style>${rules.join('')}${frames}</style>${cells}</g>`
}

const crabWidth = (scale: number): number => Math.round(CRAB_BOX * scale * 100) / 100

// A panel crab at x.
const rowCrab = (x: number, y: number, costume: string, dim = false, isWalking = false): string =>
  crab(x, y, costume, dim, isWalking, CRAB_SCALE)

// The engine refuses a pane whose tree passes 100,000 characters serialized (or 20,000 nodes), and the
// desktop then shows the pane empty. A long session's rows passed it, so every drawing the pane returns
// is spent from this budget, with room left for the elements around them.
const TREE_CHARS = 80_000
// What an agent's one-line row (past the budget for drawn rows) adds to the tree, at most.
const LITE_COST = 500
// How many one-line rows the drawn rows leave room for.
const LITE_KEPT = 40
// A thread in the pane: its newest messages, each cut to THREAD_TEXT (the brief to BRIEF_TEXT), as many as
// fit what the tree budget leaves, spent newest first.
const THREAD_TEXT = 4000
const BRIEF_TEXT = 1200

// A run of tool calls in a thread is one line, as the main transcript groups them: "Read 3 files, ran 2 commands".
const TOOL_GROUPS: [RegExp, (n: number) => string][] = [
  [/^Read$/, n => `read ${n} file${n > 1 ? 's' : ''}`],
  [/^(Edit|MultiEdit|Write|NotebookEdit)$/, n => `edited ${n} file${n > 1 ? 's' : ''}`],
  [/^(Bash|PowerShell)$/, n => `ran ${n} command${n > 1 ? 's' : ''}`],
  [/^(Grep|Glob)$/, n => `searched ${n} pattern${n > 1 ? 's' : ''}`],
  [/^(WebFetch|WebSearch)$/, n => `looked up ${n} page${n > 1 ? 's' : ''}`],
  [/^(Agent|Task)$/, n => `started ${n} agent${n > 1 ? 's' : ''}`],
]

const toolSummary = (tools: readonly string[]): string => {
  const counts = new Map<string, { n: number; say: (n: number) => string }>()
  for (const tool of tools) {
    const name = tool.startsWith('mcp__') ? tool.split('__').slice(2).join('__') || tool : tool
    const group = TOOL_GROUPS.find(([re]) => re.test(name))
    const key = group ? group[0].source : name
    const say = group ? group[1] : (n: number) => (n > 1 ? `${name} ×${n}` : name)
    counts.set(key, { n: (counts.get(key)?.n ?? 0) + 1, say })
  }
  const line = [...counts.values()].map(c => c.say(c.n)).join(', ')
  return line.charAt(0).toUpperCase() + line.slice(1)
}

// A thread as the transcript reads: each message's words, and each run of tool calls between them as one
// summary line. A tool result carries no words of its own and is left out.
type ThreadItem = { kind: 'text'; isUser: boolean; text: string } | { kind: 'tools'; tools: string[] }

const threadItems = (messages: readonly SessionMessage[]): ThreadItem[] => {
  const items: ThreadItem[] = []
  let isFirstUser = true
  for (const m of messages) {
    if (m.text.trim()) {
      const isUser = m.role === 'user'
      items.push({ kind: 'text', isUser, text: clip(m.text.trim(), isUser && isFirstUser ? BRIEF_TEXT : THREAD_TEXT) })
      if (isUser) isFirstUser = false
    }
    if (m.toolUses.length === 0) continue
    const last = items[items.length - 1]
    if (last?.kind === 'tools') last.tools.push(...m.toolUses.map(u => u.tool))
    else items.push({ kind: 'tools', tools: m.toolUses.map(u => u.tool) })
  }
  return items
}

// Each row is its own SVG, so each carries the motion CSS only when its body uses it:
// a pulsing mark (`live`) or a walking crab (`run`).
const svg = (W: number, H: number, body: string): string =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">${paneCss(body)}${body.includes('class="live"') ? LIVE_CSS : ''}${runningCrabCss(body)}${body}</svg>`

// The crab motion a drawing's walking crabs use, their own props' rules only.
const runningCrabCss = (body: string): string => {
  const walking = [...body.matchAll(/class="c-([a-z-]+) run"/g)].map(m => m[1] ?? '')
  return walking.length ? crabCss(walking) : ''
}

// Tiles, each a label over a figure, as the header draws them. Each tile is
// as wide as its figure or label (and note) needs; a long figure ("≈$1234.5", "12:34:56") widens its own tile,
// and what room is left is shared out evenly. Bold figures run a little wider than `textWidth` reckons. The
// figures shrink, through `sizes`, only when the pane cannot fit them. A tile with `clockMs` counts by itself
// (see `clock`); one with a `color` draws its figure in it; one with a `note` carries it at the right of its label, in `noteColor` if given, while the
// tile has room for both.
type Tile = { k: string; v: string; note?: string; noteColor?: string; color?: string; clockMs?: number }
type TileLayout = { sizes: [number, number][]; height: number; labelY: number; figureY: number }

const HEADER_TILES: TileLayout = { sizes: [[15, 11], [13, 11], [11, 9], [9, 8]], height: 40, labelY: 16, figureY: 33 }

// Rows of tiles laid out as one grid: a column is as wide as the widest tile in it needs, so the tiles line up
// from row to row, and one figure size serves every row.
const tileGrid = (W: number, top: number, rows: Tile[][], layout: TileLayout, rowGap: number): string => {
  const gap = 6
  const pad = 9
  const cols = Math.max(...rows.map(r => r.length))
  const room = W - gap * (cols - 1)
  const noteW = (t: Tile, labelSize: number) => (t.note ? textWidth(t.note, labelSize) + 6 : 0)
  const needOf = (t: Tile, size: number, labelSize: number) =>
    Math.ceil(
      Math.max(t.clockMs !== undefined ? clockWidth(t.clockMs, size) : textWidth(t.v, size) * 1.08, textWidth(t.k, labelSize) + noteW(t, labelSize)) + pad * 2,
    )
  const need = (size: number, labelSize: number): number[] =>
    Array.from({ length: cols }, (_, j) => Math.max(0, ...rows.map(r => (r[j] ? needOf(r[j]!, size, labelSize) : 0))))
  const last = layout.sizes[layout.sizes.length - 1]!
  const [size, labelSize] = layout.sizes.find(([fs, ls]) => need(fs, ls).reduce((a, b) => a + b, 0) <= room) ?? last
  const needs = need(size, labelSize)
  const total = needs.reduce((a, b) => a + b, 0)
  // Spare room is shared evenly; past the pane's width, every column gives way in proportion.
  const widths = total <= room ? needs.map(n => n + (room - total) / cols) : needs.map(n => (n * room) / total)
  const xs = widths.map((_, i) => widths.slice(0, i).reduce((a, b) => a + b + gap, 0))
  const figure = `font-family="${FONT}" font-size="${size}" font-weight="600" font-variant-numeric="tabular-nums"`
  const tile = (t: Tile, i: number, y: number): string => {
    const x = xs[i]!
    const w = widths[i]!
    const inner = Math.max(0, w - pad * 2)
    const drawn =
      t.clockMs !== undefined
        ? clock(x + pad + clockWidth(t.clockMs, size), y + layout.figureY, size, t.clockMs, ` class="t" ${figure}`)
        : `<text ${t.color ? `fill="${t.color}"` : 'class="t"'} ${startText(x + pad, y + layout.figureY)} ${figure}>${xml(fitText(t.v, size, inner / 1.08))}</text>`
    // Squeezed, a tile drops its note before its label gives way.
    const hasNote = Boolean(t.note) && inner - noteW(t, labelSize) >= textWidth(t.k, labelSize)
    const note = hasNote
      ? `<text ${t.noteColor ? `fill="${t.noteColor}"` : 'class="m"'} ${endText(x + w - pad, y + layout.labelY)} font-family="${FONT}" font-size="${labelSize}">${xml(t.note ?? '')}</text>`
      : ''
    return `<rect class="tile" x="${x}" y="${y}" width="${w}" height="${layout.height}" rx="8"/>
<text class="s" ${startText(x + pad, y + layout.labelY)} font-family="${FONT}" font-size="${labelSize}">${xml(fitText(t.k, labelSize, hasNote ? inner - noteW(t, labelSize) : inner))}</text>${note}
${drawn}`
  }
  return rows.map((r, ri) => r.map((t, i) => tile(t, i, top + ri * (layout.height + rowGap))).join('')).join('')
}

// The subagents' counts for the header's third row: finished runs and how many completed, the most at work at
// once, and how many agents were at work on average over the time from the first one's start to the last one's
// end, the main session counted as one: 1.0 is no parallelism.
type CrewStats = { finished: number; completed: number; peak: number; parallel: number }

const crewStats = (list: readonly AgentRun[], at: number): CrewStats | null => {
  if (!list.length) return null
  let finished = 0
  let failed = 0
  let work = 0
  let start = Infinity
  let end = -Infinity
  const marks: [number, number][] = []
  for (const a of list) {
    if (a.status !== 'running') {
      finished += a.folded ?? 1
      // A folded row carries how many of the runs it stands for failed.
      failed += a.folded !== undefined ? a.foldedFailed ?? 0 : a.status === 'failed' ? 1 : 0
    }
    // A folded row has no single span of its own: it counts toward the runs, not the time.
    if (isFolded(a)) continue
    // A run lasts at least a moment, so runs that started together count together, as the usage chart counts them.
    const e = Math.max(a.startedAt + 1, a.endedAt ?? at)
    work += Math.max(0, elapsed(a, at))
    start = Math.min(start, a.startedAt)
    end = Math.max(end, e)
    // An end before a start at the same moment.
    marks.push([a.startedAt, 1], [e, -1])
  }
  marks.sort((x, y) => x[0] - y[0] || x[1] - y[1])
  let peak = 0
  let live = 0
  for (const [, d] of marks) peak = Math.max(peak, (live += d))
  // A run that ended as it started still ran.
  if (marks.length && !peak) peak = 1
  const span = end - start
  return { finished, completed: finished - failed, peak, parallel: 1 + (span > 0 ? work / span : 0) }
}

const HEADER_ROW_GAP = 6

// The header's tiles, by row: the session's cost and tokens; its time and rates; then, once a subagent ran,
// the subagents' counts.
const headerRows = (t: ReturnType<typeof totals>, rate: number, avg: number, ticks: boolean, crew: CrewStats | null): Tile[][] => {
  const s = tr()
  return [
    [
      { k: s.cost, v: '≈' + fmtCost(t.cost) },
      { k: s.input, v: fmtTokens(t.input) },
      { k: s.output, v: fmtTokens(t.output) },
    ],
    [
      { k: s.time, v: fmtTime(t.time), ...(ticks ? { clockMs: t.time } : {}) },
      { k: s.rate, v: fmtRate(rate, false) },
      { k: s.avgRate, v: fmtRate(avg, false) },
    ],
    ...(crew
      ? [
          [
            { k: s.completed, v: `${crew.completed}/${crew.finished}` },
            { k: s.peakSubagents, v: String(crew.peak) },
            { k: s.avgParallel, v: `${crew.parallel.toFixed(1)}×` },
          ],
        ]
      : []),
  ]
}

// The pane's own title already says "Agents": the header names the flow, if any.
// `isTicking`: the time runs on, and counts by itself (see `clock`).
const headerSvg = (W: number, title: string, t: ReturnType<typeof totals>, rate: number, avg: number, isTicking: boolean, crew: CrewStats | null): string => {
  const top = title ? 28 : 0
  const rows = headerRows(t, rate, avg, isTicking && t.time < CLOCK_MAX, crew)
  return svg(
    W,
    headerHeight(title, crew),
    `${title ? `<text class="t" ${startText(0, 15)} font-family="${FONT}" font-size="14" font-weight="600">${xml(fitText(title, 14, W))}</text>` : ''}
${tileGrid(W, top, rows, HEADER_TILES, HEADER_ROW_GAP)}`,
  )
}

const headerHeight = (title: string, crew: CrewStats | null): number => {
  const rows = crew ? 3 : 2
  return (title ? 28 : 0) + rows * HEADER_TILES.height + (rows - 1) * HEADER_ROW_GAP + 4
}

// The header's tiles as words, for its alt and for the terminal: one line per row.
const headerLines = (rows: Tile[][]): string[] => rows.map(r => r.map(t => `${t.k} ${t.v}`).join(' · '))

// The task's own progress when the worker reports steps; a finished run is full.
const progressOf = (a: AgentRun): number | null => {
  if (a.status === 'done') return 1
  if (a.stepTotal) return Math.min(1, (a.stepDone ?? 0) / a.stepTotal)
  return null
}

const ctxOf = (a: AgentRun): number => (a.contextMax ? Math.min(100, Math.round((a.contextTokens / a.contextMax) * 100)) : 0)

// `titled: false` leaves the title out, for a row whose title is drawn as a pressable over it.
// A row is three images side by side, in flow: the crab, the text, the status mark. Only the text
// changes every second (the elapsed time); the other two depend on the row's costume and state alone,
// so their markup holds while it runs and their CSS animations are not started over.
const CRAB_COL = 40
const MARK_COL = 22
const rowTextW = (W: number): number => W - CRAB_COL - MARK_COL

const agentSvg = (W: number, a: AgentRun, at: number, titled = true, isTicking = false): string => {
  const TW = rowTextW(W)
  const s = tr()
  const color = colorOf(roleOf(a))
  const ctx = ctxOf(a)
  const textW = TW - 2
  const meta = [runModel(a)]
  if (a.round > 1) meta.push(`${s.round} ${a.round}`)
  if (a.status === 'failed') meta.push(s.failed)
  const barW = textW
  const progress = progressOf(a)
  const time = elapsed(a, at)
  const usage = `${s.ctx} ${ctx}% · ${fmtTokens(a.contextTokens)}  ≈${fmtCost(a.costUsd)} · ${fmtRate(rateOf(a, at))}`
  const stats = `${usage}  ${fmtTime(time)}`
  const statsFont = `font-family="${FONT}" font-size="11" font-variant-numeric="tabular-nums"`
  // A running time counts by itself, after the usage; the two spaces before it are kept as a gap.
  const ticks = isTicking && time < CLOCK_MAX
  const clockW = ticks ? clockWidth(time, 11) + textWidth('  ', 11) : 0
  const statsSvg = ticks
    ? `<text class="s" ${endText(2 + barW - clockW, 49)} ${statsFont}>${usage}</text>${clock(2 + barW, 49, 11, time, ` class="s" ${statsFont}`)}`
    : `<text class="s" ${endText(2 + barW, 49)} ${statsFont}>${stats}</text>`
  // A failed run shows why in place of its steps.
  const reason = a.status === 'failed' ? a.failReason ?? '' : ''
  const steps = reason || (a.stepTotal ? `${a.stepDone ?? 0}/${a.stepTotal}${a.stepNote ? ' · ' + a.stepNote : ''}` : '')
  const stepsW = Math.max(0, barW - (ticks ? textWidth(usage, 11) + clockW : textWidth(stats, 11)) - 12)
  // Without reported steps the bar falls back to the context, drawn grey.
  const fillW = Math.round(barW * (progress ?? ctx / 100))
  return svg(
    TW,
    66,
    `${titled ? `<text class="t" ${startText(2, 18)} font-family="${FONT}" font-size="13" font-weight="600">${xml(fitText(a.description || a.type, 13, textW))}</text>` : ''}
<text ${startText(2, 34)} font-family="${FONT}" font-size="11"><tspan fill="${color}">${xml(roleLabel(a))}</tspan><tspan class="s">  ${xml(meta.join('  ·  '))}</tspan></text>
${steps && stepsW > 30 ? `<text ${reason ? 'fill="#D0453F"' : 'class="t"'} ${startText(2, 49)} font-family="${FONT}" font-size="11" font-variant-numeric="tabular-nums">${xml(fitText(steps, 11, stepsW))}</text>` : ''}
${statsSvg}
<rect class="k" x="2" y="55" width="${barW}" height="4" rx="2"/><rect${progress === null ? ' class="m"' : ''} x="2" y="55" width="${fillW}" height="4" rx="2"${progress === null ? '' : ` fill="${color}"`}/>
<line class="ln" x1="0" y1="65.5" x2="${TW}" y2="65.5"/>`,
  )
}

// The status word a row's mark is read as.
const statusWord = (status: string): string => {
  const s = tr()
  return status === 'running' ? s.isRunning : status === 'failed' ? s.failed : status === 'idle' ? s.isIdle : s.isFinished
}

const rowLine = (w: number): string => `<line class="ln" x1="0" y1="65.5" x2="${w}" y2="65.5"/>`

const agentCrabSvg = (a: AgentRun): string =>
  svg(CRAB_COL, 66, `${rowCrab(0, 14, costumeOf(a), false, a.status === 'running')}${rowLine(CRAB_COL)}`)

const agentMarkSvg = (a: AgentRun): string =>
  svg(MARK_COL, 66, `${statusMark(MARK_COL - 8, 16, a.status, colorOf(roleOf(a)))}${rowLine(MARK_COL)}`)

const plannedSvg = (W: number, p: Planned): string => {
  const tier = p.tier in TIER_COLOR ? p.tier : 'other'
  const color = colorOf(tier)
  const textW = W - 42 - 22
  const meta = [tierModel(tier)]
  if (p.after.length) meta.push(`${tr().after} ${p.after.join(', ')}`)
  return svg(
    W,
    46,
    `${rowCrab(0, 6, 'other', true)}
<text class="s" ${startText(42, 18)} font-family="${FONT}" font-size="13" font-weight="600">${xml(fitText(`${p.n}. ${p.title}`, 13, textW))}</text>
<text ${startText(42, 34)} font-family="${FONT}" font-size="11"><tspan fill="${color}">${xml(tierWord(tier))}</tspan><tspan class="m">  ${xml(meta.filter(Boolean).join('  ·  '))}</tspan></text>
${statusMark(W - 8, 16, 'planned', color)}
<line class="ln" x1="0" y1="45.5" x2="${W}" y2="45.5"/>`,
  )
}

// Each role's runs and cost, costliest first: the main session as root, a subagent by the word under its title.
const costByRole = (list: readonly AgentRun[]): { label: string; n: number; cost: number }[] => {
  const by = new Map<string, { label: string; n: number; cost: number }>()
  for (const a of list) {
    const label = roleLabel(a)
    const g = by.get(label) ?? { label, n: 0, cost: 0 }
    g.n += a.folded ?? 1
    g.cost += a.costUsd
    by.set(label, g)
  }
  return [...by.values()].sort((x, y) => y.cost - x.cost)
}

// "implementer ×3  ≈$4.21  38%": one line of the breakdown.
const costLine = (g: { label: string; n: number; cost: number }, total: number): string =>
  `${g.label} ×${g.n}  ≈${fmtCost(g.cost)}  ${total > 0 ? Math.round((g.cost / total) * 100) : 0}%`

// --- the finished subagents' overview: their counts, then the runs that stand out, each drawn as its own row.

// A run kept as one row carrying the totals of many (a folded copy) has no single span of its own.
const isFolded = (a: AgentRun): boolean => (a.folded ?? 1) > 1

// A run that stands out and what for ("Longest agent", "Most expensive agent"): one entry per run.
type Highlight = { labels: string[]; a: AgentRun }

type Overview = {
  highlights: Highlight[]
  // With fewer than two runs to compare, the runs themselves, drawn as rows with no label.
  rows: AgentRun[]
}

const overviewOf = (list: readonly AgentRun[], at: number): Overview => {
  const s = tr()
  const timed = list.filter(a => !isFolded(a))
  const endOf = (a: AgentRun) => Math.max(a.startedAt, a.endedAt ?? at)
  const highlights: Highlight[] = []
  if (timed.length >= 2) {
    // The run scoring highest, if any scores above 0; a run that stands out twice is drawn once, under both labels.
    const top = (score: (a: AgentRun) => number): AgentRun | undefined =>
      timed.reduce<AgentRun | undefined>((best, a) => (score(a) > 0 && (!best || score(a) > score(best)) ? a : best), undefined)
    const add = (label: string, a: AgentRun | undefined) => {
      if (!a) return
      const h = highlights.find(x => x.a === a)
      if (h) h.labels.push(label)
      else highlights.push({ labels: [label], a })
    }
    add(s.longestAgent, top(a => elapsed(a, at)))
    add(s.costliestAgent, top(a => a.costUsd))
    add(s.fullestAgent, top(a => ctxOf(a)))
    add(s.latestFailure, top(a => (a.status === 'failed' ? endOf(a) : 0)))
  }
  return { highlights, rows: timed.length >= 2 ? [] : timed }
}

// Subagent usage over a window of time: the window cut into columns, and in each column how many subagents of
// each type were at work at any moment of it, stacked by type. A day looks back 24 hours in 15-minute columns,
// a week 7 days in 2-hour ones, each paged back `back` windows from now; total runs from the first subagent's
// start to now. Every agent at work in a column is counted, so a burst of any size shows whole.
type UsageWindow = 'day' | 'week' | 'total'
type UsageChart = { mode: UsageWindow; start: number; end: number; cols: number; types: { role: string; color: string; counts: number[]; runs: number }[]; max: number }
const DAY_MS = 24 * 3600_000
const USAGE_COLS: Record<Exclude<UsageWindow, 'total'>, [ms: number, cols: number]> = { day: [DAY_MS, 96], week: [7 * DAY_MS, 84] }
const USAGE_H = 64

// `wanted` overrides the window's own number of columns: the terminal asks for its width, the desktop for fewer to fit.
const usageOf = (list: readonly AgentRun[], at: number, mode: UsageWindow, back: number, wanted?: number): UsageChart => {
  const timed = list.filter(a => !isFolded(a))
  let start: number
  let end: number
  let cols: number
  if (mode === 'total') {
    start = Math.min(at, ...timed.map(a => a.startedAt))
    end = Math.max(at, start + 1)
    cols = wanted ?? 96
  } else {
    const [ms, n] = USAGE_COLS[mode]
    end = at - back * ms
    start = end - ms
    cols = wanted ?? n
  }
  const step = (end - start) / cols
  const by = new Map<string, { role: string; color: string; counts: number[]; runs: number }>()
  for (const a of timed) {
    const s0 = a.startedAt
    const e0 = Math.max(s0 + 1, a.endedAt ?? at)
    // The window includes its end, now: a run that started this moment is in it.
    if (e0 <= start || s0 > end) continue
    const role = roleOf(a)
    const g = by.get(role) ?? { role, color: colorOf(role), counts: new Array<number>(cols).fill(0), runs: 0 }
    g.runs++
    // Every column the run overlaps, from the one it starts in to the one it ends in.
    const c0 = Math.min(cols - 1, Math.max(0, Math.floor((s0 - start) / step)))
    const c1 = Math.max(c0, Math.min(cols - 1, Math.ceil((e0 - start) / step) - 1))
    for (let c = c0; c <= c1; c++) g.counts[c]!++
    by.set(role, g)
  }
  // The type with the most runs at the bottom of each stack.
  const types = [...by.values()].sort((x, y) => y.runs - x.runs || x.role.localeCompare(y.role))
  let max = 0
  for (let c = 0; c < cols; c++) max = Math.max(max, types.reduce((n, t) => n + (t.counts[c] ?? 0), 0))
  return { mode, start, end, cols, types, max }
}

// A moment as the axis labels it: the clock time in a day, the weekday and date in a week.
const two = (n: number) => String(n).padStart(2, '0')
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
// A day paged back from today (`isDated`) names its day too, or one 14:05 could not be told from another.
const axisLabel = (ms: number, mode: UsageWindow, isDated = false): string => {
  const d = new Date(ms)
  const clockTime = `${two(d.getHours())}:${two(d.getMinutes())}`
  const day = `${WEEKDAYS[d.getDay()]} ${d.getDate()}`
  return mode === 'day' ? (isDated ? `${day} ${clockTime}` : clockTime) : mode === 'week' ? day : `${WEEKDAYS[d.getDay()]} ${clockTime}`
}

const usageHeight = USAGE_H + 20

// The count axis: dashed lines across the chart, over its bars, at round counts (a step of 1, 2 or 5 times a
// power of ten, at most four lines), each labelled in the gutter at the left, and 0 at the base.
const countAxis = (u: UsageChart, x0: number, x1: number): string => {
  if (!u.max) return ''
  let step = 1
  for (let k = 1; u.max / step > 4; k++) step = [1, 2, 5][k % 3]! * 10 ** Math.floor(k / 3)
  const unit = (USAGE_H - 4) / u.max
  const label = (v: number, y: number) => `<text class="s" ${endText(x0 - 4, y + 3.5)} font-family="${FONT}" font-size="10" font-variant-numeric="tabular-nums">${v}</text>`
  let out = label(0, USAGE_H + 2)
  for (let v = step; v <= u.max; v += step) {
    const y = (USAGE_H + 2 - v * unit).toFixed(1)
    out += `<line class="yl" x1="${x0}" y1="${y}" x2="${x1}" y2="${y}" stroke-width="1" stroke-dasharray="3 3" opacity=".75"/>${label(v, Number(y))}`
  }
  return out
}

// The axis's markers: in a day every three hours on the clock, in a week each midnight, over the total eight
// evenly spaced, the last at the window's end. Each carries its label and how the label sits on it.
type Marker = { t: number; label: string; anchor: 'start' | 'middle' | 'end' }
const TOTAL_MARKERS = 8

const markersOf = (u: UsageChart, isNow: boolean): Marker[] => {
  const out: Marker[] = []
  if (u.mode === 'total') {
    const span = u.end - u.start
    for (let i = 0; i < TOTAL_MARKERS; i++) {
      const t = u.start + (i * span) / (TOTAL_MARKERS - 1)
      const d = new Date(t)
      const clockTime = `${two(d.getHours())}:${two(d.getMinutes())}`
      // Short spans by the clock, a few days by weekday and clock, longer ones by weekday and date.
      const label = span <= DAY_MS ? clockTime : span < 4 * DAY_MS ? `${WEEKDAYS[d.getDay()]} ${clockTime}` : `${WEEKDAYS[d.getDay()]} ${d.getDate()}`
      const isLast = i === TOTAL_MARKERS - 1
      out.push({ t, label: isLast && isNow ? tr().now : label, anchor: i === 0 ? 'start' : isLast ? 'end' : 'middle' })
    }
    return out
  }
  const d = new Date(u.start)
  if (u.mode === 'day') {
    d.setMinutes(0, 0, 0)
    while (d.getTime() <= u.start || d.getHours() % 3) d.setHours(d.getHours() + 1)
    for (; d.getTime() <= u.end; d.setHours(d.getHours() + 3)) out.push({ t: d.getTime(), label: `${two(d.getHours())}:00`, anchor: 'middle' })
  } else {
    d.setHours(24, 0, 0, 0)
    for (; d.getTime() <= u.end; d.setDate(d.getDate() + 1)) out.push({ t: d.getTime(), label: `${WEEKDAYS[d.getDay()]} ${d.getDate()}`, anchor: 'middle' })
  }
  return out
}

// The stacked columns, one path per type; the tallest stack's count at the top left as the chart's scale (a column
// counts every run at work at any moment of it, so it can exceed the exact peak in the header), the window's ends
// on the axis.
const usageSvg = (W: number, u: UsageChart, isNow: boolean): string => {
  const pad = 2
  // A gutter at the left for the count axis's labels.
  const left = 24
  const inner = W - left - pad
  const cw = inner / u.cols
  const gap = cw > 3 ? 1 : 0
  const unit = u.max ? (USAGE_H - 4) / u.max : 0
  const base = new Array<number>(u.cols).fill(USAGE_H + 2)
  // A type's segments in neighbouring columns that sit at the same height merge into one block, so a long run
  // is one shape, not one per column: the chart stays small however many agents ran.
  const paths = u.types
    .map(t => {
      let d = ''
      let from = -1
      let at: [number, number] = [0, 0]
      const close = (to: number) => {
        if (from < 0) return
        const w = (to - from) * cw - gap
        d += `M${(left + from * cw).toFixed(1)} ${at[0].toFixed(1)}h${w.toFixed(1)}v${at[1].toFixed(1)}h-${w.toFixed(1)}z`
        from = -1
      }
      for (let c = 0; c < u.cols; c++) {
        const n = t.counts[c] ?? 0
        if (!n) {
          close(c)
          continue
        }
        const h = n * unit
        const y = base[c]! - h
        base[c] = y
        if (from >= 0 && (Math.abs(y - at[0]) > 0.05 || Math.abs(h - at[1]) > 0.05)) close(c)
        if (from < 0) {
          from = c
          at = [y, h]
        }
      }
      close(u.cols)
      return d ? `<path fill="${t.color}" d="${d}"/>` : ''
    })
    .join('')
  const axisY = USAGE_H + 16
  const s = tr()
  const x = (t: number) => left + ((t - u.start) / (u.end - u.start)) * inner
  // Each marker is a faint line through the chart, behind its bars, and a tick under it. A day or a week also
  // labels its end at the right ("now", or the dated end of a paged window); a label that would overlap the one
  // before it, or the end's, is left out, its marker kept.
  const markers = markersOf(u, isNow)
  // The right end's label is placed first, so no marker's label crowds it out: over the total, the last marker's.
  const ends = u.mode === 'total' ? (markers.at(-1)?.label ?? '') : isNow ? s.now : axisLabel(u.end, u.mode, true)
  const labelled = u.mode === 'total' ? markers.slice(0, -1) : markers
  const endLeft = ends ? W - pad - textWidth(ends, 10) - 6 : W
  let right = -Infinity
  const labels: string[] = []
  for (const m of labelled) {
    const w = textWidth(m.label, 10)
    const mx = Math.min(W - pad, Math.max(left, x(m.t)))
    const from = m.anchor === 'start' ? mx : m.anchor === 'end' ? mx - w : mx - w / 2
    if (from < right + 6 || from + w > endLeft || from < 0 || from + w > W) continue
    right = from + w
    const at = m.anchor === 'start' ? startText(mx, axisY) : m.anchor === 'end' ? endText(mx, axisY) : `x="${mx.toFixed(1)}" y="${axisY}" text-anchor="middle"`
    labels.push(`<text class="m" ${at} font-family="${FONT}" font-size="10">${xml(m.label)}</text>`)
  }
  const lines = markers.map(m => `<line class="ln" x1="${x(m.t).toFixed(1)}" y1="2" x2="${x(m.t).toFixed(1)}" y2="${USAGE_H + 7}"/>`).join('')
  return svg(
    W,
    usageHeight,
    `<rect class="tile" x="0" y="0" width="${W}" height="${USAGE_H + 4}" rx="4"/>${lines}${paths}
${countAxis(u, left, W - pad)}
${labels.join('')}${ends ? `<text class="m" ${endText(W - pad, axisY)} font-family="${FONT}" font-size="10">${xml(ends)}</text>` : ''}`,
  )
}

// How many lines the legend wraps to at the pane's width.
const legendLines = (u: UsageChart, W: number): number =>
  Math.max(1, Math.ceil(textWidth(u.types.map(t => `■ ${tierWord(t.role)} ${t.runs}`).join('  '), 13) / W))

// The terminal's chart: how many subagents were at work in each column, one block character per column.
const usageText = (u: UsageChart): string => {
  const blocks = ' ▁▂▃▄▅▆▇█'
  return Array.from({ length: u.cols }, (_, c) => {
    const n = u.types.reduce((m, t) => m + (t.counts[c] ?? 0), 0)
    return blocks[n ? Math.max(1, Math.round((n / Math.max(1, u.max)) * 8)) : 0]
  }).join('')
}

// One line per label a highlighted run earns, stacked over its row, so a run that stands out more than once
// does not run one long line past the pane's edge.
const highlightLines = (h: Highlight): string[] => h.labels.map(label => `${label}: `)

// A strip of crabs, one per run, in rows that wrap at the pane's width: collapsed, every agent; under the
// finished section, the finished runs not drawn as rows. Each costume is drawn once and placed again for
// every run that wears it, so a long session's strip stays small. A running crab has a pulsing mark, a failed
// one a red one; a folded row carries how many it stands for. Past `room` (characters of the tree) or the
// tallest drawing the engine takes, the rest are counted at the end.
type StripIcon = { k: string; c: string; status: string; count?: number; dim?: boolean }
const STRIP_CELL = 36
const STRIP_ROW = 32
// What one crab adds to the tree, serialized: its placement, then a mark or a count when it has one.
const iconChars = (ic: StripIcon): number => 70 + (ic.status === 'running' || ic.status === 'failed' ? 80 : 0) + (ic.count ? 200 : 0)

const stripIcon = (a: AgentRun): StripIcon => ({ k: costumeOf(a), c: colorOf(roleOf(a)), status: a.status, ...(isFolded(a) ? { count: a.folded } : {}) })

const stripSvg = (W: number, icons: StripIcon[], room: number): { source: string; height: number; shown: number } => {
  const perRow = Math.max(1, Math.floor((W + STRIP_CELL - 33) / STRIP_CELL))
  // Every costume the strip could need is costed up front, then crabs are placed while the rest of the room lasts,
  // one cell kept for the "+N" and the drawing no taller than the engine takes.
  const kindOf = (ic: StripIcon) => `${ic.k}${ic.dim ? '-d' : ''}`
  const def = (id: string) => `<g id="k-${id}">${rowCrab(0, 0, id.replace(/-d$/, ''), id.endsWith('-d'))}</g>`
  let left = room - [...new Set(icons.map(kindOf))].reduce((n, id) => n + def(id).length, 0) - 400
  const cellsMax = Math.floor(GRID_TILE / STRIP_ROW) * perRow
  let fit = 0
  while (fit < icons.length && fit < cellsMax - 1 && left - iconChars(icons[fit]!) >= 0) left -= iconChars(icons[fit++]!)
  // The cell kept for "+N" takes the last crab when it is the only one left and fits.
  if (fit === icons.length - 1 && fit < cellsMax && left - iconChars(icons[fit]!) >= 0) fit = icons.length
  const shown = icons.slice(0, Math.max(1, fit))
  const more = icons.length - shown.length
  const cells = shown.length + (more ? 1 : 0)
  const height = Math.max(1, Math.ceil(cells / perRow)) * STRIP_ROW
  const defs = [...new Set(shown.map(kindOf))].map(def).join('')
  const at = (i: number) => [(i % perRow) * STRIP_CELL, Math.floor(i / perRow) * STRIP_ROW] as const
  const body = shown
    .map((ic, i) => {
      const [x, y] = at(i)
      const mark =
        ic.status === 'running'
          ? `<circle class="live" cx="${x + 32}" cy="${y + 4}" r="3" fill="${ic.c}"/>`
          : ic.status === 'failed'
            ? `<circle cx="${x + 32}" cy="${y + 4}" r="3" fill="#D0453F"/>`
            : ''
      const count = ic.count ? `<text class="s" ${endText(x + 34, y + 30)} font-family="${FONT}" font-size="9">${fmtTokens(ic.count)}</text>` : ''
      return `<use href="#k-${ic.k}${ic.dim ? '-d' : ''}" x="${x}" y="${y}"/>${mark}${count}`
    })
    .join('')
  const [mx, my] = at(shown.length)
  const tail = more ? `<text class="s" ${startText(mx + 2, my + 21)} font-family="${FONT}" font-size="12">+${more}</text>` : ''
  return { source: svg(W, height, `<defs>${defs}</defs>${body}${tail}`), height, shown: shown.length }
}

// The runs a strip shows, in words: "Build it: finished; Check docs: failed".
const stripAlt = (runs: readonly AgentRun[]): string => clip(runs.map(a => `${a.description || a.type}: ${statusWord(a.status)}`).join('; '), 4000)

// When each run started, earliest first: the order a strip draws them in.
const byStart = (list: readonly AgentRun[]): AgentRun[] => [...list].sort((x, y) => x.startedAt - y.startedAt)

// --- terminal drawing: the same rows in text.

const ctxBar = (pct: number, width: number): string => {
  const filled = Math.round((width * pct) / 100)
  return '█'.repeat(filled) + '░'.repeat(Math.max(0, width - filled))
}

const STATUS_GLYPH: Record<string, string> = { running: '●', done: '✓', failed: '✗', planned: '◷', idle: '○' }

// --- the main session's row: one AgentRun kept apart from the subagents.

// A fresh row for the main session, counted from `startedAt` (SessionUsage.startedAt).
const newRoot = (startedAt: number): AgentRun => ({
  id: `crew-${ROOT_ID}`,
  type: ROOT_ID,
  role: ROOT_ID,
  description: '',
  model: '',
  status: 'idle',
  startedAt,
  contextTokens: 0,
  contextMax: 0,
  inputTokens: 0,
  outputTokens: 0,
  costUsd: 0,
  steps: 0,
  round: 1,
})

// The live window as the engine measures it (SessionContextUsage): its fill and its size.
const withContext = (r: AgentRun, c: SessionContextUsage): AgentRun => ({
  ...r,
  contextTokens: c.tokens ?? r.contextTokens,
  contextMax: c.window || r.contextMax,
})

// The prompt side, cache reads and writes included, as the status line counts the window.
const inputOf = (u: Usage): number => (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0)

// The row as drawn: its title.
const rootRow = (r: AgentRun | null): AgentRun | null => (r ? { ...r, description: tr().main } : null)

// Drawings kept between redraws, keyed by everything a drawing depends on, so a row
// that did not change is not built again. Two generations: a redraw reuses either, and
// keeps only what it used, so rows no longer shown drop out.
type Memo = { begin: () => void; reset: () => void; get: (key: string, build: () => string) => string }

const makeMemo = (): Memo => {
  let prev = new Map<string, string>()
  let next = new Map<string, string>()
  return {
    begin: () => {
      prev = next
      next = new Map()
    },
    reset: () => {
      prev = new Map()
      next = new Map()
    },
    get: (key, build) => {
      const hit = next.get(key) ?? prev.get(key) ?? build()
      next.set(key, hit)
      return hit
    },
  }
}

// A subagent's thread as last fetched; `version` says which events it was fetched after.
type Thread = { version: number; found: SessionMessage[] | { deny: string } }

// Opens the agents pane, or closes it when it is up; true when it ends up open.
// Moves the pane's window; a pane that cannot be scrolled (no surface, a test)
// still shows what it holds, so a refusal or a throw is let go.
async function scrollPane($: EngineInterface, to: 'start' | 'end'): Promise<void> {
  try {
    await $.ui.scroll({ in: PANE, to })
  } catch {
    // Nothing to move.
  }
}

// A thread opens on its newest message and keeps up with the ones that follow,
// as the pane's end does until the person scrolls away from it.
// The agent whose thread is open ('' for none), kept apart from the panel's state so a row stored for
// any other agent is let go without a read.
let viewingAgent = ''
// Finished subagents (by agent id): a row stored in the conversation of one of these means it was reused.
const finishedAgents = new Set<string>()
// A reused subagent always starts from a new input: a brief (`prompt`) or a message sent to it (`delivery`).
// Its replies and tool results after it finished are not reuse.
const REUSE_DOORS = new Set(['prompt', 'delivery'])
// Per subagent: when an event last showed it at work, and how many of its tool calls are in flight (a
// permission prompt and a long command included). Either holds its row running against the engine's list.
const heardAt = new Map<string, number>()
// Calls are kept one by one, so a call its turn left behind (dropped at the turn's end) cannot take a later one's place.
const inTool = new Map<string, Set<object>>()
const isHeldAt = (at: number) => (agentId: string): boolean =>
  (inTool.get(agentId)?.size ?? 0) > 0 || at - (heardAt.get(agentId) ?? -Infinity) < HOST_GRACE_MS
// Agents whose last turn ended by interruption: the list may still call them at work for a while, so only an
// event of their own (a turn, a step, a tool call, a message or a resume) wakes them, not the list.
const abortedAgents = new Set<string>()
// An event showed the agent at work.
const heard = (agentId: string, at: number): void => {
  heardAt.set(agentId, at)
  abortedAgents.delete(agentId)
}
// An agent whose row was let go: nothing kept for it stays behind, however long the session runs. (The size cap
// folds rows only in the stored copy, which is loaded after `session.start` has cleared all of these.)
const forget = (agentId: string): void => {
  heardAt.delete(agentId)
  inTool.delete(agentId)
  abortedAgents.delete(agentId)
}

async function openThread($: EngineInterface, id: string, agentId: string, refresh: () => void): Promise<void> {
  viewingAgent = agentId
  refresh()
  await update($, panel, prev => ({ ...prev, viewing: id }))
  await scrollPane($, 'end')
}

async function togglePane($: EngineInterface): Promise<boolean> {
  const isOpen = (await $.ui.panes()).some(p => p.id === PANE)
  if (isOpen) {
    await $.ui.close({ id: PANE })
    return false
  }
  const at = await $.clock.now()
  await update($, now, () => at)
  await $.ui.open({ id: PANE, title: tr().pane })
  return true
}

async function autoOpen($: EngineInterface, key: string): Promise<void> {
  const p = await read($, panel)
  if (p.autoOpenedFor === key) return
  await update($, panel, prev => ({ ...prev, autoOpenedFor: key }))
  void $.ui.open({ id: PANE, title: tr().pane })
}

const memo = makeMemo()
// Per agent: how many events changed its thread, and the thread as fetched at some count.
const threadVersion = new Map<string, number>()
const threads = new Map<string, Thread>()
const touchThread = (agentId: string | undefined): void => {
  if (agentId) threadVersion.set(agentId, (threadVersion.get(agentId) ?? 0) + 1)
}

// --- keeping the panel between runs of a session. The engine holds a plugin's state for the process
// only, so a session resumed later would start with an empty panel. A copy of its telemetry (see keep.ts)
// goes to the plugin's store under the session's id, written a moment after the panel's state changes.
// Conversations are not copied: the engine reads them from the transcript.
const SAVE_MS = 2000
const SAVED_KEYS = new Set(['flow', 'agents', 'root', 'panel'])
let sessionId = ''
let saveTimer: Timer | undefined

// Stores `snapshot` and the index. A refusal (the store full of older copies) drops the least recently
// saved other sessions one at a time and tries again; the session's previous copy stays until a new one lands.
async function writeSnapshot($: EngineInterface, snapshot: Snapshot): Promise<void> {
  const bytes = jsonBytes(snapshot)
  const { index, dropped } = touchIndex(await $.store.get(INDEX_KEY), sessionId, bytes)
  for (const id of dropped) await $.store.delete(snapshotKey(id))
  const others = index.slice(1)
  for (;;) {
    try {
      await $.store.set(snapshotKey(sessionId), snapshot)
      await $.store.set(INDEX_KEY, [index[0], ...others])
      return
    } catch (err) {
      const oldest = others.pop()
      if (!oldest) throw err
      await $.store.delete(snapshotKey(oldest.id))
    }
  }
}

// Copies left behind by an index that lost them (a write cut short, an older version): let go, so they
// never count against the store's cap unseen.
async function sweepStore($: EngineInterface): Promise<void> {
  const known = new Set(readIndex(await $.store.get(INDEX_KEY)).map(e => snapshotKey(e.id)))
  for (const key of await $.store.keys()) if (key.startsWith('session:') && !known.has(key)) await $.store.delete(key)
}

// A session opened again goes first in the index, so one in use is the last to be dropped, however old.
async function promoteSession($: EngineInterface): Promise<void> {
  const index = promote(await $.store.get(INDEX_KEY), sessionId)
  if (index) await $.store.set(INDEX_KEY, index)
}

// Copies of sessions the desktop app has archived are let go at once (see archive.ts); the open session's never.
const ARCHIVE_SCAN_MS = 5 * 60_000
let archiveTimer: Timer | undefined
let isScanning = false
async function discardArchived($: EngineInterface): Promise<void> {
  if (isScanning) return
  isScanning = true
  try {
    const roots = recordRoots({
      LOCALAPPDATA: await $.env.get('LOCALAPPDATA'),
      APPDATA: await $.env.get('APPDATA'),
      HOME: await $.env.get('HOME'),
      USERPROFILE: await $.env.get('USERPROFILE'),
    })
    const archived = await scanArchived($, roots)
    archived.delete(sessionId)
    if (archived.size === 0) return
    const index = readIndex(await $.store.get(INDEX_KEY))
    const kept = index.filter(e => !archived.has(e.id))
    for (const e of index) if (archived.has(e.id)) await $.store.delete(snapshotKey(e.id))
    if (kept.length !== index.length) await $.store.set(INDEX_KEY, kept)
  } catch {
    // Tried again at the next scan.
  } finally {
    isScanning = false
  }
}

async function saveSnapshot($: EngineInterface): Promise<void> {
  saveTimer = undefined
  if (!sessionId) return
  try {
    const p: Panel = await read($, panel)
    const snapshot: Snapshot = {
      shape: 2,
      savedAt: await $.clock.now(),
      flow: await read($, flow),
      agents: await read($, agents),
      root: await read($, root),
      panel: { isCompact: p.isCompact, viewing: p.viewing ?? '' },
    }
    // A session with nothing on its panel takes no place in the store, so it never pushes a busy one out.
    if (!hasTelemetry(snapshot)) return
    await writeSnapshot($, fitSnapshot(snapshot))
  } catch {
    // The store is a convenience: a refusal leaves the panel, and the previous copy, as they are.
  }
}

const scheduleSave = ($: EngineInterface): void => {
  if (sessionId && !saveTimer) saveTimer = $.clock.after(SAVE_MS, () => void saveSnapshot($))
}

// The stored copy of this session, if any, loaded only into an empty panel (a hot reload keeps the live
// state, which is newer than the copy).
async function loadSnapshot($: EngineInterface): Promise<void> {
  if (!sessionId) return
  let snapshot: Snapshot | undefined
  try {
    snapshot = reviveSnapshot(await $.store.get(snapshotKey(sessionId)))
  } catch {
    return
  }
  if (!snapshot) return
  const isEmpty = (await read($, agents)).length === 0 && (await read($, flow)) === null && (await read($, root)) === null
  if (!isEmpty) return
  await update($, flow, () => snapshot.flow)
  await update($, agents, () => snapshot.agents)
  await update($, root, () => snapshot.root)
  await update($, panel, prev => ({ ...prev, ...snapshot.panel }))
}

// The clock ticks only while something runs, for the elapsed times. It is cancelled when nothing does
// and started again by the event that starts work. A subagent reused after it finished is noticed by
// the rows its conversation then stores (`session.append`) and by its turn, spawn and message events,
// not by polling.
const FAST_MS = 1000
// The desktop's drawings count the seconds themselves (see `clock`): there the clock only redraws them once a minute.
const DESKTOP_MS = 60_000
let ticker: { ms: number; timer: Timer } | undefined
// The surfaces that drew the panel this session; any but the desktop writes its times as text.
const paneSurfaces = new Set<string>()

const isBusy = async ($: EngineInterface): Promise<boolean> =>
  (await read($, agents)).some(a => a.status === 'running') || (await read($, root))?.status === 'running'

// Reads the engine's list every HOST_MS while a subagent's row is running, and once a moment after a
// subagent's turn ends (`recheck`); never while nothing runs.
let hostTimer: Timer | undefined
let recheckTimer: Timer | undefined

async function syncTicker($: EngineInterface): Promise<void> {
  const isAgentBusy = (await read($, agents)).some(a => a.status === 'running')
  if (isAgentBusy && !hostTimer) hostTimer = $.clock.every(HOST_MS, () => void reconcileHost($))
  if (!isAgentBusy && hostTimer) {
    hostTimer.cancel()
    hostTimer = undefined
  }
  const isDesktop = paneSurfaces.size > 0 && [...paneSurfaces].every(s => s === 'desktop')
  const ms = isAgentBusy || (await read($, root))?.status === 'running' ? (isDesktop ? DESKTOP_MS : FAST_MS) : 0
  if (ticker?.ms === ms) return
  ticker?.timer.cancel()
  ticker = ms ? { ms, timer: $.clock.every(ms, () => void tick($)) } : undefined
}

// The engine's list, or nothing from a host without one.
async function hostAgents($: EngineInterface): Promise<AgentInfo[] | undefined> {
  try {
    const listed = await $.agent.list()
    return Array.isArray(listed) ? listed : undefined
  } catch {
    return undefined
  }
}

// The rows settled against the engine's list (see `settle`), and a row for each agent the list has at work
// that has none (a teammate never: its status may be stale). Nothing is written when nothing changed. A read
// asked for while one is under way is not dropped: one more pass runs after it, with the list as it is then.
let isReconciling = false
let isReconcileDue = false
async function reconcileHost($: EngineInterface): Promise<void> {
  if (isReconciling) {
    isReconcileDue = true
    return
  }
  isReconciling = true
  try {
    do {
      isReconcileDue = false
      try {
        await reconcilePass($)
      } catch {
        // A refused read or write leaves the rows as they were; a pass asked for meanwhile still runs.
      }
    } while (isReconcileDue)
  } finally {
    isReconciling = false
    isReconcileDue = false
  }
}

async function reconcilePass($: EngineInterface): Promise<void> {
  const host = await hostAgents($)
  if (!host) return
  const at = await $.clock.now()
  const isHeld = isHeldAt(at)
  const isWakeable = (agentId: string) => !abortedAgents.has(agentId)
  const apply = (list: AgentRun[]): AgentRun[] => {
    const settled = settle(list, host, at, isHeld, isWakeable)
    const missing = trusted(host).filter(h => isHostWorking(h.status) && !list.some(a => a.agentId === h.id))
    return missing.length ? [...settled, ...missing.map(h => newRun(h.id, at, h))] : settled
  }
  const list = await read($, agents)
  if (apply(list) === list) return
  const next = await update($, agents, apply)
  for (const a of next) {
    if (!a.agentId) continue
    if (a.status === 'running') finishedAgents.delete(a.agentId)
    else finishedAgents.add(a.agentId)
  }
  await update($, now, () => at)
  await syncTicker($)
}

// A subagent's turn ended: the list is read again a moment later, as it may not have caught up yet (a loop
// the engine holds on its background work shows `waiting` only after the turn's end). A burst of ends reads it
// once, after the last of them: one timer, put off while ends keep coming.
const RECHECK_MS = HOST_GRACE_MS + 500
let recheckDue = 0
function recheck($: EngineInterface, at: number): void {
  recheckDue = at + RECHECK_MS
  if (recheckTimer) return
  const wait = (ms: number): void => {
    recheckTimer = $.clock.after(ms, async () => {
      const t = await $.clock.now()
      if (t < recheckDue) return wait(recheckDue - t)
      recheckTimer = undefined
      await reconcileHost($)
    })
  }
  wait(RECHECK_MS)
}

// Ticks the running clocks (agents', and the main session's mid-turn).
async function tick($: EngineInterface): Promise<void> {
  const at = await $.clock.now()
  if (await isBusy($)) await update($, now, () => at)
  await syncTicker($)
}

// The band's drawing as last made. While its inputs stand it is the same string, so the engine does not
// load it again; a changed input draws it anew, from the clock at that time (see `barMotionCss`).
let band: { key: string; source: string } | undefined
const bandDrawing = (f: Flow, width: number, isWorking: boolean, at: number): string => {
  const key = JSON.stringify([f, width, isWorking])
  if (band?.key !== key) band = { key, source: rowSvg(f, width, isWorking, at) }
  return band.source
}

// The time for the band's phase; a host with no clock answers with the process's.
const bandClock = async ($: EngineInterface): Promise<number> => {
  try {
    return await $.clock.now()
  } catch {
    return Date.now()
  }
}

// A subagent at work with no row (dropped by an older version, folded out of a large stored copy, or
// spawned before the panel loaded) gets one again, running, so its reuse shows. Its description and type
// come from the engine's agent list. A loop the list does not name (the engine's own forks for compaction or
// memory, which carry ids no list names) is no subagent and gets none; a host with no list names none, and
// the row is then named from its task. True when a row was added.
async function adoptAgent($: EngineInterface, agentId: string, at: number, prompt?: string): Promise<boolean> {
  if ((await read($, agents)).some(a => a.agentId === agentId)) return false
  const host = await hostAgents($)
  const info = host?.find(l => l.id === agentId)
  if (host && !info) return false
  const run = newRun(agentId, at, info, prompt)
  await update($, agents, list => (list.some(a => a.agentId === agentId) ? list : [...list, run]))
  finishedAgents.delete(agentId)
  heard(agentId, at)
  return true
}

// A running row for an agent that had none, named from the engine's list or, without it, from its task.
const newRun = (agentId: string, at: number, info?: { description?: string; type?: string; name?: string }, prompt?: string): AgentRun => {
  const type = info?.type || 'general-purpose'
  return {
    id: agentId,
    agentId,
    type,
    role: roleOfSpawn(type, prompt ?? ''),
    description: info?.description || info?.name || taskTitle({ prompt }) || agentId,
    model: '',
    status: 'running',
    startedAt: at,
    contextTokens: 0,
    contextMax: 0,
    inputTokens: 0,
    outputTokens: 0,
    costUsd: 0,
    steps: 0,
    round: 1,
  }
}

// CALIBRATION (dev build only, removed before release): what the desktop pane reports as it scrolls, next
// to the height the panel drew, so its scroll unit can be measured. Kept under `calibration` in the store.
let lastDrawn: { gridH: number; offset: number; bodyRows: number; columns: number } | undefined
const samples: unknown[] = []
async function sample($: EngineInterface, kind: string, data: Record<string, unknown>): Promise<void> {
  samples.push({ kind, at: await $.clock.now(), ...data, drawn: lastDrawn })
  if (samples.length > 60) samples.splice(0, samples.length - 60)
  try {
    await $.store.set('calibration', samples)
  } catch {
    // Not needed for the panel.
  }
}

export const register: Register = (on, options) => {
  on('ui.scroll', async ($, e, next) => {
    const moved = await next(e)
    const s = e as unknown as { requestId?: string; offset: number; by: number; bodyRows: number; contentRows: number; origin: { kind: string } }
    if (s.requestId === PANE) void sample($, 'scroll', { offset: s.offset, by: s.by, bodyRows: s.bodyRows, contentRows: s.contentRows, origin: s.origin.kind, answered: moved })
    return moved
  })

  on('session.start', async ($, e, next) => {
    const started = await next(e)
    // A reload starts from nothing: no timer of the old module, no drawing kept.
    ticker?.timer.cancel()
    ticker = undefined
    hostTimer?.cancel()
    hostTimer = undefined
    recheckTimer?.cancel()
    recheckTimer = undefined
    heardAt.clear()
    inTool.clear()
    abortedAgents.clear()
    memo.reset()
    threads.clear()
    paneSurfaces.clear()
    band = undefined
    saveTimer?.cancel()
    saveTimer = undefined
    try {
      sessionId = await $.session.id()
    } catch {
      sessionId = ''
    }
    await loadSnapshot($)
    try {
      await promoteSession($)
      await sweepStore($)
    } catch {
      // A store that cannot be listed is swept next time.
    }
    archiveTimer?.cancel()
    resetArchiveScan()
    void discardArchived($)
    archiveTimer = $.clock.every(ARCHIVE_SCAN_MS, () => void discardArchived($))
    // What the panel's state says now: finished subagents and the open thread, for the hooks that mirror them.
    const kept = await read($, agents)
    finishedAgents.clear()
    for (const a of kept) if (a.agentId && a.status !== 'running') finishedAgents.add(a.agentId)
    const open = (await read($, panel)).viewing
    viewingAgent = kept.find(a => a.id === open)?.agentId ?? ''
    await $.tool.register({
      name: 'progress',
      description:
        'Report multi-agent flow progress (a /savvy-flow run or any orchestrated plan) to the progress bar above the prompt and the agents panel. ' +
        'Call it after presenting the plan (title, total, tasks, phase "delegate"), each time a task is accepted (done), ' +
        'when switching phase or re-planning (tasks), and once at the end with finished: true. Fields left out keep their previous value. ' +
        'For the main session only: a call from a subagent is ignored (workers report with `step`).',
      inputSchema: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'Short name of the overall task, a few words.' },
          total: { type: 'integer', minimum: 0, description: 'Number of planned worker tasks.' },
          done: { type: 'integer', minimum: 0, description: 'Number of tasks accepted after review.' },
          phase: { type: 'string', enum: [...PHASES] },
          finished: { type: 'boolean', description: 'True once the flow is closed.' },
          tasks: {
            type: 'array',
            description:
              'The planned worker tasks in order, numbered from 1. Each title must equal the Agent tool `description` the task will be delegated with, so the panel can match runs to tasks.',
            items: {
              type: 'object',
              properties: {
                title: { type: 'string', description: 'A few words; reused verbatim as the Agent description.' },
                tier: { type: 'string', enum: [...TIERS] },
                after: { type: 'array', items: { type: 'integer' }, description: 'Numbers of the tasks this one waits for.' },
              },
              required: ['title', 'tier'],
            },
          },
        },
      },
    })
    await $.tool.register({
      name: 'step',
      description:
        'For subagents: report progress on your own task to the agents panel. ' +
        'Right after reading the brief, call it with `total` (your plan in 3-8 steps) and `done: 0`; ' +
        'call it again as each step finishes. Cheap and silent: it only draws a bar.',
      inputSchema: {
        type: 'object',
        properties: {
          done: { type: 'integer', minimum: 0, description: 'Steps finished so far.' },
          total: { type: 'integer', minimum: 1, description: 'Steps planned; may change if the plan changes.' },
          note: { type: 'string', description: 'The step in progress, a few words.' },
        },
        required: ['done'],
      },
      // In every agent's tool list, not behind ToolSearch: workers do not go looking for it.
      isDeferred: false,
    })
    await $.command.register({
      name: COMMAND,
      description: 'Show or hide the crew panel: the main session plus running, finished and planned subagents, with model, context, cost and time',
      argumentHint: 'open',
    })

    // The main session's row: when the session began, and its live window, as the
    // status line has them (SessionUsage). A reload keeps the counts already made.
    const at = await $.clock.now()
    let usage: SessionUsage | undefined
    try {
      usage = await $.session.usage()
    } catch {
      // No figures from this host: count from now, the window filled in by the first measure or step.
    }
    await update($, root, prev => {
      const base = prev ?? newRoot(usage?.startedAt ?? at)
      const dated = usage ? { ...base, startedAt: usage.startedAt } : base
      return usage ? withContext(dated, usage.context) : dated
    })

    // What the engine has at work now: a reload or a resume finds its agents as they stand.
    await reconcileHost($)
    await syncTicker($)
    // Once per session: a hot reload after the person closed the panel does not reopen it.
    if (options.openAtStart !== 'off') await autoOpen($, 'session-start')
    return started
  })

  on('command.run', { command: COMMAND }, async ($, e) => {
    // `/crew open` opens the panel, or brings it forward from behind another tab, without toggling it.
    if ((e.args ?? '').trim() === 'open') {
      const at = await $.clock.now()
      await update($, now, () => at)
      await $.ui.open({ id: PANE, title: tr().pane })
      return { text: tr().opened }
    }
    const isOpen = await togglePane($)
    return { text: isOpen ? tr().opened : tr().closed }
  })

  // A subagent's tool call: while it is in flight (its permission prompt, a long command) the agent is at work,
  // whatever the engine's list says. A call from a finished agent means it is at work again: its row is running,
  // first under Running. Only those read the state; every other call is let go without a read.
  on('tool.call', async ($, e, next) => {
    const agentId = e.agentId
    if (!agentId) return next(e)
    const call = {}
    const calls = inTool.get(agentId) ?? new Set<object>()
    calls.add(call)
    inTool.set(agentId, calls)
    try {
      if (finishedAgents.has(agentId)) {
        finishedAgents.delete(agentId)
        const at = await $.clock.now()
        heard(agentId, at)
        if (!(await adoptAgent($, agentId, at))) await update($, agents, list => renew(list, agentId, at))
        await update($, now, () => at)
        await syncTicker($)
      }
      return await next(e)
    } finally {
      const left = inTool.get(agentId)
      left?.delete(call)
      if (left?.size === 0) inTool.delete(agentId)
    }
  })

  on('tool.call', { tool: TOOL }, async ($, e) => {
    // The flow is the main session's: a call from a worker's loop carries its agentId
    // and changes nothing, or any subagent could rename, finish or reset the flow.
    if (e.agentId) return { result: 'ignored: only the main session reports the flow' }
    const input = e as unknown as ProgressInput
    const prev = await read($, flow)
    if (isNewFlow(prev, input) && input.title !== undefined) {
      // A new flow starts with a clean list; agents still running stay. What was kept for the rows let go goes too.
      const before = await read($, agents)
      const kept = await update($, agents, list => list.filter(a => a.status === 'running'))
      const left = new Set(kept.map(a => a.agentId))
      for (const a of before) if (a.agentId && !left.has(a.agentId)) forget(a.agentId)
      await syncTicker($)
    }
    const next = await update($, flow, p => merge(p, input))
    if (next && input.tasks?.length) await autoOpen($, next.title)
    return { result: `ok: ${label(withWorking(next ?? blank(), await read($, agents)))}` }
  })

  // A worker's own progress: the call runs in the worker's loop, so agentId names it.
  on('tool.call', { tool: STEP_TOOL }, async ($, e) => {
    const input = e as unknown as { done?: number; total?: number; note?: string }
    const agentId = e.agentId
    if (!agentId) return { result: 'ignored: only subagents report steps' }
    let matched = false
    await update($, agents, list =>
      list.map(a => {
        if (a.agentId !== agentId) return a
        matched = true
        const total = Math.max(0, Math.round(input.total ?? a.stepTotal ?? 0))
        const done = Math.max(0, Math.round(input.done ?? a.stepDone ?? 0))
        return { ...a, stepTotal: total, stepDone: total ? Math.min(total, done) : done, stepNote: input.note?.trim() || undefined }
      }),
    )
    return { result: matched ? 'ok' : `ignored: no panel row for agent ${agentId}` }
  })

  // Safety net: a savvy worker's launch puts up the band, in its delegate phase, even if the orchestrator forgets
  // to report. Its running count is the rows' (`withWorking`), not a count of Agent calls in flight: a background
  // call answers as soon as its agent starts, and the count read 0 while the agent worked.
  on('tool.call', { tool: 'Agent' }, async ($, e, next) => {
    const type = String(e.subagent_type ?? '')
    if (!type.startsWith('savvy-')) return next(e)

    await update($, flow, prev => {
      const base = prev && !prev.isFinished ? { ...blank(), ...prev } : blank()
      return { ...base, phase: base.phase === 'plan' ? 'delegate' : base.phase }
    })
    return next(e)
  })

  // A message to a finished subagent resumes it with a new task: its row is renewed
  // before the send, as a resumed run may end before the call answers.
  on('tool.call', { tool: 'SendMessage' }, async ($, e, next) => {
    const input = e as unknown as { to?: unknown; summary?: string; message?: string }
    const to = typeof input.to === 'string' ? input.to.replace(/\s*\[[^\]]*\]$/, '').trim() : ''
    const list = await read($, agents)
    if (!to || !list.some(a => a.agentId && a.status !== 'running')) return next(e)
    let id = list.some(a => a.agentId === to) ? to : undefined
    if (!id) {
      try {
        id = (await $.agent.list()).find(l => l.id === to || l.name === to)?.id
      } catch {
        // No agent list from this host: the resume's own spawn renews the row.
      }
    }
    const row = id ? list.find(a => a.agentId === id) : undefined
    if (!row || row.status === 'running') return next(e)
    const at = await $.clock.now()
    finishedAgents.delete(row.agentId as string)
    heard(row.agentId as string, at)
    await update($, agents, rows => renew(rows, row.agentId as string, at, { summary: input.summary, prompt: input.message }))
    await update($, now, () => at)
    await syncTicker($)
    const sent = await next(e)
    // Refused, nothing resumed: the row is as it was.
    if (sent.deny !== undefined) {
      await update($, agents, rows => rows.map(a => (a.id === row.id && a.status === 'running' ? row : a)))
      await syncTicker($)
    }
    return sent
  })

  on('agent.spawn', async ($, e, next) => {
    // A resume renews its row before the run starts, as the run may end before the
    // spawn answers; a refused resume leaves it as it was.
    const resumed = e.resume?.agentId
    const before = resumed ? (await read($, agents)).find(a => a.agentId === resumed) : undefined
    if (resumed && before) {
      const at = await $.clock.now()
      finishedAgents.delete(resumed)
      heard(resumed, at)
      await update($, agents, list => renew(list, resumed, at, { prompt: e.prompt }))
      await update($, now, () => at)
      await syncTicker($)
      const started = await next(e)
      if (started.deny !== undefined) {
        await update($, agents, list => list.map(a => (a.id === before.id && a.status === 'running' && before.status !== 'running' ? before : a)))
        await syncTicker($)
      }
      return started
    }
    if (resumed) {
      const started = await next(e)
      if (started.deny === undefined) {
        await adoptAgent($, resumed, await $.clock.now(), e.prompt)
        await syncTicker($)
      }
      return started
    }

    const isUnbriefed = e.subagentType.startsWith('savvy-') && !e.prompt.includes(STEP_TOOL)
    const started = await next(isUnbriefed ? { ...e, prompt: e.prompt + STEP_BRIEF } : e)
    if (started.deny !== undefined) return started

    const at = await $.clock.now()
    await update($, agents, list => {
      const round = 1 + list.filter(a => norm(a.description) === norm(e.description) && e.description).length
      const run: AgentRun = {
        id: started.agentId ?? e.tool_use_id,
        agentId: started.agentId,
        type: e.subagentType,
        role: roleOfSpawn(e.subagentType, e.prompt),
        description: e.description,
        model: started.model,
        status: 'running',
        startedAt: at,
        contextTokens: 0,
        contextMax: windowOf(started.model),
        inputTokens: 0,
        outputTokens: 0,
        costUsd: 0,
        steps: 0,
        round,
      }
      // Every row is kept: a cap dropped the oldest ones, their totals with them, and a reused one never showed running.
      return [...list.filter(a => a.id !== run.id), run]
    })
    if (started.agentId) {
      finishedAgents.delete(started.agentId)
      heard(started.agentId, at)
    }
    await update($, now, () => at)
    await syncTicker($)
    if (e.subagentType.startsWith('savvy-')) {
      const f = await read($, flow)
      await autoOpen($, f && !f.isFinished ? f.title : 'savvy-flow')
    } else if (options.autoOpen === 'any') {
      await autoOpen($, 'any-agent')
    }
    return started
  })

  // A turn starts: the main loop's row walks while it runs, and a subagent's finished
  // row, its agent reused, is running again.
  on('turn.start', async ($, e, next) => {
    const started = await next(e)
    const agentId = e.agentId
    const at = await $.clock.now()
    if (agentId !== undefined) heard(agentId, at)
    if (agentId === undefined) {
      await update($, root, (prev): AgentRun => ({ ...(prev ?? newRoot(at)), status: 'running' }))
      await update($, now, () => at)
      await syncTicker($)
    } else if (await adoptAgent($, agentId, at, e.text)) {
      await update($, now, () => at)
      await syncTicker($)
    } else if ((await read($, agents)).some(a => a.agentId === agentId && a.status !== 'running')) {
      finishedAgents.delete(agentId)
      await update($, agents, list => renew(list, agentId, at, { prompt: e.text }))
      await update($, now, () => at)
      await syncTicker($)
    }
    return started
  })

  // Each model request: live context, tokens and cost, of a subagent or of the main loop.
  on('turn.step', async function* ($, e, next) {
    const result = yield* next(e)
    const agentId = e.agentId
    const usage = result.usage
    if (!usage) return result

    if (!agentId) {
      const model = usage.model || e.model
      const at = await $.clock.now()
      await update($, root, prev => {
        const r = prev ?? newRoot(at)
        return {
          ...r,
          model,
          effort: typeof e.effort === 'string' ? e.effort : r.effort,
          // The input side, as the status line counts the window (SessionContextUsage.tokens).
          contextTokens: inputOf(usage),
          contextMax: r.contextMax || windowOf(model),
          inputTokens: (r.inputTokens || 0) + inputOf(usage),
          outputTokens: (r.outputTokens || 0) + (usage.output_tokens || 0),
          rate: sampled(r, at, usage.output_tokens || 0),
          costUsd: r.costUsd + costOf(model, usage, true),
          steps: r.steps + 1,
        }
      })
      await update($, now, () => at)
      return result
    }

    const model = usage.model || e.model
    const at = await $.clock.now()
    heard(agentId, at)
    await adoptAgent($, agentId, at)
    // A step of a finished agent whose turn's start went unheard: running again, first under Running, as a
    // turn's start would have put it.
    if (finishedAgents.has(agentId)) {
      finishedAgents.delete(agentId)
      await update($, agents, list => renew(list, agentId, at))
    }
    await update($, agents, list =>
      list.map((a): AgentRun =>
        a.agentId !== agentId
          ? a
          : {
              ...a,
              model,
              effort: typeof e.effort === 'string' ? e.effort : a.effort,
              status: 'running',
              endedAt: undefined,
              contextTokens: inputOf(usage) + (usage.output_tokens || 0),
              contextMax: windowOf(model),
              inputTokens: (a.inputTokens || 0) + inputOf(usage),
              outputTokens: (a.outputTokens || 0) + (usage.output_tokens || 0),
              rate: sampled(a, at, usage.output_tokens || 0),
              costUsd: a.costUsd + costOf(model, usage, true),
              steps: a.steps + 1,
            },
      ),
    )
    await update($, now, () => at)
    await syncTicker($)
    return result
  })

  // Each row a subagent's conversation keeps (its reply, a tool call's result, a message sent to it):
  // `next` answers once the row is stored, so the refetch then sees it. A row of a finished subagent
  // means it was reused: its row is running again. Only the thread being viewed redraws; any other
  // agent's rows are let go without a state read.
  on('session.append', async ($, e, next) => {
    const stored = await next(e)
    const agentId = e.agentId
    if (!agentId || stored.deny !== undefined) return stored
    // A new input for an agent that is finished, or that has no row: it is at work again. Only these doors
    // read the state; every other row is let go without one.
    if (REUSE_DOORS.has(e.door) && (finishedAgents.has(agentId) || !(await read($, agents)).some(a => a.agentId === agentId && a.status === 'running'))) {
      finishedAgents.delete(agentId)
      const at = await $.clock.now()
      heard(agentId, at)
      // The row carries the new task's brief.
      const content = e.message.content as unknown
      const text = Array.isArray(content) ? content.map(b => (b as { text?: unknown }).text).find(t => typeof t === 'string') : content
      const prompt = typeof text === 'string' ? text : undefined
      if (!(await adoptAgent($, agentId, at, prompt))) await update($, agents, list => renew(list, agentId, at, { prompt }))
      await update($, now, () => at)
      await syncTicker($)
    }
    if (agentId === viewingAgent) {
      touchThread(agentId)
      await update($, threadRows, n => n + 1)
    }
    return stored
  })

  on('turn.complete', async ($, e, next) => {
    const agentId = e.agentId
    if (agentId) {
      const at = await $.clock.now()
      touchThread(agentId)
      // A turn ended, but the engine may hold the agent's loop on work it owns (a background command, an Agent
      // call, a plan's approval): it is still at work, and its row stays running until the list says it ended.
      // Not for a teammate, whose listed status may be stale, nor after an interruption.
      const host = e.reason === 'aborted' ? undefined : (await hostAgents($))?.find(h => h.id === agentId)
      const isHeld = host !== undefined && !isTeammate(host) && host.status === 'waiting'
      // The turn is over: a tool call it left unanswered (a permission prompt cancelled) no longer holds the row.
      inTool.delete(agentId)
      if (isHeld) heard(agentId, at)
      else finishedAgents.add(agentId)
      // An interrupted run is woken by an event of its own, not by a list that may not have caught up.
      if (e.reason === 'aborted') abortedAgents.add(agentId)
      // Its conversation is read only while its thread is open (the render keeps that copy); a row follows its events alone.
      await update($, agents, list =>
        list.map((a): AgentRun => {
          if (a.agentId !== agentId) return a
          // A run whose steps went unseen still gets the turn's own sum, added to the
          // turns before it when the agent was reused.
          const fallback = a.steps === 0 && e.usage
          return {
            ...a,
            ...(isHeld
              ? {}
              : e.reason === 'answer'
                ? { status: 'done' as AgentRun['status'], endedAt: at, failReason: undefined }
                : {
                    status: 'failed' as AgentRun['status'],
                    endedAt: at,
                    failReason: failReasonOf(e.reason, e.answer, e.reason === 'refusal' ? e.refusal : undefined),
                  }),
            ...(fallback && e.usage
              ? {
                  model: e.usage.model || a.model,
                  inputTokens: (a.inputTokens || 0) + inputOf(e.usage),
                  outputTokens: (a.outputTokens || 0) + (e.usage.output_tokens || 0),
                  costUsd: a.costUsd + costOf(e.usage.model || a.model, e.usage, false),
                }
              : {}),
          }
        }),
      )
      await update($, now, () => at)
      await syncTicker($)
      recheck($, at)
    } else {
      // The main loop's turn ended: its row rests until the next prompt.
      const at = await $.clock.now()
      await update($, root, (prev): AgentRun => ({ ...(prev ?? newRoot(at)), status: 'idle' }))
      await update($, now, () => at)
      await syncTicker($)
    }
    // A turn is over: write the copy now rather than after the usual wait, as the process may end next.
    saveTimer?.cancel()
    await saveSnapshot($)
    return next(e)
  })

  // Every change to the panel's state is copied to the store a moment later.
  on('state.set', { plugin: 'the-crew' }, async ($, e, next) => {
    const set = await next(e)
    if (SAVED_KEYS.has(e.key)) scheduleSave($)
    return set
  })

  // The engine's own measure of the main session after each main-thread turn
  // (SessionMeasureInput): its live window's fill and size replace the step's estimate.
  on('session.measure', async ($, e, next) => {
    const measured = await next(e)
    const at = await $.clock.now()
    await update($, root, prev => withContext(prev ?? newRoot(at), e.context))
    return measured
  })

  // Scrolled back down to a thread's end, the pane follows it again.
  on('ui.scroll', { component: 'Pane', requestId: PANE }, async ($, e, next) => {
    const moved = await next(e)
    const isAtEnd = e.offset >= e.contentRows - e.bodyRows
    if (!moved.deny && e.origin.kind === 'person' && e.by > 0 && isAtEnd && (await read($, panel)).viewing) {
      void scrollPane($, 'end')
    }
    return moved
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const s = tr()
    const ui = $.ui.resolve(e)
    const { Box, Text, Button } = ui
    const list = await read($, agents)
    const f = await read($, flow)
    const p: Panel = await read($, panel)
    // The main session's row, pinned first; absent only before the session started.
    const main = rootRow(await read($, root))
    // A thread is not redrawn by the clock: it reads the time off the clock once, and not from the ticking `now`.
    const isDesktop = e.surface === 'desktop' && 'Svg' in ui
    if (!paneSurfaces.has(e.surface)) {
      paneSurfaces.add(e.surface)
      await syncTicker($)
    }
    const isThread = isDesktop && Boolean(p.viewing && list.find(a => a.id === p.viewing)?.agentId)
    const at = Math.max(isThread ? await $.clock.now() : await read($, now), ...list.map(a => a.startedAt), main?.startedAt ?? 0, 0)
    // While anything runs, the desktop draws each running time from the clock now, to count on by itself;
    // such a drawing is kept for the minute, as the panel's `now` moves only once a minute there.
    const isBusyNow = list.some(a => a.status === 'running') || main?.status === 'running'
    const clockAt = isDesktop && isBusyNow ? Math.max(at, await $.clock.now()) : at
    const minute = Math.floor(clockAt / DESKTOP_MS)
    const isTicking = (a: AgentRun) => isDesktop && isBusyNow && a.endedAt === undefined
    memo.begin()
    if (!isThread) threads.clear()
    // A drawing is rebuilt only when what it shows changed: a run that ended no longer depends on the time.
    const rowKey = (W: number, a: AgentRun, titled: boolean) =>
      JSON.stringify([W, titled, a, isTicking(a) ? `m${minute}` : a.endedAt === undefined ? at : 0])
    const agentDrawing = (W: number, a: AgentRun, titled = true) =>
      memo.get(`a${rowKey(W, a, titled)}`, () => agentSvg(W, a, isTicking(a) ? clockAt : at, titled, isTicking(a)))
    const crabDrawing = (a: AgentRun) => memo.get(`c${JSON.stringify([costumeOf(a), a.status])}`, () => agentCrabSvg(a))
    const markDrawing = (a: AgentRun) => memo.get(`k${JSON.stringify([roleOf(a), a.status])}`, () => agentMarkSvg(a))

    const running = list.filter(a => a.status === 'running').reverse()
    const finished = list.filter(a => a.status !== 'running').reverse()
    const planned = plannedOf(f, list)
    const everyone = main ? [main, ...list] : list
    const t = totals(everyone, at)
    // The pane's title says "Agents"; inside, only the flow's own name.
    const title = f && !f.isFinished ? f.title : ''

    const toggleCompact = (
      <Button
        key="compact"
        label={p.isCompact ? s.expand : s.collapse}
        plain
        onPress={() => update($, panel, prev => ({ ...prev, isCompact: !prev.isCompact }))}
      />
    )
    const toggleCost = (
      <Button
        key="cost"
        label={`${p.isCostOpen ? '▾' : '▸'} ${s.costByRole}`}
        plain
        onPress={() => update($, panel, prev => ({ ...prev, isCostOpen: !prev.isCostOpen }))}
      />
    )
    const breakdown = p.isCostOpen ? costByRole(everyone) : []
    // The finished section: the runs that stand out, each as its own row, then a strip of the rest.
    const overview = finished.length > 0 ? overviewOf(finished, at) : null
    const standouts = overview ? [...overview.rows, ...overview.highlights.map(hl => hl.a)] : []
    const rest = byStart(finished.filter(a => !standouts.includes(a)))
    // First in the finished section: subagent usage over the chosen window, running ones included.
    // The chart ends at the time it is drawn, not at the panel's last tick: idle, that tick may be hours old.
    // Up to the next whole minute, so the drawing is reused within a minute and a run started now stays in it.
    const usageAt = finished.length > 0 ? Math.ceil(Math.max(at, await $.clock.now()) / 60_000) * 60_000 : at
    const usageMode: UsageWindow = p.usage ?? 'day'
    const usageBack = usageMode === 'total' ? 0 : (p.usageBack ?? 0)
    // Earlier pages back only while a subagent started before the window shown.
    const firstStart = Math.min(Infinity, ...list.filter(a => !isFolded(a)).map(a => a.startedAt))
    const hasEarlier = usageMode !== 'total' && usageAt - (usageBack + 1) * USAGE_COLS[usageMode][0] > firstStart
    const usageControls =
      finished.length > 0 ? (
        <Box key="usage-controls" flexDirection="row" gap={2}>
          {(['day', 'week', 'total'] as const).map(m => (
            <Button
              key={`usage-${m}`}
              label={m === usageMode ? `[${s[m]}]` : s[m]}
              plain
              onPress={() => update($, panel, prev => ({ ...prev, usage: m, usageBack: 0 }))}
            />
          ))}
          {hasEarlier && (
            <Button key="usage-earlier" label={s.earlier} plain onPress={() => update($, panel, prev => ({ ...prev, usageBack: (prev.usageBack ?? 0) + 1 }))} />
          )}
          {usageBack > 0 && (
            <Button key="usage-later" label={s.later} plain onPress={() => update($, panel, prev => ({ ...prev, usageBack: Math.max(0, (prev.usageBack ?? 0) - 1) }))} />
          )}
        </Box>
      ) : null
    // The types in the window, as many as ran, in the chart's colours.
    const usageLegend = (u: UsageChart) => (
      <Text key="usage-legend" wrap="wrap">
        {u.types.map((t, i) => (
          <Text key={`lg-${t.role}`}>
            {i ? '  ' : ''}
            <Text color={t.color}>■</Text>
            <Text dimColor>{` ${tierWord(t.role)} ${t.runs}`}</Text>
          </Text>
        ))}
      </Text>
    )
    const crew = crewStats(list, at)
    const costLines = breakdown.map((g, i) => (
      <Text key={`cost-${i}`} dimColor wrap="truncate-end">
        {`  ${costLine(g, t.cost)}`}
      </Text>
    ))
    const controls = (
      <Box key="controls" flexDirection="row" gap={2}>
        {toggleCompact}
        {toggleCost}
      </Box>
    )
    const isEmpty = list.length === 0 && planned.length === 0
    const summary = headerLines(headerRows(t, sessionRate(everyone, at), averageRate(t), false, crew)).join('; ')

    if (e.surface === 'desktop' && 'Svg' in ui) {
      const { Svg, Markdown } = ui
      const W = Math.max(240, Math.min(900, (e.props.bodyColumns || 40) * 8 - 8 - PANE_GUTTER))
      const tc = isBusyNow ? totals(everyone, clockAt) : t
      const rate = sessionRate(everyone, clockAt)
      const avg = averageRate(tc)
      const crewNow = isBusyNow ? crewStats(list, clockAt) : crew
      const header = memo.get(
        `h${JSON.stringify([W, title, tc.cost, tc.input, tc.output, fmtRate(rate), fmtRate(avg), isBusyNow ? minute : tc.time, crewNow?.finished, crewNow?.completed, crewNow?.peak, crewNow?.parallel.toFixed(1)])}`,
        () => headerSvg(W, title, tc, rate, avg, isBusyNow, crewNow),
      )
      const headerH = headerHeight(title, crewNow)
      // A rule between the main session, the running subagents and the finished ones.
      const divider = (key: string) => <Svg key={key} source={memo.get(`d${W}`, () => svg(W, 9, `<line class="ln" x1="0" y1="4.5" x2="${W}" y2="4.5"/>`))} alt="section divider" width={W} height={9} />
      const section = (key: string, text: string) => (
        <Text key={key} dimColor>
          {text}
        </Text>
      )

      // A row's drawing: crab, text and status mark side by side each its own
      // image so the text changing each second does not load the other two again. With `view`, the
      // title is a Button laid over the text.
      const drawn = (a: AgentRun, alt: string, view = false) => (
        <Box key={view ? `row-${a.id}` : a.id} flexDirection="row">
          <Svg source={crabDrawing(a)} alt={`${costumeOf(a)} crab`} width={CRAB_COL} height={66} />
          <Svg source={agentDrawing(W, a, !view)} alt={alt} width={rowTextW(W)} height={66} />
          <Svg source={markDrawing(a)} alt={statusWord(a.status)} width={MARK_COL} height={66} />
          {view && (
            <Box position="absolute" top={0} left={5} right={0} alignItems="flex-start">
              <Button
                key={`view-${a.id}`}
                label={fitText(a.description || a.type, 13, W - 42 - 22)}
                plain
                onPress={() => openThread($, a.id, a.agentId ?? '', () => touchThread(a.agentId))}
              />
            </Box>
          )}
        </Box>
      )

      // What a row adds to the serialized tree: its three drawings, their alts and the elements around them.
      const rowCost = (a: AgentRun, view: boolean): number =>
        crabDrawing(a).length + agentDrawing(W, a, !view).length + markDrawing(a).length + 3 * a.description.length + 600

      // A subagent's row: pressing its title opens its thread in the pane, in place
      // of the agents (the desktop app keeps its main view to itself). Neither an
      // Svg nor a Box takes a press, so the title is a Button laid over the row.
      const agentRow = (a: AgentRun, state: string) => {
        const alt = `${a.description}: ${modelName(a.model)}${a.status === 'failed' && a.failReason ? `, ${a.failReason}` : ''}, ${state}`
        return drawn(a, alt, Boolean(a.agentId))
      }

      // A subagent's thread in place of the agents, its row on top and a way back above
      // and below it: the one below is in view while the pane follows the newest message.
      const viewing = p.viewing ? list.find(a => a.id === p.viewing) : undefined
      if (viewing?.agentId) {
        const back = (key: string) => (
          <Button
            key={key}
            label={`‹ ${s.backToAgents}`}
            plain
            onPress={async () => {
              viewingAgent = ''
              await update($, panel, prev => ({ ...prev, viewing: '' }))
              await scrollPane($, 'start')
            }}
          />
        )
        // The thread is fetched again when an event of this agent changed it, not on the clock.
        await read($, threadRows)
        const version = threadVersion.get(viewing.agentId) ?? 0
        let cached = threads.get(viewing.agentId)
        if (!cached || cached.version !== version) {
          const found = await $.session.messages({ agentId: viewing.agentId })
          cached = { version, found }
          threads.set(viewing.agentId, cached)
        }
        const found = cached.found
        const items = 'deny' in found ? [] : threadItems(found)
        // What the tree has left after the row and the back buttons, spent newest first; JSON's escapes count.
        let budget = TREE_CHARS - rowCost(viewing, false) - 1000
        let first = items.length
        while (first > 0) {
          const it = items[first - 1]
          const cost = (it?.kind === 'text' ? JSON.stringify(it.text).length : 0) + 150
          if (cost > budget && first < items.length) break
          budget -= cost
          first--
        }
        const thread =
          'deny' in found
            ? [<Text key="deny" dimColor>{found.deny}</Text>]
            : items.slice(first).map((it, i) =>
                it.kind === 'text' ? (
                  <Markdown key={`m-${i}`} text={it.text} dimColor={it.isUser} />
                ) : (
                  <Text key={`t-${i}`} dimColor wrap="truncate-end">
                    {`⎿ ${toolSummary(it.tools)}`}
                  </Text>
                ),
              )
        return (
          <Box flexDirection="column" gap={1}>
            {back('back')}
            {drawn(viewing, `${viewing.description}: ${modelName(viewing.model)}`)}
            {thread.length > 0 ? thread : <Text dimColor>{s.noThread}</Text>}
            {back('back-end')}
          </Box>
        )
      }

      if (p.isCompact) {
        // Every agent, the main session first, then the subagents in the order they started; planned tasks dim at the end.
        const runs = [...(main ? [main] : []), ...byStart(list)]
        const icons = [...runs.map(stripIcon), ...planned.map(pl => ({ k: 'other', c: colorOf(pl.tier), status: 'planned', dim: true }))]
        const drawn = memo.get(`sc${JSON.stringify([W, icons])}`, () => JSON.stringify(stripSvg(W, icons, TREE_CHARS - header.length - 4000)))
        const { source, height } = JSON.parse(drawn) as { source: string; height: number }
        const strip = <Svg key="strip" source={source} alt={`${runs.length} ${s.agentsCount}: ${stripAlt(runs)}`} width={W} height={height} />
        return (
          <Box flexDirection="column">
            <Svg source={header} alt={title ? `${title}: ${summary}` : summary} width={W} height={headerH} />
            {controls}
            {costLines}
            {strip}
          </Box>
        )
      }
      // Rows are drawn in order (running, then finished newest first) while the tree budget lasts, keeping
      // room for up to LITE_KEPT later agents as one-line rows; past that budget the rest are one-line rows,
      // and past even those, counted on one line. Planned tasks take what is left. Section counts stay whole.
      let room = TREE_CHARS - header.length - 3000 - breakdown.length * 200 - (main ? rowCost(main, false) : 0)
      // The chart takes at most a third of what is left: past that its columns are halved, coarser but whole, and
      // only one that still will not fit at a dozen columns is left out, with its controls.
      let usage = finished.length > 0 ? usageOf(list, usageAt, usageMode, usageBack, usageMode === 'total' ? Math.max(24, Math.floor((W - 4) / 4)) : undefined) : null
      let graph = ''
      while (usage) {
        const u = usage
        graph = memo.get(`us${JSON.stringify([W, u.mode, u.start, u.types, usageBack === 0])}`, () => usageSvg(W, u, usageBack === 0))
        if (graph.length <= room / 3 || u.cols <= 12) break
        usage = usageOf(list, usageAt, usageMode, usageBack, Math.floor(u.cols / 2))
      }
      // A graph that would take more than a third of what is left is not drawn: the rows come first.
      const hasGraph = graph.length > 0 && graph.length <= room / 3
      if (hasGraph) room -= graph.length
      // The finished runs drawn as rows are the ones that stand out (or the one run there is); the rest are a strip.
      const listed = [...running, ...standouts]
      const full = new Set<AgentRun>()
      const lite = new Set<AgentRun>()
      listed.forEach((a, i) => {
        const cost = rowCost(a, Boolean(a.agentId))
        if (lite.size === 0 && cost + Math.min(listed.length - i - 1, LITE_KEPT) * LITE_COST <= room) {
          room -= cost
          full.add(a)
        } else if (LITE_COST <= room) {
          room -= LITE_COST
          lite.add(a)
        }
      })
      const plannedDrawing = (pl: Planned) => memo.get(`p${JSON.stringify([W, pl])}`, () => plannedSvg(W, pl))
      const shownPlanned: Planned[] = []
      for (const pl of planned) {
        const cost = plannedDrawing(pl).length + pl.title.length + 300
        if (cost > room) break
        room -= cost
        shownPlanned.push(pl)
      }
      const restStrip = rest.length
        ? JSON.parse(memo.get(`sf${JSON.stringify([W, room, rest.map(stripIcon)])}`, () => JSON.stringify(stripSvg(W, rest.map(stripIcon), room)))) as { source: string; height: number; shown: number }
        : null
      const hidden = listed.length - full.size - lite.size + planned.length - shownPlanned.length
      // One line per agent past the budget: its title (opening its thread) and its state in words.
      const liteRow = (a: AgentRun) => (
        <Box key={`lite-${a.id}`} flexDirection="row" gap={1}>
          {a.agentId ? (
            <Button
              key={`view-${a.id}`}
              label={fitText(a.description || a.type, 13, W / 2)}
              plain
              onPress={() => openThread($, a.id, a.agentId ?? '', () => touchThread(a.agentId))}
            />
          ) : (
            <Text wrap="truncate-end">{fitText(a.description || a.type, 13, W / 2)}</Text>
          )}
          <Text dimColor wrap="truncate-end">
            {`${STATUS_GLYPH[a.status]} ${roleLabel(a)} · ${runModel(a)} · ≈${fmtCost(a.costUsd)} · ${fmtRate(rateOf(a, at))} · ${fmtTime(elapsed(a, at))}${a.status === 'failed' && a.failReason ? ` · ${a.failReason}` : ''}`}
          </Text>
        </Box>
      )
      const row = (a: AgentRun, state: string) => (full.has(a) ? agentRow(a, state) : lite.has(a) ? liteRow(a) : null)
      // A highlight is named only over a row the budget left room for.
      const shownHighlights = overview ? overview.highlights.filter(hl => full.has(hl.a) || lite.has(hl.a)) : []
      const lines =
        1 + costLines.length + (isEmpty ? 1 : 0) + (running.length > 0 ? 1 : 0) + (finished.length > 0 ? 1 : 0) + (planned.length > 0 ? 1 : 0) + (hidden > 0 ? 1 : 0) +
        shownHighlights.reduce((n, hl) => n + hl.labels.length, 0)
      const dividers = (running.length > 0 ? 1 : 0) + (finished.length > 0 ? 1 : 0)
      const gridH =
        headerH +
        (lines + lite.size) * LINE_H +
        ((main ? 1 : 0) + full.size) * 66 +
        shownPlanned.length * 46 +
        dividers * 9 +
        (restStrip?.height ?? 0) +
        (hasGraph && usage ? (1 + legendLines(usage, W)) * LINE_H : 0) +
        (hasGraph ? usageHeight : 0)
      lastDrawn = { gridH, offset: e.props.scroll?.offset ?? -1, bodyRows: e.props.scroll?.bodyRows ?? -1, columns: e.props.bodyColumns }
      return (
        <Box flexDirection="column">
          {/* The grid sizes the pane; the content is placed over it, as an
              absolute Box paints over the siblings before it. */}
          {gridTiles(gridH).map((tileH, i) => (
            <Svg key={`grid-${i}`} source={memo.get(`g${W}x${tileH}`, () => gridSvg(W, tileH))} alt="dotted grid" width={W} height={tileH} />
          ))}
          <Box flexDirection="column" position="absolute" top={0} left={0} right={0}>
            <Svg source={header} alt={title ? `${title}: ${summary}` : summary} width={W} height={headerH} />
            {controls}
            {costLines}
            {main && drawn(main, `${main.description}: ${modelName(main.model)}, ${main.status === 'running' ? s.isRunning : s.isIdle}`)}
            {isEmpty && <Text dimColor>{s.empty}</Text>}
            {running.length > 0 && divider('d-run')}
            {running.length > 0 && section('h-run', `${s.running} · ${running.length}`)}
            {running.map(a => row(a, s.isRunning))}
            {finished.length > 0 && divider('d-done')}
            {finished.length > 0 && section('h-done', s.finished)}
            {hasGraph && usageControls}
            {hasGraph && usage && (
              <Svg
                key="usage"
                source={graph}
                alt={`${s.usage}, ${s[usage.mode]}: ${usage.types.reduce((n, t) => n + t.runs, 0)} ${s.agentsCount}, ${s.maxWord} ${usage.max}`}
                width={W}
                height={usageHeight}
              />
            )}
            {hasGraph && usage && usageLegend(usage)}
            {overview?.rows.map(a => row(a, s.isFinished))}
            {shownHighlights.map(hl => [
              ...highlightLines(hl).map((line, i) => (
                <Text key={`hl-${hl.a.id}-${i}`} wrap="truncate-end">
                  <Text dimColor>{line}</Text>
                  <Text bold>{hl.a.description || hl.a.type}</Text>
                </Text>
              )),
              row(hl.a, s.isFinished),
            ])}
            {restStrip && <Svg key="strip-done" source={restStrip.source} alt={`${rest.length} ${s.agentsCount}: ${stripAlt(rest)}`} width={W} height={restStrip.height} />}
            {planned.length > 0 && section('h-plan', `${s.planned} · ${planned.length}`)}
            {shownPlanned.map(pl => (
              <Svg key={`plan-${pl.n}`} source={plannedDrawing(pl)} alt={`${pl.n}. ${pl.title}: ${s.isPlanned}`} width={W} height={46} />
            ))}
            {hidden > 0 && section('h-hidden', `+${hidden} ${s.hidden}`)}
          </Box>
        </Box>
      )
    }

    // Terminal: the same content in text rows.
    const cols = Math.max(24, e.props.bodyColumns || 40)
    const barW = Math.max(6, Math.min(20, cols - 34))
    const row = (a: AgentRun) => {
      const color = colorOf(roleOf(a))
      const ctx = ctxOf(a)
      const progress = progressOf(a)
      const model = runModel(a)
      const steps = a.stepTotal ? `${a.stepDone ?? 0}/${a.stepTotal}${a.stepNote ? ' ' + a.stepNote : ''} · ` : ''
      return (
        <Box key={a.id} flexDirection="column" marginBottom={1}>
          <Box flexDirection="row" gap={1}>
            <Text color={color}>▣</Text>
            <Text bold wrap="truncate-end">
              {a.description || a.type}
            </Text>
            <Text color={a.status === 'failed' ? 'red' : a.status === 'done' ? 'green' : color}>{STATUS_GLYPH[a.status]}</Text>
          </Box>
          <Text dimColor wrap="truncate-end">
            {'  '}
            {roleLabel(a)} · {model}
            {a.round > 1 ? ` · ${s.round} ${a.round}` : ''}
          </Text>
          {a.status === 'failed' && a.failReason ? (
            <Text color="red" wrap="truncate-end">
              {'  '}
              {a.failReason}
            </Text>
          ) : null}
          <Text wrap="truncate-end">
            {'  '}
            {progress === null ? <Text dimColor>{ctxBar(ctx, barW)}</Text> : <Text color={color}>{ctxBar(progress * 100, barW)}</Text>}
            <Text dimColor>
              {' '}
              {steps}{s.ctx} {ctx}% · {fmtTokens(a.contextTokens)} ≈{fmtCost(a.costUsd)} · {fmtRate(rateOf(a, at))} {fmtTime(elapsed(a, at))}
            </Text>
          </Text>
        </Box>
      )
    }

    return (
      <Box flexDirection="column">
        <Box flexDirection="row" justifyContent="space-between">
          <Text bold wrap="truncate-end">
            {title}
          </Text>
          {controls}
        </Box>
        {headerRows(t, sessionRate(everyone, at), averageRate(t), false, crew).map((r, i) => (
          <Text key={`hr-${i}`} wrap="truncate-end">
            {r.map((tl, j) => (
              <Text key={`hc-${j}`}>
                {j ? <Text dimColor> · </Text> : null}
                <Text dimColor>{tl.k} </Text>
                <Text bold>{tl.v}</Text>
              </Text>
            ))}
          </Text>
        ))}
        {costLines}
        {p.isCompact ? (
          <Text wrap="truncate-end">
            {[...(main ? [main] : []), ...byStart(list)].map(a => (
              <Text key={a.id} color={colorOf(roleOf(a))}>
                {STATUS_GLYPH[a.status]}{' '}
              </Text>
            ))}
            {planned.map(pl => (
              <Text key={`plan-${pl.n}`} dimColor>
                ◷{' '}
              </Text>
            ))}
          </Text>
        ) : (
          <Box flexDirection="column" marginTop={1}>
            {main && row(main)}
            {isEmpty && <Text dimColor>{s.empty}</Text>}
            {running.length > 0 && <Text dimColor>{'─'.repeat(Math.min(cols, 60))}</Text>}
            {running.length > 0 && <Text dimColor>{s.running} · {running.length}</Text>}
            {running.map(row)}
            {finished.length > 0 && <Text dimColor>{'─'.repeat(Math.min(cols, 60))}</Text>}
            {finished.length > 0 && <Text dimColor>{s.finished}</Text>}
            {usageControls}
            {finished.length > 0 &&
              (() => {
                const u = usageOf(list, usageAt, usageMode, usageBack, Math.max(8, cols - 2))
                const label = usageBack === 0 && usageMode !== 'total' ? s.now : axisLabel(u.end, u.mode, true)
                return [
                  <Text key="usage-chart" color={ACCENT} wrap="truncate-end">
                    {usageText(u)}
                  </Text>,
                  <Text key="usage-axis" dimColor wrap="truncate-end">
                    {`${axisLabel(u.start, u.mode, usageBack > 0)} → ${label} · ${s.maxWord} ${u.max}`}
                  </Text>,
                  usageLegend(u),
                ]
              })()}
            {overview?.rows.map(row)}
            {overview?.highlights.map(hl => [
              ...highlightLines(hl).map((line, i) => (
                <Text key={`hl-${hl.a.id}-${i}`} wrap="truncate-end">
                  <Text dimColor>{line}</Text>
                  <Text bold>{hl.a.description || hl.a.type}</Text>
                </Text>
              )),
              row(hl.a),
            ])}
            {rest.length > 0 && (
              <Text wrap="wrap">
                {rest.map(a => (
                  <Text key={`r-${a.id}`} color={a.status === 'failed' ? 'red' : colorOf(roleOf(a))}>
                    {STATUS_GLYPH[a.status]}{' '}
                  </Text>
                ))}
              </Text>
            )}
            {planned.length > 0 && <Text dimColor>{s.planned} · {planned.length}</Text>}
            {planned.map(pl => {
              const tier = pl.tier in TIER_COLOR ? pl.tier : 'other'
              return (
                <Box key={`plan-${pl.n}`} flexDirection="column" marginBottom={1}>
                  <Text dimColor wrap="truncate-end">
                    <Text color={colorOf(tier)}>▢</Text> {pl.n}. {pl.title} ◷
                  </Text>
                  <Text dimColor wrap="truncate-end">
                    {'  '}
                    {tierWord(tier)} · {tierModel(tier)}
                    {pl.after.length ? ` · ${s.after} ${pl.after.join(', ')}` : ''}
                  </Text>
                </Box>
              )
            })}
          </Box>
        )}
      </Box>
    )
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const stored = await read($, flow)
    if (stored === null || e.props.hasSurvey) return next(e)
    // Draw this row with the other mods' bands beneath it. Claude Code's own placeholder ({ type: 'engine' }) is
    // never nested: the desktop drops a band that nests it.
    const drawn = await Promise.resolve(next(e)).catch(() => null)
    const below = drawn && typeof drawn === 'object' && (drawn as { type?: string }).type !== 'engine' ? drawn : null

    const ui = $.ui.resolve(e)
    const { Box, Text, Button } = ui
    const list = await read($, agents)
    // The band's running count is the subagents at work now, as the panel's Running section counts them.
    const f = withWorking(stored, list)
    const crew = list.length + plannedOf(f, list).length
    const isWorking = f.running > 0
    const crewButton = (
      <Button key="crew-agents" label={`×${crew}`} plain onPress={() => void togglePane($)} />
    )
    const percent = `${Math.round(ratio(f) * 100)}%`
    const dismiss = (
      <Button
        key="crew-dismiss"
        label="✕"
        plain
        role="dismiss"
        onPress={() => update($, flow, () => null)}
      />
    )

    // The terminal's element table is completed with an `Svg` that draws nothing: test the surface too.
    if (e.surface !== 'terminal' && 'Svg' in ui) {
      const { Svg } = ui
      // About 8 CSS px per reported column; the rest is the count, the dismiss
      // and their gaps. No floor above the slot: a row wider than it would wrap.
      const width = Math.max(180, Math.min(1600, (e.props.bodyColumns || 100) * 8 - 96))
      return (
        <Box flexDirection="column">
          <Box flexDirection="row" alignItems="center" gap={1}>
            <Svg source={bandDrawing(f, width, isWorking, await bandClock($))} alt={`${f.title}: ${label(f)}, ${percent}`} width={width} height={H} />
            {crewButton}
            {dismiss}
          </Box>
          {below}
        </Box>
      )
    }

    const cols = e.props.bodyColumns
    const titleW = Math.max(8, Math.min(30, f.title.length + 2, Math.floor(cols / 3)))
    const width = Math.max(6, Math.min(40, cols - titleW - 32))
    return (
      <Box flexDirection="column">
        <Box flexDirection="row" gap={2}>
          <Box width={titleW} flexShrink={0}>
            <Text color={f.isFinished ? DONE : ACCENT}>● </Text>
            <Text wrap="truncate-end">{f.title}</Text>
          </Box>
          <Text color={f.isFinished ? DONE : ACCENT}>{barText(f, width)}</Text>
          <Text bold>{label(f)}</Text>
          <Text dimColor>{percent}</Text>
          <Text color={CLAY}>▣</Text>
          {crewButton}
          {dismiss}
        </Box>
        {below}
      </Box>
    )
  })
}
