// The orchestrated flow the progress tool reports: its model, its band above the prompt, its planned tasks.
// Pure: imports nothing that runs the engine, so tools/ can import it under Node's type stripping.

import type { AgentRun, Flow, Phase, PlannedTask } from '../types'
import { COSTUMES, crab, crabCss, colorOf } from './crabs.ts'
import { FONT, PROFILES, clip, fitText, norm, textWidth, roleWord, tr, xml } from './format.ts'
import { rowCrab, startText, statusMark, svg } from './draw.ts'

/** The phases a flow moves through, in order. */
export const PHASES: readonly Phase[] = ['plan', 'design', 'delegate', 'review', 'close']
/**
 * The tools' schemas are advice to the model, not a check: what a call may ask
 * the band and the panel to draw is bounded here: the most tasks a flow may plan.
 */
export const MAX_TASKS = 200
/** The most dependencies a task may name. */
export const MAX_AFTER = 20
/** The longest flow title kept, in characters. */
export const MAX_TITLE = 120
/** The band's colour while a flow runs. */
export const ACCENT = '#8f8cf4'
/** The band's colour once a flow is finished. */
export const DONE = '#5fbf8f'

/** What a progress call asks, as parseProgress leaves it: numbers finite, texts trimmed, a blank title absent. */
export type ProgressInput = {
  title?: string
  total?: number
  done?: number
  phase?: Phase
  finished?: boolean
  tasks?: { title?: string; role?: string; after?: number[] }[]
}

// The tool's input is the model's: the schema is advice, so each field is checked where it enters.
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const finite = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)
// A text trimmed; a blank or non-text one is absent.
const wording = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined)

const parseTask = (v: unknown): NonNullable<ProgressInput['tasks']>[number] | undefined => {
  if (!isRecord(v)) return undefined
  const { title, role, after } = v
  return {
    title: wording(title),
    role: wording(role),
    after: Array.isArray(after) ? after.flatMap(n => finite(n) ?? []) : undefined,
  }
}

/** The tool call's input as a ProgressInput. `tier` is the 1.x field: accepted and ignored until 3.0. */
export const parseProgress = (raw: unknown): ProgressInput => {
  const v = isRecord(raw) ? raw : {}
  return {
    title: wording(v.title),
    total: finite(v.total),
    done: finite(v.done),
    phase: PHASES.find(p => p === v.phase),
    finished: typeof v.finished === 'boolean' ? v.finished : undefined,
    tasks: Array.isArray(v.tasks) ? v.tasks.flatMap(t => parseTask(t) ?? []) : undefined,
  }
}

/** What a subagent's step call asks, checked as parseProgress checks a flow's: numbers finite, a note a trimmed text. */
export type StepInput = { done?: number; total?: number; note?: string }
/**
 * @param raw A step call's input as the model sent it.
 * @returns The step, its figures finite and its note trimmed.
 */
export const parseStep = (raw: unknown): StepInput => {
  const v = isRecord(raw) ? raw : {}
  return { done: finite(v.done), total: finite(v.total), note: wording(v.note) }
}

// ---------------------------------------------------------------------------
// The panel's words, English only (Russian and Hebrew were removed in 0.14.1).

/** A new flow with nothing done: the starting point of a merge. */
export const blank = (): Flow => ({
  title: 'flow',
  total: 0,
  done: 0,
  running: 0,
  phase: 'plan',
  isFinished: false,
  tasks: [],
})

// The title a call names, as stored; absent for a call that names none (a blank title names none).
const titleOf = (input: ProgressInput): string | undefined => (input.title ? clip(input.title, MAX_TITLE) : undefined)

/**
 * Whether a call starts a flow of its own: there is none yet, the last one finished, or the call names another title.
 * @param prev The flow so far.
 * @param input What the call asks.
 */
export const isNewFlow = (prev: Flow | null, input: ProgressInput): boolean => {
  const title = titleOf(input)
  return !prev || prev.isFinished || (title !== undefined && title !== prev.title)
}

/** Only a known profile is kept: the name picks the task's costume. */
export const roleName = (v: string): string => {
  const t = v.replace(/^[^:]*:/, '').trim().toLowerCase()
  return PROFILES.includes(t) ? t : ''
}

