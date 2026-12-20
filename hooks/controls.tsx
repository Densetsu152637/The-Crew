import type { PaneCtx } from './panectx.ts'

// --- the controls both surfaces share.

/** The button that collapses or expands the pane (and turns the strip back to its first page). */
export const toggleCompact = ({ act, kit: { Button }, s, st }: PaneCtx) => (
  <Button key="compact" label={st.p.isCompact ? s.expand : s.collapse} plain onPress={() => act.patch(prev => ({ ...prev, isCompact: !prev.isCompact, stripPage: 0 }))} />
)

/** The usage chart's controls: its window and paging, its metric, its scope, a row each; null without a chart. */
export const usageControls = ({ act, kit: { Box, Button }, s, st, v }: PaneCtx) =>
  v.showChart && v.finished.length > 0 ? (
    <Box key="usage-controls" flexDirection="row" flexWrap="wrap" columnGap={4}>
      <Box key="usage-window" flexDirection="row" gap={2}>
        {(['day', 'week', 'total'] as const).map(m => (
          <Button
            key={`usage-${m}`}
            label={m === v.usageMode ? `[${s[m]}]` : s[m]}
            plain
            onPress={() => act.patch(prev => ({ ...prev, usage: m, usageBack: 0 }))}
          />
        ))}
        {v.hasEarlier && (
          <Button key="usage-earlier" label={s.earlier} plain onPress={() => act.patch(prev => ({ ...prev, usageBack: (prev.usageBack ?? 0) + 1 }))} />
        )}
        {v.usageBack > 0 && (
          <Button key="usage-later" label={s.later} plain onPress={() => act.patch(prev => ({ ...prev, usageBack: Math.max(0, (prev.usageBack ?? 0) - 1) }))} />
        )}
      </Box>
      <Box key="usage-metrics" flexDirection="row" gap={2}>
        {(['agents', 'cost', 'tokens'] as const).map(m => (
          <Button
            key={`usage-metric-${m}`}
            label={m === v.usageMetric ? `[${s[`${m}Metric` as const]}]` : s[`${m}Metric` as const]}
            plain
            onPress={() => act.patch(prev => ({ ...prev, usageMetric: m }))}
          />
        ))}
      </Box>
      <Box key="usage-scopes" flexDirection="row" gap={2}>
        {(['session', 'all'] as const).map(sc => (
          <Button
            key={`usage-scope-${sc}`}
            label={(st.p.usageScope ?? 'session') === sc ? `[${sc === 'all' ? s.allSessions : s.thisSession}]` : sc === 'all' ? s.allSessions : s.thisSession}
            plain
            onPress={() => act.chooseScope(sc)}
          />
        ))}
      </Box>
    </Box>
  ) : null

/**
 * The note under the chart in All sessions: that no other session of this project was found, so the scope visibly
 * answers; or how many runs folded out of stored copies have no span to chart. Null when there is nothing to say.
 */
export const usageNote = ({ kit: { Text }, s, st }: PaneCtx) => {
  const { isAllSessions, others } = st
  const text = !isAllSessions ? '' : others.sessions === 0 ? s.noOtherSessions : others.folded > 0 ? `${others.folded} ${s.notCharted}` : ''
  return text ? (
    <Text key="usage-note" dimColor wrap="truncate-end">
      {text}
    </Text>
  ) : null
}

/**
 * Where a strip's paging stands: the page shown (`page`, of `pages`), the index of its first run (`from`), how
 * many runs it shows and how many there are in all.
 */
export type PageInfo = { page: number; pages: number; from: number; shown: number; total: number }

/**
 * The pager under a strip (or its list) that pages: back and on a page, and which runs this one holds, as
 * "41–80 of 312". The page shown is the one asked for, clamped to the pages there are now.
 *
 * @param key - the pager's element key, a prefix of its buttons'
 * @returns the pager, or null with one page
 */
export const pager = ({ act, kit: { Box, Text, Button }, s }: PaneCtx, key: string, { page, pages, from, shown, total }: PageInfo, field: 'stripPage' | 'runningPage' | 'chainPage' | 'chainGroup' = 'stripPage') =>
  pages > 1 ? (
    <Box key={key} flexDirection="row" gap={2}>
      {page > 0 && <Button key={`${key}-prev`} label={s.previous} plain onPress={() => act.patch(prev => ({ ...prev, [field]: page - 1 }))} />}
      <Text key={`${key}-at`} dimColor wrap="truncate-end">
        {`${from + 1}–${from + shown} ${s.ofWord} ${total}`}
      </Text>
      {page < pages - 1 && <Button key={`${key}-next`} label={s.next} plain onPress={() => act.patch(prev => ({ ...prev, [field]: page + 1 }))} />}
    </Box>
  ) : null
