// The text of the progress line's picture: an SVG in one mono face at 14 px on a 20 px line, laid out on a fixed cell
// (CELL), so its words come out the size of the app's own whatever font the device has. Plain JavaScript, so a browser
// page can draw the same bytes.

import { T } from './kit.js'

/** One cell of the app's text, in CSS px (measured from a screenshot). */
export const CELL = { w: 8.43, h: 20 }

export const FONT = "'JetBrains Mono','Cascadia Mono','Cascadia Code',Consolas,'SF Mono',Menlo,ui-monospace,monospace"

// Escaped for XML, with what XML cannot hold taken out: a control character or half an emoji would break the whole image.
export const xml = s =>
  String(s)
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')

export const n1 = v => Math.round(v * 10) / 10
export const len = s => Array.from(String(s)).length

/** The advance of one character at `size` px: a mono face, set on the cell (TEXT_CSS below) so the layout holds whatever font the device has. */
export const adv = (size = 14, spacing = 0) => size * (CELL.w / 14) + spacing
export const wide = (s, size = 14, spacing = 0) => len(s) * adv(size, spacing)

/** `s` cut on whole characters to fit `room` px, with an ellipsis when it was cut. */
export function cut(s, room, size = 14, spacing = 0) {
  const chars = Array.from(String(s))
  const max = Math.floor(room / adv(size, spacing))
  return chars.length <= max ? chars.join('') : max <= 1 ? '' : `${chars.slice(0, max - 1).join('')}…`
}

// How words land on the cell. `textLength` lays a word glyph by glyph on every repaint of a moving picture,
// about half of all it costs; letter-spacing draws the word in one piece. Each gap is what `textLength` made it: the
// word's width less what its n letters take in the used font (`1ch` each, the width of its 0), shared by the n - 1
// gaps. `--w` is the width's share, `--n` is n / (n - 1); a word of one letter has neither, and no gap.
// That holds for characters the used font draws one cell wide itself: plain ASCII and these few marks (checked in
// JetBrains Mono, Cascadia and Consolas). Anything else may come from another font at another width, so its string
// keeps `textLength`.
// Letter-spacing alone would switch off a coding face's joined signs (=>, //: its `calt`), so they are asked for.
const ON_CELL = /^[\x20-\x7E·−…≈—×]*$/
const TEXT_CSS = `text{font-family:${FONT};white-space:pre;letter-spacing:calc(var(--w,0px) - var(--n,0)*1ch);font-feature-settings:"calt"}`

const share = (v, n) => Math.round((v / (n - 1)) * 1e4) / 1e4

/**
 * A line of text with its baseline on a 20 px row whose top is `y`.
 * `anchor` end: `x` is its right edge (said as where the word starts, since letter-spacing leaves a gap after the last letter).
 */
export function text(x, y, s, { size = 14, fill = T.ink, weight = 400, anchor = 'start', spacing = 0, cls = '', opacity = 1 } = {}) {
  const str = String(s)
  if (str === '') return ''
  const w = n1(wide(str, size, spacing) - spacing)
  const base = n1(y + 10 + size * 0.36)
  const n = len(str)
  // One letter has no gap to set, so it stands by its own width.
  const isPlaced = n > 1 || anchor === 'start'
  const at = n1(n1(x) - (n === 1 || anchor === 'start' ? 0 : anchor === 'end' ? w : w / 2))
  const set = !ON_CELL.test(str) ? ` textLength="${w}"` : n > 1 ? ` style="--w:${share(w, n)}px;--n:${share(n, n)}"` : ''
  return `<text${cls ? ` class="${cls}"` : ''} x="${at}" y="${base}" font-size="${size}"${weight !== 400 ? ` font-weight="${weight}"` : ''} fill="${fill}"${opacity < 1 ? ` fill-opacity="${opacity}"` : ''}${isPlaced ? '' : ` text-anchor="${anchor}"`}${set}>${xml(str)}</text>`
}

/** A whole picture `W` by `H` px. */
export function svg(W, H, body, css = '') {
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${n1(W)}" height="${n1(H)}" viewBox="0 0 ${n1(W)} ${n1(H)}">` +
    `<style>${TEXT_CSS}${css}</style>` +
    body +
    '</svg>'
  )
}
