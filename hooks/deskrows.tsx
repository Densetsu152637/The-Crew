import type { AgentRun } from '../types'

import { CRAB_COL, COMPACT_H, MARK_COL, STATUS_GLYPH, badgeOf, compactDetails, compactRowSvg, compactTitleWidth, rowTextW } from './draw.ts'
import type { Frame } from './deskframe.tsx'
import { plannedSvg } from './flow.ts'
import type { Planned } from './flow.ts'
import { costumeOf, elapsed, fitText, fmtCost, fmtRate, fmtTime, jsonChars, modelName, rateOf, roleLabel, runModel, runTitle, statusWord } from './format.ts'
import { memo } from './memo.ts'
import { nudgeChars, nudgeControls } from './nudge.tsx'
import type { Drawings, PaneCtx, TitleShape } from './panectx.ts'

/** Whether a row's title is a button that opens its transcript (laid over the drawing, which then draws none). */
export type ViewShape = { hasViewButton: boolean }

// A running agent's card, as agentSvg draws it (px).
const CARD_H = 66
// The title button's font size, as the drawings set theirs (px).
const TITLE_FONT_PX = 13
// Room kept free at the end of a title button (px), and its offset from the row's left edge on a card and a short line.
const TITLE_PAD_PX = 8
const CARD_TITLE_LEFT = 6
const COMPACT_TITLE_LEFT = 4
// What a row adds to the serialized tree beside its drawings: its elements, and its alt text per character of its
// description, for a finished run's short line and for a card.
const COMPACT_ROW_CHARS = 900
const COMPACT_ALT_PER_CHAR = 4
const CARD_ROW_CHARS = 600
const CARD_ALT_PER_CHAR = 3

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
  // second does not load the other two again. With a view button, the title is a Button laid over the text.
  const drawn = (a: AgentRun, alt: string, { hasViewButton }: ViewShape) => (
    <Box key={hasViewButton ? `row-${a.id}` : a.id} flexDirection="row">
      <Svg source={dr.crab(a)} alt={`${costumeOf(a)} crab`} width={CRAB_COL} height={CARD_H} />
      <Svg source={dr.agent(W, a, { isTitled: !hasViewButton })} alt={alt} width={rowTextW(W)} height={CARD_H} />
      <Svg source={dr.mark(a)} alt={statusWord(a.status)} width={MARK_COL} height={CARD_H} />
      {hasViewButton && (
        <Box position="absolute" top={0} left={CARD_TITLE_LEFT} right={0} alignItems="flex-start">
          <Button key={`view-${a.id}`} label={fitText(runTitle(a), TITLE_FONT_PX, W - CRAB_COL - MARK_COL - TITLE_PAD_PX)} plain onPress={() => act.open(a.agentId ?? '')} />
        </Box>
      )}
    </Box>
  )
  // A finished run as one short line, with the badges it earned; its other stats open under it on hover.
  const badgesOf = (a: AgentRun): string[] => (overview?.highlights.find(hl => hl.a === a)?.labels ?? []).map(badgeOf)
  const compactDrawing = (a: AgentRun, { isTitled }: TitleShape) =>
    memo.get(`cr${JSON.stringify([W, isTitled, a.id, a.description, a.status, a.costUsd, a.endedAt, badgesOf(a)])}`, () => compactRowSvg(W, a, at, badgesOf(a), isTitled))
  const compactRow = (a: AgentRun, alt: string) => {
    const hasViewButton = Boolean(a.agentId)
    const labels = overview?.highlights.find(hl => hl.a === a)?.labels ?? []
    return (
      <Box key={`crow-${a.id}`} flexDirection="column">
        <Box key={`row-${a.id}`} flexDirection="row">
          <Svg source={compactDrawing(a, { isTitled: !hasViewButton })} alt={labels.length ? `${labels.join(', ')} — ${alt}` : alt} width={W} height={COMPACT_H} />
          {hasViewButton && (
            <Box position="absolute" top={0} left={COMPACT_TITLE_LEFT} right={0} alignItems="flex-start">
              <Button key={`view-${a.id}`} label={fitText(runTitle(a), TITLE_FONT_PX, Math.max(0, compactTitleWidth(W, a, at, badgesOf(a)) - TITLE_PAD_PX))} plain onPress={() => act.open(a.agentId ?? '')} />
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
  const rowCost = (a: AgentRun, { hasViewButton }: ViewShape): number =>
    a !== main && isCompactRow(a)
      ? jsonChars(compactDrawing(a, { isTitled: !hasViewButton })) + COMPACT_ALT_PER_CHAR * a.description.length + COMPACT_ROW_CHARS
      : jsonChars(dr.crab(a)) + jsonChars(dr.agent(W, a, { isTitled: !hasViewButton })) + jsonChars(dr.mark(a)) + CARD_ALT_PER_CHAR * a.description.length + CARD_ROW_CHARS + (a === main ? 0 : nudgeChars(c, a, dr.quietMs(a)))
  // A subagent's row: pressing its title opens its transcript in the app's main view.
  // Neither an Svg nor a Box takes a press, so the title is a Button laid over the row.
  const agentRow = (a: AgentRun, state: string) => {
    const alt = `${runTitle(a)}: ${modelName(a.model)}${a.status === 'failed' && a.failReason ? `, ${a.failReason}` : ''}, ${state}`
    if (isCompactRow(a)) return compactRow(a, alt)
    const card = drawn(a, alt, { hasViewButton: Boolean(a.agentId) })
    // A quiet agent's card carries the nudge under it, when the setting is on.
    const nudge = nudgeControls(c, a, dr.quietMs(a))
    return nudge ? (
      <Box key={`nrow-${a.id}`} flexDirection="column">
        {card}
        {nudge}
      </Box>
    ) : (
      card
    )
  }
  // One line per agent past the budget: its title (opening its transcript) and its state in words.
  const liteRow = (a: AgentRun) => (
    <Box key={`lite-${a.id}`} flexDirection="row" gap={1}>
      {a.agentId ? (
        <Button key={`view-${a.id}`} label={fitText(runTitle(a), TITLE_FONT_PX, W / 2)} plain onPress={() => act.open(a.agentId ?? '')} />
      ) : (
        <Text wrap="truncate-end">{fitText(runTitle(a), TITLE_FONT_PX, W / 2)}</Text>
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
