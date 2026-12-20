// The panel's rows: an agent's row as three images (crab, text, status mark), a finished run's one-line row, the
// section headings and the terminal's context bar. Pure: imports nothing that runs the engine, so tools/ can import
// it under Node's type stripping.

import type { AgentRun, AgentStatus } from '../types'
import { CRAB_BOX, colorOf, crab } from './crabs.ts'
import { fmtRunway } from './ctxfill.ts'
import { fmtTools } from './toolmix.ts'
import { FONT, costumeOf, ctxOf, elapsed, fitText, fmtCost, fmtMinutes, fmtRate, fmtTime, fmtTokens, progressOf, rateOf, roleLabel, roleOf, runModel, runTitle, textWidth, tr, xml } from './format.ts'
import { endText, fraction, rowCrab, sinceZero, startText, statusMark, svg } from './draw-core.ts'
import { CLOCK_MAX, clock, clockWidth } from './draw-clock.ts'

/**
 * `titled: false` leaves the title out, for a row whose title is drawn as a pressable over it.
 * A row is three images side by side, in flow: the crab, the text, the status mark. Only the text
 * changes every second (the elapsed time); the other two depend on the row's costume and state alone,
 * so their markup holds while it runs and their CSS animations are not started over.
 */
export const CRAB_COL = 44
/** The width of an agent row's status mark image. */
export const MARK_COL = 22
/** The width of an agent row's text image at pane width `W`. */
export const rowTextW = (W: number): number => sinceZero(W - CRAB_COL - MARK_COL)

/**
 * An agent's text image: its title, role and model, steps, stats and bar.
 * @param W The row's width.
 * @param a The run.
 * @param at Now, in ms.
 * @param titled False leaves the title out, for a row whose title is drawn as a pressable over it.
 * @param isTicking Whether the run's time counts by itself.
 * @param notes What the row says beside its own fields: how long it has been quiet (see quiet.ts).
 */
export const agentSvg = (W: number, a: AgentRun, at: number, titled = true, isTicking = false, notes: RowNotes = {}): string => {
  const TW = rowTextW(W)
  const s = tr()
  const color = colorOf(roleOf(a))
  const ctx = ctxOf(a)
  const textW = sinceZero(TW - 2)
  const meta = [runModel(a)]
  if (a.round > 1) meta.push(`${s.round} ${a.round}`)
  if (a.status === 'failed') meta.push(s.failed)
  // The tool mix closes the line, so it is the first to give way.
  if (a.tools?.length) meta.push(fmtTools(a.tools))
  const barW = textW
  // The role and model line keeps to the column too: the model gives way, then the role.
  const role = fitText(roleLabel(a), 11, textW)
  // A quiet agent says so right after its role, before the model.
  const quiet = notes.quietMs ? `${s.quiet} ${fmtMinutes(notes.quietMs)}` : ''
  const quietFit = quiet ? fitText(quiet, 11, Math.max(0, textW - textWidth(`${role}  `, 11))) : ''
  const metaRoom = textW - textWidth(`${role}  ${quietFit ? `${quietFit}  ` : ''}`, 11)
  const metaFit = metaRoom > 12 ? fitText(meta.join('  ·  '), 11, metaRoom) : ''
  const progress = progressOf(a)
  const time = elapsed(a, at)
  const cost = `≈${fmtCost(a.costUsd)}`
  const tokens = fmtTokens(a.contextTokens)
  // The main row's context figure carries its compactions and its runway ("ctx 45% ↺1 ≈9 turns").
  const runway = fmtRunway(a, s.turnsWord)
  const ctxText = `${s.ctx} ${ctx}%${a.compacts ? ` ${s.compactedMark}${a.compacts}` : ''}${runway ? ` ${runway}` : ''}`
  // The stats keep to the text column: when they are too wide, the rate goes first, then the tokens, then the context.
  const usages = [
    `${ctxText} · ${tokens}  ${cost} · ${fmtRate(rateOf(a, at))}`,
    `${ctxText} · ${tokens}  ${cost}`,
    `${ctxText}  ${cost}`,
    `${s.ctx} ${ctx}%  ${cost}`,
    cost,
  ]
  const statsFont = `font-family="${FONT}" font-size="11" font-variant-numeric="tabular-nums"`
  // A running time counts by itself, after the usage; the two spaces before it are kept as a gap.
  const ticks = isTicking && time < CLOCK_MAX
  const clockW = ticks ? clockWidth(time, 11) + textWidth('  ', 11) : 0
  const tailW = ticks ? clockW : textWidth(`  ${fmtTime(time)}`, 11)
  const usage = usages.find(u => textWidth(u, 11) + tailW <= barW) ?? cost
  const stats = `${usage}  ${fmtTime(time)}`
  const statsSvg = ticks
    ? `<text class="s" ${endText(2 + barW - clockW, 49)} ${statsFont}>${usage}</text>${clock(2 + barW, 49, 11, time, ` class="s" ${statsFont}`)}`
    : `<text class="s" ${endText(2 + barW, 49)} ${statsFont}>${stats}</text>`
  // A failed run shows why in place of its steps.
  const reason = a.status === 'failed' ? a.failReason ?? '' : ''
  const steps = reason || (a.stepTotal ? `${a.stepDone ?? 0}/${a.stepTotal}${a.stepNote ? ' · ' + a.stepNote : ''}` : '')
  const stepsW = Math.max(0, barW - (ticks ? textWidth(usage, 11) + clockW : textWidth(stats, 11)) - 12)
  // Without reported steps the bar falls back to the context, drawn grey.
  const fillW = Math.round(barW * fraction(progress ?? ctx / 100))
  return svg(
    TW,
    66,
    `${titled ? `<text class="t" ${startText(2, 18)} font-family="${FONT}" font-size="13" font-weight="600">${xml(fitText(runTitle(a), 13, textW))}</text>` : ''}
<text ${startText(2, 34)} font-family="${FONT}" font-size="11"><tspan fill="${color}">${xml(role)}</tspan>${quietFit ? `<tspan fill="${QUIET_COLOR}" font-weight="600">  ${xml(quietFit)}</tspan>` : ''}<tspan class="s">${metaFit ? `  ${xml(metaFit)}` : ""}</tspan></text>
${steps && stepsW > 30 ? `<text ${reason ? 'fill="#D0453F"' : 'class="t"'} ${startText(2, 49)} font-family="${FONT}" font-size="11" font-variant-numeric="tabular-nums">${xml(fitText(steps, 11, stepsW))}</text>` : ''}
${statsSvg}
<rect class="k" x="2" y="55" width="${barW}" height="4" rx="2"/><rect${progress === null ? ' class="m"' : ''} x="2" y="55" width="${fillW}" height="4" rx="2"${progress === null ? '' : ` fill="${color}"`}/>
<line class="ln" x1="0" y1="65.5" x2="${TW}" y2="65.5"/>`,
  )
}

