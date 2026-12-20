// Text and figures as the panel prints them: XML-safe text, its measured width and fit to a width, and token,
// rate, cost and time formats. Pure: imports nothing that runs the engine, so tools/ can import it under Node's type
// stripping.

/** The font stack every drawing names. */
export const FONT = "-apple-system,BlinkMacSystemFont,'SF Pro Text','Segoe UI',sans-serif"

// What XML 1.0 cannot carry: control characters but tab, LF and CR, a surrogate with no partner, U+FFFE and U+FFFF.
// One of them makes the whole drawing unparseable, so its row draws blank.
const XML_ILLEGAL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g
/** `s` made safe for an SVG text node: characters XML cannot carry dropped, `& < > "` escaped. */
export const xml = (s: string): string =>
  s.replace(XML_ILLEGAL, '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] ?? c)

// What `s` takes in the pane's tree, which carries it as a JSON string: its quotes and backslashes escaped.
// A string's length once serialized into the tree, remembered: the same drawing is measured on every redraw.
const charsKept = new Map<string, number>()
/** What `s` takes in the pane's tree: its length as a JSON string, less the quotes. */
export const jsonChars = (s: string): number => {
  let n = charsKept.get(s)
  if (n === undefined) {
    if (charsKept.size >= 1000) charsKept.clear()
    charsKept.set(s, (n = JSON.stringify(s).length - 2))
  }
  return n
}

/** Cut by characters, not UTF-16 units: an emoji is never cut in half. */
export const clip = (s: string, max: number): string => {
  if (s.length <= max) return s
  const chars = [...s]
  return chars.length > max ? chars.slice(0, Math.max(1, max - 1)).join('') + '…' : s
}

/**
 * CJK, fullwidth forms and emoji advance about 1em; at 0.56em a Chinese title was sized at half its width and the bar drew over it.
 * 中日韩文字、全角标点和 emoji 约占 1em；按 0.56em 算时中文标题宽度被低估近一半，进度条会压到标题上。
 */
export const WIDE =
  /[\u1100-\u115F\u2E80-\u303E\u3041-\u33FF\u3400-\u4DBF\u4E00-\u9FFF\uA960-\uA97F\uAC00-\uD7A3\uF900-\uFAFF\uFE30-\uFE4F\uFF01-\uFF60\uFFE0-\uFFE6\u{1F300}-\u{1FAFF}\u{20000}-\u{3FFFD}]/u

/** Rough advance of system UI text, in em; good enough to size the title's slot. */
export const charEm = (ch: string): number =>
  WIDE.test(ch) ? 1 : /[\s.,:;'|!il1()[\]]/.test(ch) ? 0.3 : /[A-ZА-ЯЁmwшщжюМШЩЖЮ@%]/.test(ch) ? 0.72 : 0.56

/** The width of `s` at font `size`, in pixels, by `charEm`. */
export const textWidth = (s: string, size: number): number => [...s].reduce((w, ch) => w + charEm(ch) * size, 0)

/** Cuts `s` to fit `maxW` pixels, with an ellipsis when it had to cut. */
export const fitText = (s: string, size: number, maxW: number): string => {
  if (textWidth(s, size) <= maxW) return s
  let out = ''
  for (const ch of s) {
    if (textWidth(out + ch + '…', size) > maxW) break
    out += ch
  }
  return out + '…'
}

/** `s` lower-cased, runs of anything but letters and digits made one space, trimmed: for comparing titles. */
export const norm = (s: string): string => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()

/**
 * Past 999, two decimals in the unit: "999", "1.20k", "12.35M", "2.34B". The unit is chosen after rounding, so
 * 999,999 reads "1.00M", not "1000.00k".
 */
export const TOKEN_UNITS: [number, string][] = [[1e3, 'k'], [1e6, 'M'], [1e9, 'B'], [1e12, 'T']]
/** A token count as the panel prints it. */
export const fmtTokens = (value: number): string => {
  const n = Number.isFinite(value) ? value : 0
  if (Math.round(n) < 1e3) return `${Math.round(n)}`
  for (const [u, unit] of TOKEN_UNITS) {
    const v = (n / u).toFixed(2)
    if (Number(v) < 1e3 || unit === 'T') return `${v}${unit}`
  }
  return `${n}`
}

/**
 * Tokens per second; `unit: false` leaves the unit to a label. Past 999, "1.2k".
 * Tokens/s reads whole, rounded to the nearest ("83 tok/s"); `decimals: 1` is for the average ("83.4").
 */
export const fmtRate = (n: number, unit = true, decimals: 0 | 1 = 0): string => {
  const v = Number.isFinite(n) && n > 0 ? n : 0
  const shown = decimals ? v.toFixed(1) : String(Math.round(v))
  // Chosen after rounding: 999.6 reads "1.0k", not "1000".
  const num = Number(shown) >= 1e3 ? `${(v / 1e3).toFixed(1)}k` : shown
  return unit ? `${num} tok/s` : num
}

/** Always two decimals: "$4.21", "$42.10", "$421.00"; past $1000 in thousands, "$1.23k", "$12.35k". */
export const fmtCost = (value: number): string => {
  const usd = Number.isFinite(value) ? value : 0
  return Number(usd.toFixed(2)) >= 1e3 ? `$${(usd / 1e3).toFixed(2)}k` : `$${usd.toFixed(2)}`
}

/** A time in ms as `m:ss`, `h:mm:ss` or, from a day on, `4d 06:12`. */
export const fmtTime = (ms: number): string => {
  const s = Math.max(0, Math.round(ms / 1000))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const ss = String(s % 60).padStart(2, '0')
  // From a day on, days and hours:minutes ("4d 06:12"): "100:00:00" would not fit its tile.
  if (h >= 24) return `${Math.floor(h / 24)}d ${String(h % 24).padStart(2, '0')}:${String(m).padStart(2, '0')}`
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`
}

/** A time in ms as whole minutes, `12m`, or from an hour on `1h05m`; for the quiet flag. */
export const fmtMinutes = (ms: number): string => {
  const m = Math.floor(Math.max(0, ms) / 60_000)
  return m < 60 ? `${m}m` : `${Math.floor(m / 60)}h${String(m % 60).padStart(2, '0')}m`
}