/**
 * The tasks a call plans, kept to what the panel may draw: titled, at most MAX_TASKS, a known role, positive integer
 * dependencies.
 * @param tasks The call's tasks.
 * @returns The cleaned tasks, or undefined when the call plans none.
 */
export const cleanTasks = (tasks: ProgressInput['tasks']): PlannedTask[] | undefined =>
  tasks
    ?.filter(t => t.title)
    .slice(0, MAX_TASKS)
    .map(t => ({
      title: t.title ?? '',
      role: roleName(t.role ?? ''),
      after: (t.after ?? []).filter(n => Number.isInteger(n) && n > 0).slice(0, MAX_AFTER),
    }))

/**
 * The flow after a progress call: a new title or a finished flow starts over, anything else updates the one so far.
 * @param prev The flow so far, if any.
 * @param input What the call asks.
 * @returns The flow now; `prev` is not changed.
 */
export const merge = (prev: Flow | null, input: ProgressInput): Flow => {
  // A new title means a new flow: never carry counters over from an earlier one.
  const base = isNewFlow(prev, input) || !prev ? blank() : { ...blank(), ...prev }
  const tasks = cleanTasks(input.tasks) ?? base.tasks
  const total = Math.min(MAX_TASKS, Math.max(0, Math.round(input.total ?? (input.tasks ? tasks.length : base.total))))
  const done = Math.min(total || Infinity, Math.max(0, Math.round(input.done ?? base.done)))
  const phase = input.phase ?? base.phase
  return {
    ...base,
    title: titleOf(input) ?? base.title,
    total,
    done,
    phase: input.finished ? 'close' : phase,
    isFinished: input.finished === true,
    tasks,
  }
}

/** The words on the bar's pill: the phase, or its count of tasks. */
export const label = (f: Flow): string => {
  const s = tr()
  if (f.isFinished) return s.done
  if (f.phase === 'plan') return s.plan
  if (f.phase === 'design') return s.design
  const count = f.total ? `${f.done}/${f.total}` : `${f.running} ${s.busy}`
  return `${f.phase === 'review' ? s.review : s.tasks} ${count}`
}

/**
 * The flow with its running count as the rows have it: the subagents at work now, whatever their type and
 * whether their Agent call has answered (a background one answers as soon as it starts).
 */
export const withWorking = (f: Flow, list: readonly AgentRun[]): Flow => ({ ...f, running: list.filter(a => a.status === 'running').length })

/** How much of the flow is done, from 0 to 1. */
export const ratio = (f: Flow): number => (f.isFinished ? 1 : f.total ? f.done / f.total : 0)

/** Deterministic noise so the dither does not shimmer between redraws. */
export const noise = (x: number, y: number): number => {
  const s = Math.sin(x * 12.9898 + y * 78.233) * 43758.5453
  return s - Math.floor(s)
}

/**
 * The whole row is one SVG: the desktop wraps sibling elements onto new lines,
 * so title, bar, percent and the crab live in one drawing; only the count and
 * the dismiss are Buttons beside it.
 */
export const H = 22
/** The bar's height in pixels. */
export const BAR_H = 16
/** The width the crab at the row's right takes. */
export const CRAB_W = 26
/** The side of one dithered pixel's cell. */
export const CELL = 3
/**
 * Pixels twinkle in four out-of-phase groups while the bar's work runs. A drawing that is loaded again
 * starts its animations over, so each group's delay is set from the clock at the time of drawing: the
 * restart then lands where the cycle would have been, and the twinkle does not jump. Per group: its
 * period and its offset, in seconds.
 */
export const BAR_GROUPS: [period: number, offset: number][] = [[2.2, 0], [2.8, 0.7], [1.9, 1.3], [3.3, 0.4]]
/**
 * The CSS that twinkles the bar's four groups of pixels.
 * @param at Now, in ms: sets each group's delay so a redraw lands where the cycle would have been.
 */
export const barMotionCss = (at: number): string =>
  `${BAR_GROUPS.map(([period, offset], i) => `.t${i}{animation:tw ${period}s ease-in-out -${(((at / 1000 + offset) % period)).toFixed(2)}s infinite}`).join('')}
@keyframes tw{0%,100%{opacity:1}50%{opacity:.3}}
@media (prefers-reduced-motion: reduce){.t0,.t1,.t2,.t3{animation:none}}
`

