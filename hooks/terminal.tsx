import type { AgentRun } from '../types'

import { pager, toggleCompact, usageControls, usageNote } from './controls.tsx'
import { colorOf } from './crabs.ts'
import { fmtRunway } from './ctxfill.ts'
import { chainRunText, chainText } from './deskchains.tsx'
import { STATUS_GLYPH, costRows, ctxBar, headerRows, highlightLines } from './draw.ts'
import { ACCENT } from './flow.ts'
import type { Planned } from './flow.ts'
import { averageRate, byStart, ctxOf, elapsed, fmtCost, fmtMinutes, fmtRate, fmtTime, fmtTokens, progressOf, rateOf, roleLabel, roleOf, roleWord, runModel, runTitle, sessionRate } from './format.ts'
import { FIT_HEADING, fitLine, fitRowsOf } from './modelfit.ts'
import { nudgeControls } from './nudge.tsx'
import { chainGroupOf, chainLinesShown, kidRowsOf } from './pane.ts'
import type { PaneCtx } from './panectx.ts'
import { quietFor } from './quiet.ts'
import { fmtTools } from './toolmix.ts'
import { axisLabel, fmtMetric, legendFigure, usageGutter, usageMarks, usageOfCached, usageScale, usageText } from './usage.ts'
import type { UsageChart } from './usage.ts'

// --- the terminal: the same content in text rows.

// The narrowest body drawn, and the width taken when the surface reports none (columns).
const MIN_COLS = 24
const DEFAULT_COLS = 40
// A context bar's width: what the row's figures leave of the body, within these bounds (columns).
const BAR_MIN = 6
const BAR_MAX = 20
const BAR_FIGURES = 34
// A section's rule is at most this wide (columns).
const RULE_MAX = 60
// The model-fit table's rows at most, the most runs first.
const FIT_ROWS_MAX = 12
// The usage chart's line is at least this wide, and two columns narrower than the body (columns).
const CHART_MIN = 8
const CHART_INSET = 2

// An agent as three lines: its title and state, its role and model, and its context bar with the figures.
function terminalRow(c: PaneCtx, a: AgentRun, barW: number) {
  const { kit: { Box, Text }, s, st } = c
  const { at } = st
  const color = colorOf(roleOf(a))
  const ctx = ctxOf(a)
  const progress = progressOf(a)
  const model = runModel(a)
  const steps = a.stepTotal ? `${a.stepDone ?? 0}/${a.stepTotal}${a.stepNote ? ' ' + a.stepNote : ''} · ` : ''
  const quietMs = quietFor(a, at)
  const runway = fmtRunway(a, s.turnsWord)
  const ctxMarks = `${a.compacts ? ` ${s.compactedMark}${a.compacts}` : ''}${runway ? ` ${runway}` : ''}`
  return (
    <Box key={a.id} flexDirection="column" marginBottom={1}>
      <Box flexDirection="row" gap={1}>
        <Text color={color}>▣</Text>
        <Text bold wrap="truncate-end">
          {runTitle(a)}
        </Text>
        <Text color={a.status === 'failed' ? 'red' : a.status === 'done' ? 'green' : color}>{STATUS_GLYPH[a.status]}</Text>
      </Box>
      <Text dimColor wrap="truncate-end">
        {'  '}
        {roleLabel(a)}
        {quietMs > 0 ? <Text color="yellow">{` · ${s.quiet} ${fmtMinutes(quietMs)}`}</Text> : null}
        {` · ${model}`}
        {a.round > 1 ? ` · ${s.round} ${a.round}` : ''}
        {a.tools?.length ? ` · ${fmtTools(a.tools)}` : ''}
      </Text>
      {nudgeControls(c, a, quietMs)}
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
          {steps}{s.ctx} {ctx}%{ctxMarks} · {fmtTokens(a.contextTokens)} ≈{fmtCost(a.costUsd)} · {fmtRate(rateOf(a, at))} {fmtTime(elapsed(a, at))}
        </Text>
      </Text>
    </Box>
  )
}

