import type { AgentRun } from '../types'

import { pager, usageControls, usageNote } from './controls.tsx'
import { colorOf } from './crabs.ts'
import { chainRows } from './deskchains.tsx'
import type { Frame } from './deskframe.tsx'
import type { Rows } from './deskrows.tsx'
import { LITE_COST, svg } from './draw.ts'
import type { Planned } from './flow.ts'
import { fmtCost, jsonChars, modelName, roleOf, runCount } from './format.ts'
import { memo } from './memo.ts'
import { FIT_HEADING, fitChars, fitLine, fitRowsOf, fitTop } from './modelfit.ts'
import { LIST_FLOOR, PAGER_COST, STRIP_FLOOR, chainGroupOf, chainLineCount, kidRowsOf, layoutDesktop, listStarts, spacerHeight } from './pane.ts'
import type { ChartSource, Layout } from './pane.ts'
import type { PaneCtx } from './panectx.ts'
import { stripAlt, stripIcon, stripPages, stripRoom, stripSvg } from './strip.ts'
import { chartTop, fmtMetric, usageHeight, usageOfCached, usageSvg } from './usage.ts'
import type { UsageChart } from './usage.ts'

// The finished strip (or its list) past the rows drawn, paged to the room the layout left it: the page shown,
// its drawing, and the runs on it. Either pages past what the room holds, so every run is on one page.
// How the runs past the rows drawn show: as the strip's icons, or (`isListed`) as one-line rows.
type RestShape = { restIcons: ReturnType<typeof stripIcon>[]; isListed: boolean }

function restPaging(c: PaneCtx, d: Frame, layout: Layout<AgentRun, Planned>, { restIcons, isListed }: RestShape) {
  const { p } = c.st
  // Listed, every finished run past the rows drawn; as crabs, those not in a task chain (a chain lists its own).
  const rest = isListed ? c.v.rest : c.v.stripRest
  const { W } = d
  const { pageRoom, perList } = layout
  const restKey = JSON.stringify([W, pageRoom, restIcons])
  const restStarts: number[] = isListed
    ? listStarts(rest.length, perList)
    : restIcons.length
      ? (JSON.parse(memo.get(`sfp${restKey}`, () => JSON.stringify(stripPages(W, restIcons, pageRoom)))) as number[])
      : [0]
  const page = Math.min(p.stripPage ?? 0, restStarts.length - 1)
  const from = restStarts[page] ?? 0
  const strip = restIcons.length
    ? (JSON.parse(memo.get(`sf${page}:${restKey}`, () => JSON.stringify(stripSvg(W, restIcons.slice(from), pageRoom)))) as { source: string; height: number; shown: number })
    : null
  const shown = isListed ? Math.min(perList, rest.length - from) : (strip?.shown ?? 0)
  return { strip, runs: rest.slice(from, from + shown), pager: c.v.showStrip && rest.length > 0 ? pager(c, 'strip-pages', { page, pages: restStarts.length, from, shown, total: rest.length }) : null }
}

// What the strip (or its list) needs at least, when it shows: its pager and a first page of icons or lines.
function restFloor(c: PaneCtx, W: number, { restIcons, isListed }: RestShape): number {
  const { showStrip } = c.v
  const rest = isListed ? c.v.rest : c.v.stripRest
  return showStrip && rest.length > 0
    ? PAGER_COST + (isListed ? LIST_FLOOR * LITE_COST : Number(memo.get(`sfl${JSON.stringify([W, restIcons.slice(0, STRIP_FLOOR)])}`, () => String(stripRoom(W, restIcons.slice(0, STRIP_FLOOR))))))
    : 0
}

// The Total window's chart: a column per this many px of the width less its inset, and at least this many columns.
const TOTAL_COL_PX = 4
const TOTAL_INSET_PX = 4
const TOTAL_MIN_COLS = 24
// A planned task's drawn row, as plannedSvg draws it (px).
const PLANNED_H = 46

