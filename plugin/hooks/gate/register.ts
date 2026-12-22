// The review gate: an independent check comes before anything ships. Written as advice that gets skipped, so a merge, a
// release or a push to main is held until `houseflow:reviewer` has checked the work since the last change this session
// made. The user can skip it in words; Claude then reruns the command with the marker.
// A commit that changes only the living docs or the release pointers is not a change; a range that touches a
// file the repository lists in .claude/houseflow-critical ships only after a review on Fable. A ship from
// a folder that is not a repository is read in the repositories this load worked in. A review on Fable is also
// stored (gate.credit) as the blobs of the critical files it saw, so a reload does not lose it for files unchanged
// since; the review itself must still be in this load.

import type { EngineInterface, On, PluginOptions } from 'claude-code'

import { isTempRoot, tempsOf } from '../paths'
import type { In, Next } from '../shared'
import { isFableModel } from '../savvy/roles'
import { LIST_PATH, criticalHits, parseList } from './critical'
import { AUTO_MERGE_TOOL, DOCS_KEYS, SCRIBE_DOCS, TAB_FOLDER, homeOf, lineOf, shellOf } from './names'
import type { As } from './parse'
import { HISTORY, cdOf, changesHistory, commands, ghRepo, historyDirs, hostRepo, innerLine, innerOf, plainDir, plainPath, nothings, repoName, resolveDir, shipOf, stackOf, steps } from './parse'

/** The marker that lets one command through when the user has said to skip the review. */
export const SKIP = 'HOUSEFLOW_SKIP_REVIEW=1'
const FILE_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit'])
// The living-docs files: the scribe writing them is not a change to the work. Nor the release pointers.
// The scribe's documents from the one list in names.ts.
const DOC_FILES = [...SCRIBE_DOCS.map(d => d.toLowerCase()), '.github/releases/plan.tsv']
const NOTES = /(^|\/)\.github\/releases\/notes\/[^/]+\.md$/
// The same files, as a commit names them (exact, from the repository's root, in any case).
const EXEMPT = new Set(DOC_FILES)
const EXEMPT_NOTES = /^\.github\/releases\/notes\/[^/]+\.md$/
// A review's report under docs/reviews/ is written about the work, not part
// of it: an edit or a commit of only such reports is not a change.
const REVIEWS = /(^|\/)docs\/reviews\/[^/]+\.md$/
const EXEMPT_REVIEWS = /^docs\/reviews\/[^/]+\.md$/
const GIT_MS = 5000
// Git's commands that move HEAD (a history command, or a checkout, switch or reset): a line that runs
// one ships what is not there yet when the verdict reads the blobs.
const MOVES_HEAD: ReadonlySet<string> = new Set(['checkout', 'switch', 'reset', 'update-ref', 'symbolic-ref', ...HISTORY])

// This load's count of changes, and how far the reviews reach. -1: no review yet. And how far the
// reviews on Fable reach (a Fable review moves both).
let changes = 0
// Each change kept with its folder (no git at the write): by lower-case folder, the number of the
// last change there ('' for one whose folder can't be known). A ship counts only the changes that can ship with it.
const lastChange = new Map<string, { dir: string | null; n: number }>()
let reviewed = -1
let reviewedFable = -1
// Reviewers running now, by agentId: the count of changes when each started (what it can have seen), and the model
// its spawn answered (the model its answer reports wins).
// And each repository's HEAD as it started, read in the background (where a review on Fable's record is read).
// `isWaiting`: it ended a turn while work of its own still ran in the background, so its review is not done.
const reviewers = new Map<string, { seen: number; model: string; heads: Promise<Map<string, { root: string; head: string }>>; isWaiting?: true }>()
// The repositories this load has worked in, so a ship from a folder that is not one is still
// read for critical files. A history line or an edit notes its folder
// (no git, whatever the reviews); git is asked for the folder's root only when a ship needs it. By lower-case root.
const roots = new Map<string, string>()
const unasked = new Set<string>()
const asked = new Set<string>()

export function setup(_options: PluginOptions): void {}

const isAbsolute = (dir: string): boolean => /^([a-zA-Z]:[\\/]|[\\/]|~)/.test(dir)

/** The plugin's own reviewer, by its full name: a project's or another plugin's `reviewer` is not it. */
export const isReviewer = (type: string): boolean => type === 'houseflow:reviewer'

// What the gate calls a push from a reused tab, and how to write one that is not main's so that it can be read.
const TAB_PUSH = "a push from a reused terminal tab, whose folder and branch can't be known (if it does not go to main, write it as git -C <full path> push or git push origin <branch>)"

/**
 * What a command line ships, the folder it runs in as the line names it (null: the session's), whether that is known,
 * and the repository a gh command names (`owner/repo`; null: the folder's own).
 */
export type Shipping = { what: string; dir: string | null; isDirKnown: boolean; repo: string | null }

/**
 * What a command line ships, in a few words, or null. Each command of the line is judged on its own program and
 * arguments (parse.ts); `branchOf` says which branch is checked out in a folder, for a push with no target.
 */
export async function shippingWith(command: string, branchOf: (dir: string | null) => Promise<string | null>, isPowerShell = false): Promise<string | null> {
  return (await shipping(command, branchOf, isPowerShell))?.what ?? null
}

/**
 * What a command line ships and where (shippingWith's words, with the folder the gate reads the range in).
 * `from`: the folder a shell's own line starts in (after a `cd`, in a reused terminal tab); null for the session's.
 */
export async function shipping(command: string, branchOf: (dir: string | null) => Promise<string | null>, isPowerShell = false, from: string | null = null): Promise<Shipping | null> {
  const { ships, fault } = await shippings(command, branchOf, isPowerShell, from)
  if (ships.length === 0 && fault !== undefined) throw fault
  return ships[0] ?? null
}

/**
 * Everything the line ships, as it is read now and as the earlier version read it (parse.ts `As`), each once: the gate holds when
 * it would hold any of it. `fault`: a reading that failed; what the other found, and what it found itself, still stands.
 */
