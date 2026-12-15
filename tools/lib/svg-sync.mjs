// What the two render tools share: listing the SVGs on disk, checking them against what the code draws, and
// writing them. Node 22.18+ imports it directly.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/** The exit status when a check finds a file missing, stale or extra, or a fixture folder holds nothing to check. */
export const EXIT_STALE = 1
/** The exit status for input the tool cannot use: a bad option, an unreadable fixture, an unknown drawer. */
export const EXIT_BAD_INPUT = 2

/**
 * The names of the files in `dir` that end in `ext`; a folder not made yet has none.
 * @param {string} dir
 * @param {string} ext
 * @returns {string[]}
 */
export const listing = (dir, ext) => {
  try {
    return readdirSync(dir).filter(name => name.endsWith(ext))
  } catch {
    return []
  }
}

/**
 * Compares the SVGs in `dir` with `wanted`, line endings aside (a Windows checkout may hold CRLF), and prints what
 * differs.
 * @param {object} o
 * @param {Map<string, string>} o.wanted File name to the SVG source the code draws.
 * @param {string} o.dir The folder holding the written files.
 * @param {(path: string) => string} o.show A path as the messages print it.
 * @param {string} o.orphan What a file with no drawing behind it is called in the message ("no such fixture").
 * @param {string} o.rerun The command that rewrites the files, for the closing hint.
 * @param {string} o.okMessage What to print when everything matches.
 * @returns {number} 0 when everything matches, EXIT_STALE otherwise.
 * @sideEffects Reads `dir`; writes the messages to the console.
 */
export const checkSvgs = ({ wanted, dir, show, orphan, rerun, okMessage }) => {
  const isStale = ([name, svg]) => {
    try {
      return readFileSync(join(dir, name), 'utf8').replace(/\r\n/g, '\n') !== svg
    } catch {
      return true
    }
  }
  const problems = [
    ...[...wanted].filter(isStale).map(([name]) => `missing or stale: ${show(join(dir, name))}`),
    ...listing(dir, '.svg').filter(name => !wanted.has(name)).map(name => `${orphan}: ${show(join(dir, name))}`),
  ]
  for (const p of problems) console.error(p)
  if (problems.length) {
    console.error(`Run \`${rerun}\` and commit the result.`)
    return EXIT_STALE
  }
  console.log(okMessage)
  return 0
}

/**
 * Writes `wanted` into `dir`, which is made when missing.
 * @param {Map<string, string>} wanted File name to SVG source.
 * @param {string} dir
 * @sideEffects Creates `dir` and writes a file per entry.
 */
export const writeSvgs = (wanted, dir) => {
  mkdirSync(dir, { recursive: true })
  for (const [name, svg] of wanted) writeFileSync(join(dir, name), svg)
}
