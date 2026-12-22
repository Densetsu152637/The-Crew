import type { PluginOptions } from 'claude-code'

import type { AgentRun, ChildRun, ChildSession, Flow, Panel } from '../types'
import type { ChildRuns } from './children.ts'
import { chainsOf } from './chains.ts'
import type { Chain } from './chains.ts'
import { TREE_CHARS, LITE_COST, LITE_KEPT, PANE_GUTTER, costByRole, crewStats, headerLines, headerRows, overviewOf } from './draw.ts'
import { plannedOf } from './flow.ts'
import { expandFold, withArchived } from './fold.ts'
import type { Planned } from './flow.ts'
import { averageRate, byStart, isFolded, jsonChars, sessionRate, totals } from './format.ts'
import { USAGE_COLS } from './usage.ts'
import type { UsageChart, UsageMetric, UsageWindow } from './usage.ts'

// The Pane's model: what the panel shows, and what of it fits. Everything here is a plain function of its
// arguments (the reading of state is register.tsx's, the drawing is its renderers'), so a layout is testable
// from numbers alone. Sizes are in serialized-tree characters unless said otherwise.

/** From this many columns the desktop pane lays its agents in two columns, COLUMN_GAP cells apart. */
export const WIDE_COLUMNS = 112
/** The gap between the two columns of a wide pane, in cells. */
export const COLUMN_GAP = 2
/** What the usage chart's controls (its window and paging, its metric, its scope) add to the tree, at most. */
export const USAGE_CONTROLS_COST = 1500
/** What a strip's page controls add to the tree, at most: kept out of the room the page itself takes. */
export const PAGER_COST = 800
/**
 * What the rows above the finished strip leave it, at least: room for its first STRIP_FLOOR crabs, or, listed,
 * LIST_FLOOR rows. Many running agents would otherwise leave a crab or two a page.
 */
export const STRIP_FLOOR = 24
/** The fewest rows the finished section keeps when it is listed. */
export const LIST_FLOOR = 6
// A room in tree characters, rounded down to this step before it keys a cached layout.
const ROOM_STEP = 2000
/** A room in tree characters rounded down to ROOM_STEP, so a layout is cached for a range of rooms, not for each. */
export const coarse = (room: number): number => Math.floor(room / ROOM_STEP) * ROOM_STEP
// What the header's rows and the other fixed parts of the pane keep from the tree before any agent row is drawn.
const FIXED_FULL = 3000
const FIXED_COMPACT = 4000

/** What other stored sessions of this project add to All sessions' chart. */
export type OtherSessions = { runs: AgentRun[]; sessions: number; folded: number }

/** What a redraw reads: the stored state, the clocks, and what the chart's scope asked to be read besides. */
export type PaneState = {
  list: AgentRun[]
  f: Flow | null
  p: Panel
  // The main session's row, pinned first; null only before the session started.
  main: AgentRun | null
  isDesktop: boolean
  // The latest start or tick the panel knows of.
  at: number
  // The clock now, while anything runs on the desktop (it counts each running time on by itself); else `at`.
  clockAt: number
  // `clockAt` in whole minutes: a drawing kept for the minute is keyed by it.
  minute: number
  isBusyNow: boolean
  // The time the usage chart ends at.
  usageAt: number
  isAllSessions: boolean
  others: OtherSessions
  // The finished rows folded out of the live list this process (see fold.ts), oldest first; listed only when the
  // finished list is open, and charted.
  archived?: readonly AgentRun[]
  // The sessions this one started in the desktop app, at any depth (see children.ts).
  children?: readonly ChildSession[]
  // The runs of the spawned sessions whose lines are open, by record id (read only while open).
  kidRuns?: Readonly<Record<string, ChildRuns>>
}