async function shippings(command: string, branchOf: (dir: string | null) => Promise<string | null>, isPowerShell = false, from: string | null = null): Promise<{ ships: Shipping[]; fault: unknown }> {
  // Each folder is asked about once.
  const asked = new Map<string | null, Promise<string | null>>()
  const once = (dir: string | null): Promise<string | null> => {
    const known = asked.get(dir) ?? branchOf(dir)
    asked.set(dir, known)
    return known
  }
  let sent: Set<string> | null = null
  const isSent = (nothing: string): boolean => {
    try {
      sent ??= new Set(nothings(command, isPowerShell))
    } catch {
      sent = new Set() // the new reading failed: nothing is let go
    }
    return sent.has(nothing)
  }
  const found: Shipping[] = []
  let fault: unknown
  for (const as of ['now', 'before'] as const) {
    try {
      await shippingOf(command, once, isPowerShell, from, as, isSent, found)
    } catch (error) {
      fault = error
    }
  }
  return { ships: [...new Map(found.map(s => [JSON.stringify([s.what, s.dir, s.isDirKnown, s.repo]), s])).values()], fault }
}

/**
 * One reading of the line, what it ships added to `found`. `before`: read and judged as the earlier version did, but that it went no
 * further than the first ship. `isSent`: a dry run or auto-merge turned off (`nothing`) that surely sends nothing.
 */
async function shippingOf(command: string, branchOf: (dir: string | null) => Promise<string | null>, isPowerShell: boolean, from: string | null, as: As, isSent: (nothing: string) => boolean, found: Shipping[]): Promise<void> {
  let cd: string | null = from
  // After a `popd` with nothing pushed on this line the folder is unknown; `pushd` keeps where it was.
  let isUnknown = false
  const stack: [string | null, boolean][] = []
  const vars = new Map<string, string>()
  // A relative folder (`cd`, `pushd`, `git -C`, a shell's own) goes on from the last `cd`, not
  // from the session's folder. One that cannot be resolved (`$X`) stays so, never the session's folder.
  const into = (dir: string): string => (cd === null || isAbsolute(dir) ? dir : (resolveDir(dir, cd.replace(/[\\/]+$/, '') || cd, null) ?? `${cd}/${dir}`))
  for (const { words: raw } of steps(command, isPowerShell, as)) {
    // `B=main; git push origin $B`: a variable set earlier on the line is read where it is used.
    if (raw.every(w => /^[A-Za-z_][A-Za-z0-9_]*=/.test(w))) {
      for (const w of raw) vars.set(w.slice(0, w.indexOf('=')), w.slice(w.indexOf('=') + 1))
      continue
    }
    // PowerShell `$B = 'main'`: a literal only, names in any case; `$B = git branch …` is a command.
    const literal = isPowerShell && raw.length <= 3 ? /^\$([A-Za-z_]\w*)\s*=\s*(\S+)$/.exec(raw.join(' ')) : null
    if (literal !== null && literal[1]!.toLowerCase() !== 'env') {
      vars.set(literal[1]!.toLowerCase(), literal[2]!)
      continue
    }
    const words = isPowerShell
      ? raw.map(w => w.replace(/\$(?:\{([A-Za-z_]\w*)\}|([A-Za-z_]\w*)(?![\w:]))/g, (m, braced?: string, bare?: string) => vars.get((braced ?? bare ?? '').toLowerCase()) ?? m))
      : raw.map(w => w.replace(/\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?/g, (m, name: string) => vars.get(name) ?? m))
    const old = as === 'before' ? innerOf(words) : null
    const inner = as === 'now' ? innerLine(words) : null
    if (old !== null || inner !== null) {
      // A shell started after a `cd` runs there; its own line moves on from there. And a bare push in it is asked
      // about there too, not in the session's folder; a nested line is read both ways as well.
      const nested: Shipping[] = []
      let fault: unknown
      if (inner !== null) {
        const got = await shippings(inner.text, branchOf, inner.isPowerShell, inner.at === null ? cd : into(inner.at))
        nested.push(...got.ships)
        fault = got.fault
      } else if (old !== null) await shippingOf(old.text, branchOf, old.isPowerShell, null, as, isSent, nested).catch(error => (fault = error))
      for (const got of nested) {
        const dir = got.dir === null ? cd : old === null ? got.dir : into(got.dir)
        found.push({ ...got, dir, isDirKnown: got.isDirKnown && (cd === null || !isUnknown || (got.dir !== null && isAbsolute(got.dir))) })
      }
      if (fault !== undefined) throw fault
      continue
    }
    const stacked = stackOf(words)
    if (stacked === 'pop') {
      // An empty stack: popd fails (Bash) or does nothing (PowerShell), so the folder stays where it was
      // and a push after it is still asked about.
      const back = stack.pop()
      if (back !== undefined) [cd, isUnknown] = back
      continue
    }
    if (stacked !== null) {
      stack.push([cd, isUnknown])
      cd = into(stacked.push)
      isUnknown = isUnknown && !isAbsolute(stacked.push)
      continue
    }
    const moved = cdOf(words)
    if (moved !== null) {
      cd = into(moved)
      isUnknown = isUnknown && !isAbsolute(moved)
      continue
    }
    const ship = shipOf(words, null, as, true)
    if (ship === null || (ship.nothing !== undefined && isSent(ship.nothing))) continue
    const dir = ship.dir === null ? cd : into(ship.dir)
    if ('what' in ship) {
      found.push({ what: ship.what, dir, isDirKnown: !isUnknown || (dir !== null && isAbsolute(dir)), repo: ship.repo ?? null })
      continue
    }
    // Where it runs is unknown (no absolute `git -C` of its own): the rule below for when git cannot say, unasked.
    if (isUnknown && !(dir !== null && isAbsolute(dir))) continue
    // A push that leans on where a reused terminal tab stands may be main's: held, not asked about elsewhere.
    if (dir !== null && dir.startsWith(TAB_FOLDER)) {
      found.push({ what: TAB_PUSH, dir, isDirKnown: false, repo: null })
      continue
    }
    const branch = (await branchOf(dir))?.toLowerCase()
    if (branch === 'main' || branch === 'master') found.push({ what: 'a push to main', dir, isDirKnown: true, repo: null })
    // git could not say which branch is checked out (the session folder is often not the repository): let it
    // through. A rare gap is better than holding everyday pushes.
  }
}

/** The branch checked out in a folder (relative to the session's), or null when git cannot say. */
async function branchIn($: EngineInterface, given: string | null, asked?: Asked): Promise<string | null> {
  const home = (await $.env.get('USERPROFILE').catch(() => undefined)) || (await $.env.get('HOME').catch(() => undefined)) || null
  const dir = given === null ? null : plainDir(given, typeof home === 'string' ? home : null)
  const cwd = await $.session.cwd().catch(() => null)
  const base = typeof cwd === 'string' && cwd !== '' ? cwd : null
  const where = dir === null ? base : /^([a-zA-Z]:[\\/]|[\\/])/.test(dir) || base === null ? dir : `${base.replace(/[\\/]+$/, '')}/${dir}`
  return where === null ? null : ((await git($, where, ['rev-parse', '--abbrev-ref', 'HEAD'], asked))?.trim() ?? null)
}

