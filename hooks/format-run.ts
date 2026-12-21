// What a run is: its role and costume, model name, active spans, elapsed time and rates, the totals of a list, and the
// words and counts a row reads from it. Pure: imports nothing that runs the engine, so tools/ can import it under
// Node's type stripping.

import type { AgentRun, AgentStatus } from '../types'
import { COSTUMES } from './crabs.ts'
import { effortWord, roleWord, tr } from './format-strings.ts'

/** The id of the main session's row. */
export const ROOT_ID = 'root'
/** The id of the one row that carries the totals of the subagents folded out of a large stored copy. */
export const FOLD_ID = 'crew:folded'
/** Workflow profiles a dispatched agent can carry; `root` is the main session's row alone. */
export const PROFILES: readonly string[] = [
  'explorer', 'implementer', 'validator', 'critic', 'documenter', 'tester', 'manager',
  'researcher', 'debugger', 'analyst', 'architect', 'auditor', 'navigator', 'inspector', 'innovator', 'model-scout',
]
/**
 * Claude Code's built-in subagent types, and the agent types of plugins the panel knows, drawn as the profile
 * costume they overlap with, or as a costume of their own (`generalist`, `guide`, `statusline`).
 */
export const BUILTIN_ROLE: Readonly<Record<string, string>> = {
  Explore: 'explorer', explore: 'explorer', Plan: 'architect', plan: 'architect', 'web-fetch': 'researcher',
  'general-purpose': 'generalist', claude: 'generalist', 'claude-code-guide': 'guide', 'statusline-setup': 'statusline',
  // plugin-dev
  'agent-creator': 'implementer', 'plugin-validator': 'validator', 'skill-reviewer': 'critic',
  // searchfit-seo
  'competitor-analyzer': 'analyst', 'content-strategist': 'architect', 'seo-auditor': 'auditor',
}
/**
 * For an agent type no table names (a profile added after this release, another plugin's agent), the costume a word
 * in its name points to: a whole word of the type matching a pattern wears that costume (`code-reviewer` the critic's).
 * Patterns are anchored to the word's start; those whose stem begins other words (`inventory`, `planetary`,
 * `testimonial`) list their endings and match whole words only. The first pattern listed wins, so `security-tester`
 * is the auditor's. Only words are matched, never the plugin prefix, so `doctrine:` or `searchfit-seo:` choose nothing.
 */
export const ROLE_STEMS: readonly (readonly [RegExp, string])[] = [
  [/^review/, 'critic'], [/^critic/, 'critic'], [/^critique/, 'critic'], [/^valid/, 'validator'], [/^verif/, 'validator'],
  [/^audit/, 'auditor'], [/^secur/, 'auditor'], [/^test(s|er|ers|ing)?$/, 'tester'], [/^document/, 'documenter'],
  [/^docs$/, 'documenter'], [/^research/, 'researcher'], [/^debug/, 'debugger'], [/^analy/, 'analyst'], [/^explor/, 'explorer'],
  [/^architect/, 'architect'], [/^plan(s|ner|ners|ning)?$/, 'architect'], [/^design/, 'architect'], [/^implement/, 'implementer'],
  [/^build/, 'implementer'], [/^coder/, 'implementer'], [/^navigat/, 'navigator'], [/^browse/, 'navigator'], [/^inspect/, 'inspector'],
  [/^invent(s|or|ors|ion|ions|ive|ing)?$/, 'innovator'], [/^innovat/, 'innovator'], [/^brainstorm/, 'innovator'],
  [/^scout/, 'model-scout'], [/^benchmark/, 'model-scout'], [/^manag/, 'manager'], [/^orchestrat/, 'manager'],
]
/** An agent type without its plugin prefix or a trailing `:AGENT` marker: `searchfit-seo:seo-auditor:AGENT` is `seo-auditor`. */
export const bareType = (type: string): string => type.trim().replace(/:agent$/i, '').replace(/^[^:]*:(?=.)/, '').trim()
/** The costume the words of an unknown agent type point to, or `undefined`. */
export const roleOfWords = (bare: string): string | undefined => {
  const words = bare.toLowerCase().split(/[^a-z]+/).filter(Boolean)
  return ROLE_STEMS.find(([pattern]) => words.some(w => pattern.test(w)))?.[1]
}
/** The brief's tag line, e.g. `Role: leaf; Profile: implementer`: the first match counts. */
export const PROFILE_TAG = /\bProfile:\s*([a-z-]+)/i
/** "Opus 5.5 · low" for a run, or just the model when no effort was seen. */
export const runModel = (a: AgentRun): string => (a.effort ? `${modelName(a.model)} · ${effortWord(a.effort)}` : modelName(a.model))

