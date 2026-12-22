// The panel's breakdown by role (the terminal's rows and the desktop's table) and the finished subagents' overview.
// Pure: imports nothing that runs the engine, so tools/ can import it under Node's type stripping.

import type { AgentRun } from '../types'
import { colorOf } from './crabs.ts'
import { FONT, ctxOf, elapsed, fitText, fmtCost, isFolded, roleLabel, roleOf, roleWord, runCount, textWidth, tr, xml } from './format.ts'
import { untallied } from './tally.ts'
import { endText, fraction, startText, svg } from './draw-core.ts'

/**
 * Each role's runs and cost, costliest first: the main session as root, a subagent by the word under its title,
 * each in its role's colour.
 */
export type CostGroup = { label: string; n: number; cost: number; color: string }
/**
 * Each role's runs and cost, costliest first.
 * @param list Every run; a folded row counts as the runs it stands for.
 */
export const costByRole = (list: readonly AgentRun[]): CostGroup[] => {
  const by = new Map<string, CostGroup>()
  const add = (label: string, role: string, n: number, cost: number): void => {
    const g = by.get(label) ?? { label, n: 0, cost: 0, color: colorOf(role) }
    g.n += n
    g.cost += cost
    by.set(label, g)
  }
  for (const a of list) {
    if (!isFolded(a)) {
      add(roleLabel(a), roleOf(a), runCount(a), a.costUsd)
      continue
    }
    // The folded row counts under its runs' own roles; what an older version folded is of no known role.
    for (const t of a.tally ?? []) add(t.type ?? roleWord(t.role), t.role, t.runs, t.costUsd)
    const rest = untallied(a)
    if (rest.runs > 0) add(roleLabel(a), roleOf(a), rest.runs, rest.costUsd)
  }
  return [...by.values()].sort((x, y) => y.cost - x.cost || x.label.localeCompare(y.label))
}
const shareOf = (cost: number, total: number): number => (total > 0 ? Math.round(fraction(cost / total) * 100) : 0)

/** "implementer ×3  ≈$4.21  38%": one line of the breakdown, as its alt reads it. */
export const costLine = (g: { label: string; n: number; cost: number }, total: number): string =>
  `${g.label} ×${g.n}  ≈${fmtCost(g.cost)}  ${shareOf(g.cost, total)}%`

/**
 * The terminal's breakdown: one line per role, its columns aligned, with a bar of its share of the cost.
 *   implementer  ×3   ≈$4.21  ████░░░░░░  38%
 */
export const costRows = (groups: readonly CostGroup[], total: number, barW = 10): string[] => {
  const labelW = Math.max(0, ...groups.map(g => g.label.length))
  const runsW = Math.max(0, ...groups.map(g => String(g.n).length)) + 1
  const costs = groups.map(g => `≈${fmtCost(g.cost)}`)
  const costW = Math.max(0, ...costs.map(c => c.length))
  return groups.map((g, i) => {
    const share = shareOf(g.cost, total)
    const filled = Math.round(barW * fraction(total > 0 ? g.cost / total : 0))
    const bar = '█'.repeat(filled) + '░'.repeat(barW - filled)
    return `${g.label.padEnd(labelW)}  ${`×${g.n}`.padEnd(runsW)}  ${costs[i]!.padStart(costW)}  ${bar}  ${String(share).padStart(3)}%`
  })
}

/**
 * The desktop's breakdown: a small table in a tile, one row per role. Each row has its role's colour as a swatch,
 * its name, its runs, its share as a bar in the role's colour, its estimated cost and its share in per cent,
 * the figures right-aligned in columns; a total row closes it.
 */
