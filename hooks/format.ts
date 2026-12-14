// Words, figures and what a run is: strings, roles and costumes, prices and cost, token and time formats, rates.
// Pure: imports nothing that runs the engine, so tools/ can import it under Node's type stripping.

import type { AgentRun, AgentStatus } from '../types'
import { COSTUMES } from './crabs.ts'

export const ROOT_ID = 'root'
// The id of the one row that carries the totals of the subagents folded out of a large stored copy.
export const FOLD_ID = 'crew:folded'
// Workflow profiles a dispatched agent can carry; `root` is the main session's row alone.
export const PROFILES: readonly string[] = [
  'explorer', 'implementer', 'validator', 'critic', 'documenter', 'tester', 'manager',
  'researcher', 'debugger', 'analyst', 'architect', 'auditor', 'navigator', 'inspector',
]
// Claude Code's built-in subagent types, drawn as the profile costume they overlap with,
// or as a costume of their own (`generalist`, `guide`, `statusline`).
export const BUILTIN_ROLE: Readonly<Record<string, string>> = {
  Explore: 'explorer', explore: 'explorer', Plan: 'architect', plan: 'architect', 'web-fetch': 'researcher',
  'general-purpose': 'generalist', claude: 'generalist', 'claude-code-guide': 'guide', 'statusline-setup': 'statusline',
}
// The brief's tag line, e.g. `Role: leaf; Profile: implementer`: the first match counts.
export const PROFILE_TAG = /\bProfile:\s*([a-z-]+)/i
export const STRINGS = {
  en: {
    pane: 'Agents',
    cost: 'Cost (est.)',
    estimatedCost: 'Estimated cost',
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
    hidden: 'more not shown',
    costByRole: 'Cost by role',
    byRole: 'By role',
    details: 'Details',
    sessionDetails: 'Session details',
    agentsTile: 'Agents',
    doneTile: 'Done',
    runningShort: 'running',
    idleShort: 'idle',
    badgeLongest: 'Longest',
    badgeCostliest: 'Costliest',
    badgeFullest: 'Most context',
    badgeFailure: 'Latest failure',
    sessionWord: 'Session',
    allWord: 'All',
    costRole: 'Role',
    costRuns: 'Runs',
    costShare: 'Share',
    costAmount: 'Est. cost',
    costTotal: 'Total',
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
    thisSession: 'This session',
    listWord: 'List',
    previous: '‹ Previous',
    next: 'Next ›',
    ofWord: 'of',
    agentsMetric: 'Agents',
    costMetric: 'Cost',
    tokensMetric: 'Tokens',
    evenSpread: 'each run spread evenly over its time',
    allSessions: 'All sessions',
    sessionsWord: 'sessions',
    notCharted: 'earlier runs not charted',
    noOtherSessions: 'No other session of this project saved since 2.0',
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
    earlierOne: 'earlier subagent',
    earlierMany: 'earlier subagents',
    role: {
      other: 'other',
      root: 'root', manager: 'manager', explorer: 'explorer', implementer: 'implementer', validator: 'validator',
      critic: 'critic', documenter: 'documenter', tester: 'tester', researcher: 'researcher', debugger: 'debugger',
      analyst: 'analyst', architect: 'architect', auditor: 'auditor', navigator: 'navigator', inspector: 'inspector',
      generalist: 'generalist', guide: 'guide', statusline: 'statusline',
    },
    effort: { low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max' },
  },
} as const

export const tr = () => STRINGS.en

// Role and effort words as shown; anything unknown shows as it came.
export const roleWord = (role: string): string => (Object.hasOwn(tr().role, role) ? (tr().role as Record<string, string>)[role] : undefined) ?? role
export const effortWord = (effort: string): string => (Object.hasOwn(tr().effort, effort) ? (tr().effort as Record<string, string>)[effort] : undefined) ?? effort

export const FONT = "-apple-system,BlinkMacSystemFont,'SF Pro Text','Segoe UI',sans-serif"

// What XML 1.0 cannot carry: control characters but tab, LF and CR, a surrogate with no partner, U+FFFE and U+FFFF.
// One of them makes the whole drawing unparseable, so its row draws blank.
const XML_ILLEGAL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g
export const xml = (s: string): string =>
  s.replace(XML_ILLEGAL, '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] ?? c)

// What `s` takes in the pane's tree, which carries it as a JSON string: its quotes and backslashes escaped.
// A string's length once serialized into the tree, remembered: the same drawing is measured on every redraw.
const charsKept = new Map<string, number>()
export const jsonChars = (s: string): number => {
  let n = charsKept.get(s)
  if (n === undefined) {
    if (charsKept.size >= 1000) charsKept.clear()
    charsKept.set(s, (n = JSON.stringify(s).length - 2))
  }
  return n
}

// Cut by characters, not UTF-16 units: an emoji is never cut in half.
export const clip = (s: string, max: number): string => {
  if (s.length <= max) return s
  const chars = [...s]
  return chars.length > max ? chars.slice(0, Math.max(1, max - 1)).join('') + '…' : s
}

// CJK, fullwidth forms and emoji advance about 1em; at 0.56em a Chinese title was sized at half its width and the bar drew over it.
// 中日韩文字、全角标点和 emoji 约占 1em；按 0.56em 算时中文标题宽度被低估近一半，进度条会压到标题上。
export const WIDE =
  /[\u1100-\u115F\u2E80-\u303E\u3041-\u33FF\u3400-\u4DBF\u4E00-\u9FFF\uA960-\uA97F\uAC00-\uD7A3\uF900-\uFAFF\uFE30-\uFE4F\uFF01-\uFF60\uFFE0-\uFFE6\u{1F300}-\u{1FAFF}\u{20000}-\u{3FFFD}]/u

// Rough advance of system UI text, in em; good enough to size the title's slot.
export const charEm = (ch: string): number =>
  WIDE.test(ch) ? 1 : /[\s.,:;'|!il1()[\]]/.test(ch) ? 0.3 : /[A-ZА-ЯЁmwшщжюМШЩЖЮ@%]/.test(ch) ? 0.72 : 0.56

export const textWidth = (s: string, size: number): number => [...s].reduce((w, ch) => w + charEm(ch) * size, 0)

// Cuts `s` to fit `maxW` pixels, with an ellipsis when it had to cut.
export const fitText = (s: string, size: number, maxW: number): string => {
  if (textWidth(s, size) <= maxW) return s
  let out = ''
  for (const ch of s) {
    if (textWidth(out + ch + '…', size) > maxW) break
    out += ch
  }
  return out + '…'
}

// "Opus 5.5 · low" for a run, or just the model when no effort was seen.
export const runModel = (a: AgentRun): string => (a.effort ? `${modelName(a.model)} · ${effortWord(a.effort)}` : modelName(a.model))

// USD per million tokens: input, output, cache read, cache write. The first row that
// matches a model id wins, so a release sits above its family.
// The engine reports tokens, not money, so the panel's cost is an estimate. It reports
// one cache-write count with no split by lifetime; writes are priced at the 1-hour
// rate (2x input), which is what Claude Code writes on a subscription.
// Checked 2026-12-09 against Anthropic's published list prices (the claude-api skill's table of 2026-11-03).
export type Price = [input: number, output: number, cacheRead: number, cacheWrite: number]

export const PRICES: [RegExp, Price][] = [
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
export const HAIKU_LONG_PROMPT = 100_000
export const HAIKU_LONG: Price = [0.5, 2.5, 0.05, 1]

export type Usage = {
  input_tokens: number
  output_tokens: number
  cache_read_input_tokens: number
  cache_creation_input_tokens: number
}

export const priceOf = (model: string, prompt: number): Price => {
  const id = model.toLowerCase()
  if (prompt > HAIKU_LONG_PROMPT && /haiku-5-5/.test(id)) return HAIKU_LONG
  return PRICES.find(([re]) => re.test(id))?.[1] ?? [4, 20, 0.2, 8]
}

// `isRequest` says the usage is one model request, which is what a prompt-length price
// is set by; a turn's sum is priced at the model's ordinary prices.
export const costOf = (model: string, u: Usage, isRequest: boolean): number => {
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
export const windowOf = (model: string): number => (/haiku-4|claude-3/i.test(model) ? 200_000 : 1_000_000)

// The role a dispatched agent is drawn as, first match wins: (a) its type names a
// profile (`implementer`, or `plugin:implementer`); (b) its brief carries a tag line
// such as `Role: leaf; Profile: implementer`, the first `Profile:` counting; (c) a
// built-in type (`Explore`, `general-purpose`, ...); else `other`. A tag naming no known profile falls through to (c).
export const roleOfSpawn = (type: string, prompt: string): string => {
  const bare = type.replace(/^[^:]*:/, '').trim().toLowerCase()
  if (PROFILES.includes(bare)) return bare
  const tag = PROFILE_TAG.exec(prompt)?.[1]?.toLowerCase() ?? ''
  if (PROFILES.includes(tag)) return tag
  const builtin = Object.hasOwn(BUILTIN_ROLE, type.replace(/^[^:]*:/, '').trim()) ? BUILTIN_ROLE[type.replace(/^[^:]*:/, '').trim()] : undefined
  return builtin ?? 'other'
}

// A run's role: what the spawn detected, else (runs stored before roles were) the plain crab's.
export const roleOf = (a: AgentRun): string => a.role ?? 'other'

// A run's costume: its role's, else the plain crab.
export const costumeOf = (a: AgentRun): string => {
  const role = roleOf(a)
  return Object.hasOwn(COSTUMES, role) ? role : 'other'
}

// The word under a run's title: its role, or its type when it has none.
export const roleLabel = (a: AgentRun): string => {
  const role = roleOf(a)
  const bare = a.type.replace(/^[^:]*:/, '').trim()
  // A built-in type shows its own name, so it is not mistaken for the profile it borrows.
  if (role === 'other' || (Object.hasOwn(BUILTIN_ROLE, bare) && BUILTIN_ROLE[bare] === role)) return a.type
  return roleWord(role)
}

export const modelName = (id: string): string => {
  const m = /(fable|mythos|opus|sonnet|haiku)-(\d+)(?:-(\d{1,2})(?!\d))?/i.exec(id)
  const [, family = '', major = '', minor] = m ?? []
  if (!family) return id.replace(/^claude-/, '').replace(/\[.*\]$/, '') || '—'
  return `${family.charAt(0).toUpperCase()}${family.slice(1).toLowerCase()} ${major}${minor ? '.' + minor : ''}`
}

export const norm = (s: string): string => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()

// Past 999, two decimals in the unit: "999", "1.20k", "12.35M", "2.34B". The unit is chosen after rounding, so
// 999,999 reads "1.00M", not "1000.00k".
export const TOKEN_UNITS: [number, string][] = [[1e3, 'k'], [1e6, 'M'], [1e9, 'B'], [1e12, 'T']]
export const fmtTokens = (value: number): string => {
  const n = Number.isFinite(value) ? value : 0
  if (Math.round(n) < 1e3) return `${Math.round(n)}`
  for (const [u, unit] of TOKEN_UNITS) {
    const v = (n / u).toFixed(2)
    if (Number(v) < 1e3 || unit === 'T') return `${v}${unit}`
  }
  return `${n}`
}

// Tokens per second; `unit: false` leaves the unit to a label. Past 999, "1.2k".
// Tokens/s reads whole, rounded to the nearest ("83 tok/s"); `decimals: 1` is for the average ("83.4").
export const fmtRate = (n: number, unit = true, decimals: 0 | 1 = 0): string => {
  const v = Number.isFinite(n) && n > 0 ? n : 0
  const shown = decimals ? v.toFixed(1) : String(Math.round(v))
  // Chosen after rounding: 999.6 reads "1.0k", not "1000".
  const num = Number(shown) >= 1e3 ? `${(v / 1e3).toFixed(1)}k` : shown
  return unit ? `${num} tok/s` : num
}

// Always two decimals: "$4.21", "$42.10", "$421.00"; past $1000 in thousands, "$1.23k", "$12.35k".
export const fmtCost = (value: number): string => {
  const usd = Number.isFinite(value) ? value : 0
  return Number(usd.toFixed(2)) >= 1e3 ? `$${(usd / 1e3).toFixed(2)}k` : `$${usd.toFixed(2)}`
}

export const fmtTime = (ms: number): string => {
  const s = Math.max(0, Math.round(ms / 1000))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const ss = String(s % 60).padStart(2, '0')
  // From a day on, days and hours:minutes ("4d 06:12"): "100:00:00" would not fit its tile.
  if (h >= 24) return `${Math.floor(h / 24)}d ${String(h % 24).padStart(2, '0')}:${String(m).padStart(2, '0')}`
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`
}

// At most this many idle spans are kept on a run; past it the two closest together merge into one.
export const IDLE_SPANS = 8

// A run's idle spans with one more added, kept to IDLE_SPANS.
export const withIdle = (idle: readonly [number, number][] | undefined, span: [number, number]): [number, number][] => {
  const out = [...(idle ?? []), span].sort((x, y) => x[0] - y[0])
  while (out.length > IDLE_SPANS) {
    // The neighbours with the least between them: merging them counts the least work time as idle.
    let at = 0
    let least = Infinity
    for (let i = 0; i + 1 < out.length; i++) {
      const gap = out[i + 1]![0] - out[i]![1]
      if (gap < least) {
        least = gap
        at = i
      }
    }
    const [a, b] = [out[at]!, out[at + 1]!]
    out.splice(at, 2, [a[0], Math.max(a[1], b[1])])
  }
  return out
}

// The spans a run was at work: from its start to its end (or `at`), less the spans it sat finished.
export const activeSpans = (a: AgentRun, at: number): [number, number][] => {
  const s0 = a.startedAt
  const e0 = Math.max(s0 + 1, a.endedAt ?? at)
  const out: [number, number][] = []
  let from = s0
  for (const [i0, i1] of [...(a.idle ?? [])].sort((x, y) => x[0] - y[0])) {
    const lo = Math.max(from, i0)
    const hi = Math.min(e0, i1)
    if (hi <= lo) continue
    if (lo > from) out.push([from, lo])
    from = hi
  }
  if (e0 > from) out.push([from, e0])
  return out.length ? out : [[s0, e0]]
}

export const elapsed = (a: AgentRun, at: number): number => (a.endedAt ?? Math.max(at, a.startedAt)) - a.startedAt - (a.idleMs ?? 0)

// Output tokens per second. A running run is read over a rolling window of its recent steps (`rate`:
// [time, output tokens] per step), counted over the window or, early on, over the run's age with a
// floor, so a first step does not spike. A finished or idle run shows its lifetime average.
export const RATE_WINDOW_MS = 60_000
export const RATE_FLOOR_MS = 5_000
export const RATE_SAMPLES = 200

// The run's samples with one more, the window's worth and at most RATE_SAMPLES kept.
export const sampled = (a: AgentRun, at: number, out: number): [number, number][] =>
  out > 0 ? [...(a.rate ?? []).filter(([t]) => at - t < RATE_WINDOW_MS), [at, out] as [number, number]].slice(-RATE_SAMPLES) : (a.rate ?? [])

// The main session resting between turns produces nothing: its rate is 0, not its lifetime average.
export const rateOf = (a: AgentRun, at: number): number => {
  const ms = elapsed(a, at)
  if (a.status === 'idle') return 0
  if (a.status !== 'running') return ms > 0 ? ((a.outputTokens || 0) * 1000) / ms : 0
  const sum = (a.rate ?? []).reduce((n, [t, out]) => (at - t < RATE_WINDOW_MS ? n + out : n), 0)
  return (sum * 1000) / Math.max(RATE_FLOOR_MS, Math.min(RATE_WINDOW_MS, ms))
}

// The session's rate now: what the running runs produce, 0 when none runs.
export const sessionRate = (list: readonly AgentRun[], at: number): number =>
  list.filter(a => a.status === 'running').reduce((n, a) => n + rateOf(a, at), 0)

// The session's average over its whole timeline: every output token over the time from its first start.
export const averageRate = (t: ReturnType<typeof totals>): number => (t.time > 0 ? (t.output * 1000) / t.time : 0)

export const totals = (list: AgentRun[], at: number) => {
  const cost = list.reduce((s, a) => s + (Number.isFinite(a.costUsd) ? a.costUsd : 0), 0)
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

// The task's own progress when the worker reports steps; a finished run is full.
export const progressOf = (a: AgentRun): number | null => {
  if (a.status === 'done') return 1
  if (a.stepTotal) return Math.min(1, (a.stepDone ?? 0) / a.stepTotal)
  return null
}

export const ctxOf = (a: AgentRun): number => (a.contextMax ? Math.min(100, Math.round((a.contextTokens / a.contextMax) * 100)) : 0)

// The status word a row's mark is read as.
export const statusWord = (status: AgentStatus): string => {
  const s = tr()
  switch (status) {
    case 'running':
      return s.isRunning
    case 'failed':
      return s.failed
    case 'idle':
      return s.isIdle
    case 'done':
      return s.isFinished
  }
}

// A run kept as one row carrying the totals of many (a folded copy) has no single span of its own.
export const isFolded = (a: AgentRun): boolean => a.id === FOLD_ID

// How many runs a row stands for, and how many of them failed: a folded row carries both, any other is one run.
export const runCount = (a: AgentRun): number => (isFolded(a) ? Math.max(0, a.folded ?? 0) : 1)
export const failedCount = (a: AgentRun): number => (isFolded(a) ? Math.max(0, a.foldedFailed ?? 0) : a.status === 'failed' ? 1 : 0)

// What a row is titled: its description, else its type; the folded row's is built here, in the pane's words.
export const runTitle = (a: AgentRun): string => {
  if (!isFolded(a)) return a.description || a.type
  const s = tr()
  const n = Math.max(0, Math.round(a.folded ?? 0))
  return `${n} ${n === 1 ? s.earlierOne : s.earlierMany}`
}

// When each run started, earliest first: the order a strip draws them in.
export const byStart = (list: readonly AgentRun[]): AgentRun[] => [...list].sort((x, y) => x.startedAt - y.startedAt)

// --- terminal drawing: the same rows in text.