/** What the state shows, as the sections and figures both surfaces draw from. */
export type PaneView = {
  running: AgentRun[]
  finished: AgentRun[]
  planned: Planned[]
  everyone: AgentRun[]
  t: ReturnType<typeof totals>
  crew: ReturnType<typeof crewStats>
  // The pane's title says "Agents"; inside, only the flow's own name.
  title: string
  isEmpty: boolean
  summary: string
  // The terminal's breakdown by role, when open.
  breakdown: ReturnType<typeof costByRole>
  showChart: boolean
  showStrip: boolean
  overview: ReturnType<typeof overviewOf> | null
  // The finished runs drawn as rows: the ones that stand out (or the one run there is); the rest are a strip.
  standouts: AgentRun[]
  // Every finished run not a standout, chained or not: what the opened list pages through, so each is reachable.
  rest: AgentRun[]
  // `rest` less the runs of a task chain: the strip's crabs, as a chain lists its own runs (see chainRows).
  stripRest: AgentRun[]
  usageMode: UsageWindow
  usageMetric: UsageMetric
  usageBack: number
  usageRuns: AgentRun[]
  hasEarlier: boolean
  // Task chains (see chains.ts): their finished runs are also listed in their chain, and are left out of the strip's crabs only.
  chains: Chain[]
  // Whether a quiet agent's row carries the nudge button (the `nudgeButton` setting).
  isNudgeOn: boolean
}

/**
 * The finished runs past the rows drawn, by start. The archived runs are added only while the list is open: then the
 * folded row stands only for what the archive does not hold (runs folded out of a stored copy), or goes.
 */
const restOf = (live: AgentRun[], archived: readonly AgentRun[]): AgentRun[] => byStart(expandFold(live, archived))

/**
 * One spawned session as a line: indented by its depth, its title, state, subagents (how many run, how many failed)
 * and its estimated cost (≈), main session and subagents together.
 */
export function childLine(c: ChildSession, words: { isRunning: string; isIdle: string; isArchived: string; agentsCount: string; failed: string }, fmt: (usd: number) => string): string {
  const state = c.status === 'running' ? words.isRunning : c.status === 'archived' ? words.isArchived : words.isIdle
  const runs = `${c.agents} ${words.agentsCount}${c.running ? ` (${c.running} ${words.isRunning})` : ''}${c.failed ? `, ${c.failed} ${words.failed}` : ''}`
  return `${'  '.repeat(Math.max(0, c.depth - 1))}${c.title || c.id.slice(0, 8)} · ${state} · ${runs} · ≈${fmt(c.costUsd)}`
}

/** The pane lists at most this many spawned sessions, then one "+N more" line. */
export const CHILD_LINES = 12

/** The spawned sessions listed (the first CHILD_LINES), and how many more a "+N more" line counts. */
export function childrenShown<C>(kids: readonly C[]): { shown: readonly C[]; more: number } {
  return { shown: kids.slice(0, CHILD_LINES), more: Math.max(0, kids.length - CHILD_LINES) }
}

/** The task chains are shown this many at a time, with a pager past one group. */
export const CHAIN_GROUP = 10

/**
 * The group of task chains shown: none while the section is folded, else CHAIN_GROUP of them from the group asked
 * for (clamped to the groups there are), with the pager's figures.
 */
export function chainGroupOf<C>(chains: readonly C[], p: { isChainsClosed?: boolean; chainGroup?: number }): { shown: readonly C[]; page: number; pages: number; from: number } {
  const pages = Math.max(1, Math.ceil(chains.length / CHAIN_GROUP))
  const page = Math.max(0, Math.min(p.chainGroup ?? 0, pages - 1))
  const from = page * CHAIN_GROUP
  return { shown: p.isChainsClosed ? [] : chains.slice(from, from + CHAIN_GROUP), page, pages, from }
}

/** The text rows a chain list takes: a heading, then a line per chain and a line per run of each open chain. */
export function chainLineCount(chains: readonly Chain[], open: readonly string[] | undefined): number {
  if (chains.length === 0) return 0
  const opened = new Set(open ?? [])
  return 1 + chains.reduce((n, c) => n + 1 + (opened.has(c.key) ? c.runs.length : 0), 0)
}

/** The terminal lists at most this many of the task chains' lines (a chain's, or a run's of an open chain), then "+N more". */
export const CHAIN_LINES = 12

/** One of the task chains' lines in the terminal: a chain's own, or (with `run`) one of an open chain's runs. */
export type ChainLine = { chain: Chain; run?: AgentRun }