/**
 * The role a dispatched agent is drawn as, first match wins: (a) its type names a
 * profile (`implementer`, or `plugin:implementer`); (b) its brief carries a tag line
 * such as `Role: leaf; Profile: implementer`, the first `Profile:` counting; (c) a
 * built-in or known plugin type (`Explore`, `general-purpose`, `plugin-dev:skill-reviewer`, ...); (d) a word in its
 * type that points to a costume (`doctrine:release-tester` the tester's); else `other`. A tag naming no known profile
 * falls through to (c), and so does a profile with no costume yet: it is drawn, never dropped.
 */
export const roleOfSpawn = (type: string, prompt: string): string => {
  const bare = bareType(type)
  if (PROFILES.includes(bare.toLowerCase())) return bare.toLowerCase()
  const tag = PROFILE_TAG.exec(prompt)?.[1]?.toLowerCase() ?? ''
  if (PROFILES.includes(tag)) return tag
  const builtin = Object.hasOwn(BUILTIN_ROLE, bare) ? BUILTIN_ROLE[bare] : undefined
  return builtin ?? roleOfWords(bare) ?? 'other'
}

/** A run's role: what the spawn detected, else (runs stored before roles were) the plain crab's. */
export const roleOf = (a: AgentRun): string => a.role ?? 'other'

/** A run's costume: its role's, else the plain crab. */
export const costumeOf = (a: AgentRun): string => {
  const role = roleOf(a)
  return Object.hasOwn(COSTUMES, role) ? role : 'other'
}

/** The word under a run's title: its role, or its type when it has none. */
export const roleLabel = (a: AgentRun): string => {
  // The folded row has no role of its own: its runs keep theirs in its tally.
  if (isFolded(a)) return tr().earlierMany
  return labelType(a) ?? roleWord(roleOf(a))
}

/** The agent type where it, not the role's word, labels the run; else undefined. */
export const labelType = (a: AgentRun): string | undefined => {
  const role = roleOf(a)
  const bare = bareType(a.type)
  // A built-in type, or one drawn by a word in its name, shows its own name, so it is not mistaken for the profile it borrows.
  const isBorrowed = (Object.hasOwn(BUILTIN_ROLE, bare) && BUILTIN_ROLE[bare] === role) || (bare.toLowerCase() !== role && roleOfWords(bare) === role)
  return role === 'other' || isBorrowed ? a.type : undefined
}

/** A model id as the panel names it: `Opus 5.5`; any other id with its `claude-` prefix and bracket suffix cut. */
export const modelName = (id: string): string => {
  const m = /(fable|mythos|opus|sonnet|haiku)-(\d+)(?:-(\d{1,2})(?!\d))?/i.exec(id)
  const [, family = '', major = '', minor] = m ?? []
  if (!family) return id.replace(/^claude-/, '').replace(/\[.*\]$/, '') || '—'
  return `${family.charAt(0).toUpperCase()}${family.slice(1).toLowerCase()} ${major}${minor ? '.' + minor : ''}`
}

/** At most this many idle spans are kept on a run; past it the two closest together merge into one. */
export const IDLE_SPANS = 8

/** A run's idle spans with one more added, kept to IDLE_SPANS. */
export const withIdle = (idle: readonly [number, number][] | undefined, span: [number, number]): [number, number][] => {
  const out = [...(idle ?? []), span].sort((x, y) => x[0] - y[0])
  while (out.length > IDLE_SPANS) {
    // The neighbours with the least between them: merging them counts the least work time as idle.
    const gaps = out.slice(0, -1).map((span, i) => out[i + 1]![0] - span[1])
    const least = gaps.reduce((m, gap) => (gap < m ? gap : m), Infinity)
    const at = Math.max(0, gaps.findIndex(gap => gap < Infinity && gap === least))
    const [a, b] = [out[at]!, out[at + 1]!]
    out.splice(at, 2, [a[0], Math.max(a[1], b[1])])
  }
  return out
}

/** The spans a run was at work: from its start to its end (or `at`), less the spans it sat finished. */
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

/** A run's elapsed time in ms: from its start to its end (or `at`), less the time it sat idle between runs. */
export const elapsed = (a: AgentRun, at: number): number => (a.endedAt ?? Math.max(at, a.startedAt)) - a.startedAt - (a.idleMs ?? 0)

/**
 * Output tokens per second. A running run is read over a rolling window of its recent steps (`rate`:
 * [time, output tokens] per step), counted over the window or, early on, over the run's age with a
 * floor, so a first step does not spike. A finished or idle run shows its lifetime average.
 */
