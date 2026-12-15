import { pager } from './controls.tsx'
import { COSTUMES, colorOf } from './crabs.ts'
import { deskFrame } from './deskframe.tsx'
import type { Frame } from './deskframe.tsx'
import { deskRows } from './deskrows.tsx'
import { deskSections } from './desksections.tsx'
import { byStart, jsonChars } from './format.ts'
import { memo } from './memo.ts'
import { COLUMN_GAP, compactRoom } from './pane.ts'
import { drawingsOf } from './panectx.ts'
import type { PaneCtx, SvgTag } from './panectx.ts'
import { stripAlt, stripIcon, stripPages, stripSvg } from './strip.ts'

// About this many CSS px to a column of the pane's layout.
const CELL_PX = 8

/**
 * The desktop pane: the header, then the collapsed strip or the full layout, in two columns when wide.
 *
 * @param c - the pane's context
 * @param Svg - the desktop's image element
 * @param bodyColumns - the pane's width in columns
 * @returns the pane's element tree
 */
export function drawDesktop(c: PaneCtx, Svg: SvgTag, bodyColumns: number) {
  const { kit: { Box } } = c
  const d = deskFrame(c, Svg, bodyColumns)
  const dr = drawingsOf(c.st)
  if (c.st.p.isCompact) return drawDeskCompact(c, d)
  const rows = deskRows(c, d, dr)
  const { working, plannedPart, finishedPart, spacer } = deskSections(c, d, rows)
  const cells = Math.ceil(d.W / CELL_PX)
  return (
    <Box flexDirection="column">
      {d.headerBlock}
      {d.deskControls}
      {d.isWide ? (
        <Box key="columns" flexDirection="row" columnGap={COLUMN_GAP} alignItems="flex-start">
          <Box key="col-left" flexDirection="column" width={cells}>
            {working}
            {plannedPart}
          </Box>
          <Box key="col-right" flexDirection="column" width={cells}>
            {finishedPart}
          </Box>
        </Box>
      ) : (
        <Box key="column" flexDirection="column">
          {working}
          {finishedPart}
          {plannedPart}
        </Box>
      )}
      {spacer}
    </Box>
  )
}

// Collapsed: every agent, the main session first, then the subagents in the order they started; planned tasks
// dim at the end, all as crabs of one strip.
function drawDeskCompact(c: PaneCtx, d: Frame) {
  const { kit: { Box }, s, st, v } = c
  const { Svg, W } = d
  const { list, p, main } = st
  const runs = [...(main ? [main] : []), ...byStart(list)]
  const icons = [...runs.map(stripIcon), ...v.planned.map(pl => ({ k: Object.hasOwn(COSTUMES, pl.role) ? pl.role : 'other', c: colorOf(pl.role || 'other'), status: 'planned', dim: true }))]
  // Past what one strip holds, the strip pages; the main session, first, is always on the first page.
  const room = compactRoom({ header: jsonChars(d.headStrip), details: p.isHeaderOpen ? jsonChars(d.headGrid) : 0, table: d.costTableChars })
  const key = JSON.stringify([W, room, icons])
  const starts = JSON.parse(memo.get(`scp${key}`, () => JSON.stringify(stripPages(W, icons, room)))) as number[]
  const page = Math.min(p.stripPage ?? 0, starts.length - 1)
  const from = starts[page] ?? 0
  const drawn = memo.get(`sc${page}:${key}`, () => JSON.stringify(stripSvg(W, icons.slice(from), room)))
  const { source, height, shown } = JSON.parse(drawn) as { source: string; height: number; shown: number }
  const pageRuns = runs.slice(from, from + shown)
  const strip = <Svg key="strip" source={source} alt={`${pageRuns.length} ${s.agentsCount}: ${stripAlt(pageRuns)}`} width={W} height={height} />
  return (
    <Box flexDirection="column">
      {d.headerBlock}
      {d.deskControls}
      {d.rolesToggle}
      {d.costTable}
      {strip}
      {pager(c, 'strip-pages', { page, pages: starts.length, from, shown, total: icons.length })}
    </Box>
  )
}
