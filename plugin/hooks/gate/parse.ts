// Reading a shell command well enough to know whether it ships.
// Matching words anywhere in the text is not enough: it misses `git push origin +main`, `git -C repo push`,
// `"main"`, `refs/heads/main` and a bare `git push` on main, and it holds commits whose message says "gh pr merge".
// So the command is cut into the commands it runs (quotes kept together, heredoc bodies, here-strings, comments
// and redirections left out), and each is judged by its own program and arguments. Pure: no `$`.

/** One command of a line: its words, quotes removed. */
export type Words = string[]

const SHELL_NAMES = new Set(['bash', 'sh', 'zsh', 'dash', 'pwsh', 'powershell'])

/**
 * How a line is read. `now`: as this version understands quotes and rows. `before`: as an earlier version did,
 * its misreadings with it. The gate reads every line both ways and takes the stricter answer, so nothing the earlier
 * reading caught can pass, whatever a new rule here makes of it. Never change what `before` reads.
 */
export type As = 'now' | 'before'

/**
 * The text with each row that goes on with the next one joined to it, as the shell does: not after an escape that
 * is itself escaped (`echo C:\\`, a double backtick in PowerShell), nor in a comment, nor in quotes whose text an inner
 * shell may join by itself. One walk over the whole text, its quotes carried from row to row; a heredoc's body, and a
 * PowerShell here-string's, is stepped over as it stands.
 */
function joinRows(command: string, isPowerShell: boolean): string {
  const escape = isPowerShell ? '`' : '\\'
  if (!command.includes(`${escape}\n`) && !command.includes(`${escape}\r\n`)) return command
  const docs = new Map((isPowerShell || !command.includes('<<') ? [] : heredocsOf(command).docs).map(d => [d.from, d.to]))
  const out: string[] = []
  let from = 0
  let q = '' // the quote open: `"`, `'`, or `$` for Bash's `$'…'`
  let isComment = false
  for (let i = 0; i < command.length; i++) {
    const ch = command[i]!
    if (ch === escape) {
      let end = i
      while (command[end] === escape) end++
      const isOdd = (end - i) % 2 === 1
      i = end - 1
      const row = command[end] === '\n' ? 1 : command[end] === '\r' && command[end + 1] === '\n' ? 2 : 0
      if (row > 0) {
        if (isOdd && !isComment && (q === '' || q === '"')) {
          // Bash drops both; in PowerShell a word that ends in the escape keeps the newline (`3` and a row starting `--x`).
          out.push(command.slice(from, i), !isPowerShell ? '' : q === '' && /\S/.test(command[i - 1] ?? ' ') ? '` ' : ' ')
          from = end + row
          i = from - 1
        }
      } else if (isOdd && !isComment && q !== "'") i++ // it escapes the next character
    } else if (ch === '\n') {
      isComment = false
      i = (docs.get(i) ?? i + 1) - 1
    } else if (isComment) continue
    else if (q !== '') {
      if (ch === (q === '$' ? "'" : q)) q = ''
    } else if (!isPowerShell && isAnsiAt(command, i)) {
      q = '$'
      i++
    } else if (isPowerShell && ch === '@' && /^@["']\r?\n/.test(command.slice(i, i + 4))) {
      const close = command.indexOf(`\n${command[i + 1]}@`, i + 2)
      i = close < 0 ? command.length : close + 2
    } else if (ch === "'" || ch === '"') q = ch
    else if (ch === '#' && (i === 0 || /[\s;&|()]/.test(command[i - 1]!))) isComment = true
  }
  out.push(command.slice(from))
  return out.join('')
}

/**
 * Continuations joined; heredoc bodies and PowerShell here-strings dropped (they are data, not commands), except
 * a heredoc fed to a shell (`bash <<'EOF'`), whose body is commands. The heredocs are found by
 * `heredocsOf`, which knows quotes, comments and here-strings (`echo "<<'EOF'"` holds none, and the
 * shell runs the lines after it), and a shell is known behind a path, `env`, `sudo` and the like.
 * Bash only: PowerShell has no heredocs.
 */
function clean(command: string, isPowerShell: boolean, as: As): string {
  let s = as === 'now' ? joinRows(command, isPowerShell) : isPowerShell ? command.replace(/`\r?\n/g, ' ') : command.replace(/\\\r?\n/g, ' ')
  s = s.replace(/@(['"])\r?\n[\s\S]*?\r?\n\1@/g, "''")
  if (isPowerShell || !s.includes('<<')) return s
  const bodyOf = (body: string): string => (as === 'now' ? joinRows(body, false) : body)
  const cuts: { from: number; to: number; text: string }[] = []
  for (const doc of heredocsOf(s, as).docs) {
    const before = s.slice(0, doc.op).split(/[\n;&|(`]/).pop() ?? ''
    // The operator goes; the body goes too, or stays as commands (its closing line taken off) when a shell reads it.
    cuts.push({ from: doc.op, to: doc.opEnd, text: '' })
    cuts.push({ from: doc.from, to: doc.to, text: isFedToShell(before) ? bodyOf(s.slice(doc.from, doc.to).replace(/\n[^\n]*$/, '')) : '' })
  }
  for (const cut of cuts.sort((a, b) => b.from - a.from)) s = s.slice(0, cut.from) + cut.text + s.slice(cut.to)
  return s
}

// What may stand before a shell: a wrapper, each with its switches that take a value (the value is
// not the program), a variable set for it, a number or a duration (`nice -n 5`, `timeout 1.5m`). The one
// list, for the shell a heredoc feeds and for what a wrapper runs (`pastWrapper`), with those in MORE_WRAPPERS. This list is part of what `before`
// reads (`As`): a new wrapper goes there.
const NO_VALUES: ReadonlySet<string> = new Set()
export const SHELL_WRAPPERS: ReadonlyMap<string, ReadonlySet<string>> = new Map<string, ReadonlySet<string>>([
  ['sudo', new Set(['-u', '-g', '-C', '-D', '-h', '-p', '-r', '-t', '-T', '-U', '--user', '--group', '--chdir', '--host', '--prompt', '--role', '--type', '--other-user', '--close-from'])],
  ['doas', new Set(['-u', '-C'])],
  ['env', new Set(['-u', '-C', '-S', '--unset', '--chdir', '--split-string'])],
  ['command', NO_VALUES],
  ['exec', new Set(['-a'])],
  ['nohup', NO_VALUES],
  ['time', new Set(['-f', '-o', '--format', '--output'])],
  ['nice', new Set(['-n', '--adjustment'])],
  ['timeout', new Set(['-s', '-k', '--signal', '--kill-after'])],
  ['stdbuf', new Set(['-i', '-o', '-e', '--input', '--output', '--error'])],
  ['builtin', NO_VALUES],
  ['noglob', NO_VALUES],
  ['busybox', NO_VALUES],
  ['xargs', new Set(['-I', '-L', '-n', '-P', '-d', '-E', '-a', '-s', '--replace', '--max-lines', '--max-args', '--max-procs', '--delimiter', '--eof', '--arg-file', '--max-chars', '--process-slot-var'])],
])

