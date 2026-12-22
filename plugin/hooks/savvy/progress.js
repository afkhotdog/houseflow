// The progress line above the prompt: a spinner while work runs, the step in hand, a hairline track filled from dark
// red to bright with a white head and a lit stretch ahead of it, then the count and the workers. One line of the
// terminal, drawn at the app's own text size.

import { CELL, cut, n1, svg, text, wide } from '../term/draw.js'
import { REDUCE, T, clockRule, motion } from '../term/kit.js'

const H = 20
/** The spinner and its gap: where the title starts. */
const TX = 16 + 12
/** What the left side needs before the right gives way: a title of 60 px, its gap, a track of 20. */
const TITLE_MIN = 60
const TRACK_MIN = 20

/**
 * The line: `{ source, width, height }`. `width` is the image's width in CSS px.
 *  title      the step in hand
 *  count      the words after the track ("3/5 steps", "done")
 *  ratio      0..1, what is finished
 *  workers    how many subagents are running (said in hot after the count; 0: left out)
 *  fable      how many of them run on Fable (a gold diamond and "N on Fable" at the end; 0: left out)
 *  isFinished everything is done: the line turns mint and holds still
 *  isWorking  something is running: the spinner turns and the stretch ahead breathes
 * When the line is too narrow for everything, the right side gives way in order: the "N on Fable"
 * words, then "N workers", then the count is cut to its figures ("12/15"); the title then shrinks, to nothing if
 * need be, so no two pieces are ever drawn over each other.
 */
