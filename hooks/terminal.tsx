import type { AgentRun } from '../types'

import { toggleCompact, usageControls, usageNote } from './controls.tsx'
import { colorOf } from './crabs.ts'
import { STATUS_GLYPH, costRows, ctxBar, headerRows, highlightLines } from './draw.ts'
import { ACCENT } from './flow.ts'
import { averageRate, byStart, ctxOf, elapsed, fmtCost, fmtRate, fmtTime, fmtTokens, progressOf, rateOf, roleLabel, roleOf, roleWord, runModel, runTitle, sessionRate } from './format.ts'
import type { PaneCtx } from './panectx.ts'
import { axisLabel, fmtMetric, legendFigure, usageGutter, usageMarks, usageOfCached, usageScale, usageText } from './usage.ts'
import type { UsageChart } from './usage.ts'

// --- the terminal: the same content in text rows.

// An agent as three lines: its title and state, its role and model, and its context bar with the figures.
function terminalRow(c: PaneCtx, a: AgentRun, barW: number) {
  const { kit: { Box, Text }, s, st } = c
  const { at } = st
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
          {runTitle(a)}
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
  const chartOf = (w: number) => usageOfCached(usageRuns, st.usageAt, usageMode, usageBack, Math.max(8, w), usageMetric)
  const gutter = usageGutter(chartOf(cols - 2))
  const u = chartOf(cols - 2 - gutter)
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

// The terminal pane: a title and controls, the header's figures, the breakdown by role, then the agents
// (or, collapsed, one glyph each).
export function drawTerminal(c: PaneCtx, bodyColumns: number) {
  const { act, kit: { Box, Text, Button }, s, st, v } = c
  const { list, p, main, at } = st
  const { running, finished, planned, everyone, t, crew, title, rest, overview, showChart, showStrip } = v
  const cols = Math.max(24, bodyColumns || 40)
  const barW = Math.max(6, Math.min(20, cols - 34))
  const row = (a: AgentRun) => terminalRow(c, a, barW)
  const toggleCost = (
    <Button
      key="cost"
      label={`${p.isCostOpen ? '▾' : '▸'} ${s.costByRole}`}
      plain
      onPress={() => act.patch(prev => ({ ...prev, isCostOpen: !prev.isCostOpen }))}
    />
  )
  // The breakdown: aligned columns with a bar of each role's share.
  const costLines = costRows(v.breakdown, t.cost).map((line, i) => (
    <Text key={`cost-${i}`} dimColor wrap="truncate-end">
      {`  ${line}`}
    </Text>
  ))
  const controls = (
    <Box key="controls" flexDirection="row" gap={2}>
      {toggleCompact(c)}
      {toggleCost}
    </Box>
  )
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
          {v.isEmpty && <Text dimColor>{s.empty}</Text>}
          {running.length > 0 && <Text dimColor>{'─'.repeat(Math.min(cols, 60))}</Text>}
          {running.length > 0 && <Text dimColor>{s.running} · {running.length}</Text>}
          {running.map(row)}
          {finished.length > 0 && <Text dimColor>{'─'.repeat(Math.min(cols, 60))}</Text>}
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
          {planned.length > 0 && <Text dimColor>{s.planned} · {planned.length}</Text>}
          {planned.map(pl => {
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
          })}
        </Box>
      )}
    </Box>
  )
}