// The usage chart as the layout weighs it: its first drawing, its drawing at a width, and a halved one.
function chartSource(c: PaneCtx, W: number): ChartSource | null {
  const { usageAt } = c.st
  const { finished, showChart, usageMode, usageMetric, usageBack, usageRuns } = c.v
  return showChart && finished.length > 0
    ? {
        start: () => usageOfCached(usageRuns, usageAt, usageMode, usageBack, usageMode === 'total' ? Math.max(TOTAL_MIN_COLS, Math.floor((W - TOTAL_INSET_PX) / TOTAL_COL_PX)) : undefined, usageMetric),
        draw: u => memo.get(`us${JSON.stringify([W, u.mode, u.metric, u.start, u.end, u.cols, u.max, u.types, usageBack === 0])}`, () => usageSvg(W, u, usageBack === 0)),
        halve: cols => usageOfCached(usageRuns, usageAt, usageMode, usageBack, cols, usageMetric),
      }
    : null
}

// The chart's words for a screen reader: its window, metric and scope, the runs in it and its top figure.
function usageAlt({ s, st, v }: PaneCtx, usage: UsageChart): string {
  const { usageMetric } = v
  const metricWord = usageMetric === 'cost' ? `, ${s.costMetric}` : usageMetric === 'tokens' ? `, ${s.tokensMetric}` : ''
  const usageScopeWord = st.isAllSessions ? `, ${st.others.sessions + 1} ${s.sessionsWord}` : ''
  return `${s.usage}, ${s[usage.mode]}${metricWord}${usageScopeWord}: ${usage.types.reduce((n, t) => n + t.runs, 0)} ${s.agentsCount}, ${s.maxWord} ${fmtMetric(chartTop(usage), usage.metric)}${usage.metric === 'agents' ? '' : `, ${s.evenSpread}`}`
}

// What the spawned sessions' lines take of the tree: their text and a fixed part per element, the first
// What the spawned sessions' rows take of the tree: their text and a fixed part per element.
function childChars({ s, st }: PaneCtx): number {
  return kidRowsOf(st, s, fmtCost).reduce((n, r) => n + r.text.length + 120, 0)
}

// The text rows the spawned sessions take.
const childRowCount = ({ s, st }: PaneCtx): number => kidRowsOf(st, s, fmtCost).length

// The sessions this one started, under the main session: a heading that folds the section, a line per session that
// opens its runs, and the counts of what is not listed.
function childPart(c: PaneCtx) {
  const { act, kit: { Text, Button }, s, st } = c
  const toggleKid = (id: string) => () =>
    act.patch(prev => {
      const open = new Set(prev.openKids ?? [])
      if (open.has(id)) open.delete(id)
      else open.add(id)
      return { ...prev, openKids: [...open] }
    })
  return kidRowsOf(st, s, fmtCost).map(r =>
    r.kind === 'heading' ? (
      <Button key={r.key} label={`${r.isOpen ? '▾' : '▸'} ${r.text}`} plain onPress={() => act.patch(prev => ({ ...prev, isKidsClosed: !prev.isKidsClosed }))} />
    ) : r.kind === 'kid' ? (
      <Button key={r.key} label={`${r.isOpen ? '▾' : '▸'} ${r.text}`} plain onPress={toggleKid(r.id)} />
    ) : (
      <Text key={r.key} dimColor={r.kind === 'more' || r.isDim} wrap="truncate-end">
        {r.text}
      </Text>
    ),
  )
}

/**
 * The full layout's parts: the running section, the planned tasks, the finished section and the end spacer, each
 * drawn as far as the tree's budget allows (see `layoutDesktop`).
 *
 * @param c - the pane's context
 * @param d - the frame
 * @param rows - the row builders
 * @returns the elements of each part, for the desktop to place in one or two columns
 */