/**
 * The task chains' lines the terminal lists: the first CHAIN_LINES, how many more a "+N more" line counts, and the
 * chains not wholly listed (their line cut, or an open one's runs cut), whose finished runs go back among the glyphs.
 *
 * @param chains - the chains, in the order drawn
 * @param open - the keys of the chains opened to their runs
 */
export function chainLinesShown(chains: readonly Chain[], open: readonly string[] | undefined): { shown: ChainLine[]; more: number; cut: Chain[] } {
  const opened = new Set(open ?? [])
  const all = chains.flatMap((chain): ChainLine[] => [{ chain }, ...(opened.has(chain.key) ? chain.runs.map(run => ({ chain, run })) : [])])
  const shown = all.slice(0, CHAIN_LINES)
  const cut = [...new Set(all.slice(CHAIN_LINES).map(l => l.chain))]
  return { shown, more: all.length - shown.length, cut }
}

/** One run of an opened spawned session as a line: its role, title, state and estimated cost, indented under it. */
export function childRunLine(r: ChildRun, depth: number, words: { isRunning: string; isIdle: string; isFinished: string; failed: string }, fmt: (usd: number) => string): string {
  const state = r.status === 'running' ? words.isRunning : r.status === 'failed' ? words.failed : r.status === 'idle' ? words.isIdle : words.isFinished
  return `${'  '.repeat(depth + 1)}${r.role} · ${r.description || '—'} · ${state} · ≈${fmt(r.costUsd)}`
}

/** One row of the spawned sessions section: its heading, a session's line, one of an opened session's runs, or a count. */
export type KidRow =
  | { kind: 'heading'; key: string; text: string; isOpen: boolean }
  | { kind: 'kid'; key: string; text: string; isOpen: boolean; id: string; isDim: boolean }
  | { kind: 'run'; key: string; text: string; isDim: boolean }
  | { kind: 'more'; key: string; text: string }

type KidWords = { spawned: string; agentsCount: string; isRunning: string; isIdle: string; isArchived: string; isFinished: string; failed: string; moreWord: string }

/**
 * The spawned sessions section as rows, for both surfaces: the heading (a toggle for the section), then, unless the
 * section is folded, a line per listed session (a toggle for its runs) with an opened one's runs under it, and the
 * "+N more" counts. Empty when this session started none.
 */
export function kidRowsOf(st: Pick<PaneState, 'children' | 'kidRuns' | 'p'>, words: KidWords, fmt: (usd: number) => string): KidRow[] {
  const kids = st.children ?? []
  if (kids.length === 0) return []
  const isOpen = !st.p.isKidsClosed
  const out: KidRow[] = [{ kind: 'heading', key: 'h-kids', text: childrenHeading(kids, words, fmt), isOpen }]
  if (!isOpen) return out
  const opened = new Set(st.p.openKids ?? [])
  const { shown, more } = childrenShown(kids)
  for (const k of shown) {
    const isKidOpen = opened.has(k.id)
    out.push({ kind: 'kid', key: `kid-${k.id}`, text: childLine(k, words, fmt), isOpen: isKidOpen, id: k.id, isDim: k.status !== 'running' })
    if (!isKidOpen) continue
    const listed = st.kidRuns?.[k.id]
    for (const [i, r] of (listed?.runs ?? []).entries()) out.push({ kind: 'run', key: `kid-${k.id}-run-${i}`, text: childRunLine(r, k.depth, words, fmt), isDim: r.status !== 'running' })
    if (listed && listed.more > 0) out.push({ kind: 'more', key: `kid-${k.id}-more`, text: `${'  '.repeat(k.depth + 1)}+${listed.more} ${words.moreWord}` })
  }
  if (more > 0) out.push({ kind: 'more', key: 'kids-more', text: `+${more} ${words.moreWord}` })
  return out
}

/** The spawned sessions' heading: how many, their subagents and their estimated cost together. */
export function childrenHeading(kids: readonly ChildSession[], words: { spawned: string; agentsCount: string }, fmt: (usd: number) => string): string {
  const agents = kids.reduce((n, c) => n + c.agents, 0)
  const cost = kids.reduce((n, c) => n + c.costUsd, 0)
  return `${words.spawned} · ${kids.length} · ${agents} ${words.agentsCount} · ≈${fmt(cost)}`
}

