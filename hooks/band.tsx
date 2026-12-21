import { atom, read, update } from 'claude-code'
import type { EngineInterface, MatchedHook } from 'claude-code'

import type { Flow } from '../types'

import { CLAY } from './crabs.ts'
import { runCount } from './format.ts'
import { ACCENT, DONE, H, barText, label, plannedOf, ratio, rowSvg, withWorking } from './flow.ts'
import { togglePane } from './panectl.ts'
import { bandRunway } from './runway.ts'

const flow = atom({ plugin: 'the-crew', key: 'flow' } as const, null)
const agents = atom({ plugin: 'the-crew', key: 'agents' } as const, [])
const runway = atom({ plugin: 'the-crew', key: 'runway' } as const, null)
// The runway line's colour when the window fills before it resets.
const SHORT = '#d9534f'

// The width taken when the surface reports none (columns).
const DEFAULT_COLS = 100
// The desktop's band: about this many CSS px per reported column, less the count, the dismiss and their gaps,
// within these bounds (px).
const COL_PX = 8
const CONTROLS_PX = 96
const BAND_MIN_PX = 180
const BAND_MAX_PX = 1600
// The terminal's band: the title's width (its text and two, at most a third of the body, within these bounds),
// and the bar's (what the title and the figures leave, within these bounds), in columns.
const TITLE_MIN = 8
const TITLE_MAX = 30
const TITLE_PAD = 2
const TITLE_SHARE = 3
const BAR_MIN = 6
const BAR_MAX = 40
const FIGURES_COLS = 32

// The band's drawing as last made. While its inputs stand it is the same string, so the engine does not
// load it again; a changed input draws it anew, from the clock at that time (see `barMotionCss`).
let band: { key: string; source: string } | undefined
const bandDrawing = (f: Flow, width: number, isWorking: boolean, at: number): string => {
  const key = JSON.stringify([f, width, isWorking])
  if (band?.key !== key) band = { key, source: rowSvg(f, width, isWorking, at) }
  return band.source
}

// The time for the band's phase; a host with no clock answers with the process's.
async function bandClock($: EngineInterface): Promise<number> {
  try {
    return await $.clock.now()
  } catch {
    return Date.now()
  }
}

/** What session.start clears: the band's kept drawing, so a new session draws it anew. */
export const resetBand = (): void => {
  band = undefined
}

type AbovePromptHook = MatchedHook<'ui.render', { component: 'AbovePrompt' }>

/**
 * `ui.render` of AbovePrompt: the flow's band above the prompt, with the crew count (which toggles the pane) and a
 * dismiss button, over the other mods' bands, and the rate-limit runway's line under it (A1). A drawn row on the
 * desktop, text in the terminal. Without a flow only a runway that fills before its reset shows; nothing of its own
 * while a survey shows.
 *
 * @param $ - the engine
 * @param e - the event
 * @param next - the rest of the chain
 * @returns the band's element tree, or the rest of the chain's when it draws none
 */
export async function onAbovePrompt($: EngineInterface, e: Parameters<AbovePromptHook>[1], next: Parameters<AbovePromptHook>[2]): Promise<Awaited<ReturnType<AbovePromptHook>>> {
  const stored = await read($, flow)
  if (e.props.hasSurvey) return next(e)
  const at = await bandClock($)
  const runwayShown = bandRunway(await read($, runway), at)
  if (stored === null && !runwayShown?.isShort) return next(e)
  // Draw this row with the other mods' bands beneath it. Claude Code's own placeholder ({ type: 'engine' }) is
  // never nested: the desktop drops a band that nests it.
  const drawn = await Promise.resolve(next(e)).catch(() => null)
  const below = drawn && typeof drawn === 'object' && (drawn as { type?: string }).type !== 'engine' ? drawn : null

  const ui = $.ui.resolve(e)
  const { Box, Text, Button } = ui
  const runwayRow = runwayShown
    ? <Text key="crew-runway" color={runwayShown.isShort ? SHORT : undefined} dimColor={!runwayShown.isShort} wrap="truncate-end">{runwayShown.text}</Text>
    : null
  if (stored === null) {
    return (
      <Box flexDirection="column">
        {runwayRow}
        {below}
      </Box>
    )
  }
  const list = await read($, agents)
  // The band's running count is the subagents at work now, as the panel's Running section counts them.
  const f = withWorking(stored, list)
  const crew = list.reduce((n, a) => n + runCount(a), 0) + plannedOf(f, list).length
  const isWorking = f.running > 0
  const crewButton = (
    <Button key="crew-agents" label={`×${crew}`} plain onPress={async () => {
      await togglePane($)
    }} />
  )
  const percent = `${Math.round(ratio(f) * 100)}%`
  const dismiss = (
    <Button
      key="crew-dismiss"
      label="✕"
      plain
      role="dismiss"
      onPress={() => update($, flow, () => null)}
    />
  )

  // The terminal's element table is completed with an `Svg` that draws nothing: test the surface too.
  if (e.surface !== 'terminal' && 'Svg' in ui) {
    const { Svg } = ui
    // About 8 CSS px per reported column; the rest is the count, the dismiss
    // and their gaps. No floor above the slot: a row wider than it would wrap.
    const width = Math.max(BAND_MIN_PX, Math.min(BAND_MAX_PX, (e.props.bodyColumns || DEFAULT_COLS) * COL_PX - CONTROLS_PX))
    return (
      <Box flexDirection="column">
        <Box flexDirection="row" alignItems="center" gap={1}>
          <Svg source={bandDrawing(f, width, isWorking, at)} alt={`${f.title}: ${label(f)}, ${percent}`} width={width} height={H} />
          {crewButton}
          {dismiss}
        </Box>
        {runwayRow}
        {below}
      </Box>
    )
  }

  const cols = e.props.bodyColumns || DEFAULT_COLS
  const titleW = Math.max(TITLE_MIN, Math.min(TITLE_MAX, f.title.length + TITLE_PAD, Math.floor(cols / TITLE_SHARE)))
  const width = Math.max(BAR_MIN, Math.min(BAR_MAX, cols - titleW - FIGURES_COLS))
  return (
    <Box flexDirection="column">
      <Box flexDirection="row" gap={2}>
        <Box width={titleW} flexShrink={0}>
          <Text color={f.isFinished ? DONE : ACCENT}>● </Text>
          <Text wrap="truncate-end">{f.title}</Text>
        </Box>
        <Text color={f.isFinished ? DONE : ACCENT}>{barText(f, width)}</Text>
        <Text bold>{label(f)}</Text>
        <Text dimColor>{percent}</Text>
        <Text color={CLAY}>▣</Text>
        {crewButton}
        {dismiss}
      </Box>
      {runwayRow}
      {below}
    </Box>
  )
}