/** What an agent row says beside its own fields: how long it has been quiet (ms; absent or 0 when it is not). */
export type RowNotes = { quietMs?: number }
/** The quiet flag's colour: amber, a note rather than an error. */
export const QUIET_COLOR = '#C98A12'

/** The rule under an agent row, `w` wide. */
export const rowLine = (w: number): string => `<line class="ln" x1="0" y1="65.5" x2="${w}" y2="65.5"/>`

/** A running row carries a bar in its role's colour at its left edge, so live work stands out from the rest. */
export const agentCrabSvg = (a: AgentRun): string =>
  svg(
    CRAB_COL,
    66,
    `${a.status === 'running' ? `<rect x="0" y="6" width="3" height="54" rx="1.5" fill="${colorOf(roleOf(a))}"/>` : ''}${rowCrab(5, 14, costumeOf(a), false, a.status === 'running')}${rowLine(CRAB_COL)}`,
  )

/** An agent row's status mark image. */
export const agentMarkSvg = (a: AgentRun): string =>
  svg(MARK_COL, 66, `${statusMark(MARK_COL - 8, 16, a.status, colorOf(roleOf(a)))}${rowLine(MARK_COL)}`)

/**
 * A finished run as one short line: a small crab, its title, any badges it earned (Longest, Costliest...), its
 * estimated cost and time, and its status mark. The rest of its stats open under it on hover.
 */
export const COMPACT_H = 34
/** The size of a finished run's small crab, in pixels. */
export const COMPACT_CRAB = 30
/** A badge's height, in pixels. */
export const BADGE_H = 16
/** Each badge in a colour of its own, whatever the run's role: time blue, cost amber, context violet, failure red. */
export const BADGE_COLORS: Record<string, string> = { Longest: '#3A7BD5', Costliest: '#C98A12', 'Most context': '#8E5CC4', 'Latest failure': '#D0453F' }
/** A badge's width for its label. */
export const badgeWidth = (label: string): number => Math.ceil(textWidth(label, 10)) + 12
/** A badge: a pill in `color` with its label. */
export const badge = (x: number, y: number, label: string, color: string): string =>
  `<rect x="${x}" y="${y}" width="${badgeWidth(label)}" height="${BADGE_H}" rx="8" fill="${color}" fill-opacity=".16"/><text ${startText(x + 6, y + 11.5)} font-family="${FONT}" font-size="10" font-weight="600" fill="${color}">${xml(label)}</text>`
/**
 * The room the title has left of the badges and stats, shared with the press-able title laid over the row so
 * the two never overlap.
 */