/** What the pane shows of a state. Settings: each section can be left out (`showChart`, `showHighlights`, `showStrip`). */
export function deriveView(st: PaneState, options: PluginOptions): PaneView {
  const { list, f, p, main, at, usageAt, others } = st
  const running = list.filter(a => a.status === 'running').reverse()
  const finished = list.filter(a => a.status !== 'running').reverse()
  const planned = plannedOf(f, list)
  const everyone = main ? [main, ...list] : list
  const t = totals(everyone, at)
  const crew = crewStats(list, at)
  const chains = chainsOf(list)
  // A finished run in a chain is listed there too: it still counts for the highlights and the opened list, and is
  // left out only of the strip's crabs.
  const chained = new Set(chains.flatMap(c => c.runs))
  const found = finished.length > 0 ? overviewOf(finished, at) : null
  const overview = found && options.showHighlights === 'off' ? { ...found, highlights: [] } : found
  const standouts = overview ? [...overview.rows, ...overview.highlights.map(hl => hl.a)] : []
  const usageMode: UsageWindow = p.usage ?? (options.defaultWindow === 'week' || options.defaultWindow === 'total' ? options.defaultWindow : 'day')
  const archived = st.archived ?? []
  const usageRuns = others.runs.length || archived.length ? [...withArchived(list, archived), ...others.runs] : list
  // Earlier pages back only while a subagent started before the window shown.
  const firstStart = usageRuns.reduce((m, a) => (isFolded(a) ? m : Math.min(m, a.startedAt)), Infinity)
  const usageBack = usageMode === 'total' ? 0 : (p.usageBack ?? 0)
  const rest = restOf(finished.filter(a => !standouts.includes(a)), p.isStripList && options.showStrip !== 'off' ? archived : [])
  return {
    running,
    finished,
    planned,
    everyone,
    t,
    crew,
    title: f && !f.isFinished ? f.title : '',
    isEmpty: list.length === 0 && planned.length === 0,
    summary: headerLines(headerRows(t, sessionRate(everyone, at), averageRate(t), false, crew)).join('; '),
    breakdown: p.isCostOpen ? costByRole(expandFold(everyone, archived)) : [],
    showChart: options.showChart !== 'off',
    showStrip: options.showStrip !== 'off',
    overview,
    standouts,
    rest,
    stripRest: chained.size ? rest.filter(a => !chained.has(a)) : rest,
    usageMode,
    usageMetric: p.usageMetric ?? 'agents',
    usageBack,
    usageRuns,
    hasEarlier: usageMode !== 'total' && usageAt - (usageBack + 1) * USAGE_COLS[usageMode][0] > firstStart,
    chains,
    isNudgeOn: options.nudgeButton === 'on',
  }
}

/**
 * The desktop's widths in pixels from the pane's width in cells: the header's `head`, and each agent column.
 * A wide pane (WIDE_COLUMNS or more) lays the agents in two columns: running and planned at the left, the
 * finished section at the right, each `column` wide; the header spans both.
 */
export type PaneWidths = { isWide: boolean; column: number; head: number }

/**
 * The desktop's widths from the pane's width in cells.
 * @param bodyColumns The pane's columns; 0 reads as 40.
 */
export function paneWidths(bodyColumns: number): PaneWidths {
  const columns = bodyColumns || 40
  const whole = Math.min(1800, Math.max(120, columns * 8 - 8 - PANE_GUTTER))
  const isWide = columns >= WIDE_COLUMNS
  const column = isWide ? Math.min(860, Math.floor((whole - COLUMN_GAP * 8) / 2)) : Math.min(900, whole)
  return { isWide, column, head: isWide ? 2 * column + COLUMN_GAP * 8 : column }
}

/**
 * What the collapsed desktop pane's one strip may take: the tree less the header, the open details grid, the
 * role table, the strip's page controls and a fixed part. Rounded down, so a header whose figures change
 * length does not lay the strip out again.
 */