export const COST_ROW_H = 22
/** The gap between the breakdown table's columns, in pixels. */
const COL_GAP = 14
/** The narrowest the name column may be squeezed to before the share and the runs drop, in pixels. */
const NAME_MIN = 40
/** The height of the desktop's breakdown table: a row per group, a header row and a total row, or 0 for none. */
export const costTableHeight = (groups: readonly CostGroup[]): number => (groups.length ? (groups.length + 2) * COST_ROW_H + 8 : 0)
/** What the breakdown table can change: the heading of its value column and how a value prints (a cost by default). */
export type TableOpts = { valueLabel?: string; fmt?: (v: number) => string }
/**
 * The desktop's breakdown table as one drawing.
 * @param W The width.
 * @param groups One row per group.
 * @param total The figure the shares are taken of and the total row shows.
 * @param opts The value column's heading and format.
 */
export const costTableSvg = (W: number, groups: readonly CostGroup[], total: number, opts: TableOpts = {}): string => {
  const H = costTableHeight(groups)
  const pad = 10
  const size = 12
  const num = `font-size="${size}" font-variant-numeric="tabular-nums"`
  const head = `font-size="10"`
  const fmt = opts.fmt ?? ((v: number) => `≈${fmtCost(v)}`)
  const costs = groups.map(g => fmt(g.cost))
  const totalCost = fmt(total)
  const runs = groups.reduce((n, g) => n + g.n, 0)
  const s = tr()
  const valueLabel = opts.valueLabel ?? s.costAmount
  // Columns from the right: share (%), cost, runs; the bar takes what the name leaves between them.
  const pctW = textWidth('100%', size)
  const costW = Math.max(textWidth(valueLabel, 10), ...[...costs, totalCost].map(c => textWidth(c, size)))
  const runsW = Math.max(textWidth(s.costRuns, 10), ...groups.map(g => textWidth(`×${g.n}`, size)), textWidth(`×${runs}`, size))
  const nameX = pad + 16
  // On a narrow pane the share in per cent goes first, then the runs, so the name keeps at least 40 px.
  const hasPct = W - pad - pctW - COL_GAP - costW - COL_GAP - runsW - COL_GAP >= nameX + NAME_MIN
  const xPct = W - pad
  const xCost = Math.round(hasPct ? xPct - pctW - COL_GAP : W - pad)
  const hasRuns = xCost - costW - COL_GAP - runsW >= nameX + NAME_MIN
  const xRuns = Math.round(xCost - costW - COL_GAP)
  const nameEnd = (hasRuns ? xRuns - runsW : xCost - costW) - 12
  const nameW = Math.round(Math.max(0, Math.min(Math.max(0, ...groups.map(g => textWidth(g.label, size))), Math.max(NAME_MIN, (W - 2 * pad) * 0.32), nameEnd - nameX)))
  const barX = nameX + nameW + 12
  const barW = Math.max(0, (hasRuns ? xRuns - runsW : xCost - costW) - COL_GAP - barX)
  const rowY = (i: number) => 4 + (i + 1) * COST_ROW_H
  // The header row: the columns' names, dim.
  const hy = 4 + COST_ROW_H / 2 + 4
  const header =
    `<rect class="tile" x="0" y="0" width="${W}" height="${H}" rx="4"/>` +
    `<text class="m" ${startText(nameX, hy)} ${head}>${xml(s.costRole)}</text>` +
    (barW >= 24 ? `<text class="m" ${startText(barX, hy)} ${head}>${xml(s.costShare)}</text>` : '') +
    (hasRuns ? `<text class="m" ${endText(xRuns, hy)} ${head}>${xml(s.costRuns)}</text>` : '') +
    `<text class="m" ${endText(xCost, hy)} ${head}>${xml(valueLabel)}</text>${hasPct ? `<text class="m" ${endText(xPct, hy)} ${head}>%</text>` : ''}`
  const rows = groups.map((g, i) => {
    const y = rowY(i)
    const ty = y + COST_ROW_H / 2 + 4
    const portion = fraction(total > 0 ? g.cost / total : 0)
    const by = y + COST_ROW_H / 2 - 3
    return (
      `<line class="ln" x1="${pad}" y1="${y}" x2="${W - pad}" y2="${y}"/>` +
      `<rect x="${pad}" y="${y + COST_ROW_H / 2 - 5}" width="10" height="10" rx="2" fill="${g.color}"/>` +
      `<text class="t" ${startText(nameX, ty)} font-size="${size}">${xml(fitText(g.label, size, nameW))}</text>` +
      (barW >= 24 ? `<rect class="k" x="${barX.toFixed(1)}" y="${by}" width="${barW.toFixed(1)}" height="6" rx="3"/>` : '') +
      (barW >= 24 && portion > 0 ? `<rect x="${barX.toFixed(1)}" y="${by}" width="${Math.max(3, barW * portion).toFixed(1)}" height="6" rx="3" fill="${g.color}"/>` : '') +
      (hasRuns ? `<text class="s" ${endText(xRuns, ty)} ${num}>×${g.n}</text>` : '') +
      `<text class="t" ${endText(xCost, ty)} ${num}>${xml(costs[i]!)}</text>` +
      (hasPct ? `<text class="s" ${endText(xPct, ty)} ${num}>${shareOf(g.cost, total)}%</text>` : '')
    )
  })
  // The total row, over a firmer rule.
  const y = rowY(groups.length)
  const ty = y + COST_ROW_H / 2 + 4
  const footer =
    `<line class="yl" x1="${pad}" y1="${y}" x2="${W - pad}" y2="${y}" opacity=".5"/>` +
    `<text class="t" ${startText(nameX, ty)} font-size="${size}" font-weight="600">${xml(s.costTotal)}</text>` +
    (hasRuns ? `<text class="s" ${endText(xRuns, ty)} ${num}>×${runs}</text>` : '') +
    `<text class="t" ${endText(xCost, ty)} ${num} font-weight="600">${xml(totalCost)}</text>` +
    (hasPct ? `<text class="s" ${endText(xPct, ty)} ${num}>${total > 0 ? 100 : 0}%</text>` : '')
  const body = header + rows.join('') + footer
  // The font is set once for the whole table: the pane's tree has a size bound, and a table row has six texts.
  return svg(W, H, `<g font-family="${FONT}">${body}</g>`)
}