export const compactTitleWidth = (W: number, a: AgentRun, at: number, badges: readonly string[] = []): number => compactLayout(W, a, at, badges).titleW
const compactLayout = (W: number, a: AgentRun, at: number, badges: readonly string[]) => {
  const color = colorOf(roleOf(a))
  const y = COMPACT_H / 2
  const right = W - MARK_COL
  const statsX = right - 4
  const textX = COMPACT_CRAB + 4
  // The stats keep to the row: on a narrow pane the time goes, then the cost.
  const room = statsX - textX
  const stats = [`≈${fmtCost(a.costUsd)}  ${fmtTime(elapsed(a, at))}`, `≈${fmtCost(a.costUsd)}`, ''].find(t => textWidth(t, 11) <= room * 0.6) ?? ''
  const statsW = textWidth(stats, 11)
  // Badges sit left of the stats while the title keeps at least a third of the row; past that they drop, last first.
  // The badges that fit, first first; they are laid from the stats leftward, so the first ends up leftmost.
  const room0 = statsX - statsW - 10 - (textX + (W - textX) / 3)
  const kept: string[] = []
  let used = 0
  for (const b of badges) {
    if (used + badgeWidth(b) > room0) break
    used += badgeWidth(b) + 4
    kept.push(b)
  }
  let bx = statsX - statsW - 10
  const pills: string[] = []
  for (const b of [...kept].reverse()) {
    bx -= badgeWidth(b)
    pills.push(badge(bx, y - BADGE_H / 2, b, BADGE_COLORS[b] ?? color))
    bx -= 4
  }
  const titleW = Math.max(0, bx - textX - 6)
  return { color, y, statsX, textX, stats, pills, titleW }
}
/**
 * A finished run as one short line.
 * @param W The width.
 * @param a The run.
 * @param at Now, in ms.
 * @param badges The badges it earned, which drop as the row narrows.
 * @param titled False leaves the title out, for a row whose title is drawn as a pressable over it.
 */
export const compactRowSvg = (W: number, a: AgentRun, at: number, badges: readonly string[] = [], titled = true): string => {
  const { color, y, statsX, textX, stats, pills, titleW } = compactLayout(W, a, at, badges)
  return svg(
    W,
    COMPACT_H,
    `${crab(3, 5, costumeOf(a), false, false, (COMPACT_CRAB - 6) / CRAB_BOX)}
${titled ? `<text class="t" ${startText(textX, y + 4.5)} font-family="${FONT}" font-size="13" font-weight="600">${xml(fitText(runTitle(a), 13, titleW))}</text>` : ''}
${pills.join('')}
${stats ? `<text class="s" ${endText(statsX, y + 4)} font-family="${FONT}" font-size="11" font-variant-numeric="tabular-nums">${xml(stats)}</text>` : ''}
${statusMark(W - 8, y, a.status, color)}
<line class="ln" x1="0" y1="${COMPACT_H - 0.5}" x2="${W}" y2="${COMPACT_H - 0.5}"/>`,
  )
}

/** A finished run's details, as its hover line reads them: role, model, context, tokens, rate, steps or why it failed. */
export const compactDetails = (a: AgentRun, at: number): string => {
  const s = tr()
  const parts = [roleLabel(a), runModel(a), `${s.ctx} ${ctxOf(a)}%`, fmtTokens(a.contextTokens), fmtRate(rateOf(a, at))]
  if (a.stepTotal) parts.push(`${a.stepDone ?? 0}/${a.stepTotal}${a.stepNote ? ' ' + a.stepNote : ''}`)
  if (a.status === 'failed' && a.failReason) parts.push(a.failReason)
  return parts.join(' · ')
}

/** A section's heading and its rule as one line: "RUNNING · 3", a dot per agent in its role's colour, then the rule. */
export const SECTION_H = 24
/**
 * A section's heading and rule as one drawing.
 * @param W The width.
 * @param label The heading.
 * @param colors One dot per agent, in its role's colour.
 */
export const sectionSvg = (W: number, label: string, colors: readonly string[] = []): string => {
  const y = 15
  // Drawn in capitals, bold and letter-spaced, so measured as drawn.
  const heading = label.toUpperCase()
  const lw = textWidth(heading, 10) * 1.12 + 0.8 * [...heading].length + 1
  const dots = colors.slice(0, Math.max(0, Math.floor((W - lw - 40) / 9)))
  const dotsSvg = dots.map((c, i) => `<circle cx="${(lw + 10 + i * 9).toFixed(1)}" cy="${y - 3.5}" r="3" fill="${c}"/>`).join('')
  const lineX = lw + 10 + dots.length * 9 + (dots.length ? 4 : 0)
  return svg(
    W,
    SECTION_H,
    `<text class="s" ${startText(0, y)} font-family="${FONT}" font-size="10" font-weight="600" letter-spacing=".8">${xml(heading)}</text>${dotsSvg}<line class="ln" x1="${lineX.toFixed(1)}" y1="${y - 3.5}" x2="${W}" y2="${y - 3.5}"/>`,
  )
}

/** The short words a standout run's badges read, by its highlight's label. */
export const badgeOf = (label: string): string => {
  const s = tr()
  return label === s.longestAgent ? s.badgeLongest : label === s.costliestAgent ? s.badgeCostliest : label === s.fullestAgent ? s.badgeFullest : label === s.latestFailure ? s.badgeFailure : label
}

/** The terminal's bar for a percentage: `width` characters, the share filled. */
export const ctxBar = (pct: number, width: number): string => {
  const filled = Math.round(Math.max(0, width) * fraction(pct / 100))
  return '█'.repeat(filled) + '░'.repeat(Math.max(0, Math.max(0, width) - filled))
}


/** The glyph the terminal's rows use for each status. */
export const STATUS_GLYPH = { running: '●', done: '✓', failed: '✗', planned: '◷', idle: '○' } as const satisfies Record<AgentStatus | 'planned', string>
