// The progress line above the prompt (savvy/progress.js): at any width the band may hand it, no two of its
// pieces (the spinner, the title, the track, the count, the workers, the Fable words) are drawn over each other, and
// when room runs out they give way in order: the Fable words, the workers, then the count's words.
import { expect, test } from 'claude-code/testing'

import { CELL } from '../term/draw.js'
import { progressLine } from './progress.js'

type Span = { what: string; from: number; to: number }

const attr = (tag: string, name: string): string | undefined => new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1]

/** Where each piece of the line lies along it, read back from the picture's source. */
function spans(source: string): Span[] {
  const out: Span[] = [{ what: 'spinner', from: 2, to: 14 }]
  for (const m of source.matchAll(/<text([^>]*)>([^<]*)<\/text>/g)) {
    const x = Number(attr(m[1]!, 'x'))
    // Plain words carry no textLength: their width is their cells.
    const w = Number(attr(m[1]!, 'textLength') ?? Array.from(m[2]!.replace(/&\w+;/g, '.')).length * CELL.w)
    const isEnd = attr(m[1]!, 'text-anchor') === 'end'
    out.push({ what: `text "${m[2]}"`, from: isEnd ? x - w : x, to: isEnd ? x : x + w })
  }
  const track = /<rect x="([\d.-]+)" y="8" width="([\d.-]+)" height="4" rx="2" fill="#F4E6EE"/.exec(source)
  if (track !== null && Number(track[2]) > 0) out.push({ what: 'track', from: Number(track[1]), to: Number(track[1]) + Number(track[2]) })
  const diamond = /<path d="M([\d.-]+) 5\.5 /.exec(source)
  if (diamond !== null) out.push({ what: 'diamond', from: Number(diamond[1]) - 4, to: Number(diamond[1]) + 4 })
  return out
}

function overlaps(list: readonly Span[], width: number): string[] {
  const bad: string[] = []
  for (const s of list) if (s.from < -0.5 || s.to > width + 0.5) bad.push(`${s.what} outside 0..${width} (${s.from}..${s.to})`)
  for (let i = 0; i < list.length; i++)
    for (let j = i + 1; j < list.length; j++) {
      const a = list[i]!
      const b = list[j]!
      if (a.from < b.to - 0.5 && b.from < a.to - 0.5) bad.push(`${a.what} (${a.from}..${a.to}) over ${b.what} (${b.from}..${b.to})`)
    }
  return bad
}

const TITLES = ['Wire the store and the settings toggle', 'Fix', '名前がとても長いタスク🚀 with a long tail of words to cut']
const COUNTS = ['3/5 steps', '12/15 steps', '120/150 tasks', 'done', '3 running', 'plan']

test('no two pieces overlap at any width from 180 to 760 px, with workers and Fable at work', () => {
  const bad: string[] = []
  for (let width = 180; width <= 760; width += 10)
    for (const title of TITLES)
      for (const count of COUNTS)
        for (const [workers, fable] of [[0, 0], [2, 0], [2, 1], [4, 1], [12, 12]] as const)
          for (const isFinished of [false, true]) {
            const img = progressLine({ width, title, count, ratio: 0.6, workers, fable, isFinished, isWorking: true, now: 86_400_000 + 1234 })
            for (const b of overlaps(spans(img.source), img.width)) bad.push(`${width}px ${workers}w ${fable}f "${count}": ${b}`)
          }
  expect(bad.slice(0, 5)).toEqual([])
})

test('the right side gives way in order: the Fable words first, then the workers, then the count is cut to its figures', () => {
  const at = (width: number) => progressLine({ width, title: 'Wire the store and the settings toggle', count: '12/15 steps', ratio: 0.8, workers: 4, fable: 1, isWorking: true, now: 0 }).source
  // Wide: everything.
  expect(at(760)).toContain('>1 on Fable<')
  expect(at(760)).toContain('>4 workers<')
  expect(at(760)).toContain('>12/15 steps<')
  // A narrow band (53 columns: 384 px): the Fable words gone first, the workers kept.
  const mid = at(384)
  expect(mid).not.toContain('on Fable')
  expect(mid).toContain('>4 workers<')
  expect(mid).toContain('>12/15 steps<')
  // Narrowest: the workers gone too and the count cut to its figures; the title still says something.
  const narrow = at(180)
  expect(narrow).not.toContain('workers')
  expect(narrow).toContain('>12/15<')
  expect(narrow).toMatch(/<text[^>]*>Wi[^<]*…<\/text>/)
})

test('the words of the moving line are drawn in one piece: no textLength', () => {
  const src = progressLine({ width: 760, title: 'Wire the store', count: '12/15 steps', ratio: 0.5, workers: 4, fable: 1, isWorking: true, now: 0 }).source
  expect(src).toContain('animation')
  expect(src).not.toContain('textLength')
})

test('wide lines keep every piece: nothing gives way from 520 px up', () => {
  for (const width of [520, 600, 760, 1200]) {
    const src = progressLine({ width, title: 'Wire the store and the settings toggle', count: '12/15 steps', ratio: 0.5, workers: 4, fable: 1, isWorking: true, now: 0 }).source
    expect(src).toContain('>1 on Fable<')
    expect(src).toContain('>4 workers<')
    expect(src).toContain('>12/15 steps<')
  }
})