// The types in the window, as many as ran, in the chart's colours.
const usageLegend = ({ kit: { Text } }: PaneCtx, u: UsageChart) => (
  <Text key="usage-legend" wrap="wrap">
    {u.types.map((t, i) => (
      <Text key={`lg-${t.role}`}>
        {i ? '  ' : ''}
        <Text color={t.color}>■</Text>
        <Text dimColor>{` ${roleWord(t.role)} ${legendFigure(t, u.metric)}`}</Text>
      </Text>
    ))}
  </Text>
)

// The usage chart as text lines: the line, its marks, its axis and legend, and the scope's note.
function terminalChart(c: PaneCtx, cols: number) {
  const { kit: { Text }, s, st, v } = c
  const { usageRuns, usageMode, usageMetric, usageBack } = v
  // The scale's gutter comes out of the line's width: measured on a first pass, its figure from the second.
  const chartOf = (w: number) => usageOfCached(usageRuns, st.usageAt, usageMode, usageBack, Math.max(CHART_MIN, w), usageMetric)
  const gutter = usageGutter(chartOf(cols - CHART_INSET))
  const u = chartOf(cols - CHART_INSET - gutter)
  const lead = Math.max(gutter, usageGutter(u))
  const label = usageBack === 0 && usageMode !== 'total' ? s.now : axisLabel(u.end, u.mode, true)
  return [
    <Text key="usage-chart" wrap="truncate-end">
      <Text dimColor>{`${usageScale(u).padStart(lead - 1)} `}</Text>
      <Text color={ACCENT}>{usageText(u)}</Text>
    </Text>,
    <Text key="usage-marks" dimColor wrap="truncate-end">
      {usageMarks(u, usageBack === 0, lead)}
    </Text>,
    <Text key="usage-axis" dimColor wrap="truncate-end">
      {`${axisLabel(u.start, u.mode, usageBack > 0)} → ${label} · ${s.maxWord} ${fmtMetric(u.max, u.metric)}`}
    </Text>,
    usageLegend(c, u),
    usageNote(c),
  ]
}

// The title row: the session's title, and the collapse and cost-breakdown toggles.
function terminalTitle(c: PaneCtx) {
  const { act, kit: { Box, Text, Button }, s, st, v } = c
  const toggleCost = (
    <Button
      key="cost"
      label={`${st.p.isCostOpen ? '▾' : '▸'} ${s.costByRole}`}
      plain
      onPress={() => act.patch(prev => ({ ...prev, isCostOpen: !prev.isCostOpen }))}
    />
  )
  const controls = (
    <Box key="controls" flexDirection="row" gap={2}>
      {toggleCompact(c)}
      {toggleCost}
    </Box>
  )
  return (
    <Box flexDirection="row" justifyContent="space-between">
      <Text bold wrap="truncate-end">
        {v.title}
      </Text>
      {controls}
    </Box>
  )
}

// The header's figures, a text line per row of tiles.
function terminalFigures({ kit: { Text }, st, v }: PaneCtx) {
  const { t, everyone, crew } = v
  return headerRows(t, sessionRate(everyone, st.at), averageRate(t), false, crew).map((r, i) => (
    <Text key={`hr-${i}`} wrap="truncate-end">
      {r.map((tl, j) => (
        <Text key={`hc-${j}`}>
          {j ? <Text dimColor> · </Text> : null}
          <Text dimColor>{tl.k} </Text>
          <Text bold>{tl.v}</Text>
        </Text>
      ))}
    </Text>
  ))
}

// The breakdown: aligned columns with a bar of each role's share.
const terminalCost = ({ kit: { Text }, v }: PaneCtx) =>
  costRows(v.breakdown, v.t.cost).map((line, i) => (
    <Text key={`cost-${i}`} dimColor wrap="truncate-end">
      {`  ${line}`}
    </Text>
  ))