/** How many groups of pixels twinkle out of phase. */
const GROUPS = BAR_GROUPS.length
/** A pixel of the bar: the group it twinkles in, and its rect. */
type Dot = [group: number, rect: string]
/** The cells from column `c0` up to `c1`, each of `rows` rows, in column then row order. */
const cellsOf = (c0: number, c1: number, rows: number): [number, number][] =>
  Array.from({ length: Math.max(0, c1 - c0) }, (_, i) => c0 + i).flatMap(c => Array.from({ length: rows }, (_, r): [number, number] => [c, r]))
/** Dithered fill: sparse at the start, dense toward the head. */
const ditherDots = (cols: number, rows: number): Dot[] =>
  cellsOf(0, cols, rows).flatMap(([c, r]): Dot[] => {
    const density = 0.35 + 0.6 * Math.pow(c / Math.max(1, cols), 1.2)
    return noise(c, r) < density ? [[Math.floor(noise(r, c) * GROUPS), `<rect x="${c * CELL + 1}" y="${r * CELL + 1}" width="2" height="2"/>`]] : []
  })
/** Handed to workers, not yet accepted: a faint second layer from column `c0` on. */
const faintDots = (c0: number, c1: number, rows: number): Dot[] =>
  cellsOf(c0, c1, rows).flatMap(([c, r]): Dot[] =>
    noise(c + 7, r + 3) < 0.2 ? [[Math.floor(noise(r + 5, c) * GROUPS), `<rect x="${c * CELL + 1}" y="${r * CELL + 1}" width="1.7" height="1.7"/>`]] : [],
  )
/** The dots split by group: one list of rects per twinkle group, in drawing order. */
const byGroup = (dots: Dot[]): string[][] => Array.from({ length: GROUPS }, (_, g) => dots.filter(([i]) => i === g).map(([, rect]) => rect))
/** A tick on the bar between each task and the next, where the fill has not reached. */
const tickRects = (total: number, barW: number, fillW: number): string[] =>
  Array.from({ length: Math.max(0, Math.ceil(total) - 1) }, (_, i) => Math.round((barW * (i + 1)) / total))
    .filter(x => x > fillW + 4)
    .map(x => `<rect x="${x}" y="${BAR_H / 2 - 4}" width="1.5" height="8" rx="0.75"/>`)

/**
 * The flow's row as one drawing: its title, the dithered bar with its pill, the percent and a crab.
 * @param f The flow.
 * @param W The row's width.
 * @param isWorking Whether any subagent is at work: the bar then moves and the crab walks.
 * @param at Now, in ms.
 * @returns The row as an SVG drawing.
 */
