import type { AgentRun } from '../types'

import { chainSummary } from './chains.ts'
import type { Chain } from './chains.ts'
import { STATUS_GLYPH } from './draw.ts'
import { elapsed, fitText, fmtCost, fmtTime, roleLabel, runModel, runTitle } from './format.ts'
import type { PaneCtx } from './panectx.ts'

// --- task chains as text rows: a line per chain (its rounds, roles, estimated cost, time and state) that opens to
// a line per run. Both surfaces draw them; the desktop only as many as its budget gave (see layoutDesktop).

// A run's title in a chain's list is at most this wide (px at 13 px), as a one-line row's is.
const TITLE_PX = 240

/** A chain's line after its key: state, rounds, roles, estimated cost and time. */
export function chainText({ s, st }: PaneCtx, c: Chain): string {
  const sum = chainSummary(c, st.at)
  return `${STATUS_GLYPH[sum.status]} ${sum.rounds} ${s.roundsWord} · ${sum.roles} · ≈${fmtCost(sum.costUsd)} · ${fmtTime(sum.timeMs)}`
}

/** A run's line in an open chain: state, role, model, estimated cost, time, and why it failed. */
export function chainRunText({ st }: PaneCtx, a: AgentRun): string {
  return `${STATUS_GLYPH[a.status]} ${roleLabel(a)} · ${runModel(a)} · ≈${fmtCost(a.costUsd)} · ${fmtTime(elapsed(a, st.at))}${a.status === 'failed' && a.failReason ? ` · ${a.failReason}` : ''}`
}

/** Opens or closes a chain's list of runs. */
const toggle = (c: PaneCtx, key: string) => () =>
  c.act.patch(prev => {
    const open = prev.openChains ?? []
    return { ...prev, openChains: open.includes(key) ? open.filter(k => k !== key) : [...open, key] }
  })

/**
 * The chains' rows after their heading, in order: a line per chain, and under an open one a line per run, its
 * title opening the run's transcript. Keys are the chain's own, so a run also drawn as a card keeps one button.
 *
 * @param c - the pane's context
 * @returns the rows, each an element
 */
export function chainRows(c: PaneCtx, chains: readonly Chain[] = c.v.chains) {
  const { act, kit: { Box, Text, Button }, st } = c
  const open = new Set(st.p.openChains ?? [])
  return chains.flatMap(ch => {
    const isOpen = open.has(ch.key)
    const head = (
      <Box key={`chain-${ch.key}`} flexDirection="row" gap={1}>
        <Button key={`chain-toggle-${ch.key}`} label={`${isOpen ? '▾' : '▸'} ${ch.key}`} plain onPress={toggle(c, ch.key)} />
        <Text dimColor wrap="truncate-end">
          {chainText(c, ch)}
        </Text>
      </Box>
    )
    if (!isOpen) return [head]
    return [
      head,
      ...ch.runs.map(a => (
        <Box key={`chain-${ch.key}-${a.id}`} flexDirection="row" gap={1} marginLeft={2}>
          {a.agentId ? (
            <Button key={`chain-view-${a.id}`} label={fitText(runTitle(a), 13, TITLE_PX)} plain onPress={() => act.open(a.agentId ?? '')} />
          ) : (
            <Text wrap="truncate-end">{fitText(runTitle(a), 13, TITLE_PX)}</Text>
          )}
          <Text dimColor wrap="truncate-end">
            {chainRunText(c, a)}
          </Text>
        </Box>
      )),
    ]
  })
}