export const compactRoom = (chars: { header: number; details: number; table: number }): number =>
  coarse(TREE_CHARS - chars.header - chars.details - FIXED_COMPACT - PAGER_COST - chars.table)

/** The usage chart as the budget draws it: the first try, its drawing, and the same over fewer columns. */
export type ChartSource = {
  start: () => UsageChart
  draw: (chart: UsageChart) => string
  halve: (cols: number) => UsageChart
}

/** What the desktop's full layout is weighed from. Rows are opaque to it: it only asks what they cost. */
export type Budget<R extends object, P extends { title: string }> = {
  // The header strip's characters, the open details grid's (else 0) and the main session's row (else 0).
  header: number
  details: number
  main: number
  running: readonly R[]
  standouts: readonly R[]
  planned: readonly P[]
  // The finished runs that are not standouts, and whether the strip (or its list) shows them.
  restCount: number
  isStripShown: boolean
  // What the strip's floor asks to keep (see STRIP_FLOOR), and the role table's characters (0 for none).
  floorWanted: number
  tableChars: number
  // The chart, when the finished section has one to draw.
  chart: ChartSource | null
  // A row drawn whole; a planned task's drawing, in characters.
  rowChars: (row: R) => number
  plannedChars: (task: P) => number
  // The page of running cards asked for, when they take more than one (0, the first, by default).
  runningPage?: number
  // The task chains' text rows (see chainLineCount), placed after the running cards, before the finished section.
  chainLines?: number
  // The page of the chains' rows asked for, when they take more than their room (0, the first, by default).
  chainPage?: number
}

/**
 * What fits: the rows drawn whole and as one line, the table, the chart, the planned tasks, and the room the
 * finished strip's page has.
 */
export type Layout<R extends object, P> = {
  full: ReadonlySet<R>
  lite: ReadonlySet<R>
  // Whether every running agent's card fit on one page.
  isRunningFirst: boolean
  // The running cards' pages: which one is drawn, how many there are, and where it starts and how many it holds.
  runningPages: { page: number; pages: number; from: number; shown: number }
  hasTable: boolean
  usage: UsageChart | null
  graph: string
  hasGraph: boolean
  shownPlanned: P[]
  // The agents, planned tasks and finished runs the budget left out, counted.
  hidden: number
  // What the finished strip's page may take, and how many one-line rows a listed page holds.
  pageRoom: number
  perList: number
  // How many of the task chains' text rows are drawn: their heading and the rows of the page shown (0 for none).
  shownChainLines: number
  // The chains' rows past their heading in pages, when they take more than their room: which page is drawn, how
  // many there are, and where it starts and how many rows it holds. One page holding every row when they fit.
  chainPages: { page: number; pages: number; from: number; shown: number }
}

/**
 * What is left of the tree budget as rows are placed, and which rows are drawn in full or as one line. A working set:
 * `place` and the checks beside it update it in place, and it never leaves the layout that made it.
 */
type Ledger<R extends object> = { room: number; full: Set<R>; lite: Set<R> }

// Rows are drawn in order while the tree budget lasts, keeping room for up to LITE_KEPT later agents as
// one-line rows; past that budget the rest are one-line rows, and past even those, left out.
function place<R extends object>(l: Ledger<R>, rows: readonly R[], reserve: number, rowChars: (row: R) => number): void {
  rows.forEach((a, i) => {
    // Once one row is a one-line row, every later one is too: their drawings are never built.
    const cost = l.lite.size === 0 ? rowChars(a) : Infinity
    // Weighed against the room rounded down, so a cost or a time growing by a character does not flip the
    // last card between drawn and one-line from one redraw to the next.
    if (l.lite.size === 0 && cost + Math.min(rows.length - i - 1, LITE_KEPT) * LITE_COST + reserve <= coarse(l.room)) {
      l.room -= cost
      l.full.add(a)
    } else if (LITE_COST <= l.room) {
      l.room -= LITE_COST
      l.lite.add(a)
    }
  })
}

