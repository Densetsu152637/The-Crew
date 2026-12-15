// Prices and cost: what a model charges per million tokens, a request's cost and a model's context window. Pure:
// imports nothing that runs the engine, so tools/ can import it under Node's type stripping.

/**
 * USD per million tokens: input, output, cache read, cache write. The first row that
 * matches a model id wins, so a release sits above its family.
 * The engine reports tokens, not money, so the panel's cost is an estimate. It reports
 * one cache-write count with no split by lifetime; writes are priced at the 1-hour
 * rate (2x input), which is what Claude Code writes on a subscription.
 * Checked 2026-12-09 against Anthropic's published list prices (the claude-api skill's table of 2026-11-03).
 */
export type Price = [input: number, output: number, cacheRead: number, cacheWrite: number]

/** The price lists by model id pattern; the first that matches wins. */
export const PRICES: [RegExp, Price][] = [
  [/(fable|mythos)-5-2/, [8, 40, 0.2, 16]],
  [/(fable|mythos)-5-1/, [10, 50, 0.25, 20]],
  [/fable|mythos/, [10, 50, 1, 20]],
  [/opus-5-5/, [4, 20, 0.2, 8]],
  [/opus/, [5, 25, 0.5, 10]],
  [/sonnet-5-5/, [2, 10, 0.1, 4]],
  [/sonnet-5/, [2, 10, 0.2, 4]],
  [/sonnet/, [3, 15, 0.3, 6]],
  [/haiku-5-5/, [0.1, 0.5, 0.01, 0.2]],
  [/haiku/, [1, 5, 0.1, 2]],
]

/**
 * Haiku 5.5 is priced by prompt length: a request whose prompt (input, cache reads and
 * cache writes together) is over 100,000 tokens pays these prices instead.
 */
export const HAIKU_LONG_PROMPT = 100_000
/** The prices of a Haiku 5.5 request whose prompt is over HAIKU_LONG_PROMPT tokens. */
export const HAIKU_LONG: Price = [0.5, 2.5, 0.05, 1]

/** A request's or a turn's token counts, as the engine reports them. */
export type Usage = {
  input_tokens: number
  output_tokens: number
  cache_read_input_tokens: number
  cache_creation_input_tokens: number
}

/**
 * The prices a model charges per million tokens.
 * @param model The model id.
 * @param prompt The request's prompt tokens, which set a prompt-length price.
 */
export const priceOf = (model: string, prompt: number): Price => {
  const id = model.toLowerCase()
  if (prompt > HAIKU_LONG_PROMPT && /haiku-5-5/.test(id)) return HAIKU_LONG
  return PRICES.find(([re]) => re.test(id))?.[1] ?? [4, 20, 0.2, 8]
}

/**
 * `isRequest` says the usage is one model request, which is what a prompt-length price
 * is set by; a turn's sum is priced at the model's ordinary prices.
 */
export const costOf = (model: string, u: Usage, isRequest: boolean): number => {
  const prompt = isRequest ? (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0) : 0
  const [i, o, r, w] = priceOf(model, prompt)
  return (
    ((u.input_tokens || 0) * i +
      (u.output_tokens || 0) * o +
      (u.cache_read_input_tokens || 0) * r +
      (u.cache_creation_input_tokens || 0) * w) /
    1e6
  )
}

/** Haiku 4.5 and the Claude 3 models have a 200K window; the rest, Haiku 5.5 included, 1M. */
export const windowOf = (model: string): number => (/haiku-4|claude-3/i.test(model) ? 200_000 : 1_000_000)
