// The critical list's globs, as the seed list in .claude/houseflow-critical writes them.
import { expect, test } from 'claude-code/testing'

import { LIST_PATH, criticalHits, parseList, patternOf } from './critical'

const SEED = ['# A comment', '', 'plugin/hooks/gate/', 'plugin/hooks/core/engine*', 'plugin/hooks/hooks.json', '.github/workflows/', '  # an indented comment'].join('\r\n')

test('critical: a list is its lines, without blanks and comments', () => {
  expect(parseList(SEED)).toEqual(['plugin/hooks/gate/', 'plugin/hooks/core/engine*', 'plugin/hooks/hooks.json', '.github/workflows/'])
  expect(parseList('')).toEqual([])
})

test('critical: the seed list covers what it names, in any case, and nothing beside it', () => {
  const patterns = [...parseList(SEED), LIST_PATH]
  const files = [
    'plugin/hooks/gate/register.ts',
    'plugin/hooks/gate/NOTES.md',
    'Plugin/Hooks/Gate/parse.ts',
    'plugin/hooks/core/engine.ts',
    'plugin/hooks/core/engine.test.ts',
    'plugin/hooks/core/ENGINE-NOTES.md',
    'plugin/hooks/hooks.json',
    '.github/workflows/publish-releases.yml',
    '.claude/houseflow-critical',
    'plugin/hooks/core/register.tsx',
    'plugin/hooks/gatekeeper/x.ts',
    'plugin/hooks/hooks.json.bak',
    'plugin/hooks/docs/register.ts',
    '.github/releases/plan.tsv',
    'README.md',
  ]
  expect(criticalHits(files, patterns)).toEqual(files.slice(0, 9))
})

test('critical: ** crosses folders, * and ? stay within one name, a folder named without / covers its files', () => {
  expect(patternOf('**/secrets.json').test('a/b/secrets.json')).toBe(true)
  expect(patternOf('**/secrets.json').test('secrets.json')).toBe(true)
  expect(patternOf('src/**').test('src/a/b.ts')).toBe(true)
  expect(patternOf('src/*.ts').test('src/a.ts')).toBe(true)
  expect(patternOf('src/*.ts').test('src/a/b.ts')).toBe(false)
  expect(patternOf('v?.txt').test('v1.txt')).toBe(true)
  expect(patternOf('v?.txt').test('v10.txt')).toBe(false)
  expect(patternOf('plugin/hooks/gate').test('plugin/hooks/gate/x.ts')).toBe(true)
  expect(patternOf('./a+b(c).md').test('a+b(c).md')).toBe(true)
  expect(patternOf('./a+b(c).md').test('aab(c).md')).toBe(false)
  expect(criticalHits(['C:\\no', 'plugin\\hooks\\hooks.json'], ['plugin/hooks/hooks.json'])).toEqual(['plugin\\hooks\\hooks.json'])
})
