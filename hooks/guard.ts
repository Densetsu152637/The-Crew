import type { EngineInterface } from 'claude-code'

/**
 * Panel bookkeeping around an event the panel only observes: a failure is logged and let go, never thrown into the
 * tool call, spawn or turn it watches.
 *
 * @param $ - the engine, for the debug log
 * @param what - the step's name in the log line
 * @param f - the step
 * @returns the value of `f`, or undefined after a failure; never throws
 * @remarks Side effect: a failure writes one debug log line.
 */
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
