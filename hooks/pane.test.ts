import { expect, test } from 'claude-code/testing'

import { TREE_CHARS } from './draw.ts'
import { COLUMN_GAP, PAGER_COST, WIDE_COLUMNS, coarse, compactRoom, layoutDesktop, listStarts, paneWidths, spacerHeight } from './pane.ts'
import type { Budget } from './pane.ts'
import type { UsageChart } from './usage.ts'

// The layout only asks what a row costs, so a row is any object.
type Row = { id: number }
type Task = { title: string }
const rows = (n: number): Row[] => Array.from({ length: n }, (_, id) => ({ id }))
const tasks = (n: number): Task[] => Array.from({ length: n }, (_, i) => ({ title: `task ${i}` }))

const budget = (over: Partial<Budget<Row, Task>> = {}): Budget<Row, Task> => ({
  header: 1000,
  details: 0,
  main: 0,
  running: [],
  standouts: [],
  planned: [],
  restCount: 0,
  isStripShown: true,
  floorWanted: 0,
  tableChars: 0,
  chart: null,
  rowChars: () => 2000,
  plannedChars: () => 2000,
  ...over,
})

const chartOf = (cols: number): UsageChart => ({ mode: 'day', metric: 'agents', start: 0, end: 1, cols, types: [], max: 1 })
// A drawing whose length grows with its columns, `per` characters each.
const chartSource = (first: number, per: number) => ({ start: () => chartOf(first), draw: (u: UsageChart) => 'x'.repeat(u.cols * per), halve: chartOf })

test('pane: the widths follow the pane, one column below the wide threshold and two from it', () => {
  // Below WIDE_COLUMNS: one column as wide as the body less the gutter, the header as wide.
  const narrow = paneWidths(60)
  expect(narrow.isWide).toBe(false)
  expect(narrow.head).toBe(narrow.column)
  // No width given reads as 40 columns.
  expect(paneWidths(0)).toEqual(paneWidths(40))
  // From WIDE_COLUMNS: two columns and the gap between them, spanned by the header.
  const wide = paneWidths(WIDE_COLUMNS)
  expect(wide.isWide).toBe(true)
  expect(wide.head).toBe(2 * wide.column + COLUMN_GAP * 8)
  // Neither grows without bound.
  expect(paneWidths(400).column).toBe(860)
  expect(paneWidths(30).column).toBeLessThanOrEqual(900)
})

test('pane: a few running agents all fit and nothing is left out', () => {
  const running = rows(3)
  const l = layoutDesktop(budget({ running }))
  expect(l.isRunningFirst).toBe(true)
  expect([...l.full]).toEqual(running)
  expect(l.lite.size).toBe(0)
  expect(l.hidden).toBe(0)
  // What the rows left is the strip's room, rounded down to the room step.
  expect(l.pageRoom).toBe(coarse(TREE_CHARS - 1000 - 3000 - 3 * 2000 - 800))
  expect(l.perList).toBe(Math.floor(l.pageRoom / 500))
})

test('pane: dozens running at once are whole cards a page at a time, never one-line rows, none left out', () => {
  const running = rows(100)
  const l = layoutDesktop(budget({ running, rowChars: () => 5000 }))
  expect(l.isRunningFirst).toBe(false)
  expect(l.lite.size).toBe(0)
  expect(l.full.size).toBe(l.runningPages.shown)
  expect(l.runningPages.pages).toBeGreaterThan(1)
  expect(l.hidden).toBe(0)
  // A later page starts where the one before it ended, and the last is clamped to the pages there are.
  const second = layoutDesktop(budget({ running, rowChars: () => 5000, runningPage: 1 }))
  expect(second.runningPages.from).toBe(l.runningPages.shown)
  expect([...second.full][0]).toBe(running[l.runningPages.shown])
  const past = layoutDesktop(budget({ running, rowChars: () => 5000, runningPage: 999 }))
  expect(past.runningPages.page).toBe(past.runningPages.pages - 1)
})

test('pane: the role table takes what is left only when it fits, and a third of it when cards compete', () => {
  expect(layoutDesktop(budget({ running: rows(3), tableChars: 40_000 })).hasTable).toBe(true)
  expect(layoutDesktop(budget({ running: rows(3), tableChars: 90_000 })).hasTable).toBe(false)
  // Many running: the table is weighed against a third of the room.
  expect(layoutDesktop(budget({ running: rows(100), rowChars: () => 5000, tableChars: 40_000 })).hasTable).toBe(false)
  expect(layoutDesktop(budget({ tableChars: 0 })).hasTable).toBe(false)
})

