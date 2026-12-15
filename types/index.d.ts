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

export type Phase = 'plan' | 'design' | 'delegate' | 'review' | 'close'

export type PlannedTask = {
  title: string
  /** The profile the task will be delegated as, drawn in its costume; '' when none was given. */
  role: string
  after: number[]
}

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
}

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
    }
  }
}