// More of them, which the `before` reading does not know.
const MORE_WRAPPERS: ReadonlyMap<string, ReadonlySet<string>> = new Map<string, ReadonlySet<string>>([
  ['ionice', new Set(['-c', '-n', '-p', '-P', '-u', '--class', '--classdata', '--pid', '--pgid', '--uid'])],
  ['setsid', NO_VALUES],
  ['winpty', new Set(['-X'])],
  ['chronic', NO_VALUES],
  ['unbuffer', NO_VALUES],
])

// Each wrapper's switches that take no value. One in neither list may take the next word for its value, so what
// the wrapper runs can't be told (`isUnsure`).
const WRAPPER_FLAGS: ReadonlyMap<string, RegExp> = new Map([
  ['sudo', /^(-[ABbEeHiKklNnPSsVv]|--(askpass|background|bell|edit|list|login|no-update|non-interactive|preserve-env|preserve-groups|remove-timestamp|reset-timestamp|set-home|shell|stdin|validate))$/],
  ['doas', /^-[Lns]$/],
  ['env', /^(-[i0v]?|--(ignore-environment|null|debug|block-signal|default-signal|ignore-signal|list-signal-handling))$/],
  ['command', /^-[pvV]$/],
  ['exec', /^-[cl]$/],
  ['time', /^(-[apqvV]|--(append|portability|quiet|verbose))$/],
  ['nice', /^-\d$/],
  ['timeout', /^(-[fpv]|--(foreground|preserve-status|verbose))$/],
  ['xargs', /^(-[0eiloprtx]|--(null|exit|interactive|no-run-if-empty|open-tty|show-limits|verbose))$/],
  ['ionice', /^(-t|--ignore)$/],
  ['setsid', /^(-[cfw]|--(ctty|fork|wait))$/],
  ['winpty', /^--mouse$/],
  ['chronic', /^-[ev]$/],
  ['unbuffer', /^-p$/],
])

/** The shells text piped into runs as commands: SHELL_NAMES, ksh, and cmd. */
export const PIPE_SHELLS: ReadonlySet<string> = new Set([...SHELL_NAMES, 'ksh', 'cmd'])

/**
 * Where the program stands in a command's words, past the wrappers before it (SHELL_WRAPPERS), their switches, the
 * values their switches take, numbers and durations after them, and variables set for it. `onValue` sees each value.
 */
function pastWrappers(words: readonly string[], onValue?: (value: string) => void): number {
  let k = 0
  let values: ReadonlySet<string> | null = null
  while (k < words.length) {
    const w = words[k]!
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(w)) k++
    else if (values !== null && (w.startsWith('-') || /^\d+(\.\d+)?[smhd]?$/.test(w))) {
      if (values.has(w) && k + 1 < words.length) {
        onValue?.(words[k + 1]!)
        k += 2
      } else k++
    } else {
      const next = SHELL_WRAPPERS.get(nameOf(w))
      if (next === undefined) break
      values = next
      k++
    }
  }
  return k
}

/**
 * Whether a command's words run a shell (PIPE_SHELLS, behind a path or `.exe`), past the wrappers before it; or one a
 * switch's value names (`env -S 'bash -e'`).
 */
export function runsShell(words: readonly string[], shells: ReadonlySet<string> = PIPE_SHELLS): boolean {
  let isInValue = false
  const k = pastWrappers(words, value => {
    if (shells.has(nameOf(value.trim().split(/\s+/)[0] ?? ''))) isInValue = true
  })
  // Or behind joined switches (`sudo -nu me bash`).
  const run = unwrap(words).words[0]
  return isInValue || (k < words.length && shells.has(nameOf(words[k]!))) || (run !== undefined && shells.has(nameOf(run)))
}

/**
 * Whether the command a heredoc is fed to (`before`: its text up to the operator) runs it as commands: a shell named
 * anywhere in it (`bash`, `/bin/bash`, `"C:\…\bash.exe"`, `env -i bash`, `sudo -u x bash`, `ssh host bash`), or `.` or
 * `source` as its program past the wrappers (SHELL_WRAPPERS). Reading a body as commands when unsure is the safe side.
 */
function isFedToShell(before: string): boolean {
  const words = (before.match(/"[^"]*"|'[^']*'|\S+/g) ?? []).map(raw => raw.replace(/^["']|["']$/g, ''))
  if (words.some(w => SHELL_NAMES.has(nameOf(w)) || nameOf(w) === 'ksh')) return true
  const first = words[pastWrappers(words)]
  return first !== undefined && (nameOf(first) === '.' || nameOf(first) === 'source')
}

/**
 * Whether Bash's `$'…'` opens at `i` (outside quotes): there a backslash escapes, a quote too. Not after an
 * escaped `$`, nor after `$$` (the shell's own number, then a plain quote).
 */
function isAnsiAt(s: string, i: number): boolean {
  if (s[i] !== '$' || s[i + 1] !== "'") return false
  let k = i
  while (s[k - 1] === '$') k--
  let b = k
  while (s[b - 1] === '\\') b--
  return (i - k + 1 - ((k - b) % 2)) % 2 === 1
}

/** The closing quote of the `$'…'` at `i`; the text's end when it has none. */
function ansiEnd(s: string, i: number): number {
  let j = i + 2
  while (j < s.length && s[j] !== "'") j += s[j] === '\\' ? 2 : 1
  return Math.min(j, s.length)
}

/**
 * A heredoc of a Bash line. `op`..`opEnd`: its operator (`<<'EOF'`). `from`..`to`: its body, from the newline
 * before it to the end of its closing line. `isQuoted`: its word is quoted (`'EOF'`, `"EOF"`, `\EOF`), so the shell
 * expands nothing in the body. `depth`: how many `(` or `$(` it stands in. `sub`: the `$(` around it, to its `)`, when
 * that `$(` stands at the top of the line and holds nothing but `cat` reading it. `isPiped`: a lone `|` follows it (or
 * that `$(`) on its command, at the top of the line.
 */
export type Heredoc = { op: number; opEnd: number; word: string; isQuoted: boolean; from: number; to: number; depth: number; sub: { from: number; to: number } | null; isPiped: boolean }