const isDocFile = (file: string): boolean => {
  const f = file.replace(/\\/g, '/').toLowerCase()
  return DOC_FILES.some(d => f === d || f.endsWith('/' + d)) || NOTES.test(f) || REVIEWS.test(f)
}

/** A path a commit names (from the repository's root) that is only the docs or a release pointer. */
export const isExemptPath = (path: string): boolean => {
  const f = path.toLowerCase()
  return EXEMPT.has(f) || EXEMPT_NOTES.test(f) || EXEMPT_REVIEWS.test(f)
}

/**
 * A file no ship can carry: in a temporary folder (paths.ts), or among Claude's memory notes
 * (`<home>/.claude/projects/<project>/memory/`; any home when it can't be read).
 */
async function isScratch($: EngineInterface, file: string): Promise<boolean> {
  if (isTempRoot(file, await tempsOf($))) return true
  const memory = /^(.*)\/\.claude\/projects\/[^/]+\/memory\//.exec(file.replace(/\\/g, '/').toLowerCase())
  if (memory === null) return false
  const home = await homeOf($)
  return home === null || normDir(plainPath(home, null) ?? home).toLowerCase() === memory[1]
}

/** A change, kept with the folder it was made in (null: one that can't be known). */
function noteChange(dir: string | null): void {
  changes++
  const d = dir === null ? null : normDir(dir)
  lastChange.set(d === null ? '' : d.toLowerCase(), { dir: d, n: changes })
}

/** What git has answered while one line is judged, by folder and question: no line asks the same twice. */
type Asked = Map<string, Promise<string | null>>

/** git's answer, or null on any failure (an exit other than 0, a cut-off output, a timeout). `asked`: kept there. */
async function git($: EngineInterface, dir: string, args: string[], asked?: Asked): Promise<string | null> {
  const key = [dir, ...args].join('\0')
  const answer = asked?.get(key) ?? askGit($, dir, args)
  asked?.set(key, answer)
  return answer
}

async function askGit($: EngineInterface, dir: string, args: string[]): Promise<string | null> {
  try {
    const run = await $.process.run(['git', '-C', dir, ...args], { timeoutMs: GIT_MS })
    return run.exitCode === 0 && !run.isStdoutTruncated ? run.stdout : null
  } catch {
    return null
  }
}

async function cwdOf($: EngineInterface, home: string | null): Promise<string | null> {
  const raw = await $.session.cwd().catch(() => null)
  return typeof raw === 'string' && raw !== '' ? (plainPath(raw, home) ?? raw) : null
}

/** Where a repository stood: its HEAD and the branch checked out. */
type Spot = { head: string; branch: string }

async function spotOf($: EngineInterface, root: string): Promise<Spot | null> {
  const head = (await git($, root, ['rev-parse', 'HEAD']))?.trim()
  const branch = (await git($, root, ['rev-parse', '--abbrev-ref', 'HEAD']))?.trim()
  return head && branch ? { head, branch } : null
}

/** The folders a line's history commands run in (null: cannot be known). */
async function historyDirsOf($: EngineInterface, command: string, isPowerShell: boolean): Promise<(string | null)[]> {
  const home = await homeOf($)
  return historyDirs(command, isPowerShell, await cwdOf($, home), home)
}

/** A folder as the known roots keep it: forward slashes, no slash at the end (a drive keeps its own). */
const normDir = (dir: string): string => {
  const d = dir.trim().replace(/\\/g, '/').replace(/\/+$/, '')
  return d === '' ? '/' : /^[a-zA-Z]:$/.test(d) ? `${d}/` : d
}

const isUnder = (dir: string, root: string): boolean => {
  const d = normDir(dir).toLowerCase()
  const r = normDir(root).toLowerCase()
  return d === r || d.startsWith(r.endsWith('/') ? r : `${r}/`)
}

/** A folder this load worked in, to be asked for its repository when a ship needs it. */
function noteDir(dir: string): void {
  const d = normDir(dir)
  if (asked.has(d.toLowerCase()) || [...roots.values()].some(r => isUnder(d, r))) return
  unasked.add(d)
}

function noteRoot(root: string): string {
  const r = normDir(root)
  roots.set(r.toLowerCase(), r)
  return r
}

// A reviewer's spawn reads the known roots without waiting, so two readers can overlap; one at a time, or a
// ship could see the roots before a folder the other took off `unasked` had been asked about.
let asking: Promise<unknown> = Promise.resolve()

/** The roots of the repositories this load worked in, asking git about folders noted since. */
async function knownRoots($: EngineInterface): Promise<string[]> {
  const turn = asking.then(() => askUnasked($))
  asking = turn.catch(() => undefined)
  await turn
  return [...roots.values()]
}

async function askUnasked($: EngineInterface): Promise<void> {
  for (const dir of [...unasked]) {
    unasked.delete(dir)
    asked.add(dir.toLowerCase())
    if ([...roots.values()].some(r => isUnder(dir, r))) continue
    const root = (await git($, dir, ['rev-parse', '--show-toplevel']))?.trim()
    if (root) noteRoot(root)
  }
}

/**
 * Before a history command runs, where each repository it works in stands, by root; null when any folder
 * cannot be known or git cannot say (the line is then a change).
 */
async function spotsBefore($: EngineInterface, dirs: (string | null)[]): Promise<Map<string, Spot> | null> {
  if (dirs.length === 0 || dirs.some(d => d === null)) return null
  const spots = new Map<string, Spot>()
  for (const dir of dirs as string[]) {
    const root = (await git($, dir, ['rev-parse', '--show-toplevel']))?.trim()
    if (!root) return null
    // A root found here is one this load worked in.
    noteRoot(root)
    if (spots.has(root)) continue
    const spot = await spotOf($, root)
    if (spot === null) return null
    spots.set(root, spot)
  }
  return spots
}

/**
 * Whether a history line changed only the docs and release pointers, so it is not a change the next review
 * must cover: every repository's HEAD moved, its branch stayed, and the diff (renames as a delete and an add, so a
 * code file renamed onto a doc still counts) names only exempt paths. Any doubt is a change.
 */