// Collapsed: one glyph per agent, the main session first, then a dim one per planned task.
function terminalCompact({ kit: { Text }, st, v }: PaneCtx) {
  const { list, main } = st
  return (
    <Text wrap="truncate-end">
      {[...(main ? [main] : []), ...byStart(list)].map(a => (
        <Text key={a.id} color={colorOf(roleOf(a))}>
          {STATUS_GLYPH[a.status]}{' '}
        </Text>
      ))}
      {v.planned.map(pl => (
        <Text key={`plan-${pl.n}`} dimColor>
          ◷{' '}
        </Text>
      ))}
    </Text>
  )
}

// A planned task as two lines: its number, title and role's mark, then its role and what it waits for.
function terminalPlanned({ kit: { Box, Text }, s }: PaneCtx, pl: Planned) {
  const role = pl.role || 'other'
  return (
    <Box key={`plan-${pl.n}`} flexDirection="column" marginBottom={1}>
      <Text dimColor wrap="truncate-end">
        <Text color={colorOf(role)}>▢</Text> {pl.n}. {pl.title} ◷
      </Text>
      <Text dimColor wrap="truncate-end">
        {'  '}
        {roleWord(role)}
        {pl.after.length ? ` · ${s.after} ${pl.after.join(', ')}` : ''}
      </Text>
    </Box>
  )
}

// The task chains: a heading, a line per chain (its key pressable to open it), a line per run of an open one; the
// first CHAIN_LINES of those, then how many more (see chainLinesShown).
function terminalChains(c: PaneCtx, cols: number) {
  const { act, kit: { Box, Text, Button }, s, st, v } = c
  if (v.chains.length === 0) return null
  const open = new Set(st.p.openChains ?? [])
  const toggle = (key: string) => () =>
    act.patch(prev => ({ ...prev, openChains: (prev.openChains ?? []).includes(key) ? (prev.openChains ?? []).filter(k => k !== key) : [...(prev.openChains ?? []), key] }))
  const group = chainGroupOf(v.chains, st.p)
  const { shown, more } = chainLinesShown(group.shown, st.p.openChains)
  return (
    <Box key="chains" flexDirection="column">
      <Text dimColor>{'─'.repeat(Math.min(cols, RULE_MAX))}</Text>
      <Button key="h-chain" label={`${st.p.isChainsClosed ? '▸' : '▾'} ${s.chains} · ${v.chains.length}`} plain onPress={() => act.patch(prev => ({ ...prev, isChainsClosed: !prev.isChainsClosed }))} />
      {shown.map(({ chain: ch, run: a }) =>
        a ? (
          <Text key={`chain-${ch.key}-${a.id}`} wrap="truncate-end">
            {'  '}
            {runTitle(a)} <Text dimColor>{chainRunText(c, a)}</Text>
          </Text>
        ) : (
          <Box key={`chain-${ch.key}`} flexDirection="row" gap={1}>
            <Button key={`chain-toggle-${ch.key}`} label={`${open.has(ch.key) ? '▾' : '▸'} ${ch.key}`} plain onPress={toggle(ch.key)} />
            <Text dimColor wrap="truncate-end">
              {chainText(c, ch)}
            </Text>
          </Box>
        ),
      )}
      {more > 0 && <Text dimColor>{`+${more} ${s.moreWord}`}</Text>}
      {!st.p.isChainsClosed && group.pages > 1 && pager(c, 'chain-groups', { page: group.page, pages: group.pages, from: group.from, shown: group.shown.length, total: v.chains.length }, 'chainGroup')}
    </Box>
  )
}

// The finished runs past the rows drawn, as glyphs: those of no task chain, and those of a chain the list above
// cut short (see chainLinesShown), so every finished run shows somewhere.
function restGlyphs({ st, v }: PaneCtx): AgentRun[] {
  const cut = new Set(chainLinesShown(chainGroupOf(v.chains, st.p).shown, st.p.openChains).cut.flatMap(ch => ch.runs))
  if (cut.size === 0) return v.stripRest
  const loose = new Set(v.stripRest)
  return v.rest.filter(a => cut.has(a) || loose.has(a))
}