export function progressLine({ width, title, count, ratio, workers = 0, fable = 0, isFinished = false, isWorking = false, isMoving = true, now }) {
  const W = Math.max(160, Math.round(width))
  const done = Math.max(0, Math.min(1, ratio))
  const color = isFinished ? T.mint : T.hot
  const lv = motion()
  const moves = isMoving && isWorking && !isFinished && lv > 0
  // Right to left: the workers, a dot, the count. Left to right: the spinner, the title, the track.
  let said = workers > 0 ? `${workers} worker${workers === 1 ? '' : 's'}` : ''
  // Fable at work, in gold, rightmost: a small diamond and the count.
  let gold = fable > 0 && !isFinished ? `${fable} on Fable` : ''
  let counted = String(count)
  // What the right side takes; pieces give way until the left side has its least.
  const rightOf = () =>
    W - (gold ? wide(gold) + 6 + 8 + 12 + CELL.w + 12 : 0) - (said ? wide(said) + 12 + CELL.w + 12 : 0) - (wide(counted) + 12)
  const need = TX + TITLE_MIN + 12 + TRACK_MIN
  if (rightOf() < need) gold = ''
  if (rightOf() < need) said = ''
  if (rightOf() < need) counted = (/^\d+\/\d+/.exec(counted) ?? [counted])[0]
  let right = W
  let s = ''
  if (gold) {
    s += text(right, 0, gold, { fill: T.amber, anchor: 'end' })
    right -= wide(gold) + 6
    const cx = right - 4
    s += `<path d="M${n1(cx)} 5.5 ${n1(cx + 4)} 10 ${n1(cx)} 14.5 ${n1(cx - 4)} 10Z" fill="${T.amber}"/>`
    right -= 8 + 12
    s += text(right, 0, '·', { fill: T.muted, anchor: 'end' })
    right -= CELL.w + 12
  }
  if (said) {
    s += text(right, 0, said, { fill: T.hot, anchor: 'end' })
    right -= wide(said) + 12
    s += text(right, 0, '·', { fill: T.muted, anchor: 'end' })
    right -= CELL.w + 12
  }
  s += text(right, 0, counted, { fill: isFinished ? T.mint : T.soft, anchor: 'end' })
  right -= wide(counted) + 12
  // The spinner: a ring with a hot arc going round; done, a tick; at rest, a still arc.
  s += isFinished
    ? `<circle cx="8" cy="10" r="5.3" fill="${T.mint}" fill-opacity=".16" stroke="${T.mint}" stroke-width="1.5"/><path d="M5.4 10.2 7.3 12 10.7 8.2" fill="none" stroke="${T.mint}" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>`
    : `<circle cx="8" cy="10" r="5.3" fill="none" stroke="${T.rim}" stroke-width="1.5"/><path${moves ? ' class="sp"' : ''} d="M8 4.7a5.3 5.3 0 0 1 5.3 5.3" fill="none" stroke="${T.hot}" stroke-width="1.5" stroke-linecap="round"/>`
  const tx = TX
  // The title: up to 40% of the line, at least 60 px while the track keeps its 20; less (or none) when narrower.
  const shown = cut(title, Math.max(Math.min(TITLE_MIN, right - tx - 12 - TRACK_MIN), Math.min(W * 0.4, right - tx - 80)))
  s += text(tx, 0, shown, { fill: T.ink })
  const x0 = shown ? tx + wide(shown) + 12 : tx
  const tw = Math.max(0, right - x0)
  const fw = Math.max(done > 0 ? 3 : 0, tw * done)
  s += `<rect x="${n1(x0)}" y="8" width="${n1(tw)}" height="4" rx="2" fill="#F4E6EE" fill-opacity=".07"/>`
  if (!isFinished && done < 1) s += `<rect${moves ? ' class="ah"' : ''} x="${n1(x0 + fw)}" y="8" width="${n1(Math.min(tw * 0.24, tw - fw))}" height="4" rx="2" fill="${T.hot}" fill-opacity=".25"/>`
  if (fw > 0) s += `<rect x="${n1(x0)}" y="8" width="${n1(fw)}" height="4" rx="2" fill="url(#pf)"/>`
  // Lively and up, while work runs: a glint runs along the filled track into the head, and the head's glow breathes.
  if (moves && lv >= 2 && fw > 12) s += `<g clip-path="url(#pc)"><rect class="gt" x="${n1(x0 - 24)}" y="8" width="24" height="4" fill="url(#pg)"/></g>`
  if (!isFinished) s += `<rect${moves && lv >= 2 ? ' class="hg"' : ''} x="${n1(x0 + fw - 4)}" y="5" width="11" height="10" rx="3" fill="${T.hot}" fill-opacity=".3"/><rect x="${n1(x0 + fw)}" y="6" width="3" height="8" fill="#FFFFFF"/>`
  const glint = moves && lv >= 2 && fw > 12
    ? `<clipPath id="pc"><rect x="${n1(x0)}" y="8" width="${n1(fw)}" height="4" rx="2"/></clipPath><linearGradient id="pg" x1="0" x2="1"><stop offset="0" stop-color="#fff" stop-opacity="0"/><stop offset=".6" stop-color="#fff" stop-opacity=".7"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient>`
    : ''
  const defs = `<defs>${glint}<linearGradient id="pf" x1="0" x2="1"><stop offset="0" stop-color="${isFinished ? '#2B6E4B' : T.red}" stop-opacity="${isFinished ? 1 : 0.6}"/><stop offset="1" stop-color="${color}"/></linearGradient></defs>`
  const run = n1(fw + 24)
  const css = moves
    ? (glint ? `.gt{animation:gt ${lv >= 3 ? 1.2 : 2.4}s ease-in infinite}@keyframes gt{from{transform:translateX(0)}to{transform:translateX(${run}px)}}.hg{animation:hg 1.2s ease-in-out infinite}@keyframes hg{0%,100%{opacity:.25}50%{opacity:.6}}` : '') +
      '.sp{transform-box:fill-box;transform-origin:0% 100%;animation:sp 1s linear infinite}@keyframes sp{to{transform:rotate(360deg)}}.ah{animation:ah 2.4s ease-in-out infinite}@keyframes ah{0%,100%{opacity:.2}50%{opacity:1}}' + clockRule(now) + REDUCE
    : ''
  return { source: svg(W, H, defs + s, css), width: W, height: H }
}
