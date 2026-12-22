/**
 * The usage chart's window: the last day (15-minute columns), the last week (2-hour columns), or the whole
 * session from its first subagent to now. A day or week is paged back from now.
 */
export type UsageWindow = 'day' | 'week' | 'total'
/**
 * What a usage column stacks: the agents at work in it, or their estimated cost or tokens (input + output), each
 * run's amount spread evenly over its active time.
 */
export type UsageMetric = 'agents' | 'cost' | 'tokens'

/** The stage an orchestrated flow is in, as the progress tool reports it; drawn as the band's phase marker. */
export type Phase = 'plan' | 'design' | 'delegate' | 'review' | 'close'

/** A task the progress tool says is planned but not yet started: its title, the role meant to run it ('' when none), and the indexes of the tasks it waits on. */
export type PlannedTask = {
  title: string
  /** The profile the task will be delegated as, drawn in its costume; '' when none was given. */
  role: string
  after: number[]
}

/** The orchestrated flow the progress tool reports, saved in the `the-crew.flow` state: title, done and total counts, running count, phase, whether it finished, and its planned tasks. */
export type Flow = {
  title: string
  total: number
  done: number
  running: number
  phase: Phase
  isFinished: boolean
  tasks: PlannedTask[]
}

/** `idle` is the main session's row between turns. */
export type AgentStatus = 'running' | 'done' | 'failed' | 'idle'

/** One run a tally keeps as a sample: its estimated $, time at work (ms), steps, and 1 when it failed. */
export type TallySample = [costUsd: number, ms: number, steps: number, failed: number]

/** The folded runs of one role, model and effort, summed; `type` only where the role's word is the agent type. */
export type RoleTally = {
  role: string
  type?: string
  /** The model as the panel names it; '' when not known. */
  model: string
  effort?: string
  runs: number
  failed: number
  failedCostUsd: number
  inputTokens: number
  outputTokens: number
  costUsd: number
  timeMs: number
  steps: number
  /** The newest runs, for medians. */
  samples: TallySample[]
}

/** One subagent run (or the main session's row, or a folded row standing for many runs) as the panel keeps it in `the-crew.agents`: identity, role, model, status and times, token and cost totals, steps, idle spans and failure reason. */
export type AgentRun = {
  id: string
  agentId?: string
  type: string
  /**
   * What the run is drawn as: a workflow profile (`implementer`, from its type or its
   * brief's `Profile:` tag), a built-in's costume, `root` for the main session, or `other`.
   */
  role?: string
  description: string
  model: string
  effort?: string
  status: AgentStatus
  startedAt: number
  endedAt?: number
  /** Time spent finished between runs of a reused agent, left out of its elapsed time. */
  idleMs?: number
  /** The spans a reused run sat finished before it ran again, oldest first, at most 8 (the oldest merged past that). */
  idle?: [number, number][]
  contextTokens: number
  contextMax: number
  /** Prompt-side tokens summed over requests, cache reads and writes included. */
  inputTokens: number
  outputTokens: number
  /** Output tokens per model request as [time, tokens], the last minute's worth; the live tokens/s reads from it. */
  rate?: [number, number][]
  costUsd: number
  steps: number
  round: number
  /** Self-reported by the worker through the `step` tool. */
  stepDone?: number
  stepTotal?: number
  stepNote?: string
  /** Why a failed run failed, in a few words: an API error, an interruption, a refusal, the engine stopping it. */
  failReason?: string
  /** On the one row that stands for subagents folded out of a large stored copy: how many, and how many failed. */
  folded?: number
  foldedFailed?: number
  /** The folded row's runs summed by role; absent on a row an older version folded. */
  tally?: RoleTally[]
  // --- crew insights (wt-b): task chains, tool mix, context runway.
  /** The task chain the run belongs to: its brief's `Task ID:` before the first `/` (else less a trailing `-r<N>`); set once, kept on reuse. */
  chain?: string
  /** The run's three most used tools as [name, calls], most first. */
  tools?: [string, number][]
  /** The main session's context fill after each of its last five turns, oldest first (tokens). */
  fills?: number[]
  /** How many times the main session's conversation was compacted. */
  compacts?: number
}