// A heredoc's operator and word: quoted ('EOF', "EOF", \EOF) or bare, ending where the word ends.
const HEREDOC_OP = /^<<-?[ \t]*(?:(['"])([A-Za-z_][A-Za-z0-9_]*)\1|\\([A-Za-z_][A-Za-z0-9_]*)|([A-Za-z_][A-Za-z0-9_]*))(?![^\s;&|()<>])/

/**
 * The heredocs of a Bash line, found by a walk that knows quotes, `$(…)`, `( )`, comments and here-strings, so a
 * `<<'EOF'` inside quotes or a comment is none. A body ends at the first line that is its word
 * (spaces or tabs around it allowed: ending early only reads more of the line as commands). `isClean`: the walk
 * followed the whole line; false when a quote or bracket is left open, an operator's word is not one this reading
 * knows, or a body has no closing line (that heredoc is left out, and its lines read as commands).
 */
export function heredocsOf(s: string, as: As = 'now'): { docs: Heredoc[]; isClean: boolean } {
  type Frame = { q: string; at: number; isSub: boolean; docs: Heredoc[] }
  const frames: Frame[] = [{ q: '', at: -1, isSub: false, docs: [] }]
  const docs: Heredoc[] = []
  let waiting: Heredoc[] = []
  // Spots at the top of the line after which the next separator says whether a heredoc's command is piped.
  const anchors: { doc: Heredoc; at: number }[] = []
  const ends: { at: number; isPipe: boolean }[] = []
  let isClean = true
  let i = 0
  while (i < s.length) {
    const f = frames[frames.length - 1]!
    const ch = s[i]!
    if (f.q === "'") {
      if (ch === "'") f.q = ''
      i++
      continue
    }
    if (ch === '\\') {
      i += 2
      continue
    }
    if (as === 'now' && f.q === '' && isAnsiAt(s, i)) {
      // Read as a plain quote, `$'it\'s <<EOF '` would hide the lines after it. One with an escaped quote is not
      // clean.
      const j = ansiEnd(s, i)
      if (j >= s.length || s.slice(i, j).includes("\\'")) isClean = false
      i = j + 1
      continue
    }
    if (ch === '$' && s[i + 1] === '(') {
      frames.push({ q: '', at: i, isSub: true, docs: [] })
      i += 2
      continue
    }
    if (f.q === '"') {
      if (ch === '"') f.q = ''
      i++
      continue
    }
    const isTop = frames.length === 1
    if (ch === "'" || ch === '"') f.q = ch
    else if (ch === '(') frames.push({ q: '', at: i, isSub: false, docs: [] })
    else if (ch === ')') {
      // A `)` with nothing open is a `case` pattern's.
      if (frames.length > 1) {
        const done = frames.pop()!
        const only = done.docs[0]
        if (done.isSub && frames.length === 1 && done.docs.length === 1 && only !== undefined && /^\s*cat[ \t]*$/.test(s.slice(done.at + 2, only.op)) && /^[ \t]*$/.test(s.slice(only.opEnd, only.from)) && /^\s*$/.test(s.slice(only.to, i))) {
          only.sub = { from: done.at, to: i + 1 }
          anchors.push({ doc: only, at: i + 1 })
        }
      }
    } else if (ch === '#' && (i === 0 || /[\s;&|()]/.test(s[i - 1]!))) {
      const j = s.indexOf('\n', i)
      i = j < 0 ? s.length : j
      continue
    } else if (ch === '<' && s[i + 1] === '<') {
      // A here-string (`<<<`): its word is data on this line.
      if (s[i + 2] === '<') {
        i += 3
        continue
      }
      const m = HEREDOC_OP.exec(s.slice(i, i + 200))
      if (m === null) {
        isClean = false
        i += 2
        continue
      }
      const doc: Heredoc = { op: i, opEnd: i + m[0].length, word: (m[2] ?? m[3] ?? m[4])!, isQuoted: m[4] === undefined, from: -1, to: -1, depth: frames.length - 1, sub: null, isPiped: false }
      f.docs.push(doc)
      docs.push(doc)
      waiting.push(doc)
      if (isTop) anchors.push({ doc, at: i })
      i = doc.opEnd
      continue
    } else if (ch === '\n' && waiting.length > 0) {
      // The bodies start: each up to its closing line, in the order of their operators.
      if (isTop) ends.push({ at: i, isPipe: false })
      let at = i
      for (const doc of waiting) {
        const close = new RegExp(`\\n[ \\t]*${doc.word}[ \\t]*(?=\\r?\\n|$)`, 'g')
        close.lastIndex = at
        const t = close.exec(s)
        if (t === null) {
          isClean = false
          break
        }
        doc.from = at
        doc.to = t.index + t[0].length
        at = doc.to
      }
      waiting = []
      i = at === i ? i + 1 : at
      continue
    } else if (isTop && (ch === ';' || ch === '\n')) ends.push({ at: i, isPipe: false })
    else if (isTop && ch === '|') {
      // `||` ends the command; `|` and `|&` pipe it.
      ends.push({ at: i, isPipe: s[i + 1] !== '|' })
      if (s[i + 1] === '|') i++
    } else if (isTop && ch === '&' && s[i - 1] !== '>' && s[i - 1] !== '<' && s[i + 1] !== '>') {
      // `&&` or a lone `&` ends it; `2>&1`, `>&2` and `&>file` are redirections.
      ends.push({ at: i, isPipe: false })
      if (s[i + 1] === '&') i++
    }
    i++
  }
  if (frames.length !== 1 || frames[0]!.q !== '' || waiting.length > 0) isClean = false
  for (const { doc, at } of anchors) doc.isPiped = ends.find(e => e.at >= at)?.isPipe ?? false
  return { docs: docs.filter(d => d.from >= 0), isClean }
}

/** A line read both ways (`As`). A reading that fails is null, so that the other still speaks; both failing throws. */
function bothOf<T>(read: (as: As) => T): [T | null, T | null] {
  const got: [T | null, T | null] = [null, null]
  let fault: unknown
  for (const [k, as] of (['now', 'before'] as const).entries()) {
    try {
      got[k] = read(as)
    } catch (error) {
      fault = error
    }
  }
  if (got[0] === null && got[1] === null) throw fault
  return got
}

/**
 * The commands a line runs, each as its words. In PowerShell a backslash is an ordinary character (paths) and the
 * backtick escapes; in Bash a backslash escapes and a backtick substitutes a command (read here as a separator). Separators: ; & | newlines, ( ) (not { }: gh paths say {owner}); `#` starts a comment.
 * Those of both readings (`As`), when they differ. */
export function commands(command: string, isPowerShell = false): Words[] {
  const [now, before] = bothOf(as => steps(command, isPowerShell, as))
  if (now === null || before === null) return (now ?? before)!.map(step => step.words)
  const isSame = now === before || (now.length === before.length && now.every((step, k) => step.words.join('\0') === before[k]!.words.join('\0')))
  return (isSame ? now : [...now, ...before]).map(step => step.words)
}

/**
 * One command of a line, and whether a subshell's bounds or a background `&` came between it and the one before.
 * `raws`, each word as written, its quotes kept (so `'$S/x'` reads as literal and
 * `'C:\x'` as a Windows path); `joiner`, the separators between it and the command before (`&&`, `;`, `|`, a newline,
 * `(`…; spaces left out; empty for the first); `writes`, an output redirection to a file (`> f`, `>> f`, `&> f`; not
 * `2>&1`, `>/dev/null`, `> $null`); `redirects`, any redirection on it at all.
 */
export type Step = { words: Words; isAfterBreak: boolean; raws: Words; joiner: string; writes: boolean; redirects: boolean }

// Where an output redirection goes nowhere that keeps it.
const NOWHERE = /^(\/dev\/null|\$null|nul)$/i

/**
 * Where a redirection's target ends: one word from `i`, its quoted pieces and escapes stepped
 * over whole (`"C:/My Docs/log.txt"`, `"a b"/c`, Bash's `my\ log`, PowerShell's `` my` log ``). Read up to its first
 * space, the quote left over would hide the rest of the line. A Bash backtick ends
 * it: what it runs is read as commands.
 */
function pastTarget(s: string, i: number, isPowerShell: boolean, as: As): number {
  const escape = isPowerShell ? '`' : '\\'
  while (i < s.length && !/[\s;&|()<>]/.test(s[i]!) && (isPowerShell || s[i] !== '`')) {
    if (as === 'now' && !isPowerShell && isAnsiAt(s, i)) i = ansiEnd(s, i) + 1
    else if (s[i] === "'") {
      const j = s.indexOf("'", i + 1)
      i = j < 0 ? i + 1 : j + 1 // no partner: a letter (cmd's `it's.txt`)
    } else if (s[i] === '"') {
      i++
      while (i < s.length && s[i] !== '"') i += s[i] === escape ? 2 : 1
      i++
    } else i += s[i] === escape ? 2 : 1
  }
  return Math.min(i, s.length)
}

/**
 * `commands`, each marked when a `(`, a `)`, a Bash backtick or a lone `&` (a background job; not `&&`, `2>&1`,
 * `&>file`, nor PowerShell's call operator `& git`) comes before it: a `cd` made on the far side of one does not
 * carry over, so `historyDirs` takes the folder there as unknown. An escaped quote opens
 * or closes none: PowerShell's `` `" ``, Bash's `\'` and `$'it\'s'` would hide the rest of the line; `as` is how it is read.
 */
export function steps(command: string, isPowerShell = false, as: As = 'now'): Step[] {
  // The readings differ only by an escape or a `$'`; the last lines read are kept, for a line is read more than once.
  const how: As = /[\\`]|\$'/.test(command) ? as : 'before'
  const key = `${how}${isPowerShell ? ' pwsh ' : ' bash '}${command}`
  let got = lastRead.get(key)
  if (got === undefined) {
    got = stepsOf(command, isPowerShell, how)
    if (lastRead.size >= 12) lastRead.clear()
    lastRead.set(key, got)
  }
  return got
}
const lastRead = new Map<string, Step[]>()

function stepsOf(command: string, isPowerShell: boolean, as: As): Step[] {
  const s = clean(command, isPowerShell, as)
  const out: Step[] = []
  let cur: Words = []
  let raws: Words = []
  let word = ''
  let inWord = false
  let isBreak = false
  let from = -1 // where the word being read began, as written
  let joiner = ''
  let writes = false
  let redirects = false
  const endWord = () => {
    if (inWord) {
      cur.push(word)
      raws.push(s.slice(from, i))
    }
    word = ''
    inWord = false
    from = -1
  }
  const endCommand = () => {
    endWord()
    if (cur.length > 0) {
      out.push({ words: cur, isAfterBreak: isBreak, raws, joiner, writes, redirects })
      isBreak = false
      joiner = ''
    }
    cur = []
    raws = []
    writes = false
    redirects = false
  }
  let i = 0
  while (i < s.length) {
    const ch = s[i]!
    if (from < 0 && ch !== ' ' && ch !== '\t' && !';&|\n\r()<>'.includes(ch) && !(ch === '`' && !isPowerShell) && !(ch === '#' && !inWord)) from = i
    if (as === 'now' && !isPowerShell && isAnsiAt(s, i)) {
      const j = ansiEnd(s, i)
      word += s.slice(i + 2, j).replace(/\\([\\'"])/g, '$1')
      inWord = true
      i = Math.min(j + 1, s.length)
    } else if (as === 'now' && ch === (isPowerShell ? '`' : '\\') && i + 1 < s.length && `"'${ch}`.includes(s[i + 1]!)) {
      word += s[i + 1] // the shell takes the escape off: an inner shell sees the quote alone
      inWord = true
      i += 2
    } else if (ch === "'") {
      const j = s.indexOf("'", i + 1)
      word += s.slice(i + 1, j < 0 ? s.length : j)
      inWord = true
      i = j < 0 ? s.length : j + 1
    } else if (ch === '"') {
      let j = i + 1
      while (j < s.length && s[j] !== '"') {
        if (!isPowerShell && s[j] === '\\' && j + 1 < s.length && (s[j + 1] === '"' || s[j + 1] === '\\')) {
          word += s[j + 1]
          j += 2
        } else if (as === 'now' && isPowerShell && s[j] === '`' && j + 1 < s.length) {
          word += '"`'.includes(s[j + 1]!) ? s[j + 1] : s.slice(j, j + 2)
          j += 2
        } else {
          word += s[j]
          j++
        }
      }
      inWord = true
      i = j + 1
    } else if (ch === '#' && !inWord) {
      const j = s.indexOf('\n', i)
      i = j < 0 ? s.length : j
    } else if (';&|\n\r()'.includes(ch) || (ch === '`' && !isPowerShell)) {
      // A lone & after a command sends it to the background; with nothing before it, it is PowerShell's call operator.
      const isBackground = ch === '&' && s[i - 1] !== '&' && s[i + 1] !== '&' && s[i + 1] !== '>' && (inWord || cur.length > 0)
      // `&>file` writes the command's output (read here as a separator, then a redirection).
      const isAmpWrite = ch === '&' && s[i + 1] === '>'
      endCommand()
      if (ch === '(' || ch === ')' || ch === '`' || isBackground) isBreak = true
      if (isAmpWrite) {
        const target = /^>>?[ \t]*([^\s;&|()<>]*)/.exec(s.slice(i + 1))?.[1] ?? ''
        const last = out[out.length - 1]
        if (last !== undefined) last.redirects = true
        if (last !== undefined && !NOWHERE.test(target.replace(/^["']|["']$/g, ''))) last.writes = true
      } else if (ch !== '\r') joiner += ch
      i++
    } else if (ch === '>' || ch === '<') {
      // A redirection: `2>&1`, `>out.txt`, `< in`. Its number and its target are not arguments.
      if (inWord && /^\d+$/.test(word)) {
        word = ''
        inWord = false
        from = -1
      } else endWord()
      redirects = true
      const isOut = ch === '>'
      i++
      let isDup = false
      while (i < s.length && (s[i] === '>' || s[i] === '&')) {
        if (s[i] === '&') isDup = true
        i++
      }
      while (i < s.length && (s[i] === ' ' || s[i] === '\t')) i++
      const at = i
      i = pastTarget(s, i, isPowerShell, as)
      // `2>&1`, `>&2`: a stream joined to another, no file. `> /dev/null`, `2> $null`: nowhere.
      // (`>&file` writes a file: only a number or `-` after the `&` names a stream.)
      const target = s.slice(at, i).replace(/^["']|["']$/g, '')
      if (isOut && !(isDup && /^(\d+|-)$/.test(target)) && !NOWHERE.test(target)) writes = true
      // What the target runs as it is made (`> "log-$(…).txt"`, `<<< "$(git push …)"`) is read as commands too.
      const whole = s.slice(at, i)
      const made = whole.includes('"') ? whole : whole.replace(/'[^']*'/g, '')
      const sub = made.search(isPowerShell ? /\$\(/ : /\$\(|`/)
      if (sub >= 0) {
        for (const step of stepsOf(made.slice(sub).replace(/"/g, ' '), isPowerShell, as)) out.push({ ...step, isAfterBreak: true })
        isBreak = true // it ran in a subshell: a `cd` in it moves nothing here
      }
    } else if (ch === ' ' || ch === '\t') {
      endWord()
      i++
    } else {
      word += ch
      inWord = true
      i++
    }
  }
  endCommand()
  return out
}

const WRAPPERS = new Set(['sudo', 'command', 'exec', 'time', 'nohup', 'env', 'builtin', 'noglob', 'call', 'if', 'then', 'elif', 'else', 'while', 'until', 'do', '!', '{', '&'])

const nameOf = (word: string): string => word.replace(/\\/g, '/').split('/').pop()!.toLowerCase().replace(/\.exe$/, '')
// cmd's switches (`/s`, `/q`, `/v:on`; Git Bash writes them `//s`), and the one after which the command comes.
const CMD_SWITCH = /^\/\/?[a-z](:\S*)?$/i
const CMD_RUN = /^\/\/?[ck]$/i

/**
 * The program a command runs (`git`, `gh`; a path and `.exe` taken off) and its arguments. `cmd /c` with several
 * words after it runs those words (read as they are, quotes kept together); with one word, that word is a command
 * line of its own: the program is `cmd` and its arguments `/c` and the line, for `innerOf`.
 */
export function programOf(words: Words): { name: string; args: Words; isViaCmd?: true } | null {
  let k = 0
  let isViaCmd = false
  for (;;) {
    const w = words[k]
    if (w === undefined) return null
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(w) || /^\$env:[A-Za-z_][A-Za-z0-9_]*=/i.test(w) || WRAPPERS.has(w.toLowerCase())) k++
    else if (/^\$[A-Za-z_][\w:]*=$/.test(w)) k++ // PowerShell `$out= git …`
    else if (/^\$[A-Za-z_][\w:]*$/.test(w) && words[k + 1] === '=') k += 2 // PowerShell `$out = git …`
    else if (w === 'timeout') {
      k++
      while (k < words.length && (words[k]!.startsWith('-') || /^\d+(\.\d+)?[smhd]?$/.test(words[k]!))) k++
    } else if (nameOf(w) === 'cmd') {
      let j = k + 1
      while (j < words.length && CMD_SWITCH.test(words[j]!) && !CMD_RUN.test(words[j]!)) j++
      if (j < words.length && CMD_RUN.test(words[j]!) && words.length - (j + 1) >= 2) {
        k = j + 1
        isViaCmd = true
      } else return { name: 'cmd', args: words.slice(j) }
    } else break
  }
  const name = nameOf(words[k]!)
  const args = words.slice(k + 1)
  // Run by `cmd /c`: a `cd` there ends with cmd and moves nothing after it.
  return isViaCmd ? { name, args, isViaCmd } : { name, args }
}

// The wrappers' switches that run the command in another folder.
const WRAPPER_DIRS: ReadonlyMap<string, readonly string[]> = new Map([['env', ['-C', '--chdir']], ['sudo', ['-D', '--chdir']]])

/** A folder named after another: on its own when absolute, else inside it. */
const under = (at: string | null, dir: string): string => (at === null || /^([a-zA-Z]:[\\/]|[\\/]|~)/.test(dir) ? dir : `${at.replace(/[\\/]+$/, '')}/${dir}`)

// A word that is nothing but a variable, which may hold any number of words.
const ONLY_VARIABLE = /^\$([\w:]*|\{[^}]*\}|[@*])$/

/**
 * One wrapper stepped through. `next`: where what it runs begins, past its switches, their values, the variables
 * it sets, and a number or a duration (for `timeout` the first word that is no switch, whatever it is); `at`: the folder it
 * runs it in (`env -C dir`); `isPlain`: only its name stands there (and a number), with no path; `isUnsure`: a switch this
 * reading does not know, a variable where a switch or a value goes, or `env -S`, whose value is the command.
 */
export type WrapperStep = { name: string; next: number; at: string | null; isPlain: boolean; isUnsure: boolean }

/** The wrapper (SHELL_WRAPPERS) at `k`, stepped through; null when none stands there. */
export function pastWrapper(words: readonly string[], k: number): WrapperStep | null {
  const name = nameOf(words[k] ?? '')
  const values = SHELL_WRAPPERS.get(name) ?? MORE_WRAPPERS.get(name)
  if (values === undefined) return null
  const isFlag = (flag: string): boolean => WRAPPER_FLAGS.get(name)?.test(flag) === true
  let at: string | null = null
  let isPlain = !/[\\/]/.test(words[k]!)
  let isUnsure = false
  let isDurationDue = name === 'timeout'
  let next = k + 1
  for (; next < words.length; next++) {
    const a = words[next]!
    if (!a.startsWith('-')) {
      if (/^\d+(\.\d+)?[smhd]?$/.test(a)) isDurationDue = false
      else if (isDurationDue) {
        isDurationDue = false
        isPlain = false
        if (a.includes('$')) isUnsure = true
      } else if (['env', 'sudo', 'doas'].includes(name) && /^[A-Za-z_][A-Za-z0-9_]*=/.test(a)) isPlain = false
      else {
        if (ONLY_VARIABLE.test(a)) {
          isUnsure = true
          isPlain = false
        }
        break
      }
      continue
    }
    isPlain = false
    if (a === '--') continue
    // The switch that takes a value, and the value: `--user me`, `--user=me`, `-u me`, `-ume`, `-nu me`.
    let taken = ''
    let value = ''
    if (a.startsWith('--')) {
      taken = a.split('=')[0]!
      value = a.slice(taken.length + 1)
      if (!values.has(taken) && !isFlag(taken)) isUnsure = true
    } else {
      const j = [...a].findIndex((c, n) => n > 0 && values.has(`-${c}`))
      if (j > 0) {
        taken = `-${a[j]}`
        value = a.slice(j + 1)
      }
      if (a === '-' ? !isFlag(a) : [...a.slice(1, j > 0 ? j : undefined)].some(c => !isFlag(`-${c}`))) isUnsure = true
    }
    if (values.has(taken) && value === '' && !a.includes('=')) value = words[++next] ?? ''
    if (value.includes('$')) isUnsure = true
    if (WRAPPER_DIRS.get(name)?.includes(taken)) at = under(at, value)
    if (name === 'env' && (taken === '-S' || taken === '--split-string')) isUnsure = true
  }
  return { name, next: Math.min(next, words.length), at, isPlain, isUnsure }
}

/**
 * A command's words past the wrappers before it (`pastWrapper`, and the keywords `programOf` skips): `programOf`
 * alone takes a wrapper's switch for the program (`env -u X git push`). `at`: the folder they run it in. For the gate and living
 * docs. Past a step that is
 * unsure (`timeout --sig KILL 5 git push`), what runs is the first git, gh or shell named further along, if there is one.
 */
export function unwrap(words: readonly string[]): { words: Words; at: string | null } {
  let at: string | null = null
  let k = 0
  while (k < words.length) {
    const step = pastWrapper(words, k)
    if (step !== null) {
      if (step.at !== null) at = under(at, step.at)
      const named = step.isUnsure ? words.findIndex((w, n) => n > k && (['git', 'gh', 'cmd'].includes(nameOf(w)) || SHELL_NAMES.has(nameOf(w)))) : -1
      if (named >= 0) return { words: words.slice(named), at }
      k = step.next
    } else if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(words[k]!) || WRAPPERS.has(words[k]!.toLowerCase())) k++
    else break
  }
  return { words: words.slice(k), at }
}

/** git's own options before the subcommand (`-C dir`, `-c k=v`), the subcommand, and its arguments. */
export function gitParts(args: Words): { dir: string | null; sub: string; rest: Words } {
  let k = 0
  let dir: string | null = null
  while (k < args.length && args[k]!.startsWith('-')) {
    const a = args[k]!
    if (a === '-C') {
      dir = args[k + 1] ?? null
      k += 2
    } else if (a === '-c' || a === '--git-dir' || a === '--work-tree' || a === '--namespace') k += 2
    else k++
  }
  return { dir, sub: (args[k] ?? '').toLowerCase(), rest: args.slice(k + 1) }
}

const PUSH_VALUE = new Set(['-o', '--push-option', '--repo', '--receive-pack', '--exec'])
const isMain = (b: string): boolean => b === 'main' || b === 'master'
// A long switch of git push that takes the next word, cut short as git allows (`--push-opt`).
const isPushValue = (a: string | undefined): boolean => a !== undefined && a.length > 2 && ['--push-option', '--repo', '--receive-pack', '--exec', '--recurse-submodules'].some(v => v.startsWith(a))

/**
 * What a `git push` sends: `main` (to main or master, a deletion of it, --all, --mirror), `tags` (a version tag,
 * --tags), `current` (no refspec, or HEAD: the branch checked out decides), or null. `@` is HEAD, and a refspec
 * with a `$` in it (`$BRANCH`, `$(git branch …)`) is asked about like it; main among several refspecs decides, wherever it
 * stands.
 */
export function pushTarget(rest: Words): 'main' | 'tags' | 'current' | null {
  const positional: Words = []
  let isTags = false
  for (let k = 0; k < rest.length; k++) {
    const a = rest[k]!
    if (PUSH_VALUE.has(a)) {
      k++
      continue
    }
    if (a === '--all' || a === '--mirror') return 'main'
    if (a === '--tags' || a === '--follow-tags') isTags = true
    else if (!a.startsWith('-')) positional.push(a)
  }
  const refs = positional.slice(1)
  let isCurrent = refs.length === 0
  for (const ref of refs) {
    const spec = ref.replace(/^\+/, '')
    const dst = spec.includes(':') ? spec.slice(spec.indexOf(':') + 1) : spec
    const branch = dst.replace(/^refs\/heads\//i, '').toLowerCase()
    if (isMain(branch)) return 'main'
    if (/^refs\/tags\//i.test(dst) || /^v?\d+(\.\d+)+$/.test(dst)) isTags = true
    else if (spec.includes('$') || (!spec.includes(':') && (branch === 'head' || branch === '@'))) isCurrent = true
  }
  if (isTags) return 'tags'
  return isCurrent ? 'current' : null
}

/** Whether a `git push` is a dry run, which sends nothing: `-n` only where it is a switch, not another's value. */
function isDryRun(rest: Words): boolean {
  let isDry = false
  for (let k = 0; k < rest.length && rest[k] !== '--'; k++) {
    const a = rest[k]!
    if (PUSH_VALUE.has(a) || isPushValue(a) || /^-[46vqfudn]+o$/.test(a)) k++
    if (a === '--dry-run' || /^-[46vqfud]*n/.test(a)) isDry = true
    else if (a.startsWith('--no-d')) isDry = false
  }
  return isDry
}

const isWrite = (rest: Words): boolean =>
  rest.some(
    (a, k) =>
      ['-f', '-F', '--field', '--raw-field', '--input'].includes(a) ||
      /^(-X|--method=)(post|put|patch|delete)$/i.test(a) ||
      ((a === '-X' || a === '--method') && /^(post|put|patch|delete)$/i.test(rest[k + 1] ?? '')),
  )

const MERGE_SWITCHES: ReadonlySet<string> = new Set(['--admin', '--auto', '-d', '--delete-branch', '-m', '--merge', '-r', '--rebase', '-s', '--squash'])

/** Whether `gh pr merge` only turns auto-merge off; `--disable-auto` where it may be another switch's value is not that. */
function turnsAutoOff(args: Words): boolean {
  const k = args.indexOf('--disable-auto')
  const before = args[k - 1]
  return before !== undefined && (!before.startsWith('-') || MERGE_SWITCHES.has(before)) && !args.slice(0, k).includes('--') && !args.some(a => a.startsWith('--disable-auto='))
}

/** What a `gh` command ships, or null. */
export function ghShips(args: Words): string | null {
  if (args.some(a => a === '--help' || a === '-h' || a === '--undo')) return null
  const words: Words = []
  for (let k = 0; k < args.length; k++) {
    const a = args[k]!
    if (a === '-R' || a === '--repo') k++
    else if (!a.startsWith('-')) words.push(a)
  }
  const a0 = (words[0] ?? '').toLowerCase()
  const a1 = (words[1] ?? '').toLowerCase()
  if (a0 === 'pr' && a1 === 'merge') return 'a merge'
  if (a0 === 'pr' && a1 === 'ready') return 'a pull request marked ready to merge'
  if (a0 === 'release' && (a1 === 'create' || a1 === 'edit')) return 'a release'
  // Only the workflow's own name says it publishes; a field value mentioning a release does not.
  if (a0 === 'workflow' && a1 === 'run' && /release|publish/i.test(words[2] ?? '')) return 'a release'
  if (a0 === 'api') {
    const rest = args.slice(1)
    if (isWrite(rest) && rest.some(a => /\/pulls\/[^/\s]+\/merge\b/i.test(a) || /(^|\/)repos\/[^/]+\/[^/]+\/merges\b/i.test(a))) return 'a merge'
    if (isWrite(rest) && rest.some(a => /(^|\/)repos\/[^/]+\/[^/]+\/releases(\/\d+)?\/?$/i.test(a))) return 'a release'
    // The REST form of `gh pr ready`.
    if (isWrite(rest) && rest.some(a => /\/pulls\/[^/\s]+\/ccr\/ready_for_review\b/i.test(a))) return 'a pull request marked ready to merge'
    if (rest.some(a => /mergePullRequest|markPullRequestReadyForReview|enablePullRequestAutoMerge/.test(a))) return 'a merge'
  }
  return null
}

/**
 * The command string a shell is handed (`bash -c "…"`, `pwsh -Command "…"`, `cmd /c "…"`), or null. cmd's line is
 * read the PowerShell way: a backslash is a path character, not an escape.
 */
export function innerOf(words: Words): { text: string; isPowerShell: boolean } | null {
  const p = programOf(words)
  if (p !== null && p.name === 'cmd') return p.args.length === 2 && CMD_RUN.test(p.args[0]!) ? { text: p.args[1]!, isPowerShell: true } : null
  if (p === null || !SHELL_NAMES.has(p.name)) return null
  const k = p.args.findIndex(a => /^-(c|command)$/i.test(a))
  const text = k >= 0 ? p.args[k + 1] : undefined
  return text === undefined ? null : { text, isPowerShell: p.name === 'pwsh' || p.name === 'powershell' }
}

/** What bash or sh runs with `-c` among its switches (`-lc`, `-ec`, `-c -e`, `-euo pipefail -c`); undefined for none. */
function shellText(args: Words): string | undefined {
  let isCommand = false
  let k = 0
  for (; k < args.length && /^[-+]/.test(args[k]!); k++) {
    const a = args[k]!
    if (a === '--' || a === '-') {
      k++
      break
    }
    if (a.startsWith('--')) {
      if (a === '--rcfile' || a === '--init-file') k++
      continue
    }
    if (a.startsWith('-') && a.includes('c')) isCommand = true
    k += (a.match(/o/gi) ?? []).length // `-o` and `-O` each take the next word
  }
  return isCommand ? args[k] : undefined
}

/**
 * `innerOf` for the gate: past a wrapper's switches (`unwrap`; `at`: the folder it runs in), and with `-c` found
 * among a POSIX shell's joined switches. PowerShell's `-ec` is EncodedCommand: nothing to read.
 */
export function innerLine(words: Words): { text: string; isPowerShell: boolean; at: string | null } | null {
  const { words: bare, at } = unwrap(words)
  const p = programOf(bare)
  const inner = innerOf(bare)
  const text = p !== null && SHELL_NAMES.has(p.name) && p.name !== 'pwsh' && p.name !== 'powershell' ? shellText(p.args) : undefined
  if (text !== undefined) return { text, isPowerShell: false, at }
  // cmd's line is read the PowerShell way, but there a backtick is a letter and escapes no quote.
  return inner === null ? null : { ...inner, text: p?.name === 'cmd' ? inner.text.replace(/`(?=["'`])/g, '') : inner.text, at }
}

/**
 * `owner/repo`, lower case, from the ways gh and git name a repository (`o/r`, `host/o/r`, a URL, `git@host:o/r.git`),
 * or null. gh's `{owner}` placeholders and variables name none.
 */
export function repoName(text: string): string | null {
  const parts = text.trim().replace(/\/+$/, '').replace(/\.git$/i, '').split(/[/:]+/).filter(Boolean)
  if (parts.length < 2) return null
  const named = `${parts[parts.length - 2]}/${parts[parts.length - 1]}`
  return /[{}$%\s]/.test(named) ? null : named.toLowerCase()
}

/**
 * `owner/repo`, lower case, from a remote's URL only when it names a host: `https://`, `http://`,
 * `ssh://`, `git://` (a user, a port allowed), or scp-style `[user@]host:owner/repo` with a host of two letters or more
 * (`C:/…` is a drive). Null for a local path (`C:/proj`, `../proj`, `\\server\share`, `file://…`) or a path of fewer
 * than two parts.
 */
export function hostRepo(url: string): string | null {
  const u = url.trim()
  const full = /^(?:https?|ssh|git|git\+ssh|ssh\+git):\/\/(?:[^@/]*@)?[^/:@]+(?::\d*)?\/(.+)$/i.exec(u)
  const m = full ?? /^(?:[^@/:\s]+@)?[^/:@\s\\]{2,}:(?![/\\])(.+)$/.exec(u)
  if (m === null) return null
  const parts = m[1]!.replace(/\/+$/, '').replace(/\.git$/i, '').split('/').filter(Boolean)
  return parts.length < 2 ? null : repoName(m[1]!)
}

/**
 * The repository a gh command names: `-R`/`--repo`, a `repos/<o>/<r>/` API path, or a pull
 * request's URL; null when it names none (it then works on the folder's own).
 */
export function ghRepo(args: Words): string | null {
  for (let k = 0; k < args.length; k++) {
    const a = args[k]!
    const given = a === '-R' || a === '--repo' ? args[k + 1] : a.startsWith('--repo=') ? a.slice(7) : /^-R./.test(a) ? a.slice(2) : undefined
    if (given !== undefined) return repoName(given)
    const api = /(?:^|\/)repos\/([^/\s]+)\/([^/\s]+)\//i.exec(a)
    const named = api === null ? null : repoName(`${api[1]}/${api[2]}`)
    if (named !== null) return named
    const url = /^https?:\/\/[^/]+\/([^/]+)\/([^/]+)\/pull\/\d+/i.exec(a)
    if (url !== null) return repoName(`${url[1]}/${url[2]}`)
  }
  return null
}

/**
 * What one command ships: a description, `current` (a push whose target is the branch checked out), or null. `dir`
 * is the folder it runs in as the line names it (the gate reads the range shipped from there), null for the
 * session's; `repo` the repository a gh command names.
 */
export type Ship = ({ what: string; dir: string | null; repo?: string | null } | { current: true; dir: string | null }) & { nothing?: string } | null

/**
 * `as` is how the words are judged: `before` as the earlier version did. A dry run, or auto-merge turned off, is null; with
 * `isAll` it is given as the ship it would be, its words in `nothing`, for the gate to weigh (`nothings`).
 */
export function shipOf(words: Words, cdDir: string | null, as: As = 'now', isAll = false): Ship {
  const { words: bare, at } = as === 'before' ? { words, at: null } : unwrap(words)
  const p = programOf(bare)
  if (p === null) return null
  const here = at ?? cdDir
  let ship: Ship = null
  let isNothing = false
  if (p.name === 'gh') {
    const what = ghShips(p.args)
    if (what !== null) ship = { what, dir: here, repo: ghRepo(p.args) }
    isNothing = what === 'a merge' && turnsAutoOff(p.args)
  } else if (p.name === 'git') {
    const g = gitParts(p.args)
    const target = g.sub === 'push' ? pushTarget(g.rest) : null
    const dir = g.dir === null ? here : under(at, g.dir)
    if (target === 'main') ship = { what: 'a push to main', dir }
    if (target === 'tags') ship = { what: 'a release (a version tag pushed)', dir }
    if (target === 'current') ship = { current: true, dir }
    isNothing = isDryRun(g.rest)
  }
  if (ship === null || !isNothing) return ship
  return isAll ? { ...ship, nothing: p.args.join(' ') } : null
}

// A word no shell makes anything of.
const PLAIN_WORD = /^[A-Za-z0-9_./:=+-]+$/

/**
 * The words of each push and merge on a line, as it is read now, that surely sends nothing (a dry run, auto-merge
 * turned off): every word of its command is plain, and nothing is made as it runs on the same command (a backtick or a
 * bracket after it), which could add `--no-dry-run`. Not words that stand on the line a second time where that is in doubt.
 */
export function nothings(command: string, isPowerShell: boolean): string[] {
  const sure: string[] = []
  const unsure = new Set<string>()
  const walk = (text: string, isPwsh: boolean): void => {
    const all = steps(text, isPwsh)
    all.forEach(({ words }, k) => {
      const inner = innerLine(words)
      if (inner !== null) return walk(inner.text, inner.isPowerShell)
      const nothing = shipOf(words, null, 'now', true)?.nothing
      if (nothing === undefined) return
      if (words.every(w => PLAIN_WORD.test(w)) && !/^[`(]/.test(all[k + 1]?.joiner ?? '')) sure.push(nothing)
      else unsure.add(nothing)
    })
  }
  walk(command, isPowerShell)
  return sure.filter(words => !unsure.has(words))
}

export const HISTORY: ReadonlySet<string> = new Set(['commit', 'merge', 'cherry-pick', 'rebase', 'pull', 'am', 'revert'])

/** Whether a command adds to the history the next review must cover (a commit, a merge, a pull…). */
export function changesHistory(words: Words): boolean {
  // Judged as it is now and as before (`As`).
  const now = innerLine(words)
  const before = innerOf(words)
  if (now !== null && commands(now.text, now.isPowerShell).some(changesHistory)) return true
  if (before !== null && before.text !== now?.text && commands(before.text, before.isPowerShell).some(changesHistory)) return true
  return [programOf(unwrap(words).words), programOf(words)].some(p => p?.name === 'git' && HISTORY.has(gitParts(p.args).sub))
}

/** A Git Bash path as Windows git reads it: `/c/x` is `C:/x`, `~` the home folder. Others unchanged. */
export function plainDir(dir: string, home: string | null): string {
  let s = dir.replace(/\\/g, '/')
  if (s.startsWith('~') && home) s = home.replace(/\\/g, '/').replace(/\/+$/, '') + s.slice(1)
  const bash = /^\/([a-zA-Z])(\/|$)/.exec(s)
  return bash ? `${bash[1]!.toUpperCase()}:/${s.slice(3)}` : s
}

/** A path as git on this machine takes it: `/c/x` (Git Bash) becomes `C:/x`, `~` the home folder; null if relative. */
export function plainPath(p: string, home: string | null): string | null {
  let s = p.trim().replace(/^["']|["']$/g, '')
  if (s.startsWith('~') && home) s = home + s.slice(1)
  s = s.replace(/\\/g, '/')
  const bash = /^\/([a-zA-Z])(\/|$)/.exec(s)
  if (bash) s = `${bash[1]!.toUpperCase()}:/${s.slice(3)}`
  return /^([a-zA-Z]:\/|\/)/.test(s) ? s.replace(/\/+$/, '') || '/' : null
}

/**
 * A folder a command names, as git reads it: absolute as given, relative against `base`; null when unknowable: a
 * variable (`$R`, `%R%`, even inside `/c/$X`), `~` with no known home, or relative with no known base.
 */
export function resolveDir(raw: string, base: string | null, home: string | null): string | null {
  const rel = raw.trim().replace(/^["']|["']$/g, '')
  if (rel === '' || rel.includes('$') || rel.includes('%') || (rel.startsWith('~') && !home)) return null
  const abs = plainPath(rel, home)
  if (abs !== null) return abs
  if (base === null) return null
  if (rel === '.') return base
  return `${base.replace(/\/+$/, '')}/${rel.replace(/\\/g, '/').replace(/^\.\//, '')}`
}

// Commands that move to a folder this reading cannot follow when they name none: `popd`, `cd -`, a bare `cd`.
const MOVES = new Set(['cd', 'chdir', 'pushd', 'push-location', 'set-location', 'sl'])
const POPS = new Set(['popd', 'pop-location'])

/**
 * The folder each history command of a line runs in (living docs reads `commit` only):
 * git's own subcommand in `subs`, in the folder it runs in (`git -C`, the `cd`s before it, each relative to where the
 * last one went), unwrapping `bash -c` / `pwsh -Command` / `cmd /c`. Null for a command whose folder cannot be known
 * (a `cd $VAR`, `popd`, `cd -`, a bare `cd`, a subshell's `( )` or a background `&` before it, until an absolute
 * `cd` says where the line is again). Those of both readings (`As`), when they differ.
 */
export function historyDirs(command: string, isPowerShell: boolean, cwd: string | null, home: string | null, subs: ReadonlySet<string> = HISTORY): (string | null)[] {
  const [now, before] = bothOf(as => historyDirsOf(command, isPowerShell, cwd, home, subs, as))
  // What a reading that failed would have named can't be known.
  if (now === null || before === null) return [...(now ?? before)!, null]
  return JSON.stringify(now) === JSON.stringify(before) ? now : [...now, ...before]
}

function historyDirsOf(command: string, isPowerShell: boolean, cwd: string | null, home: string | null, subs: ReadonlySet<string>, as: As): (string | null)[] {
  const out: (string | null)[] = []
  let here: string | null = null
  let lost = false
  for (const { words, isAfterBreak } of steps(command, isPowerShell, as)) {
    // Past a subshell's bounds or a background `&`, a `cd` may or may not have carried: unknown.
    if (isAfterBreak) lost = true
    const base: string | null = lost ? null : (here ?? cwd)
    const old = as === 'before' ? innerOf(words) : null
    if (old !== null) out.push(...historyDirsOf(old.text, old.isPowerShell, base, home, subs, as))
    const inner = as === 'now' ? innerLine(words) : null
    if (inner !== null) out.push(...historyDirs(inner.text, inner.isPowerShell, inner.at === null ? base : resolveDir(inner.at, base, home), home, subs))
    if (old !== null || inner !== null) continue
    const p = programOf(words)
    // A `cd` run by `cmd /c` ends with cmd: it moves nothing after it.
    if (p === null || (p.isViaCmd && (POPS.has(p.name) || MOVES.has(p.name)))) continue
    if (POPS.has(p.name)) {
      lost = true
      continue
    }
    if (MOVES.has(p.name)) {
      const moved = cdOf(words)
      const dir: string | null = moved === null ? null : resolveDir(moved, base, home)
      if (dir === null) lost = true
      else {
        here = dir
        lost = false
      }
      continue
    }
    const { words: bare, at } = as === 'before' ? { words, at: null } : unwrap(words)
    const run = programOf(bare)
    if (run?.name !== 'git') continue
    const g = gitParts(run.args)
    if (!subs.has(g.sub)) continue
    const from = at === null ? base : resolveDir(at, base, home)
    out.push(g.dir !== null ? resolveDir(g.dir, from, home) : from)
  }
  return out
}

/**
 * The folder a `cd`, `pushd` or `Set-Location` command moves to, or null. cmd's `/d` (change drive too) is skipped
 * when a folder follows it; alone, `/d` is Git Bash's D: drive.
 */
export function cdOf(words: Words): string | null {
  const p = programOf(words)
  if (p === null || p.isViaCmd || !['cd', 'chdir', 'pushd', 'push-location', 'set-location', 'sl'].includes(p.name)) return null
  const named = p.args.filter(a => !a.startsWith('-'))
  const dir = named.length >= 2 && /^\/d$/i.test(named[0]!) ? named[1] : named[0]
  return dir ?? null
}

/** A `pushd` / `Push-Location` (the folder it moves to) or a `popd` / `Pop-Location`, else null. */
export function stackOf(words: Words): { push: string } | 'pop' | null {
  const p = programOf(words)
  if (p === null || p.isViaCmd) return null
  if (p.name === 'popd' || p.name === 'pop-location') return 'pop'
  if (p.name !== 'pushd' && p.name !== 'push-location') return null
  const dir = cdOf(words)
  return dir === null ? null : { push: dir }
}
