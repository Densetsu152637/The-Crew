/**
 * Drawings kept between redraws, keyed by everything a drawing depends on, so a row that did not change is not
 * built again. Two generations: a redraw reuses either, and keeps only what it used, so rows no longer shown drop
 * out. `begin` starts a redraw's generation, `reset` drops both, `get` answers a kept drawing or builds it.
 */
export type Memo = { begin: () => void; reset: () => void; get: (key: string, build: () => string) => string }

const makeMemo = (): Memo => {
  let prev = new Map<string, string>()
  let next = new Map<string, string>()
  return {
    begin: () => {
      prev = next
      next = new Map()
    },
    reset: () => {
      prev = new Map()
      next = new Map()
    },
    get: (key, build) => {
      const hit = next.get(key) ?? prev.get(key) ?? build()
      next.set(key, hit)
      return hit
    },
  }
}

/** The render memo both pane renderers share; session.start resets it. */
export const memo = makeMemo()