/**
 * A session this one started in the Claude desktop app (or one those started, at any depth), as its own panel last
 * stored it: kept in this session's copy, so its figures outlive the copy the desktop app lets go when it is archived.
 */
export type ChildSession = {
  /** Its desktop app record's id (`local_…`); its figures add up every engine session the record names. */
  id: string
  title: string
  /** 1 for a session this one started, 2 for one that one started, and so on. */
  depth: number
  status: 'running' | 'idle' | 'archived'
  /** Its main session's model. */
  model: string
  /** Its subagent runs, folded ones counted, and how many run now and how many failed. */
  agents: number
  running: number
  failed: number
  /** Its main session and its subagents together. */
  costUsd: number
  inputTokens: number
  outputTokens: number
  /** When its copy was saved. */
  savedAt: number
  /** The engine session ids its record names, to read its runs when its line is opened. */
  engineIds?: string[]
}

/** One subagent run of a spawned session, as its opened line lists it. */
export type ChildRun = {
  description: string
  role: string
  status: AgentStatus
  costUsd: number
  startedAt: number
  endedAt?: number
}

/** The panel's own settings and view state, saved in `the-crew.panel`: which sections are open, the usage chart's window, metric, scope and paging, and the strip's paging. */
export type Panel = {
  isCompact: boolean
  /** The reasons that already opened the pane this session ('session-start', 'any-agent', a flow's title): each opens it once. */
  autoOpened?: string[]
  /** The cost-by-role breakdown under the header is open; not kept with a session's copy. */
  isCostOpen?: boolean
  /** The desktop header's full grid of figures is pinned open under its one-row strip. */
  isHeaderOpen?: boolean
  /** The desktop's breakdown by role is folded to its button, which still shows the session's estimated cost. */
  isRolesClosed?: boolean
  /** The usage chart's window: the last day (the default), the last week, or the whole session. */
  usage?: UsageWindow
  /** How many windows back the usage chart is paged; 0 ends at now. */
  usageBack?: number
  /** Whose runs the usage chart counts: this session's (the default) or every stored session of this project. */
  usageScope?: 'session' | 'all'
  /** What the usage chart stacks: agents (the default), estimated cost, or tokens (input + output). */
  usageMetric?: UsageMetric
  /** The finished strip's runs are listed as one-line rows, each opening its thread. */
  isStripList?: boolean
  /** Which page of the finished strip (or its list, or the collapsed strip) is shown; 0 is the first. */
  stripPage?: number
  /** Which page of running cards is drawn, when they take more than one. */
  runningPage?: number
  // --- crew insights (wt-b).
  /** The task chains opened to their runs, by chain key. */
  openChains?: string[]
  /** The task chains section is folded to its heading. */
  isChainsClosed?: boolean
  /** Which group of CHAIN_GROUP task chains is shown (0, the first, by default). */
  chainGroup?: number
  /** The spawned sessions section is folded to its heading. */
  isKidsClosed?: boolean
  /** The spawned sessions (by record id) whose lines are open, listing their runs. */
  openKids?: string[]
  /** Which page of the task chains' rows is drawn, when they take more than the room the desktop gives them. */
  chainPage?: number
  /** The quiet agent whose nudge message is shown, ready to send (by agent id). */
  nudgeShown?: string
}

/**
 * The rate-limit runway of the most urgent window (see hooks/runway.ts): its kind, the per cent used at the latest
 * sample, when it resets and, past the sampling floor, when it fills at its recent pace (ms since the epoch).
 */
export type RunwayView = {
  kind: string
  percent: number
  resetsAt?: number
  fullAt?: number
}

declare module 'claude-code' {
  interface PluginState {
    'the-crew': {
      flow: Flow | null
      agents: AgentRun[]
      /** The main session's own usage, drawn as the panel's first row. */
      root: AgentRun | null
      panel: Panel
      now: number
      /** The sessions this one started in the desktop app, at any depth (see hooks/children.ts). */
      children: ChildSession[]
      /** The rate-limit runway the band draws (see hooks/runway.ts); null before any rate-limit reading. */
      runway: RunwayView | null
    }
  }
}
