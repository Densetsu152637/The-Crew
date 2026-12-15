import type { EngineInterface } from 'claude-code'

// Panel bookkeeping around an event the panel only observes: a failure is logged and let go, never thrown into the
// tool call, spawn or turn it watches. The value of `f`, or undefined after a failure.
export async function safely<T>($: EngineInterface, what: string, f: () => Promise<T>): Promise<T | undefined> {
  try {
    return await f()
  } catch (err) {
    try {
      $.ui.log(`the-crew: ${what}: ${err instanceof Error ? err.message : String(err)}`, { to: 'debug' })
    } catch {
      // A host with no log: the failure is let go.
    }
    return undefined
  }
}