// The model-fit table, while the finished list is open (the desktop's List): a heading and a line per row.
function terminalFit({ kit: { Text }, st, v }: PaneCtx) {
  if (!st.p.isStripList || !v.showStrip || v.rest.length === 0) return null
  const rows = fitRowsOf(st).slice(0, FIT_ROWS_MAX)
  return rows.length
    ? [
        <Text key="fit-head" bold>
          {FIT_HEADING}
        </Text>,
        ...rows.map(r => (
          <Text key={`fit-${r.role}-${r.model}-${r.effort ?? ''}`} dimColor wrap="truncate-end">
            {fitLine(r)}
          </Text>
        )),
      ]
    : null
}

// The spawned sessions: a heading that folds the section, a line per session that opens its runs, and counts.
function terminalKids(c: PaneCtx) {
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

// Expanded: the main session's row, the running agents, the finished ones under the usage chart, the rest as
// glyphs, then the planned tasks.
function terminalBody(c: PaneCtx, cols: number, barW: number) {
  const { kit: { Box, Text }, s, st, v } = c
  const { main } = st
  const { running, finished, planned, overview, showChart, showStrip } = v
  const rest = restGlyphs(c)
  const row = (a: AgentRun) => terminalRow(c, a, barW)
  return (
    <Box flexDirection="column" marginTop={1}>
      {main && row(main)}
      {terminalKids(c)}
      {v.isEmpty && <Text dimColor>{s.empty}</Text>}
      {running.length > 0 && <Text dimColor>{'─'.repeat(Math.min(cols, RULE_MAX))}</Text>}
      {running.length > 0 && <Text dimColor>{s.running} · {running.length}</Text>}
      {running.map(row)}
      {terminalChains(c, cols)}
      {finished.length > 0 && <Text dimColor>{'─'.repeat(Math.min(cols, RULE_MAX))}</Text>}
      {finished.length > 0 && <Text dimColor>{s.finished}</Text>}
      {usageControls(c)}
      {showChart && finished.length > 0 && terminalChart(c, cols)}
      {overview?.rows.map(row)}
      {overview?.highlights.map(hl => [
        ...highlightLines(hl).map((line, i) => (
          <Text key={`hl-${hl.a.id}-${i}`} wrap="truncate-end">
            <Text dimColor>{line}</Text>
            <Text bold>{runTitle(hl.a)}</Text>
          </Text>
        )),
        row(hl.a),
      ])}
      {rest.length > 0 && !showStrip && <Text dimColor>{`+${rest.length} ${s.hidden}`}</Text>}
      {rest.length > 0 && showStrip && (
        <Text wrap="wrap">
          {rest.map(a => (
            <Text key={`r-${a.id}`} color={a.status === 'failed' ? 'red' : colorOf(roleOf(a))}>
              {STATUS_GLYPH[a.status]}{' '}
            </Text>
          ))}
        </Text>
      )}
      {terminalFit(c)}
      {planned.length > 0 && <Text dimColor>{s.planned} · {planned.length}</Text>}
      {planned.map(pl => terminalPlanned(c, pl))}
    </Box>
  )
}

/**
 * The terminal pane, the same content as the desktop's in text rows: a title and controls, the header's figures,
 * the breakdown by role, then the agents (or, collapsed, one glyph each).
 *
 * @param c - the pane's context
 * @param bodyColumns - the pane's width in columns; 40 when the surface reports none
 * @returns the pane's element tree
 */
export function drawTerminal(c: PaneCtx, bodyColumns: number) {
  const { kit: { Box } } = c
  const cols = Math.max(MIN_COLS, bodyColumns || DEFAULT_COLS)
  const barW = Math.max(BAR_MIN, Math.min(BAR_MAX, cols - BAR_FIGURES))
  return (
    <Box flexDirection="column">
      {terminalTitle(c)}
      {terminalFigures(c)}
      {terminalCost(c)}
      {c.st.p.isCompact ? terminalCompact(c) : terminalBody(c, cols, barW)}
    </Box>
  )
}
