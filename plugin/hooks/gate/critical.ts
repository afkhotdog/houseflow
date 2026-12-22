// Which files are critical. A repository may keep a list at .claude/houseflow-critical:
// one glob per line (`**` any folders, `*` and `?` within one name, a trailing / the whole folder), # comments. A
// range that touches a listed file ships only after a review on Fable. Matching leans to holding: a pattern also
// covers everything beneath it, in any case. Pure: no `$`.

/** Where the list lives, from the repository's root. It is always critical itself. */
export const LIST_PATH = '.claude/houseflow-critical'

/** The patterns of a list file: one per line, blank lines and # comments left out. */
export function parseList(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(line => line !== '' && !line.startsWith('#'))
}

const clean = (path: string): string => path.trim().replace(/\\/g, '/').replace(/^(\.\/|\/)+/, '')

/** A pattern as a regular expression over paths from the root: the path itself or anything beneath it. */
export function patternOf(glob: string): RegExp {
  const g = clean(glob).replace(/\/+$/, '')
  let re = ''
  for (let i = 0; i < g.length; i++) {
    const ch = g[i]!
    if (ch === '*' && g[i + 1] === '*') {
      // `**/` is any folders, none included; a `**` elsewhere is anything at all.
      if (g[i + 2] === '/') {
        re += '(?:.*/)?'
        i += 2
      } else {
        re += '.*'
        i += 1
      }
    } else if (ch === '*') re += '[^/]*'
    else if (ch === '?') re += '[^/]'
    else re += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&')
  }
  return new RegExp(`^${re}(?:/.*)?$`, 'i')
}

/** The files among `files` that a pattern covers, in their order. */
export function criticalHits(files: readonly string[], patterns: readonly string[]): string[] {
  const res = patterns.map(patternOf)
  return files.filter(f => {
    const path = clean(f)
    return path !== '' && res.some(re => re.test(path))
  })
}