// The running cards split into pages, each as many whole cards as fit the room less `reserve` (at least one): a
// running agent is always a card, never a one-line row, and the cards past the room are a page away.
function runningChunks<R extends object>(room: number, running: readonly R[], reserve: number, rowChars: (row: R) => number): number[] {
  const starts: number[] = []
  let used = Infinity
  running.forEach((a, i) => {
    const cost = rowChars(a)
    if (used + cost + reserve > coarse(room)) {
      starts.push(i)
      used = 0
    }
    used += cost
  })
  return starts.length ? starts : [0]
}

/** The chart (and the breakdown table, when the finished section comes first) takes at most this share of what is left: a third. */
const CHART_SHARE = 3
/** The fewest columns the chart is halved down to before it is left out. */
const MIN_CHART_COLS = 12

// The chart takes at most a third of what is left: past that its columns are halved, coarser but whole, and
// only one that still will not fit at a dozen columns is left out, with its controls.
function fitChart(chart: ChartSource | null, room: number): { usage: UsageChart | null; graph: string } {
  if (!chart) return { usage: null, graph: '' }
  let usage = chart.start()
  let graph = chart.draw(usage)
  while (graph.length > coarse(room) / CHART_SHARE && usage.cols > MIN_CHART_COLS) {
    usage = chart.halve(Math.floor(usage.cols / 2))
    graph = chart.draw(usage)
  }
  return { usage, graph }
}

// The planned tasks that fit what is left, in order; the first that does not ends them.
function fitPlanned<P extends { title: string }>(l: { room: number }, planned: readonly P[], plannedChars: (task: P) => number): P[] {
  const shown: P[] = []
  for (const task of planned) {
    const cost = plannedChars(task) + task.title.length + 300
    if (cost > l.room) break
    l.room -= cost
    shown.push(task)
  }
  return shown
}

/**
 * The chains' rows past their heading (`lines` counts the heading too) as pages of what `room` holds: one page
 * when every row fits, else pages of what fits beside the heading and the pager. None drawn when not even one row
 * would fit; those rows are then counted as left out, and their runs are still in the opened list.
 *
 * @param lines - the chains' text rows, heading included (see chainLineCount)
 * @param room - the tree characters they may take
 * @param asked - the page asked for, clamped to the pages there are
 */
export function pageChains(lines: number, room: number, asked: number): { page: number; pages: number; from: number; shown: number } {
  const rows = Math.max(0, lines - 1)
  if (rows === 0) return { page: 0, pages: 1, from: 0, shown: 0 }
  if (lines * LITE_COST <= room) return { page: 0, pages: 1, from: 0, shown: rows }
  const perPage = Math.floor((room - PAGER_COST) / LITE_COST) - 1
  if (perPage < 1) return { page: 0, pages: 1, from: 0, shown: 0 }
  const pages = Math.ceil(rows / perPage)
  const page = Math.max(0, Math.min(asked, pages - 1))
  const from = page * perPage
  return { page, pages, from, shown: Math.min(perPage, rows - from) }
}

/**
 * Decides what the desktop's full layout draws. When every running agent's card fits, the cards come first and
 * nothing else takes their room: the breakdown by role, the chart, the finished strip's floor and the standout
 * rows take what they leave. When they cannot all fit anyway (dozens running at once), the rest keep their share
 * first, and the running cards past what is left are one-line rows.
 */
