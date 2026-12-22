// The progress line's palette, and the clock rule that keeps an image's animations where the clock says when the app
// draws it again. Plain JavaScript, so a browser page can import the same bytes.

/** True black, plum-tinted rims, off-white ink, a dark red that runs to a bright one, mint for done, gold for Fable. */
export const T = {
  ground: '#000000',
  panel: '#0A0708',
  panelLit: '#120A0D',
  rim: '#2B2227',
  rimHi: '#44363D',
  plum: '#5A3442',
  ink: '#E8E3E7',
  soft: '#C4BCC4',
  muted: '#A09AA6',
  faint: '#6E6772',
  red: '#9C0101',
  hot: '#FF4D5E',
  mint: '#6FCF97',
  amber: '#E0A458',
}

const DAY = 86_400_000
// The clock, as a short number: where in the day `now` is. A phase needs no more than that.
const tick = now => Math.round(now) % DAY

/**
 * The rule that ties an image's animations to the clock. Every animation under `selector` starts
 * where the clock says, offset by its own `--o`: drawn again at any moment, a loop carries on from
 * where it was instead of starting over. Loops must last a length that divides a day.
 */
export function clockRule(now, selector = '*') {
  const clock = typeof now === 'number' && Number.isFinite(now) ? `-${tick(now)}ms + ` : ''
  return `${selector}{animation-delay:calc(${clock}var(--o,0s))!important}`
}

/** Stops every animation in an image when the system asks for less motion. */
export const REDUCE = '@media (prefers-reduced-motion:reduce){*{animation:none!important}}'

/** How much moves while work runs: 0 nothing, 1 a little, 2 the usual, 3 more. REDUCE stops it all when the system asks. */
export const motion = () => 2