async function isDocsOnly($: EngineInterface, before: Map<string, Spot>): Promise<boolean> {
  for (const [root, was] of before) {
    const now = await spotOf($, root)
    // A HEAD that did not move still counts. A squash or no-commit merge, a stopped merge, or a
    // line whose tool returns before git has run (the Terminal panel's tool, a background job) leaves HEAD put yet
    // changes what ships next.
    if (now === null || now.head === was.head || now.branch !== was.branch) return false
    const names = await git($, root, ['-c', 'core.quotepath=off', 'diff', '--name-only', '--no-renames', '--ignore-submodules=none', '-z', was.head, now.head])
    if (names === null) return false
    // A HEAD that moved with no file changed (a message-only amend) changed nothing a review reads.
    if (!names.split('\0').filter(Boolean).every(isExemptPath)) return false
  }
  return true
}

/** Whether a line runs a git command that moves HEAD (MOVES_HEAD), in any folder; any doubt is yes. */
function movesHead(command: string, isPowerShell: boolean): boolean {
  try {
    return commands(command, isPowerShell).some(changesHistory) || historyDirs(command, isPowerShell, null, null, MOVES_HEAD).length > 0
  } catch {
    return true
  }
}

/** Whether a line names a word of shipping (merge, release, push, gh), for the toast when the check fails. */
export const mayShip = (command: string): boolean => /\b(merge|release|push|gh)\b/i.test(command)

/** More places than this on one line are not checked one by one: the hook could run out of time, and the call then run unchecked. */
const PLACES_MAX = 8

/** Why the gate holds this call, or null to let it through. */
// `isSkipped` from the real command (the line read may carry the terminal's folder before it).
async function verdict($: EngineInterface, command: string, isPowerShell: boolean, isSkipped = command.includes(SKIP)): Promise<string | null> {
  if (isSkipped || reviewedFable >= changes) return null
  const asked: Asked = new Map()
  const folders = new Set<string | null>()
  const { ships, fault } = await shippings(command, async dir => (folders.add(dir).size > PLACES_MAX ? null : branchIn($, dir, asked)), isPowerShell)
  const keyOf = (ship: Shipping) => JSON.stringify([ship.dir, ship.isDirKnown, ship.repo])
  if (Math.max(folders.size, new Set(ships.map(keyOf)).size) > PLACES_MAX) {
    return `[houseflow] review gate: this line ships from more than ${PLACES_MAX} places, too many to check at once. Split it into several commands, each from ${PLACES_MAX} places at most.`
  }
  // Every ship is judged, and the first one held words the refusal. A part that could not be checked lets the line
  // through (a missed edge over a false hold), but only when no other part holds it.
  const isMoving = ships.length > 0 && movesHead(command, isPowerShell)
  const judged = new Set<string>()
  let failed = fault
  for (const ship of ships) {
    const key = keyOf(ship)
    if (judged.has(key)) continue
    judged.add(key)
    try {
      const why = await holdOf($, ship, isMoving, RERUN, asked)
      if (why !== null) return why
    } catch (error) {
      failed = error
    }
  }
  if (failed !== undefined) throw failed
  return null
}

// How the review is skipped on the user's word. The app's auto-merge switch has no command to put the marker in.
const RERUN = `rerun the same command with ${SKIP} in it`
const AUTO_SKIP = `run \`${SKIP} gh pr merge <the pull request's URL> --auto\` in Bash instead, with the same merge method,`

/** Why the gate holds this ship, or null. `isMoving`: its line also moves HEAD. `skip`: how to skip the review. */
async function holdOf($: EngineInterface, ship: Shipping, isMoving: boolean, skip: string, asked?: Asked): Promise<string | null> {
  // A range that touches a critical file needs a review on Fable; otherwise any review does. A critical
  // file whose current content a stored review on Fable saw needs no review on Fable in this load, across reloads.
  // Only in a pool known to be what ships (poolOf's isNamed), never the pool read for want of one.
  const { pool, isNamed } = await poolOf($, ship, asked).catch(() => ({ pool: [] as Place[], isNamed: false }))
  // The stored record is not used for a line that also adds history: the verdict runs before the line does, so
  // a commit on it would ship unread (`git commit -am x && git push origin main`). Nor one that moves HEAD
  // (`git checkout other && git push origin HEAD:main`); any doubt reads as moving.
  // A review covers the work when no change since it can ship with this ship.
  if (reviewedFable >= 0 && !(await isChangedSince($, reviewedFable, pool, ship.repo, asked))) return null
  const credits: Credits = isMoving || !isNamed ? {} : await creditsOf($)
  let uncovered: string[] = []
  let isStored = false
  for (const place of pool) {
    const hits = await rangeHits($, place.dir, 'HEAD', asked).catch(() => null)
    if (hits === null || hits.length === 0) continue
    const fable = credits[place.root.toLowerCase()]?.fable
    if (fable !== undefined) isStored = true
    uncovered = [...new Set([...uncovered, ...(await uncoveredOf($, place.dir, hits, fable, asked))])]
  }
  if (uncovered.length > 0) return criticalHold(ship.what, uncovered, isStored, skip)
  // The stored record stands in for the review on Fable only; a review in this load is still needed.
  if (reviewed >= 0 && !(await isChangedSince($, reviewed, pool, ship.repo, asked))) return null
  const since = reviewed < 0 ? 'no reviewer has checked the work in this session' : 'the work changed after the last review'
  return (
    `[houseflow] review gate: this is ${ship.what}, and ${since}. Spawn houseflow:reviewer with the brief and the diff range (or continue the one that reviewed it, with the new range), ` +
    'fix or answer what it finds, then run this command again. Only if the user has explicitly said to skip the review: ' +
    `${skip} and tell the user you skipped the review.`
  )
}

/**
 * Whether a change made after `mark` can ship with a ship whose range is read in `pool` (and, for a gh
 * command, the repository it names): its folder lies under one of the pool's roots, or can't be known, or lies in no
 * repository git has named (git failing must not let a ship through), or in one that may be the same repository or feed
 * it. A change is left out only when every remote of its repository
 * (`git remote -v`, push URLs too) is a URL with a host, and none names the same `owner/repo` as any of the pool's remotes
 * nor the same repository name (a fork keeps the name). A clone whose remote is a local path (`C:/proj`, `../proj`), a
 * repository with no remote, or any remote this reading can't place counts; so does git failing anywhere. A write no ship
 * can carry (isScratch) is never counted. Git is asked only for changes outside the pool.
 */