export function layoutDesktop<R extends object, P extends { title: string }>(b: Budget<R, P>): Layout<R, P> {
  const l: Ledger<R> = { room: TREE_CHARS - b.header - b.details - FIXED_FULL - b.main, full: new Set(), lite: new Set() }
  const listed = [...b.running, ...b.standouts]
  const standoutReserve = Math.min(b.standouts.length, LITE_KEPT) * LITE_COST
  // Running agents first, always as whole cards; when they take more than the room, a page of them at a time.
  // Cards that need more than one page page within two thirds of the room, so the finished section keeps its share.
  const reserve = standoutReserve + 2 * PAGER_COST
  const whole = runningChunks(l.room, b.running, reserve, b.rowChars)
  const starts = whole.length === 1 ? whole : runningChunks(l.room - coarse(l.room) / CHART_SHARE, b.running, reserve, b.rowChars)
  const page = Math.max(0, Math.min(b.runningPage ?? 0, starts.length - 1))
  const from = starts[page] ?? 0
  const shownRunning = b.running.slice(from, starts[page + 1] ?? b.running.length)
  const isRunningFirst = starts.length === 1
  for (const a of shownRunning) {
    l.room -= b.rowChars(a)
    l.full.add(a)
  }
  // The running cards' own pager, drawn when they page.
  if (!isRunningFirst) l.room -= PAGER_COST
  // The task chains next, a text row each, in what leaves the finished strip its floor; past that, a page of them.
  const chainLines = b.chainLines ?? 0
  const chainRoom = coarse(l.room) - Math.min(Math.max(0, l.room), b.floorWanted) - 2 * PAGER_COST
  const chainPages = pageChains(chainLines, chainRoom, b.chainPage ?? 0)
  const shownChainLines = chainPages.shown > 0 ? 1 + chainPages.shown : 0
  if (chainPages.pages > 1) l.room -= PAGER_COST
  l.room -= shownChainLines * LITE_COST
  // The breakdown by role: first among the rest, where what is left holds it.
  const hasTable = b.tableChars > 0 && b.tableChars <= (isRunningFirst ? coarse(l.room) : coarse(l.room) / CHART_SHARE)
  if (hasTable) l.room -= b.tableChars
  const { usage, graph } = fitChart(b.chart, l.room)
  // A graph that would take more than a third of what is left is not drawn.
  const hasGraph = graph.length > 0 && graph.length <= coarse(l.room) / CHART_SHARE
  if (hasGraph) l.room -= jsonChars(graph) + USAGE_CONTROLS_COST
  // The runs not drawn as rows keep a floor of what is left, whatever the rows after it take.
  const floor = Math.max(0, Math.min(l.room, b.floorWanted))
  l.room -= floor
  place(l, b.standouts, 0, b.rowChars)
  const shownPlanned = fitPlanned(l, b.planned, b.plannedChars)
  l.room += floor
  // Rounded down, so rows whose drawings change length by a little leave the strip's pages as they were.
  const pageRoom = coarse(l.room - PAGER_COST)
  return {
    full: l.full,
    lite: l.lite,
    isRunningFirst,
    runningPages: { page, pages: starts.length, from, shown: shownRunning.length },
    hasTable,
    usage,
    graph,
    hasGraph,
    shownPlanned,
    // Running cards on other pages are a page away, not left out.
    hidden: listed.length - (b.running.length - shownRunning.length) - l.full.size - l.lite.size + b.planned.length - shownPlanned.length + (b.isStripShown ? 0 : b.restCount) + (chainLines > 0 && shownChainLines === 0 ? chainLines - 1 : 0),
    pageRoom,
    perList: Math.max(1, Math.floor(pageRoom / LITE_COST)),
    shownChainLines,
    chainPages,
  }
}

/** The first run of each page of `count` listed rows, `perPage` to a page. */
export const listStarts = (count: number, perPage: number): number[] => Array.from({ length: Math.ceil(count / perPage) }, (_, i) => i * perPage)

/** Which rows of the desktop pane the engine counts as one row each while they draw taller. */
export type TextRows = {
  hasGraph: boolean
  isEmpty: boolean
  hasHidden: boolean
  hasNote: boolean
  hasStripButton: boolean
  hasRestPager: boolean
  stripList: number
  lite: number
}

/**
 * The rows drawn as text (buttons, notes, one-line rows): the engine counts each as one row of the pane, while
 * the desktop draws them taller, so a spacer at the end of this height lets the pane scroll to its true end.
 */
export const spacerHeight = (r: TextRows): number => {
  const rows =
    1 +
    (r.hasGraph ? 2 : 0) +
    (r.isEmpty ? 1 : 0) +
    (r.hasHidden ? 1 : 0) +
    (r.hasNote && r.hasGraph ? 1 : 0) +
    (r.hasStripButton ? 1 : 0) +
    (r.hasRestPager ? 1 : 0) +
    r.stripList +
    r.lite
  return Math.ceil((rows * 8 + 48) / 4) * 4
}