export const RATE_WINDOW_MS = 60_000
/** The least time a running run's rate is counted over, so a first step does not spike. */
export const RATE_FLOOR_MS = 5_000
/** The most rate samples kept on a run. */
export const RATE_SAMPLES = 200

/** The run's samples with one more, the window's worth and at most RATE_SAMPLES kept. */
export const sampled = (a: AgentRun, at: number, out: number): [number, number][] =>
  out > 0 ? [...(a.rate ?? []).filter(([t]) => at - t < RATE_WINDOW_MS), [at, out] as [number, number]].slice(-RATE_SAMPLES) : (a.rate ?? [])

/** The main session resting between turns produces nothing: its rate is 0, not its lifetime average. */
export const rateOf = (a: AgentRun, at: number): number => {
  const ms = elapsed(a, at)
  if (a.status === 'idle') return 0
  if (a.status !== 'running') return ms > 0 ? ((a.outputTokens || 0) * 1000) / ms : 0
  const sum = (a.rate ?? []).reduce((n, [t, out]) => (at - t < RATE_WINDOW_MS ? n + out : n), 0)
  return (sum * 1000) / Math.max(RATE_FLOOR_MS, Math.min(RATE_WINDOW_MS, ms))
}

/** The session's rate now: what the running runs produce, 0 when none runs. */
export const sessionRate = (list: readonly AgentRun[], at: number): number =>
  list.filter(a => a.status === 'running').reduce((n, a) => n + rateOf(a, at), 0)

/** The session's average over its whole timeline: every output token over the time from its first start. */
export const averageRate = (t: ReturnType<typeof totals>): number => (t.time > 0 ? (t.output * 1000) / t.time : 0)

/**
 * The cost, tokens and time of a list of runs.
 * @param list The runs.
 * @param at Now, in ms.
 * @returns The summed cost, input and output tokens, and the time from the first start to the last end.
 */
export const totals = (list: AgentRun[], at: number) => {
  const cost = list.reduce((s, a) => s + (Number.isFinite(a.costUsd) ? a.costUsd : 0), 0)
  // `|| 0`: a row kept from before the split has neither count.
  const input = list.reduce((s, a) => s + (a.inputTokens || 0), 0)
  const output = list.reduce((s, a) => s + (a.outputTokens || 0), 0)
  // A reduce, not a spread: a spread of tens of thousands of rows overflows the call stack.
  const start = list.reduce((m, a) => (a.startedAt < m ? a.startedAt : m), Infinity)
  const end = list.reduce((m, a) => Math.max(m, a.endedAt ?? Math.max(at, a.startedAt)), -Infinity)
  return { cost, input, output, time: list.length ? end - start : 0 }
}

// --- desktop drawings: each row is one SVG, as the band above the prompt is.

/** The task's own progress when the worker reports steps; a finished run is full. */
export const progressOf = (a: AgentRun): number | null => {
  if (a.status === 'done') return 1
  if (a.stepTotal) return Math.min(1, (a.stepDone ?? 0) / a.stepTotal)
  return null
}

/** How full a run's context is, in whole per cent; 0 when its size is unknown. */
export const ctxOf = (a: AgentRun): number => (a.contextMax ? Math.min(100, Math.round((a.contextTokens / a.contextMax) * 100)) : 0)

/** The status word a row's mark is read as. */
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

/** A run kept as one row carrying the totals of many (a folded copy) has no single span of its own. */
export const isFolded = (a: AgentRun): boolean => a.id === FOLD_ID

/** How many runs a row stands for, and how many of them failed: a folded row carries both, any other is one run. */
export const runCount = (a: AgentRun): number => (isFolded(a) ? Math.max(0, a.folded ?? 0) : 1)
/** How many of the runs a row stands for failed. */
export const failedCount = (a: AgentRun): number => (isFolded(a) ? Math.max(0, a.foldedFailed ?? 0) : a.status === 'failed' ? 1 : 0)

/** What a row is titled: its description, else its type; the folded row's is built here, in the pane's words. */
export const runTitle = (a: AgentRun): string => {
  if (!isFolded(a)) return a.description || a.type
  const s = tr()
  const n = Math.max(0, Math.round(a.folded ?? 0))
  return `${n} ${n === 1 ? s.earlierOne : s.earlierMany}`
}

/** When each run started, earliest first: the order a strip draws them in. */
export const byStart = (list: readonly AgentRun[]): AgentRun[] => [...list].sort((x, y) => x.startedAt - y.startedAt)
