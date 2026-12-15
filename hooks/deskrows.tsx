import type { AgentRun } from '../types'

import { CRAB_COL, COMPACT_H, MARK_COL, STATUS_GLYPH, badgeOf, compactDetails, compactRowSvg, compactTitleWidth, rowTextW } from './draw.ts'
import type { Frame } from './deskframe.tsx'
import { plannedSvg } from './flow.ts'
import type { Planned } from './flow.ts'
import { costumeOf, elapsed, fitText, fmtCost, fmtRate, fmtTime, jsonChars, modelName, rateOf, roleLabel, runModel, runTitle, statusWord } from './format.ts'
import { memo } from './memo.ts'
import type { Drawings, PaneCtx } from './panectx.ts'

/**
 * The rows the desktop draws: a running agent's card, a finished one's short line, a one-line row past the budget,
 * and what each costs the tree.
 *
 * @param c - the pane's context
 * @param d - the frame (its column width and image element)
 * @param dr - the redraw's memoed drawings
 * @returns the row builders and `rowCost`, a row's size in the serialized tree
 */
export function deskRows(c: PaneCtx, d: Frame, dr: Drawings) {
  const { act, kit: { Box, Text, Button }, st, v } = c
  const { Svg, W } = d
  const { at, main } = st
  const { overview } = v
  // A row's drawing: crab, text and status mark side by side each its own image so the text changing each
  // second does not load the other two again. With `view`, the title is a Button laid over the text.
  const drawn = (a: AgentRun, alt: string, view = false) => (
    <Box key={view ? `row-${a.id}` : a.id} flexDirection="row">
      <Svg source={dr.crab(a)} alt={`${costumeOf(a)} crab`} width={CRAB_COL} height={66} />
      <Svg source={dr.agent(W, a, !view)} alt={alt} width={rowTextW(W)} height={66} />
      <Svg source={dr.mark(a)} alt={statusWord(a.status)} width={MARK_COL} height={66} />
      {view && (
        <Box position="absolute" top={0} left={6} right={0} alignItems="flex-start">
          <Button key={`view-${a.id}`} label={fitText(runTitle(a), 13, W - CRAB_COL - MARK_COL - 8)} plain onPress={() => act.open(a.agentId ?? '')} />
        </Box>
      )}
    </Box>
  )
  // A finished run as one short line, with the badges it earned; its other stats open under it on hover.
  const badgesOf = (a: AgentRun): string[] => (overview?.highlights.find(hl => hl.a === a)?.labels ?? []).map(badgeOf)
  const compactDrawing = (a: AgentRun, titled: boolean) =>
    memo.get(`cr${JSON.stringify([W, titled, a.id, a.description, a.status, a.costUsd, a.endedAt, badgesOf(a)])}`, () => compactRowSvg(W, a, at, badgesOf(a), titled))
  const compactRow = (a: AgentRun, alt: string) => {
    const view = Boolean(a.agentId)
    const labels = overview?.highlights.find(hl => hl.a === a)?.labels ?? []
    return (
      <Box key={`crow-${a.id}`} flexDirection="column">
        <Box key={`row-${a.id}`} flexDirection="row">
          <Svg source={compactDrawing(a, !view)} alt={labels.length ? `${labels.join(', ')} — ${alt}` : alt} width={W} height={COMPACT_H} />
          {view && (
            <Box position="absolute" top={0} left={4} right={0} alignItems="flex-start">
              <Button key={`view-${a.id}`} label={fitText(runTitle(a), 13, Math.max(0, compactTitleWidth(W, a, at, badgesOf(a)) - 8))} plain onPress={() => act.open(a.agentId ?? '')} />
            </Box>
          )}
        </Box>
        <Box flexDirection="column" display="none" hover={{ display: 'flex' }}>
          <Text dimColor wrap="truncate-end">{`   ${compactDetails(a, at)}`}</Text>
        </Box>
      </Box>
    )
  }
  const isCompactRow = (a: AgentRun) => a.status !== 'running'
  // What a row adds to the serialized tree: its three drawings, their alts and the elements around them.
  const rowCost = (a: AgentRun, view: boolean): number =>
    a !== main && isCompactRow(a)
      ? jsonChars(compactDrawing(a, !view)) + 4 * a.description.length + 900
      : jsonChars(dr.crab(a)) + jsonChars(dr.agent(W, a, !view)) + jsonChars(dr.mark(a)) + 3 * a.description.length + 600
  // A subagent's row: pressing its title opens its transcript in the app's main view.
  // Neither an Svg nor a Box takes a press, so the title is a Button laid over the row.
  const agentRow = (a: AgentRun, state: string) => {
    const alt = `${runTitle(a)}: ${modelName(a.model)}${a.status === 'failed' && a.failReason ? `, ${a.failReason}` : ''}, ${state}`
    return isCompactRow(a) ? compactRow(a, alt) : drawn(a, alt, Boolean(a.agentId))
  }
  // One line per agent past the budget: its title (opening its transcript) and its state in words.
  const liteRow = (a: AgentRun) => (
    <Box key={`lite-${a.id}`} flexDirection="row" gap={1}>
      {a.agentId ? (
        <Button key={`view-${a.id}`} label={fitText(runTitle(a), 13, W / 2)} plain onPress={() => act.open(a.agentId ?? '')} />
      ) : (
        <Text wrap="truncate-end">{fitText(runTitle(a), 13, W / 2)}</Text>
      )}
      <Text dimColor wrap="truncate-end">
        {`${STATUS_GLYPH[a.status]} ${roleLabel(a)} · ${runModel(a)} · ≈${fmtCost(a.costUsd)} · ${fmtRate(rateOf(a, at))} · ${fmtTime(elapsed(a, at))}${a.status === 'failed' && a.failReason ? ` · ${a.failReason}` : ''}`}
      </Text>
    </Box>
  )
  const plannedDrawing = (pl: Planned) => memo.get(`p${JSON.stringify([W, pl])}`, () => plannedSvg(W, pl))
  return { drawn, rowCost, agentRow, liteRow, plannedDrawing }
}
/** The desktop's row builders (see `deskRows`). */
export type Rows = ReturnType<typeof deskRows>