async function isChangedSince($: EngineInterface, mark: number, pool: readonly Place[], named: string | null, asked?: Asked): Promise<boolean> {
  if (mark >= changes) return false
  const since = [...lastChange.values()].filter(c => c.n > mark)
  if (since.some(c => c.dir === null || pool.some(p => isUnder(c.dir!, p.root)))) return true
  const known = await knownRoots($).catch(() => [] as string[])
  // The pool's repositories as their remotes name them, in any form (a local path's last two folders too).
  const names = new Set<string>(named === null ? [] : [named])
  for (const { root } of pool) {
    const urls = await remotesOf($, root, asked)
    if (urls === null) return true
    for (const url of urls) {
      const name = repoName(url)
      if (name !== null) names.add(name)
    }
  }
  if (names.size === 0) return true
  const bare = new Set([...names].map(n => n.slice(n.indexOf('/') + 1)))
  for (const c of since) {
    // The nearest repository the folder lies in.
    const root = known.filter(r => isUnder(c.dir!, r)).sort((a, b) => b.length - a.length)[0]
    const urls = root === undefined ? null : await remotesOf($, root, asked)
    if (urls === null || urls.length === 0) return true
    for (const url of urls) {
      const name = hostRepo(url)
      if (name === null || names.has(name) || bare.has(name.slice(name.indexOf('/') + 1))) return true
    }
  }
  return false
}

/** Every URL of a repository's remotes (`git remote -v`: fetch and push), or null when git can't say. */
async function remotesOf($: EngineInterface, root: string, asked?: Asked): Promise<string[] | null> {
  const out = await git($, root, ['remote', '-v'], asked)
  if (out === null) return null
  const urls: string[] = []
  for (const line of out.split(/\r?\n/).filter(l => l.trim() !== '')) {
    // A partial clone's line ends with its filter (`(fetch) [blob:none]`).
    const m = /^\S+\t(.+) \((fetch|push)\)( \[[^\]]*\])?$/.exec(line)
    if (m === null) return null
    urls.push(m[1]!)
  }
  return urls
}

/** A repository's origin as `owner/repo`, or null when git can't say. */
async function originOf($: EngineInterface, root: string, asked?: Asked): Promise<string | null> {
  return repoName((await git($, root, ['remote', 'get-url', 'origin'], asked)) ?? '')
}

/** The hold for a range that touches critical files: it names up to three and asks for a review on Fable. */
function criticalHold(what: string, hits: readonly string[], isStored: boolean, skip: string): string {
  const named = hits.slice(0, 3).join(', ') + (hits.length > 3 ? ` and ${hits.length - 3} more` : '')
  // When a stored review on Fable exists for the repository, what it lacks is their current content.
  const since = isStored
    ? 'no review on Fable covers their current content'
    : reviewedFable < 0
      ? 'no reviewer on Fable has checked the work in this session'
      : 'the work changed after the last review on Fable'
  return (
    `[houseflow] review gate: this is ${what}, and it touches critical files (${named}), which ship only after a review on Fable; ${since}. ` +
    'To ship it, continue the reviewer on Fable that already read this work with SendMessage, naming the repository\'s full path and the fix range; if there is none, spawn a new houseflow:reviewer with model "fable" (a continued Opus reviewer keeps its model) with the brief and the diff range, ' +
    'fix or answer what it finds, then run this command again. Only if the user has explicitly said to skip the review: ' +
    `${skip} and tell the user you skipped the review.`
  )
}

/**
 * Where the range starts: origin's HEAD, main or master; else the local main or master when another branch is
 * checked out; null when there is none (a first push of main: every file of HEAD is in the range).
 */
async function baseOf($: EngineInterface, where: string, asked?: Asked): Promise<string | null> {
  for (const ref of ['origin/HEAD', 'origin/main', 'origin/master']) if ((await git($, where, ['rev-parse', '--verify', '-q', ref], asked)) !== null) return ref
  const branch = (await git($, where, ['rev-parse', '--abbrev-ref', 'HEAD'], asked))?.trim().toLowerCase()
  for (const ref of ['main', 'master']) if (branch !== ref && (await git($, where, ['rev-parse', '--verify', '-q', ref], asked)) !== null) return ref
  return null
}

/** A folder a ship's range is read in, and the root of its repository (the stored credit's key). */
type Place = { dir: string; root: string }

/**
 * Where a ship's range is read. The folder
 * the line runs in when that is a repository and the ship names none. Otherwise (a folder that is not a
 * repository, as the session's often is not, or cannot be known, or a gh command naming a repository) the repositories
 * this load worked in, with the folder's own if it is one: those whose origin is the named repository, else the
 * folder's own, else all; hits in any one hold. Empty when none is known. A named repository that none of them
 * is may be a stored credit's root (the known roots are lost on a reload). `isNamed` when the pool is
 * known to be what ships (the folder's own repository with none named, or those whose origin is the one named), the
 * only pool a stored record on Fable counts in; not the folder's own or all read when the one named is none of them.
 */
async function poolOf($: EngineInterface, ship: Shipping, asked?: Asked): Promise<{ pool: Place[]; isNamed: boolean }> {
  const home = await homeOf($)
  const cwd = await cwdOf($, home)
  const where = !ship.isDirKnown ? null : ship.dir === null ? cwd : resolveDir(ship.dir, cwd, home)
  const top = where === null ? null : (await git($, where, ['rev-parse', '--show-toplevel'], asked))?.trim()
  const here = top ? noteRoot(top) : null
  if (where !== null && here !== null && ship.repo === null) return { pool: [{ dir: where, root: here }], isNamed: true }
  const known = await knownRoots($)
  const places = (roots: readonly string[]) => roots.map(root => ({ dir: root, root }))
  if (ship.repo === null) return { pool: places(known), isNamed: false }
  const named: string[] = []
  for (const root of known) if (await isOrigin($, root, ship.repo, asked)) named.push(root)
  if (named.length === 0) {
    const isKnown = new Set(known.map(r => r.toLowerCase()))
    for (const { root } of Object.values(await creditsOf($))) if (!isKnown.has(root.toLowerCase()) && (await isOrigin($, root, ship.repo, asked))) named.push(root)
  }
  if (named.length > 0) return { pool: places(named), isNamed: true }
  return { pool: places(here !== null ? [here] : known), isNamed: false }
}

/** Whether a repository's origin is the named one (`owner/repo`, any case). */
async function isOrigin($: EngineInterface, root: string, repo: string, asked?: Asked): Promise<boolean> {
  return (await originOf($, root, asked)) === repo
}