test('pane: the chart halves its columns until it fits a third of the room, and is left out when a dozen still do not', () => {
  // Room is 86,000 and a third of it 28,666: 48 columns of 1,000 do not fit, 24 do.
  const halved = layoutDesktop(budget({ chart: chartSource(48, 1000) }))
  expect(halved.usage?.cols).toBe(24)
  expect(halved.hasGraph).toBe(true)
  // At a dozen columns it stops halving; still too big, it is not drawn.
  const dropped = layoutDesktop(budget({ chart: chartSource(48, 5000) }))
  expect(dropped.usage?.cols).toBe(12)
  expect(dropped.hasGraph).toBe(false)
  // A drawn chart takes its drawing and its controls from what the strip gets.
  const without = layoutDesktop(budget())
  expect(without.hasGraph).toBe(false)
  expect(without.usage).toBe(null)
  expect(coarse(86_000 - 24_000 - 1500 - 800)).toBe(halved.pageRoom)
})

test('pane: planned tasks are drawn while they fit, the first that does not ends them, and the rest are counted', () => {
  // A header that leaves 5,000: two tasks of 2,000 and a title and 300 each, not a third.
  const l = layoutDesktop(budget({ header: 82_000, planned: tasks(3), isStripShown: true }))
  expect(l.shownPlanned).toHaveLength(2)
  expect(l.hidden).toBe(1)
})

test('pane: finished runs left out of a hidden strip are counted with the rest', () => {
  expect(layoutDesktop(budget({ restCount: 7, isStripShown: false })).hidden).toBe(7)
  expect(layoutDesktop(budget({ restCount: 7, isStripShown: true })).hidden).toBe(0)
})

test('pane: the strip keeps its floor from the rows after it, but never more than is left', () => {
  const standouts = rows(2)
  // Room 86,000; a floor of 80,000 leaves 6,000: two standout cards of 2,000 and the reserve fit, with it kept.
  const kept = layoutDesktop(budget({ standouts, floorWanted: 80_000 }))
  expect(kept.full.size + kept.lite.size).toBe(2)
  // The floor is given back for the strip's page.
  expect(kept.pageRoom).toBe(coarse(86_000 - kept.full.size * 2000 - kept.lite.size * 500 - 800))
  // A floor larger than the room takes the room, not more: nothing is left for the standouts.
  const all = layoutDesktop(budget({ standouts, floorWanted: 500_000 }))
  expect(all.full.size).toBe(0)
})

test('pane: the collapsed strip gets the tree less the header, the details, the table and its fixed parts', () => {
  expect(compactRoom({ header: 1000, details: 0, table: 0 })).toBe(coarse(TREE_CHARS - 1000 - 4000 - 800))
  expect(compactRoom({ header: 1000, details: 6000, table: 2000 })).toBe(coarse(TREE_CHARS - 9000 - 4000 - 800))
})

test('pane: a listed strip pages in whole rows, and the spacer counts the text rows', () => {
  expect(listStarts(0, 10)).toEqual([])
  expect(listStarts(25, 10)).toEqual([0, 10, 20])
  const none = { hasGraph: false, isEmpty: false, hasHidden: false, hasNote: false, hasStripButton: false, hasRestPager: false, stripList: 0, lite: 0 }
  // One row, 8 pixels each and 48 over, rounded up to 4.
  expect(spacerHeight(none)).toBe(56)
  expect(spacerHeight({ ...none, hasGraph: true, hasNote: true, stripList: 3, lite: 2 })).toBe(Math.ceil(((1 + 2 + 1 + 3 + 2) * 8 + 48) / 4) * 4)
  // A note counts only under a drawn chart.
  expect(spacerHeight({ ...none, hasNote: true })).toBe(56)
})

test('pane: running cards that page leave room for their own pager and the strip\'s, within the tree', () => {
  const running = rows(100)
  const l = layoutDesktop(budget({ running, rowChars: () => 5000 }))
  expect(l.runningPages.pages).toBeGreaterThan(1)
  // The header, the fixed part, the page of cards, both pagers and the strip's page all fit the tree.
  expect(1000 + 3000 + l.runningPages.shown * 5000 + PAGER_COST + l.pageRoom + PAGER_COST).toBeLessThanOrEqual(TREE_CHARS)
})
