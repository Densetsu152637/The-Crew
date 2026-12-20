import { toggleCompact } from './controls.tsx'
import { expandFold } from './fold.ts'
import { SECTION_H, costByRole, costLine, costTableHeight, costTableSvg, crewStats, detailRows, detailsHeight, detailsSvg, headerLines, headerStripHeight, headerStripSvg, sectionSvg } from './draw.ts'
import { averageRate, fmtCost, fmtRate, jsonChars, sessionRate, totals } from './format.ts'
import { memo } from './memo.ts'
import { paneWidths } from './pane.ts'
import type { PaneCtx, SvgTag } from './panectx.ts'

// --- the desktop.

// What the role table adds to the serialized tree beside its drawing: its alt text per role, and its elements.
const COST_ALT_PER_ROLE = 80
const COST_TABLE_CHARS = 300

/**
 * The header, the controls under it and the role table: what the collapsed and the full layouts share.
 *
 * @param c - the pane's context
 * @param Svg - the desktop's image element
 * @param bodyColumns - the pane's width in columns
 * @returns the widths (`W` a column's, `WH` the header's), the drawings and their sizes in the tree, the elements
 * and `section`, which draws a section's heading
 */
export function deskFrame(c: PaneCtx, Svg: SvgTag, bodyColumns: number) {
  const { act, kit: { Box, Button }, s, st, v } = c
  const { list, p, main, isBusyNow, clockAt, minute } = st
  const { everyone, t, crew, title, running, summary } = v
  const { isWide, column: W, head: WH } = paneWidths(bodyColumns)
  const tc = isBusyNow ? totals(everyone, clockAt) : t
  const rate = sessionRate(everyone, clockAt)
  const avg = averageRate(tc)
  const crewNow = isBusyNow ? crewStats(list, clockAt) : crew
  // The header folds to one row: the crowned crab and the key figures. Details opens the full grid under it.
  const isMainWorking = main?.status === 'running'
  const headStrip = memo.get(
    `hs${JSON.stringify([WH, title, tc.cost, fmtRate(rate), isBusyNow ? minute : tc.time, running.length, crewNow?.finished, crewNow?.completed, isMainWorking])}`,
    () => headerStripSvg(WH, title, tc, rate, isBusyNow, running.length, crewNow, isMainWorking),
  )
  const headStripH = headerStripHeight(title)
  const headGrid = memo.get(`hd${JSON.stringify([WH, tc.input, tc.output, fmtRate(avg), crewNow?.peak, crewNow?.parallel.toFixed(1)])}`, () => detailsSvg(WH, tc, avg, crewNow))
  const headGridH = detailsHeight(crewNow)
  const detailsAlt = `${s.sessionDetails}: ${headerLines(detailRows(tc, avg, crewNow)).join('; ')}`
  const headerBlock = (
    <Box key="header" flexDirection="column">
      <Svg key="header-strip" source={headStrip} alt={title ? `${title}: ${summary}` : summary} width={WH} height={headStripH} />
      {p.isHeaderOpen && <Svg key="header-grid" source={headGrid} alt={detailsAlt} width={WH} height={headGridH} />}
    </Box>
  )
  const toggleDetails = (
    <Button key="details" label={`${p.isHeaderOpen ? '▾' : '▸'} ${s.details}`} plain onPress={() => act.patch(prev => ({ ...prev, isHeaderOpen: !prev.isHeaderOpen }))} />
  )
  const deskControls = (
    <Box key="controls" flexDirection="row" flexWrap="wrap" columnGap={3}>
      {toggleCompact(c)}
      {toggleDetails}
    </Box>
  )
  // The breakdown by role, always shown above the main session's row once a subagent ran: a table in a
  // tile, each role's colour, runs, share bar, estimated cost and per cent, and a total row.
  const deskBreakdown = list.length && !p.isRolesClosed ? costByRole(expandFold(everyone, st.archived)) : []
  // Its button folds and unfolds it, and carries the session's estimated cost either way.
  const rolesToggle = list.length ? (
    <Button
      key="roles"
      label={`${p.isRolesClosed ? '▸' : '▾'} ${s.byRole} · ≈${fmtCost(tc.cost)}`}
      plain
      onPress={() => act.patch(prev => ({ ...prev, isRolesClosed: !prev.isRolesClosed }))}
    />
  ) : null
  const costTableH = costTableHeight(deskBreakdown)
  const costTableSource = deskBreakdown.length ? memo.get(`ct${JSON.stringify([W, deskBreakdown, t.cost])}`, () => costTableSvg(W, deskBreakdown, t.cost)) : ''
  const costTable = deskBreakdown.length ? (
    <Svg key="cost-table" source={costTableSource} alt={`${s.byRole}: ${deskBreakdown.map(g => costLine(g, t.cost)).join('; ')}`} width={W} height={costTableH} />
  ) : null
  const costTableChars = deskBreakdown.length ? jsonChars(costTableSource) + COST_ALT_PER_ROLE * deskBreakdown.length + COST_TABLE_CHARS : 0
  // A section's heading and rule as one drawn line, with a dot per agent in its role's colour.
  const section = (key: string, text: string, colors: readonly string[] = [], width = W) => (
    <Svg key={key} source={memo.get(`sec${JSON.stringify([width, text, colors])}`, () => sectionSvg(width, text, colors))} alt={text} width={width} height={SECTION_H} />
  )
  return { Svg, W, WH, isWide, headStrip, headGrid, headerBlock, deskControls, rolesToggle, costTable, costTableChars, section }
}
/** What `deskFrame` gives the desktop's layouts. */
export type Frame = ReturnType<typeof deskFrame>