/**
 * The critical files the range shipped from a repository's folder touches, or null (the repository lists
 * nothing at the range's base or at HEAD, or git cannot say). The list is the union of both, so deleting or
 * narrowing it in the range does not escape it; the list file itself is always critical. `rev` reads the
 * range up to another commit (a reviewer's at its start) instead of HEAD.
 */
async function rangeHits($: EngineInterface, where: string, rev = 'HEAD', asked?: Asked): Promise<string[] | null> {
  const base = await baseOf($, where, asked)
  const atHead = await git($, where, ['show', `${rev}:${LIST_PATH}`], asked)
  const atBase = base === null ? null : await git($, where, ['show', `${base}:${LIST_PATH}`], asked)
  if (atHead === null && atBase === null) return null
  const patterns = [...parseList(atHead ?? ''), ...parseList(atBase ?? ''), LIST_PATH]
  const names =
    base === null
      ? await git($, where, ['-c', 'core.quotepath=off', 'ls-tree', '-r', '--full-tree', '--name-only', '-z', rev], asked)
      : await git($, where, ['-c', 'core.quotepath=off', 'diff', '--name-only', '--no-renames', '--ignore-submodules=none', '-z', `${base}...${rev}`], asked)
  return names === null ? null : criticalHits(names.split('\0').filter(Boolean), patterns)
}

// The stored record of a review on Fable, so a reload or a restart between the review and the ship does not
// lose it. By lower-case root: where it is, when it was written, and the blob of every critical file in the range at
// the commit the reviewer started on ('-': deleted there). Nothing else. Any failure to read or write it is no record.
const CREDIT_KEY = 'gate.credit'
const MAX_ROOTS = 20
const MAX_PATHS = 300
type Credit = { root: string; at: number; fable: Record<string, string> }
type Credits = Record<string, Credit>
// A blob as git names one (SHA-1 or SHA-256, lower case), or '-' for a file not there.
const BLOB = /^([0-9a-f]{40}([0-9a-f]{24})?|-)$/

// Read once per load (a failure reads as none); kept current by this load's own writes, which go one at a time.
let stored: Promise<Credits> | null = null
let writing: Promise<unknown> = Promise.resolve()

/**
 * The stored records as read, keeping only well-formed ones: a record on Fable of at most 300 paths. A
 * blob that is not one (BLOB) is dropped, so the file it names reads as not seen.
 */
function readCredits(value: unknown): Credits {
  const out: Credits = {}
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return out
  for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
    if (typeof raw !== 'object' || raw === null) continue
    const c = raw as Partial<Record<keyof Credit, unknown>>
    if (typeof c.root !== 'string' || normDir(c.root).toLowerCase() !== key || typeof c.at !== 'number') continue
    const fable = c.fable
    if (typeof fable !== 'object' || fable === null || Array.isArray(fable)) continue
    const blobs = Object.entries(fable as Record<string, unknown>)
    if (blobs.length > MAX_PATHS) continue
    out[key] = { root: normDir(c.root), at: c.at, fable: Object.fromEntries(blobs.filter(([, b]) => typeof b === 'string' && BLOB.test(b))) as Record<string, string> }
  }
  return out
}

function creditsOf($: EngineInterface): Promise<Credits> {
  stored ??= $.store.get(CREDIT_KEY).then(readCredits, () => ({}) as Credits)
  return stored.catch(() => ({}) as Credits)
}

// The living docs' own keys beside its per-project `docs.<root>`. A key whose rest is not an absolute path
// is not a root either. From names.ts, shared with docs.
const DOCS_META: ReadonlySet<string> = new Set(Object.values(DOCS_KEYS))

/** The roots the living docs keeps in the store (`docs.<root>`), or none when the store cannot say. */
async function docsRoots($: EngineInterface): Promise<string[]> {
  const keys = await $.store.keys().catch(() => [] as string[])
  return (Array.isArray(keys) ? keys : [])
    .filter(k => typeof k === 'string' && k.startsWith('docs.') && !DOCS_META.has(k))
    .map(k => k.slice('docs.'.length))
    .filter(r => /^([a-zA-Z]:[\\/]|\/)/.test(r))
    .map(normDir)
}

/** The spots where `needle` stands in `text` with `isEdge` true on both sides. */
function spotsOf(text: string, needle: string, isEdge: (before: string, rest: string) => boolean): number[] {
  const at: number[] = []
  for (let i = text.indexOf(needle); i >= 0; i = text.indexOf(needle, i + 1)) {
    const end = i + needle.length
    if (isEdge(text.slice(Math.max(0, i - 16), i), text.slice(end, end + 16))) at.push(i)
  }
  return at
}

// A path's edges, as docs' namedRoot reads them: nothing of a longer path or name touches it (a full stop that ends a
// sentence does not; `.bak` does).
const isPathEdge = (before: string, rest: string): boolean => !/[a-z0-9_.\-/:~]$/.test(before) && !/^\.?[a-z0-9_-]/.test(rest)
// An `owner/repo`'s edges: a slash before it only after github.com; `.git` after it is still the name.
const isRepoEdge = (before: string, rest: string): boolean =>
  (!/[a-z0-9_.\-/]$/.test(before) || /github\.com\/$/.test(before)) && /^(\.git)?(?![a-z0-9_-]|\.[a-z0-9_])/.test(rest)

/**
 * The roots a reviewer's prompt names: by path (backslashes read as slashes, any case, on a path's edges,
 * the longest first, so `C:/a/b/x` names `C:/a/b` and not `C:/a`), else by its origin's `owner/repo`. Candidates: the
 * roots this load knows, the stored credit's, the living docs', and the session folder's own. Never fails.
 * By origin only when the prompt names no root by path, and only an origin exactly one candidate has (a clone of the
 * same origin elsewhere is not named by it).
 */