export function deskSections(c: PaneCtx, d: Frame, rows: Rows) {
  const { act, kit: { Text, Button }, s, st, v } = c
  const { Svg, W, WH } = d
  const { p, main } = st
  const { running, finished, planned, standouts, rest, overview, showStrip } = v
  const isListed = Boolean(p.isStripList) && showStrip && rest.length > 0
  const restIcons = showStrip && !isListed ? v.stripRest.map(stripIcon) : []
  const floorWanted = restFloor(c, W, { restIcons, isListed })
  const chart = chartSource(c, W)
  const group = chainGroupOf(v.chains, p)
  const layout = layoutDesktop({
    header: jsonChars(d.headStrip),
    details: p.isHeaderOpen ? jsonChars(d.headGrid) : 0,
    // The main session's row, and the spawned sessions' lines under it.
    main: (main ? rows.rowCost(main, { hasViewButton: false }) : 0) + childChars(c) + (!p.isChainsClosed && group.pages > 1 ? PAGER_COST : 0),
    running,
    standouts,
    planned,
    restCount: rest.length,
    isStripShown: showStrip,
    floorWanted,
    tableChars: d.costTableChars,
    chart,
    rowChars: a => rows.rowCost(a, { hasViewButton: Boolean(a.agentId) }),
    plannedChars: pl => rows.plannedDrawing(pl).length,
    runningPage: p.runningPage,
    // The task chains: their heading alone while folded, else the group of CHAIN_GROUP shown.
    chainLines: v.chains.length === 0 ? 0 : p.isChainsClosed ? 1 : chainLineCount(group.shown, p.openChains),
    chainPage: p.chainPage,
  })
  const { full, lite, runningPages, hasTable, usage, graph, hasGraph, shownPlanned, hidden, shownChainLines, chainPages } = layout
  const chainRowCount = Math.max(0, chainLineCount(group.shown, p.openChains) - 1)
  // Folded, the chains are their heading alone, drawn whatever room is left.
  const isChainsFolded = Boolean(p.isChainsClosed) && v.chains.length > 0
  // The groups of chains page past one group, apart from the page of rows the budget gives one group.
  const groupPager = !p.isChainsClosed && group.pages > 1 ? pager(c, 'chain-groups', { page: group.page, pages: group.pages, from: group.from, shown: group.shown.length, total: v.chains.length }, 'chainGroup') : null
  const chainPager = shownChainLines > 0 ? pager(c, 'chain-pages', { ...chainPages, total: chainRowCount }, 'chainPage') : null
  // The model-fit table, only in the opened list: its top rows by runs, out of the list page's room, leaving it LIST_FLOOR rows.
  const fit = isListed ? fitTop(fitRowsOf(st), Math.min(layout.pageRoom / 2, layout.pageRoom - LIST_FLOOR * LITE_COST)) : []
  const fitRoom = layout.pageRoom - fitChars(fit)
  const rested = restPaging(c, d, fit.length ? { ...layout, pageRoom: fitRoom, perList: Math.max(1, Math.floor(fitRoom / LITE_COST)) } : layout, { restIcons, isListed })
  const stripList = isListed ? rested.runs : []
  const note = usageNote(c)
  const row = (a: AgentRun, state: string) => (full.has(a) ? rows.agentRow(a, state) : lite.has(a) ? rows.liteRow(a) : null)
  // A highlight is named only over a row the budget left room for.
  const shownHighlights = overview ? overview.highlights.filter(hl => full.has(hl.a) || lite.has(hl.a)) : []
  const spacerH = spacerHeight({
    hasGraph,
    isEmpty: v.isEmpty,
    hasHidden: hidden > 0,
    hasNote: note !== null,
    hasStripButton: rest.length > 0 && showStrip,
    hasRestPager: rested.pager !== null,
    stripList: stripList.length,
    // The spawned sessions' heading and lines are text rows too.
    lite: lite.size + childRowCount(c) + (isChainsFolded ? 1 : shownChainLines) + (chainPager ? 1 : 0) + (groupPager ? 1 : 0) + (fit.length ? fit.length + 1 : 0),
  })
  const runningColors = running.map(a => colorOf(roleOf(a)))
  const finishedCount = finished.reduce((n, a) => n + runCount(a), 0)
  const working = [
    d.rolesToggle,
    hasTable && d.costTable,
    main && rows.drawn(main, `${main.description}: ${modelName(main.model)}, ${main.status === 'running' ? s.isRunning : s.isIdle}`, { hasViewButton: false }),
    ...childPart(c),
    v.isEmpty && (
      <Text key="empty" dimColor>
        {s.empty}
      </Text>
    ),
    running.length > 0 && d.section('h-run', `${s.running} · ${running.length}`, runningColors),
    ...running.map(a => row(a, s.isRunning)),
    pager(c, 'running-pages', { ...runningPages, total: running.length }, 'runningPage'),
    // The task chains, the page of rows the budget gave them after their heading, and their pager past one page.
    (shownChainLines > 0 || isChainsFolded) && (
      <Button
        key="h-chain"
        label={`${p.isChainsClosed ? '▸' : '▾'} ${s.chains} · ${v.chains.length}`}
        plain
        onPress={() => act.patch(prev => ({ ...prev, isChainsClosed: !prev.isChainsClosed, chainPage: 0 }))}
      />
    ),
    ...(shownChainLines > 0 ? chainRows(c, group.shown).slice(chainPages.from, chainPages.from + chainPages.shown) : []),
    chainPager,
    groupPager,
  ]
  const plannedPart = [
    planned.length > 0 && d.section('h-plan', `${s.planned} · ${planned.length}`),
    ...shownPlanned.map(pl => <Svg key={`plan-${pl.n}`} source={rows.plannedDrawing(pl)} alt={`${pl.n}. ${pl.title}: ${s.isPlanned}`} width={W} height={PLANNED_H} />),
    hidden > 0 && (
      <Text key="h-hidden" dimColor>
        {`+${hidden} ${s.hidden}`}
      </Text>
    ),
  ]
  const finishedPart = [
    finished.length > 0 && d.section('h-done', `${s.finished} · ${finishedCount}`),
    hasGraph && usageControls(c),
    hasGraph && usage && (
      <Svg
        key="usage"
        source={graph}
        alt={usageAlt(c, usage)}
        width={W}
        height={usageHeight}
      />
    ),
    hasGraph && note,
    ...(overview?.rows.map(a => row(a, s.isFinished)) ?? []),
    ...shownHighlights.map(hl => row(hl.a, s.isFinished)),
    rested.strip && <Svg key="strip-done" source={rested.strip.source} alt={`${rested.runs.reduce((n, a) => n + runCount(a), 0)} ${s.agentsCount}: ${stripAlt(rested.runs)}`} width={W} height={rested.strip.height} />,
    rest.length > 0 && showStrip && (
      <Button
        key="strip-list"
        label={`${p.isStripList ? '▾' : '▸'} ${s.listWord}`}
        plain
        onPress={() => act.patch(prev => ({ ...prev, isStripList: !prev.isStripList, stripPage: 0 }))}
      />
    ),
    fit.length > 0 && (
      <Text key="fit-head" bold>
        {FIT_HEADING}
      </Text>
    ),
    ...fit.map(r => (
      <Text key={`fit-${r.role}-${r.model}-${r.effort ?? ''}`} dimColor wrap="truncate-end">
        {fitLine(r)}
      </Text>
    )),
    ...stripList.map(rows.liteRow),
    rested.pager,
  ]
  const spacer = <Svg key="end-spacer" source={memo.get(`sp${WH}x${spacerH}`, () => svg(WH, spacerH, ''))} alt="end of the agents" width={WH} height={spacerH} />
  return { working, plannedPart, finishedPart, spacer }
}