export const rowSvg = (f: Flow, W: number, isWorking: boolean, at: number): string => {
  // The title takes what it needs, up to 40% of the row; the bar takes the rest.
  const title = fitText(f.title, 13, Math.max(60, W * 0.4))
  const barX = Math.round(16 + textWidth(title, 13) + 12)
  const barW = Math.max(60, W - barX - 46 - CRAB_W)
  const color = f.isFinished ? DONE : ACCENT
  const y0 = (H - BAR_H) / 2
  const fillW = Math.round(barW * ratio(f))
  const runW = f.total ? Math.round((barW * Math.min(f.total, f.done + f.running)) / f.total) : 0
  // Only a bar with work under way moves; a finished or waiting one is still, with no animation at all.
  const isMoving = isWorking && !f.isFinished
  // The pixels twinkle in four out-of-phase groups, so four elements animate, not hundreds of rects.
  const group = (rects: string[][], fill: string, extra = ''): string =>
    rects
      .map((r, i) => (r.length ? `<g${isMoving ? ` class="t${i}"` : ''} fill="${fill}"${extra}>${r.join('')}</g>` : ''))
      .join('')
  const cols = Math.floor(fillW / CELL)
  const rows = Math.floor(BAR_H / CELL)
  const dots = byGroup(ditherDots(cols, rows))
  const faint = byGroup(faintDots(cols, Math.floor(runW / CELL), rows))
  const ticks = tickRects(f.total, barW, fillW)

  const text = label(f)
  const pillW = Math.round(18 + text.length * 6.6)
  const pillX = Math.max(0, Math.min(barW - pillW, fillW - pillW))
  const percent = `${Math.round(ratio(f) * 100)}%`
  const titleAt = 'x="16"'
  const percentAt = `x="${W - CRAB_W - 6}" y="${H / 2 + 4.5}" text-anchor="end"`

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
<style>
.t{fill:#1f1f1f}.m{fill:#8a8a8a}.k{fill:#e4e4e2}.tk{fill:#b4b4b0}
@media (prefers-color-scheme: dark){.t{fill:#ececec}.m{fill:#9a9a9a}.k{fill:#2c2c2c}.tk{fill:#5a5a5a}}
${isMoving ? barMotionCss(at) : ''}</style>
<defs><clipPath id="c"><rect x="0" y="0" width="${barW}" height="${BAR_H}" rx="${BAR_H / 2}"/></clipPath></defs>
<circle cx="5" cy="${H / 2}" r="4" fill="${color}"/>
<text class="t" ${titleAt} y="${H / 2 + 4.5}" font-family="${FONT}" font-size="13" font-weight="500">${xml(title)}</text>
<g transform="translate(${barX},${y0})">
<rect class="k" width="${barW}" height="${BAR_H}" rx="${BAR_H / 2}"/>
<g clip-path="url(#c)">
${group(dots, color)}
${group(faint, color, ' opacity="0.45"')}
<g class="tk">${ticks.join('')}</g>
</g>
<rect x="${pillX}" width="${pillW}" height="${BAR_H}" rx="${BAR_H / 2}" fill="${color}"/>
<text x="${pillX + pillW / 2}" y="${BAR_H / 2 + 4}" text-anchor="middle" font-family="${FONT}" font-size="11" font-weight="600" fill="#ffffff">${xml(text)}</text>
</g>
<text class="m" ${percentAt} font-family="${FONT}" font-size="12.5" font-variant-numeric="tabular-nums">${percent}</text>
${isWorking ? crabCss(['other']) : ''}${crab(W - CRAB_W + 1, 0, 'other', false, isWorking, 0.8)}
</svg>`
}

/** The terminal's bar for the flow: `width` characters, the done share filled. */
export const barText = (f: Flow, width: number): string => {
  const filled = Math.round(width * ratio(f))
  return '█'.repeat(filled) + '░'.repeat(Math.max(0, width - filled))
}

// ---------------------------------------------------------------------------
// Agents panel: every subagent of the session, plus the tasks the flow planned.

/** A task the flow planned and no run has started yet, with its number in the plan. */
export type Planned = PlannedTask & { n: number }

/**
 * The flow's planned tasks that no run has started: each run takes one task of its title.
 * @param f The flow, if any; a finished flow plans nothing.
 * @param list Every run.
 */
export const plannedOf = (f: Flow | null, list: AgentRun[]): Planned[] => {
  if (!f || f.isFinished) return []
  // Each started run takes one planned task of its title: two planned tasks of one title do not both
  // vanish when one of them starts.
  const started = new Map<string, number>()
  for (const a of list) started.set(norm(a.description), (started.get(norm(a.description)) ?? 0) + 1)
  return (f.tasks ?? [])
    .map((t, i) => ({ ...t, n: i + 1 }))
    .filter(t => {
      const left = started.get(norm(t.title)) ?? 0
      if (left === 0) return true
      started.set(norm(t.title), left - 1)
      return false
    })
}

/** A planned task as a dimmed row: its role's crab, its number and title, its role and dependencies. */
export const plannedSvg = (W: number, p: Planned): string => {
  // Drawn in its role's costume, dimmed, until a run starts it; the plain crab when it names no profile.
  const role = p.role || 'other'
  const color = colorOf(role)
  const textW = W - 42 - 22
  const meta = p.after.length ? [`${tr().after} ${p.after.join(', ')}`] : []
  return svg(
    W,
    46,
    `${rowCrab(0, 6, Object.hasOwn(COSTUMES, role) ? role : 'other', true)}
<text class="s" ${startText(42, 18)} font-family="${FONT}" font-size="13" font-weight="600">${xml(fitText(`${p.n}. ${p.title}`, 13, textW))}</text>
<text ${startText(42, 34)} font-family="${FONT}" font-size="11"><tspan fill="${color}">${xml(roleWord(role))}</tspan><tspan class="m">  ${xml(meta.filter(Boolean).join('  ·  '))}</tspan></text>
${statusMark(W - 8, 16, 'planned', color)}
<line class="ln" x1="0" y1="45.5" x2="${W}" y2="45.5"/>`,
  )
}