async function namedRoots($: EngineInterface, prompt: string): Promise<string[]> {
  const candidates = new Map<string, string>()
  const add = (roots: readonly string[]) => {
    for (const root of roots.map(normDir)) if (root !== '/' && !/^[a-zA-Z]:\/$/.test(root) && !candidates.has(root.toLowerCase())) candidates.set(root.toLowerCase(), root)
  }
  add(await knownRoots($).catch(() => [] as string[]))
  add(Object.values(await creditsOf($).catch(() => ({}) as Credits)).map(c => c.root))
  add(await docsRoots($).catch(() => [] as string[]))
  const cwd = await cwdOf($, await homeOf($).catch(() => null)).catch(() => null)
  const top = cwd === null ? null : (await git($, cwd, ['rev-parse', '--show-toplevel']))?.trim()
  if (top) add([top])
  let text = prompt.replace(/\\/g, '/').toLowerCase()
  const named: string[] = []
  for (const [key, root] of [...candidates].sort(([a], [b]) => b.length - a.length)) {
    const at = spotsOf(text, key, isPathEdge)
    if (at.length === 0) continue
    named.push(root)
    // Blanked once named, so a shorter root inside it is not named by the same words.
    for (const i of at) text = text.slice(0, i) + '\0'.repeat(key.length) + text.slice(i + key.length)
  }
  if (named.length > 0) return named
  // Named by no path: each candidate asks git for its origin, one at a time.
  const byOrigin = new Map<string, string[]>()
  for (const root of candidates.values()) {
    const repo = repoName((await git($, root, ['remote', 'get-url', 'origin'])) ?? '')
    if (repo !== null) byOrigin.set(repo, [...(byOrigin.get(repo) ?? []), root])
  }
  for (const [repo, roots] of byOrigin) if (roots.length === 1 && spotsOf(text, repo, isRepoEdge).length > 0) named.push(roots[0]!)
  return named
}

/**
 * A reviewer's spawn: each repository's HEAD. Only for the roots its prompt names (namedRoots),
 * not every root this load knows, so a review of one repository is not stored as a review of another. Read without
 * holding the spawn up; never fails (an empty map: nothing is stored, the credit in memory still works).
 */
async function headsOf($: EngineInterface, prompt: string): Promise<Map<string, { root: string; head: string }>> {
  const heads = new Map<string, { root: string; head: string }>()
  for (const root of await namedRoots($, prompt)) {
    if (heads.has(root.toLowerCase())) continue
    const head = (await git($, root, ['rev-parse', 'HEAD']))?.trim()
    if (head && /^\w{1,64}$/.test(head)) heads.set(root.toLowerCase(), { root, head })
  }
  return heads
}

/** Each critical path's blob at a commit ('-': not there), or null when git cannot say. */
async function blobsAt($: EngineInterface, dir: string, rev: string, paths: readonly string[], asked?: Asked): Promise<Map<string, string> | null> {
  const out = await git($, dir, ['--literal-pathspecs', 'ls-tree', '--full-tree', '-z', rev, '--', ...paths], asked)
  if (out === null) return null
  const blobs = new Map<string, string>()
  for (const line of out.split('\0')) {
    const m = /^\d+ \w+ (\w+)\t([\s\S]+)$/.exec(line)
    if (m !== null) blobs.set(m[2]!, m[1]!)
  }
  return new Map(paths.map(p => [p, blobs.get(p) ?? '-']))
}

/** The critical files a stored review on Fable did not see as they are now (all of them when it cannot say). */
async function uncoveredOf($: EngineInterface, dir: string, hits: string[], fable: Record<string, string> | undefined, asked?: Asked): Promise<string[]> {
  if (fable === undefined || hits.length > MAX_PATHS) return hits
  const now = await blobsAt($, dir, 'HEAD', hits, asked).catch(() => null)
  if (now === null) return hits
  return hits.filter(p => fable[p] === undefined || fable[p] !== now.get(p))
}

/** The record a review on Fable leaves for a repository: the critical files of its range at its start. */
async function fableRecord($: EngineInterface, root: string, head: string): Promise<Record<string, string> | null> {
  const hits = await rangeHits($, root, head)
  if (hits === null || hits.length > MAX_PATHS) return null
  if (hits.length === 0) return {}
  const blobs = await blobsAt($, root, head, hits)
  return blobs === null ? null : Object.fromEntries(blobs)
}

/**
 * At the answer of a review on Fable, store for each repository its prompt named (none: nothing is stored) the
 * blobs it saw at the commit it started on. A new record replaces the old; one git could not make keeps the one
 * before, which still names content a review on Fable saw. A review that is not on Fable stores nothing.
 * At most 20 roots, the oldest dropped.
 */
async function storeCredit($: EngineInterface, heads: Map<string, { root: string; head: string }>, isFable: boolean): Promise<void> {
  if (!isFable || heads.size === 0) return
  const at = await $.clock.now().catch(() => 0)
  const made: [string, Credit][] = []
  for (const [key, { root, head }] of heads) {
    const fable = await fableRecord($, root, head).catch(() => null)
    if (fable !== null) made.push([key, { root, at: typeof at === 'number' ? at : 0, fable }])
  }
  if (made.length === 0) return
  const turn = writing.then(async () => {
    // Read again: another session may have written since this load read it. A failed read writes nothing.
    const kept = readCredits(await $.store.get(CREDIT_KEY))
    for (const [key, credit] of made) kept[key] = credit
    const newest = Object.entries(kept).sort(([, a], [, b]) => b.at - a.at).slice(0, MAX_ROOTS)
    // Kept in memory as a reload would read it (readCredits), and only once it is stored: a failed write is no record,
    // in this load as after a reload.
    const next = readCredits(Object.fromEntries(newest))
    await $.store.set(CREDIT_KEY, next)
    stored = Promise.resolve(next)
  })
  writing = turn.catch(() => undefined)
  await turn.catch(() => undefined)
}

/** The refusal, and a toast that says so. */
function heldBy($: EngineInterface, why: string) {
  $.ui.toast('[houseflow] review gate: held until the reviewer has checked the work')
  return { deny: why }
}

/**
 * The gate's own error lets the call through (a missed edge over a false hold; the shared
 * shield notes it for /houseflow-guide problems). On a call that may ship, the user is told it was not checked.
 */
async function tellUnchecked($: EngineInterface): Promise<void> {
  try {
    await $.ui.toast('[houseflow] review gate could not check this command')
  } catch {
    // the note in /houseflow-guide problems still says it
  }
}

/** Why turning on a pull request's auto-merge is held, or null. A URL that names no repository: all this load worked in. */
async function autoMergeHold($: EngineInterface, url: unknown): Promise<string | null> {
  if (reviewedFable >= changes) return null
  const repo = typeof url === 'string' ? ghRepo([url.trim()]) : null
  try {
    return await holdOf($, { what: 'a merge (auto-merge turned on)', dir: null, isDirKnown: repo !== null, repo }, false, AUTO_SKIP)
  } catch (error) {
    await tellUnchecked($)
    throw error
  }
}

