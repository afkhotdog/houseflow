// What a moving picture costs: any change in one repaints it whole, so its words are drawn in one piece (letter-spacing,
// not `textLength`).
import { expect, test } from 'claude-code/testing'

import { CELL, svg, text } from './draw.js'

test('plain words are set by letter-spacing to the very width textLength gave them; one letter has no gap', () => {
  const word = text(10, 0, 'running')
  expect(word).not.toContain('textLength')
  const [, w, n] = /--w:([\d.]+)px;--n:([\d.]+)"/.exec(word) ?? []
  // Each of the 6 gaps is --w less --n letters; whatever a letter's own width, the word ends on its last cell.
  for (const letter of [7.7, 8.2, 8.4, 8.6]) expect(Math.abs(7 * letter + 6 * (Number(w) - Number(n) * letter) - 7 * CELL.w)).toBeLessThan(0.06)
  // A word's own spacing is in it: 5 letters at 12 px with 1.3 px between them.
  const title = /--w:([\d.]+)px;--n:([\d.]+)"/.exec(text(0, 0, 'SHELL', { size: 12, spacing: 1.3 })) ?? []
  expect(Math.abs(5 * 7 + 4 * (Number(title[1]) - Number(title[2]) * 7) - (5 * 12 * (CELL.w / 14) + 4 * 1.3))).toBeLessThan(0.06)
  expect(text(10, 0, '3')).not.toMatch(/style=|textLength/)
  // The rule that reads them, and the joined signs of a coding face, which letter-spacing alone would switch off.
  expect(svg(10, 10, '')).toContain('letter-spacing:calc(var(--w,0px) - var(--n,0)*1ch);font-feature-settings:"calt"')
})

test('a word at a right edge starts where it did; the marks every face holds are plain; any other keeps textLength', () => {
  expect(text(200, 0, 'idle', { anchor: 'end' })).toContain(`x="${Math.round((200 - 33.7) * 10) / 10}"`)
  expect(text(200, 0, 'idle', { anchor: 'end' })).not.toContain('text-anchor')
  expect(text(200, 0, '9', { anchor: 'end' })).toContain('x="200"')
  expect(text(200, 0, '9', { anchor: 'end' })).toContain('text-anchor="end"')
  for (const s of ['3 reads · 2 files', '−17', 'cut sho…', '≈$2.41', '—']) expect(text(0, 0, s)).not.toContain('textLength')
  for (const s of ['16 ✓', '✗ failed', '名前', 'a 🚀', '■ ■ □']) expect(text(0, 0, s)).toContain('textLength')
})