// --- the finished subagents' overview: their counts, then the runs that stand out, each drawn as its own row.

/** A run that stands out and what for ("Longest agent", "Most expensive agent"): one entry per run. */
export type Highlight = { labels: string[]; a: AgentRun }

/** The finished subagents' overview: the runs that stand out, or, with too few to compare, the runs themselves. */
export type Overview = {
  highlights: Highlight[]
  // With fewer than two runs to compare, the runs themselves, drawn as rows with no label.
  rows: AgentRun[]
}

/**
 * The runs that stand out among `list`: the longest, the costliest, the one with the fullest context and the latest failure.
 * @param list Every run.
 * @param at Now, in ms.
 */
export const overviewOf = (list: readonly AgentRun[], at: number): Overview => {
  const s = tr()
  const timed = list.filter(a => !isFolded(a))
  const endOf = (a: AgentRun) => Math.max(a.startedAt, a.endedAt ?? at)
  const highlights: Highlight[] = []
  if (timed.length >= 2) {
    // The run scoring highest, if any scores above 0; a run that stands out twice is drawn once, under both labels.
    const top = (score: (a: AgentRun) => number): AgentRun | undefined =>
      timed.reduce<AgentRun | undefined>((best, a) => (score(a) > 0 && (!best || score(a) > score(best)) ? a : best), undefined)
    const add = (label: string, a: AgentRun | undefined) => {
      if (!a) return
      const h = highlights.find(x => x.a === a)
      if (h) h.labels.push(label)
      else highlights.push({ labels: [label], a })
    }
    add(s.longestAgent, top(a => elapsed(a, at)))
    add(s.costliestAgent, top(a => a.costUsd))
    add(s.fullestAgent, top(a => ctxOf(a)))
    add(s.latestFailure, top(a => (a.status === 'failed' ? endOf(a) : 0)))
  }
  return { highlights, rows: timed.length >= 2 ? [] : timed }
}

/**
 * One line per label a highlighted run earns, stacked over its row, so a run that stands out more than once
 * does not run one long line past the pane's edge.
 */
export const highlightLines = (h: Highlight): string[] => h.labels.map(label => `${label}: `)