export async function toolCall($: EngineInterface, e: In<'tool.call'>, next: Next<'tool.call'>) {
  const tool = String(e.tool)
  const input = e as unknown as { command?: unknown; cwd?: unknown; tab_id?: unknown; file_path?: unknown; notebook_path?: unknown; enabled?: unknown; url?: unknown }
  // The app's own auto-merge switch merges the pull request at `url` (this shared hook hears every tool, so no
  // matcher names it). Only turning it off passes unread.
  if (tool === AUTO_MERGE_TOOL && input.enabled !== false) {
    const why = await autoMergeHold($, input.url)
    if (why !== null) return heldBy($, why)
  }
  // Every tool that carries a shell command (gate/names.ts), each read in its own shell, and
  // as lineOf gives it (the Terminal panel's tool in its `cwd`); the toast still weighs the real command.
  const shell = shellOf(tool)
  const line = shell === null ? null : lineOf(tool, input)
  if (shell !== null && line !== null && typeof input.command === 'string') {
    const isPowerShell = shell === 'pwsh'
    let why: string | null
    try {
      why = await verdict($, line, isPowerShell, input.command.includes(SKIP))
    } catch (error) {
      if (mayShip(input.command)) await tellUnchecked($)
      throw error
    }
    if (why !== null) return heldBy($, why)
    // A commit (or a merge, a pull…) is a change the next review must cover; a message that mentions one is not.
    const isHistory = commands(line, isPowerShell).some(changesHistory)
    // Its folders are noted (no git) for the repositories a ship from elsewhere is read in.
    const dirs = isHistory ? await historyDirsOf($, line, isPowerShell).catch(() => null) : null
    for (const dir of dirs ?? []) if (dir !== null) noteDir(dir)
    // Unless it changed only the docs. git is asked only while a review exists or runs: before any, the
    // review that starts later covers every change made before it, whatever their count.
    const before = dirs !== null && (reviewed >= 0 || reviewers.size > 0) ? await spotsBefore($, dirs).catch(() => null) : null
    // A running reviewer's start is read before HEAD moves, so its stored record is the commit it saw (a
    // checkout, switch or reset too).
    if (reviewers.size > 0 && (isHistory || movesHead(line, isPowerShell))) await Promise.all([...reviewers.values()].map(r => r.heads))
    // A line refused beneath (a permission, another plugin's hook) ran nothing. Each change keeps its folder.
    return ranBeneath(e, next, async () => {
      if (isHistory && !(before !== null && (await isDocsOnly($, before).catch(() => false)))) for (const dir of dirs === null || dirs.length === 0 ? [null] : dirs) noteChange(dir)
    })
  }
  if (FILE_TOOLS.has(tool)) {
    const file = typeof input.file_path === 'string' ? input.file_path : typeof input.notebook_path === 'string' ? input.notebook_path : ''
    // The folder it is in, for the repositories a ship from elsewhere is read in.
    const at = plainPath(file, null)
    const dir = at === null ? null : at.slice(0, at.lastIndexOf('/') + 1)
    if (dir !== null) noteDir(dir)
    // Counted once it ran, not when it was refused, and never a write no ship can carry.
    return ranBeneath(e, next, async () => {
      if (!isDocFile(file) && !(at !== null && (await isScratch($, at).catch(() => false)))) noteChange(dir)
    })
  }
  return next(e)
}

/**
 * Runs the call beneath, then counts what it changed (`count`) unless it came back refused. A deny
 * is the only answer that means it did not run: an answer of another shape counts, and so does a call beneath that
 * fails (it may have run in part), before its error goes on unchanged.
 */
async function ranBeneath(e: In<'tool.call'>, next: Next<'tool.call'>, count: () => Promise<void>) {
  let result: Awaited<ReturnType<Next<'tool.call'>>>
  try {
    result = await next(e)
  } catch (error) {
    await count().catch(() => undefined)
    throw error
  }
  if ((result as { deny?: unknown } | null | undefined)?.deny === undefined) await count()
  return result
}

export async function agentSpawn($: EngineInterface, e: In<'agent.spawn'>, next: Next<'agent.spawn'>) {
  // Where each repository stands as the reviewer starts (read before it runs, not awaited; dropped if refused).
  // Only the repositories its prompt names (a resume's: the message sent, not the first brief).
  const prompt = (e as unknown as { prompt?: unknown }).prompt
  const heads = isReviewer(e.subagentType) ? headsOf($, typeof prompt === 'string' ? prompt : '').catch(() => new Map<string, { root: string; head: string }>()) : null
  const started = await next(e)
  // A waiting reviewer that is woken goes on with what it saw at its start: whether its own work or a message woke
  // it can't be told, so a change made meanwhile is not in its credit.
  if (heads !== null && started.deny === undefined && started.agentId && !reviewers.get(started.agentId)?.isWaiting) reviewers.set(started.agentId, { seen: changes, model: String(started.model ?? ''), heads })
  return started
}

/**
 * Whether an agent whose turn ended still waits, by the engine's list. Only `waiting` says so: the list may still
 * say `running` at the turn's own end. A list that can't be read is no wait: the review is credited.
 */
async function isWaiting($: EngineInterface, agentId: string): Promise<boolean> {
  try {
    return (await $.agent.list()).some(a => a.id === agentId && a.status === 'waiting')
  } catch {
    return false
  }
}

export async function turnComplete($: EngineInterface, e: In<'turn.complete'>, next: Next<'turn.complete'>) {
  const result = await next(e)
  const run = e.agentId !== undefined ? reviewers.get(e.agentId) : undefined
  if (run !== undefined) {
    // One that waits on background work of its own (its tests, say) has not finished: its later turn is credited.
    if (e.reason === 'answer' && (await isWaiting($, e.agentId!))) {
      run.isWaiting = true
      return result
    }
    if (reviewers.get(e.agentId!) === run) reviewers.delete(e.agentId!)
    // A review that answered covers what was there when it started; an interrupted one covers nothing.
    if (e.reason === 'answer') {
      reviewed = Math.max(reviewed, run.seen)
      // On Fable by the model that answered; the spawn's model only when the answer names none.
      const isFable = isFableModel(e.usage?.model ?? run.model)
      if (isFable) reviewedFable = Math.max(reviewedFable, run.seen)
      // A review on Fable is stored, as the critical files' blobs at the commits it started on (no
      // other review is).
      await storeCredit($, await run.heads, isFable).catch(() => undefined)
    }
  }
  return result
}

export function own(_on: On): void {}
