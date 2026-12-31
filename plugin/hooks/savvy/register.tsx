import { atom, read, update } from 'claude-code'
import type { EngineInterface, On, PluginOptions } from 'claude-code'

import { ask, behind, caughtUp, inTime, lane, nudge } from '../queue'
import type { Lane } from '../queue'
import { sub } from '../shared'
import type { BandIn, In, Next } from '../shared'
import type { AgentRun, AutoPlan, CrewRun, Flow, Phase, PlannedTask } from './types'
import { WAIT_STOP_MS, WAIT_TELL_MS, forgetPaces, leadNote, paceBegins, paceEnds, paceOf, paceStarted, planNote, replanned, waitEnds, waitFrom, waitNote, waitOf, waitRefusal, waitStarts } from './pace'
import { progressLine } from './progress.js'
import { DONE_LINGER_MS, flowOf, fromPlanCall, fromTodos, isFinished, onNewTurn, stamped, withTask, withTaskUpdate, wrappedUp } from './auto'
import { LOOK_MS, didWork, overOf, resetGhosts } from './ghosts'
import { kindOf } from './kind'
import { FABLE_GOLD, ROLES, isFableModel, isSavvy, roleOf, tierOf } from './roles'

const flow = atom({ plugin: 'houseflow', key: 'savvy.flow' } as const, null)
// The session's own task list: what the bar follows when no houseflow is running.
const plan = atom({ plugin: 'houseflow', key: 'savvy.plan' } as const, null)
const agents = atom({ plugin: 'houseflow', key: 'savvy.agents' } as const, [])
// What the band draws of the agents list (see syncCrew).
const crew = atom({ plugin: 'houseflow', key: 'savvy.crew' } as const, [], { shape: 'crew-3' })

const TOOL = 'mcp__houseflow__progress'
const STEP_TOOL = 'mcp__houseflow__step'
// Added to the end of each savvy worker's brief. Their system prompt words step
// reporting as a condition ("if the step tool appears among your tools") and they
// skip it even with the tool listed; the same request in the brief is followed.
const STEP_BRIEF = `

Progress reporting: before any other work, call \`${STEP_TOOL}\` with \`total\` (your plan in 3-8 steps) and \`done: 0\`; call it again with \`done\` and a few-word \`note\` as each step finishes. It only draws a progress bar.`
const PHASES: readonly Phase[] = ['plan', 'design', 'delegate', 'review', 'close']

// ---------------------------------------------------------------------------
// The background written into two agent briefs. Each long paragraph of a new [houseflow] agent's brief is
// kept as a hash per project (in the store, which every session shares); one met again in a later brief is
// said once, on the lead's next progress call, as a nudge to make it a project agent or the project's brief.

/** The store key of the briefs' paragraphs: per project, their hashes and the ones already said. */
export const BRIEFS_KEY = 'savvy.briefs'
/** A paragraph shorter than this (whitespace collapsed) is not background. */
export const PARAGRAPH_MIN = 200
/** The most hashes kept per project and tier; the most project-and-tier entries; the most descriptions per entry. */
const HASHES_MAX = 100
const KEYS_MAX = 150
const DESCRIPTIONS_MAX = 50
/**
 * The tiers whose briefs are never hashed. A reviewer's or security's brief carries the builder's
 * brief it checks (the lead pastes it in); the scribe's the living docs write, the same at every refresh.
 */
export const UNHASHED_TIERS: ReadonlySet<string> = new Set(['reviewer', 'security', 'scribe'])
/** The most notes waiting for the next progress call. */
const NOTES_MAX = 3

/** A brief's long paragraph: its hash, and its text with whitespace collapsed (to quote). */
export type Paragraph = { hash: string; text: string }
/** One project's and tier's paragraphs in the store, and the descriptions of the briefs they came from. */
type ProjectBriefs = { at: number; hashes: string[]; said: string[]; descriptions: string[] }

/** A 53-bit hash (cyrb53), in base 36: plain JS, the same in every session. */
export function hashOf(s: string): string {
  let h1 = 0xdeadbeef
  let h2 = 0x41c6ce57
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i)
    h1 = Math.imul(h1 ^ c, 2654435761)
    h2 = Math.imul(h2 ^ c, 1597334677)
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909)
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909)
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36)
}

/**
 * A brief's paragraphs of at least 200 characters, each once, hashed lower-cased with whitespace collapsed. The
 * lines the plugin adds to a brief (the step tool's "Progress reporting:", the living docs' "Project brief:") never
 * count, nor do leads' own copies of them.
 */
export function paragraphsOf(prompt: unknown): Paragraph[] {
  if (typeof prompt !== 'string') return []
  const out: Paragraph[] = []
  for (const block of prompt.split(/\n[ \t\r]*\n/)) {
    const text = block.replace(/\s+/g, ' ').trim()
    if (text.length < PARAGRAPH_MIN || /^(progress reporting|project brief):/i.test(text) || text.includes(STEP_TOOL)) continue
    const hash = hashOf(text.toLowerCase())
    if (!out.some(p => p.hash === hash)) out.push({ hash, text })
  }
  return out
}

/** A project's key: its folder, forward slashes, lower case, no trailing slash. */
export const projectOf = (dir: string): string => dir.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()

/** Where a brief is kept: its project and its tier, so a brief is compared with its own tier's only. */
export const briefKeyOf = (project: string, tier: string): string => `${project}#${tier}`

/**
 * The store's paragraphs with this brief's added under `key` (its project and tier), and the first of them an
 * earlier brief there already had and that was not said yet (null when none). Every such repeat is marked said,
 * so each is said once. A brief whose `description` an earlier one there had is a return round (the
 * same task sent again): nothing is kept or said, and `isChanged` is false.
 */
export function withBrief(stored: unknown, key: string, paragraphs: readonly Paragraph[], at: number, description = ''): { stored: Record<string, ProjectBriefs>; repeat: Paragraph | null; isChanged: boolean } {
  const all: Record<string, ProjectBriefs> = {}
  if (stored !== null && typeof stored === 'object' && !Array.isArray(stored)) {
    for (const [k, v] of Object.entries(stored as Record<string, unknown>)) {
      const p = v as Partial<ProjectBriefs> | null
      if (p === null || typeof p !== 'object') continue
      const strings = (x: unknown): string[] => (Array.isArray(x) ? x.filter((h): h is string => typeof h === 'string') : [])
      all[k] = { at: typeof p.at === 'number' ? p.at : 0, hashes: strings(p.hashes), said: strings(p.said), descriptions: strings(p.descriptions) }
    }
  }
  const was = all[key] ?? { at, hashes: [], said: [], descriptions: [] }
  const task = description.replace(/\s+/g, ' ').trim().toLowerCase()
  if (task !== '' && was.descriptions.includes(task)) return { stored: all, repeat: null, isChanged: false }
  const known = new Set(was.hashes)
  const said = new Set(was.said)
  let repeat: Paragraph | null = null
  for (const p of paragraphs) {
    if (!known.has(p.hash) || said.has(p.hash)) continue
    if (repeat === null) repeat = p
    said.add(p.hash)
  }
  const hashes = [...was.hashes.filter(h => !paragraphs.some(p => p.hash === h)), ...paragraphs.map(p => p.hash)].slice(-HASHES_MAX)
  const descriptions = task === '' ? was.descriptions : [...was.descriptions, task].slice(-DESCRIPTIONS_MAX)
  all[key] = { at, hashes, said: [...said].filter(h => hashes.includes(h)), descriptions }
  // The entries not met for longest go first.
  const kept = Object.entries(all).sort((a, b) => b[1].at - a[1].at).slice(0, KEYS_MAX)
  return { stored: Object.fromEntries(kept), repeat, isChanged: true }
}

/** What the lead is told of a repeated paragraph. */
export const repeatNote = (p: Paragraph, isDocs: boolean): string =>
  `[houseflow] You wrote the same background into two agent briefs ("${p.text.slice(0, 80).trimEnd()}…"). Make it a project agent (houseflow project-agents.md) ${isDocs ? "or add it to the project's docs/AGENT-BRIEF.md" : "or, only if the project already has a docs/AGENT-BRIEF.md, add it there (do not create that file)"}, then tell the user.`

/** What the lead is told when a houseflow finishes, with the living docs on. */
export const JOB_END_CHECKLIST =
  "[houseflow] Before you report: (1) what cost time or went wrong this job? Add one line per lesson under '## Lessons' in docs/AGENT-BRIEF.md, outside the houseflow-docs markers. (2) Should a project agent be made or updated (houseflow project-agents.md)? If you make one, tell the user its name and why."

/** The same with the living docs off: the project's files are not the plugin's to start. */
export const JOB_END_NO_DOCS =
  "[houseflow] Before you report: (1) what cost time or went wrong this job? Say it in your report to the user, one line per lesson; only if the project already has a docs/AGENT-BRIEF.md, add the lines under '## Lessons' there, outside any houseflow-docs markers (do not create that file). (2) Should a project agent be made or updated (houseflow project-agents.md)? If you make one, tell the user its name and why."

/** Notes waiting for the lead's next progress call (module memory: a reload drops them). */
const notes: string[] = []

/** A new [houseflow] agent's brief: its long paragraphs kept for its project, and one met before queued as a note. */
async function noteRepeats($: EngineInterface, e: In<'agent.spawn'>): Promise<void> {
  const paragraphs = paragraphsOf(e.prompt)
  if (paragraphs.length === 0) return
  const own = (e as { cwd?: unknown }).cwd
  const dir = typeof own === 'string' && own !== '' ? own : await $.session.cwd()
  if (typeof dir !== 'string' || dir === '') return
  const key = briefKeyOf(projectOf(dir), tierOf(e.subagentType))
  const at = await $.clock.now()
  // Versioned: two sessions writing at once never drop each other's paragraphs; a write that lost reads again.
  for (let tries = 0; tries < 3; tries++) {
    const held = await $.store.get(BRIEFS_KEY, { isVersioned: true })
    const { stored, repeat, isChanged } = withBrief(held.value, key, paragraphs, at, e.description)
    if (!isChanged) return
    const { isSet } = await $.store.set(BRIEFS_KEY, stored, { ifVersion: held.version })
    if (!isSet) continue
    const said = repeat === null ? null : repeatNote(repeat, isDocs)
    if (said !== null && !notes.includes(said) && notes.length < NOTES_MAX) notes.push(said)
    return
  }
}
// The tools' schemas are advice to the model, not a check: what a call may ask
// the band to draw is bounded here.
const MAX_TASKS = 200
const MAX_AFTER = 20
const MAX_MINUTES = 24 * 60
const MAX_TITLE = 120
const ACCENT = '#9C0101'
const DONE = '#6FCF97'

type ProgressInput = {
  title?: string
  total?: number
  done?: number
  phase?: Phase
  finished?: boolean
  tasks?: { title?: string; tier?: string; after?: number[]; minutes?: number }[]
}

// ---------------------------------------------------------------------------
// Language: the `language` option, else Claude Code's `language` setting, else the
// process locale; English when nothing says Hebrew or Russian.

type Lang = 'en' | 'ru' | 'he'

const STRINGS = {
  en: {
    done: 'Done',
    plan: 'Plan',
    design: 'Design',
    tasks: 'Tasks',
    steps: 'Steps',
    review: 'Review',
    busy: 'running',
  },
  ru: {
    done: 'Готово',
    plan: 'План',
    design: 'Дизайн',
    tasks: 'Задачи',
    steps: 'Шаги',
    review: 'Ревью',
    busy: 'в работе',
  },
  he: {
    done: 'הושלם',
    plan: 'תכנון',
    design: 'עיצוב',
    tasks: 'משימות',
    steps: 'שלבים',
    review: 'בדיקה',
    busy: 'בעבודה',
  },
} as const

// Module scope is fine here: session.start sets it again on every (re)load.
let lang: Lang = 'en'
const tr = () => STRINGS[lang]

// "1 worker", "2 workers"; Russian has three forms, Hebrew two.
const workersWord = (n: number): string => {
  if (lang === 'ru') {
    const ten = n % 10
    const hundred = n % 100
    return ten === 1 && hundred !== 11 ? 'исполнитель' : ten >= 2 && ten <= 4 && (hundred < 12 || hundred > 14) ? 'исполнителя' : 'исполнителей'
  }
  if (lang === 'he') return n === 1 ? 'עובד' : 'עובדים'
  return n === 1 ? 'worker' : 'workers'
}

const isRussian = (v: unknown): boolean => typeof v === 'string' && /^(ru|russian|рус)/i.test(v.trim())
const isHebrew = (v: unknown): boolean => typeof v === 'string' && /^(he|iw|hebrew|עברית)/i.test(v.trim())
const langOf = (v: unknown): Lang => (isHebrew(v) ? 'he' : isRussian(v) ? 'ru' : 'en')

async function detectLang($: EngineInterface, option: unknown): Promise<Lang> {
  if (option === 'en' || option === 'ru' || option === 'he') return option
  try {
    const settings = (await $.settings.read()) as Record<string, unknown>
    if (typeof settings.language === 'string' && settings.language.trim()) return langOf(settings.language)
  } catch {
    // No settings: fall through to the locale.
  }
  const locale = (await $.env.get('LC_ALL')) || (await $.env.get('LC_MESSAGES')) || (await $.env.get('LANG'))
  return langOf(locale)
}

const blank = (): Flow => ({
  title: 'houseflow',
  total: 0,
  done: 0,
  running: 0,
  phase: 'plan',
  isFinished: false,
  tasks: [],
})

/** A houseflow the lead has reported and not yet finished. */
const isRunning = (f: Flow | null): f is Flow => f !== null && !f.isFinished

const isNewTitle = (prev: Flow, input: ProgressInput): boolean => input.title !== undefined && clip(input.title.trim(), MAX_TITLE) !== prev.title

/**
 * A flow that finished itself is still the same job for the lead's late `finished: true` (no other
 * title): it never starts a blank job with a new start. Any other call after it starts a new job, as after any end.
 */
const isLateFinish = (prev: Flow, input: ProgressInput): boolean => prev.isSelfFinished === true && input.finished === true && !isNewTitle(prev, input)
const isNewFlow = (prev: Flow | null, input: ProgressInput): boolean => !prev || (prev.isFinished && !isLateFinish(prev, input)) || isNewTitle(prev, input)

const tierName = (v: string): string => roleOf(v.slice(v.lastIndexOf(':') + 1))

const cleanTasks = (tasks: ProgressInput['tasks']): PlannedTask[] | undefined =>
  tasks
    ?.filter(t => t.title?.trim())
    .slice(0, MAX_TASKS)
    .map(t => ({
      title: (t.title ?? '').trim(),
      tier: tierName(t.tier ?? ''),
      after: (t.after ?? []).filter(n => Number.isInteger(n) && n > 0).slice(0, MAX_AFTER),
      ...(t.minutes !== undefined && t.minutes >= 1 ? { minutes: Math.min(MAX_MINUTES, Math.round(t.minutes)) } : {}),
    }))

/**
 * A progress call as given, only what is of the kind the schema asks for: the schema is advice to the model. A
 * field of another kind counts as left out, an entry of `tasks` that is no task is dropped.
 */
function progressOf(given: unknown): ProgressInput {
  const e = given as Record<string, unknown>
  const text = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined)
  const count = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'string' && /^\s*\d+\s*$/.test(v) ? Number(v) : undefined)
  const listed = Array.isArray(e.tasks)
    ? (e.tasks as unknown[])
        .filter((t): t is Record<string, unknown> => t !== null && typeof t === 'object')
        .map(t => ({ title: text(t.title), tier: text(t.tier), after: Array.isArray(t.after) ? (t.after as number[]) : undefined, minutes: count(t.minutes) }))
    : undefined
  // A list with nothing readable in it is no plan of no tasks.
  const tasks = listed !== undefined && listed.length === 0 && (e.tasks as unknown[]).length > 0 ? undefined : listed
  return { title: text(e.title), total: count(e.total), done: count(e.done), phase: text(e.phase) as Phase | undefined, finished: e.finished === true, tasks }
}

const merge = (prev: Flow | null, input: ProgressInput): Flow => {
  // A new title means a new flow: never carry counters over from an earlier one.
  const base = isNewFlow(prev, input) || !prev ? blank() : { ...blank(), ...prev }
  const tasks = cleanTasks(input.tasks) ?? base.tasks
  const total = Math.min(MAX_TASKS, Math.max(0, Math.round(input.total ?? (input.tasks ? tasks.length : base.total))))
  const done = Math.min(total || Infinity, Math.max(0, Math.round(input.done ?? base.done)))
  const phase = input.phase && PHASES.includes(input.phase) ? input.phase : base.phase
  return {
    ...base,
    title: clip(input.title?.trim() || base.title, MAX_TITLE),
    total,
    done,
    phase: input.finished ? 'close' : phase,
    isFinished: input.finished === true,
    tasks,
  }
}

const label = (f: Flow): string => {
  const s = tr()
  if (f.isFinished) return s.done
  if (f.isAuto) return f.total ? `${s.steps} ${f.done}/${f.total}` : `${f.running} ${s.busy}`
  if (f.phase === 'plan') return s.plan
  if (f.phase === 'design') return s.design
  const count = f.total ? `${f.done}/${f.total}` : `${f.running} ${s.busy}`
  return `${f.phase === 'review' ? s.review : s.tasks} ${count}`
}

const ratio = (f: Flow): number => (f.isFinished ? 1 : f.total ? f.done / f.total : 0)

const clip = (s: string, max: number): string => (s.length > max ? s.slice(0, Math.max(1, max - 1)) + '…' : s)

const barText = (f: Flow, width: number): string => {
  const filled = Math.round(width * ratio(f))
  return '█'.repeat(filled) + '░'.repeat(Math.max(0, width - filled))
}

// ---------------------------------------------------------------------------
// A houseflow the lead forgot to finish finishes itself.

/** All its tasks done and no agent at work for this long: the flow finishes itself at the main loop's next answer. */
export const SELF_FINISH_MS = 3 * 60_000
/** The engine's statuses of an agent at work. */
const AT_WORK: ReadonlySet<string> = new Set(['pending', 'running', 'waiting'])

/**
 * At an answered turn of the main loop: a running houseflow (not the session's own list) with done === total > 0,
 * no worker in flight, none at work in the engine's list (savvy's own list when that cannot be read) and none ended
 * or started in the last SELF_FINISH_MS finishes as `finished: true` would (phase close, `doneAt` now), marked
 * `isSelfFinished`. Never throws.
 */
async function finishQuiet($: EngineInterface, on: Lane): Promise<void> {
  const f = await ask(on, () => read($, flow))
  if (f === undefined) return
  flowSeen = f
  if (!isRunning(f) || f.isAuto === true || !(f.total > 0) || f.done < f.total || f.running > 0) return
  const at = await ask(on, () => $.clock.now())
  const list = await ask(on, () => read($, agents))
  if (at === undefined || list === undefined) return
  const engine = await ask(on, async () => (await $.agent.list()) as unknown)
  const isAtWork = Array.isArray(engine)
    ? engine.some(a => a !== null && typeof a === 'object' && AT_WORK.has(String((a as { status?: unknown }).status)))
    : list.some(a => a.status === 'running')
  if (isAtWork) return
  const quietSince = Math.max(f.startedAt ?? 0, ...list.map(a => a.endedAt ?? a.startedAt))
  if (at - quietSince < SELF_FINISH_MS) return
  // Left open where it does not go through: the lead's own finished: true still closes it.
  const done = await ask(on, isLive =>
    update($, flow, p =>
      isLive() && isRunning(p) && p.isAuto !== true && p.total > 0 && p.done >= p.total ? { ...p, phase: 'close' as const, isFinished: true, doneAt: at, isSelfFinished: true } : p,
    ),
  )
  if (done !== undefined) flowSeen = done
}

// ---------------------------------------------------------------------------
// The agents: every subagent of the session, plus the tasks the flow planned.

const norm = (s: string): string => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()

type Planned = PlannedTask & { n: number }

const plannedOf = (f: Flow | null, list: readonly { description: string }[]): Planned[] => {
  if (!f || f.isFinished) return []
  const started = new Set(list.map(a => norm(a.description)))
  return (f.tasks ?? []).map((t, i) => ({ ...t, n: i + 1 })).filter(t => !started.has(norm(t.title)))
}

// Applies a reducer to the task list, stamps the moment it finishes, and lets a finished
// bar leave by itself a while later (unless the list has moved on by then).
// Behind the event it came with, in order.
function movePlan($: EngineInterface, fn: (p: AutoPlan | null) => AutoPlan | null): void {
  note(() => changePlan($, fn))
}

async function changePlan($: EngineInterface, given: (p: AutoPlan | null) => AutoPlan | null): Promise<boolean> {
  const fn = sound(given)
  const at = await time($)
  const before = await ask(desk, () => read($, plan))
  if (before !== undefined && JSON.stringify(before) === JSON.stringify(stamped(fn(before), at))) return true
  const after = await ask(desk, isLive => update($, plan, p => (isLive() ? stamped(fn(p), at) : p)))
  if (after === undefined) return false
  if (after !== null && after.doneAt === at) {
    $.clock.after(DONE_LINGER_MS, () => {
      void update($, plan, p => (p !== null && p.doneAt === at ? null : p)).catch(() => {})
    })
  }
  return true
}

// ---------------------------------------------------------------- The changes, behind the events

/** Savvy's changes of its state, one after the other (queue.ts). No spawn, call, request or turn waits for them. */
const desk = lane()
/** The houseflow as last read or written here (only this module changes it); undefined: not read since the load. */
let flowSeen: Flow | null | undefined
/** Changes the engine did not take, in order: tried again ahead of the next one. */
let owed: (() => Promise<boolean>)[] = []
const OWED_MAX = 50

function note(change: () => Promise<boolean>): void {
  behind(desk, async () => {
    const due = [...owed, change]
    owed = []
    for (let i = 0; i < due.length; i++) {
      // One that fails by itself would fail for ever, and hold up all behind it: it is dropped.
      if (await due[i]!().catch(() => true)) continue
      owed = due.slice(i).slice(-OWED_MAX)
      return
    }
  })
}

/** A reducer that throws leaves the value as it was: its change is then made, and not taken for one the engine refused. */
function sound<T>(f: (was: T) => T): (was: T) => T {
  return was => {
    try {
      return f(was)
    } catch {
      return was
    }
  }
}

/** The time, or the last one known when the clock does not answer. */
let clockAt = 0
async function time($: EngineInterface): Promise<number> {
  const at = await ask(desk, () => $.clock.now())
  if (at !== undefined) clockAt = at
  return clockAt
}

/** The houseflow changed by `f`; not written when `f` leaves it. False: it did not go through. */
async function changeFlow($: EngineInterface, given: (p: Flow | null) => Flow | null): Promise<boolean> {
  const f = sound(given)
  const was = await ask(desk, () => read($, flow))
  if (was !== undefined) flowSeen = was
  if (was !== undefined && f(was) === was) return true
  const now = await ask(desk, isLive => update($, flow, p => (isLive() ? f(p) : p)))
  if (now === undefined) return false
  flowSeen = now
  return true
}

// The band's own slice of the agents list: which runs there are, in order, by what task,
// and whether each still runs. Every model request of every worker rewrites `agents` (tokens,
// cost, context) and so does each `step` call, and a write of an atom the band reads redraws the
// whole band; so the band reads this instead, written only when what it holds has changed.
// Called after every write of `agents`.

// What the band draws of a run: its place on the bar (its steps, to a twentieth, so a
// step's note does not move it), its task, its tier. A tool call that does not change its task
// does not change this, and so does not redraw the band.
const crewOf = (list: readonly AgentRun[]): CrewRun[] =>
  list.map(a => ({
    id: a.id,
    description: a.description,
    status: a.status,
    kind: a.kind ?? null,
    tier: tierOf(a.type),
    at: a.stepTotal ? Math.round(((a.stepDone ?? 0) / a.stepTotal) * 20) / 20 : null,
    steps: a.stepTotal ? { done: Math.min(a.stepTotal, a.stepDone ?? 0), total: a.stepTotal } : null,
    isFable: isFableModel(a.model),
  }))

async function syncCrew($: EngineInterface): Promise<void> {
  // Two of these can run at once (subagents start and end in bursts), and the one that read the
  // older list may write last: so each looks again after its write, until what is stored is what
  // the list says. Nothing is written when nothing changed.
  for (let tries = 0; tries < 4; tries++) {
    const list = await ask(desk, () => read($, agents))
    if (list === undefined) return
    if (list.some(a => a.status === 'running')) startWatch($)
    else stopWatch()
    const after = crewOf(list)
    if (JSON.stringify(await ask(desk, () => read($, crew))) === JSON.stringify(after)) return
    await ask(desk, isLive => update($, crew, was => (isLive() ? after : was)))
  }
}

/** The agents seen to start since the load. */
const known = new Set<string>()

/** The agents changed by `f`, and the band's slice after them. False: the write did not go through. */
async function changeAgents($: EngineInterface, given: (list: AgentRun[]) => AgentRun[]): Promise<boolean> {
  const f = sound(given)
  const done = await ask(desk, isLive => update($, agents, list => (isLive() ? f(list) : list)))
  if (done === undefined) return false
  await syncCrew($)
  return true
}

// ---------------------------------------------------------------- an end that was never heard (ghosts.ts)

/** The timer of the looks: it runs only while an agent is thought to be at work (syncCrew starts and stops it). */
let watch: { cancel: () => void } | null = null
/** A look waits its turn behind the events, or is under way. */
let isLooking = false

function startWatch($: EngineInterface): void {
  if (watch !== null) return
  try {
    watch = $.clock.every(LOOK_MS, () => {
      if (isLooking) return nudge(desk)
      isLooking = true
      behind(desk, () => look($))
    }) as unknown as { cancel: () => void }
  } catch {
    // No timer: the next change of the agents tries again.
    watch = null
  }
}

function stopWatch(): void {
  watch?.cancel()
  watch = null
}

const idOf = (a: AgentRun): string => a.agentId ?? a.id

/** One look at the engine's list: the rows of agents it no longer has at work are ended. */
async function look($: EngineInterface): Promise<void> {
  try {
    const list = await ask(desk, () => read($, agents))
    if (list === undefined) return
    const running = list.filter(a => a.status === 'running').map(idOf)
    if (running.length === 0) return stopWatch()
    // With a time limit of its own: a list that never comes holds up nothing for longer.
    const over = overOf(running, await inTime($, by => ask(by, async () => (await $.agent.list()) as unknown)))
    if (over.size === 0) return
    const at = await time($)
    await changeAgents($, all => all.map(a => (a.status === 'running' && over.has(idOf(a)) ? { ...a, status: over.get(idOf(a))!, endedAt: at } : a)))
  } finally {
    isLooking = false
  }
}

// What this load of the module runs with: setup sets these on every (re)load, before any hook.
let options: PluginOptions = {}
// The bar follows any task list, not only /houseflow, unless switched off.
let isAlways = true
/** An agent's waiting and planned time are watched (pace.ts). */
let isPaced = true

/** Whether the living docs feature is on (it is off by default). */
let isDocs = false

/** The whole plugin's options (feature.json `allOptions`): this feature's own are named `savvy_…`. */
export function setup(received: PluginOptions): void {
  options = sub(received, 'savvy_')
  isDocs = received.docs === 'on'
  stopWatch()
  resetGhosts()
  isAlways = options.always !== 'off'
  isPaced = options.pace !== 'off'
}

export async function sessionStart($: EngineInterface, e: In<'session.start'>, next: Next<'session.start'>) {
  const started = await next(e)
  // A reload drops the timer that retires a finished bar: retire it here.
  behind(desk, async () => {
    // (`isLive`, and the list looked at again: a late answer must not take a newer one away.)
    if (isFinished((await ask(desk, () => read($, plan))) ?? null)) await ask(desk, isLive => update($, plan, p => (isLive() && isFinished(p) ? null : p)))
    // The band's slice follows the agents list the state kept (a write only if it differs).
    await syncCrew($)
    lang = (await ask(desk, () => detectLang($, options.language))) ?? lang
  })
  // Waited for: the tools must be there before the first request of the session.
  await $.tool.register({
    name: 'progress',
    description:
      'Report /houseflow progress to the bar above the prompt: at the start (title, phase "plan"), once the plan is presented (total, tasks, phase "delegate"), ' +
      'as each task is accepted (done), on a new phase or plan, and at the end (finished: true). Fields left out keep their value. ' +
      'Main session only: a call from a subagent is ignored (workers use `step`).',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Short name of the overall task, a few words.' },
        total: { type: 'integer', minimum: 0, description: 'Number of planned worker tasks.' },
        done: { type: 'integer', minimum: 0, description: 'Number of tasks accepted after review.' },
        phase: { type: 'string', enum: [...PHASES] },
        finished: { type: 'boolean', description: 'True once the flow is closed.' },
        tasks: {
          type: 'array',
          description:
            'The planned worker tasks in order, numbered from 1. Each title must equal the Agent tool `description` the task will be delegated with, so the bar can match runs to tasks.',
          items: {
            type: 'object',
            properties: {
              title: { type: 'string', description: 'A few words; reused verbatim as the Agent description.' },
              tier: { type: 'string', description: `The agent the task goes to: ${ROLES.join(', ')}, or a project agent's name (drawn as other)` },
              after: { type: 'array', items: { type: 'integer' }, description: 'Numbers of the tasks this one waits for.' },
              minutes: { type: 'integer', minimum: 1, description: 'Planned minutes of work, waiting not counted. The agent and you are told when it is past them.' },
            },
            required: ['title', 'tier'],
          },
        },
      },
    },
  })
  await $.tool.register({
    name: 'step',
    description:
      'For houseflow workers: report your own steps to the progress bar: `total` (your plan in 3-8 steps) and `done: 0` right after reading the brief, then again as each step finishes.',
    inputSchema: {
      type: 'object',
      properties: {
        done: { type: 'integer', minimum: 0, description: 'Steps finished so far.' },
        total: { type: 'integer', minimum: 1, description: 'Steps planned; may change if the plan changes.' },
        note: { type: 'string', description: 'The step in progress, a few words.' },
      },
      required: ['done'],
    },
    // In every agent's tool list, not behind ToolSearch: workers do not go looking for it.
    isDeferred: false,
  })
  return started
}

/**
 * `/clear` (no session.start follows it) and a resume in this process put another conversation in this one's
 * place: the task list and the houseflow go with the old one, and of the agents only the running stay.
 */
export async function sessionEnd($: EngineInterface, e: In<'session.end'>, next: Next<'session.end'>) {
  const ended = await next(e)
  if (e.reason === 'clear' || e.reason === 'resume') {
    // What the last conversation still owed goes with it.
    owed = []
    forgetPaces()
    note(async () => (await ask(desk, isLive => update($, plan, p => (isLive() ? null : p)))) !== undefined)
    note(() => changeFlow($, () => null))
    note(() => changeAgents($, list => list.filter(a => a.status === 'running')))
  }
  return ended
}

// A new prompt clears a list that had finished or been dismissed.
export async function turnStart($: EngineInterface, e: In<'turn.start'>, next: Next<'turn.start'>) {
  if (isAlways && e.agentId === undefined) movePlan($, onNewTurn)
  return next(e)
}

export async function agentSpawn($: EngineInterface, e: In<'agent.spawn'>, next: Next<'agent.spawn'>) {
  // A resume is left as it is: a hook can refuse one but not change it, and the agent has its brief already.
  const isUnbriefed = isSavvy(e.subagentType) && (e as { resume?: unknown }).resume === undefined && !e.prompt.includes(STEP_TOOL)
  const started = await next(isUnbriefed ? { ...e, prompt: e.prompt + STEP_BRIEF } : e)
  if (started.deny !== undefined) return started
  // A running houseflow's plan phase moves on to delegating once a worker really started.
  if (isSavvy(e.subagentType)) note(() => changeFlow($, prev => (isRunning(prev) && prev.phase === 'plan' ? { ...prev, phase: 'delegate' as const } : prev)))
  // A new agent's brief (not a resume's message, a fork's or a workflow script's), once it really started.
  // Not a reviewer's, security's or the scribe's (UNHASHED_TIERS).
  const spawn = e as { resume?: unknown; fork?: unknown; workflow?: unknown }
  if (isSavvy(e.subagentType) && !UNHASHED_TIERS.has(tierOf(e.subagentType)) && spawn.resume === undefined && spawn.fork !== true && spawn.workflow === undefined) behind(desk, async () => void (await ask(desk, () => noteRepeats($, e))))

  if (started.agentId !== undefined) {
    known.add(started.agentId)
    if (isPaced && spawn.fork !== true && spawn.workflow === undefined) watchPace(started.agentId, e)
  }
  note(() => agentStarted($, e, started))
  return started
}

/**
 * An agent of the team, or a project's own agent on one of the plan's tasks, has its time watched from here, a
 * continued one from its start again. Any other agent is left alone. The plan is the one last seen: nothing is asked.
 */
function watchPace(id: string, e: In<'agent.spawn'>): void {
  const title = typeof e.description === 'string' ? e.description : ''
  const task = isRunning(flowSeen ?? null) && title !== '' ? flowSeen?.tasks.find(t => norm(t.title) === norm(title)) : undefined
  if (task !== undefined || isSavvy(e.subagentType) || paceOf(id) !== undefined) paceBegins(id, title, task?.minutes ?? null)
}

async function agentStarted($: EngineInterface, e: In<'agent.spawn'>, started: { agentId?: string; model: string }): Promise<boolean> {
  const at = await time($)
  // (0: the clock has never answered.)
  if (started.agentId !== undefined && at > 0) paceStarted(started.agentId, at)
  return changeAgents($, list => {
    const round = 1 + list.filter(a => norm(a.description) === norm(e.description) && e.description).length
    const run: AgentRun = {
      id: started.agentId ?? e.tool_use_id,
      agentId: started.agentId,
      type: e.subagentType,
      description: e.description,
      model: started.model,
      status: 'running',
      startedAt: at,
      contextTokens: 0,
      steps: 0,
      round,
    }
    return [...list.filter(a => a.id !== run.id), run].slice(-200)
  })
}

// Each model request of a subagent: its model, effort and live context (the size of its last request).
export async function* turnStep($: EngineInterface, e: In<'turn.step'>, next: Next<'turn.step'>) {
  const result = yield* next(e)
  const agentId = e.agentId
  const usage = result.usage
  if (!agentId || !usage) return result

  const model = usage.model || e.model
  const contextTokens = (usage.input_tokens || 0) + (usage.cache_read_input_tokens || 0) + (usage.cache_creation_input_tokens || 0) + (usage.output_tokens || 0)
  didWork(agentId)
  // Only the figures changed, as a rule: the band's slice is then left as it was.
  note(() =>
    changeAgents($, list =>
      list.map((a): AgentRun =>
        a.agentId !== agentId
          ? a
          : { ...a, model, effort: typeof e.effort === 'string' ? e.effort : a.effort, status: 'running', endedAt: undefined, contextTokens, steps: a.steps + 1 },
      ),
    ),
  )
  return result
}

// A worker's call: what kind of work it is doing now.
// Written only when the kind changes, so a worker reading file after file does not redraw anything.
export async function toolCall($: EngineInterface, e: In<'tool.call'>, next: Next<'tool.call'>) {
  const agentId = e.agentId
  // A worker reporting its own steps, or the flow, is not a task of its own.
  if (agentId && e.tool !== STEP_TOOL && e.tool !== TOOL) {
    const kind = kindOf(String(e.tool))
    const isOther = (a: AgentRun): boolean => a.agentId === agentId && a.status === 'running' && a.kind !== kind
    note(async () => (await ask(desk, () => read($, agents)))?.some(isOther) !== true || changeAgents($, all => all.map(a => (isOther(a) ? { ...a, kind } : a))))
  }
  if (!agentId) return next(e)
  didWork(agentId, 1)
  try {
    return await (isPaced && e.tool !== STEP_TOOL && e.tool !== TOOL && paceOf(agentId) !== undefined ? paced($, agentId, e, next) : next(e))
  } finally {
    didWork(agentId, -1)
  }
}

/**
 * A watched agent's call. A waiting one is timed, and refused once the agent has waited its fill; the note that it
 * has waited long, or is past its planned time, goes with a call's result. No call stands still for the clock: it is asked
 * behind it, so what is said goes by the time of the call before, and with a clock that does not answer nothing is.
 */
async function paced($: EngineInterface, id: string, e: In<'tool.call'>, next: Next<'tool.call'>): Promise<Awaited<ReturnType<Next<'tool.call'>>>> {
  const p = paceOf(id)
  if (p === undefined) return next(e)
  const most = waitOf(String(e.tool), e as unknown as Record<string, unknown>)
  const isWaiting = most > 0
  if (isWaiting && p.waited >= WAIT_STOP_MS) return { deny: waitRefusal(p) }
  if (isWaiting) {
    waitStarts(p, most)
    behind(desk, async () => {
      const at = await ask(desk, () => $.clock.now())
      if (at !== undefined) waitFrom(p, at)
    })
  }
  let out: Awaited<ReturnType<Next<'tool.call'>>>
  try {
    out = await next(e)
  } finally {
    if (isWaiting || p.minutes !== null) {
      behind(desk, async () => {
        const at = await ask(desk, () => $.clock.now())
        if (isWaiting) waitEnds(p, at)
        if (at !== undefined) p.seenAt = at
      })
    }
  }
  if (out.deny !== undefined) return out
  const said: string[] = []
  if (!p.hasToldWait && p.waited >= WAIT_TELL_MS) {
    p.hasToldWait = true
    said.push(waitNote(p))
  }
  const plan = p.seenAt === null ? null : planNote(p, p.seenAt)
  if (plan !== null) said.push(plan)
  return said.length === 0 ? out : { ...out, context: [...(out.context ?? []), ...said] }
}

export async function turnComplete($: EngineInterface, e: In<'turn.complete'>, next: Next<'turn.complete'>) {
  const agentId = e.agentId
  if (agentId) {
    paceEnds(agentId)
    note(() => agentEnded($, agentId, e))
  }
  else if (e.reason === 'answer') {
    // Before `next`, so the living docs and the budget (inside savvy) see the job finished.
    // The one place a turn's end waits here, the living docs read the flow from the state right after this: only while
    // one runs, and three seconds at the most for each of the two.
    await caughtUp($, desk)
    if (flowSeen === undefined || isRunning(flowSeen)) await inTime($, by => finishQuiet($, by))
  }
  return next(e)
}

async function agentEnded($: EngineInterface, agentId: string, e: In<'turn.complete'>): Promise<boolean> {
  const at = await time($)
  return changeAgents($, list =>
    list.map((a): AgentRun => {
      if (a.agentId !== agentId) return a
      // A run whose steps went unseen still gets the turn's own model.
      const fallback = a.steps === 0 && e.usage ? e.usage.model : undefined
      return { ...a, status: e.reason === 'answer' ? 'done' : 'failed', endedAt: at, ...(fallback ? { model: fallback } : {}) }
    }),
  )
}

/** The band's workers: `isRunning` ones are said on the line, all of them counted in the terminal's row. */
type BandWorker = { id: string; description: string; isRunning: boolean; isFable: boolean }

/** The band's workers, from savvy's own slice of the agents. */
async function crewNow($: EngineInterface): Promise<BandWorker[]> {
  return (await read($, crew)).map(c => ({ id: c.id, description: c.description, isRunning: c.status === 'running', isFable: c.isFable === true }))
}

export async function abovePrompt($: EngineInterface, e: BandIn) {
  // A running houseflow owns the bar; otherwise the session's own task list (or its
  // running subagents) does; a finished houseflow shows only while nothing newer is going on.
  const savvy = await read($, flow)
  // The band's slice of the agents, not the whole list: see crewNow.
  const list = await crewNow($)
  const running = list.filter(w => w.isRunning)
  const auto = isAlways ? flowOf(await read($, plan), running) : null
  const f = savvy !== null && !savvy.isFinished ? savvy : (auto ?? savvy)
  if (f === null || e.props.hasSurvey) return null
  const ui = $.ui.resolve(e)
  const { Box, Text, Button } = ui
  const count = list.length + plannedOf(f, list).length
  // The spinner turns while agents run, and for the session's own list while the turn works.
  const isWorking = running.length > 0 || (f.isAuto === true && !f.isFinished && e.props.isWorking)
  // How many workers, said beside the bar.
  const crewButton = count > 0 ? <Text key="savvy-agents" color="#6E6772">{`×${count} ${workersWord(count)}`}</Text> : null
  // The workers running on Fable, said in gold (the terminal; the picture draws its own).
  const fableNow = running.filter(w => w.isFable).length
  const fableMark = fableNow > 0 ? <Text key="savvy-fable" color={FABLE_GOLD}>{`✦ ${fableNow} on Fable`}</Text> : null
  const percent = `${Math.round(ratio(f) * 100)}%`
  const dismiss = (
    <Button
      key="savvy-dismiss"
      label="✕"
      plain
      role="dismiss"
      onPress={() =>
        f.isAuto === true
          ? update($, plan, p => ({ items: p?.items ?? [], isDismissed: true, doneAt: p?.doneAt ?? null }))
          : update($, flow, () => (flowSeen = null))
      }
    />
  )

  // The terminal's element table is completed with an `Svg` that draws nothing: test the surface too.
  if (e.surface !== 'terminal' && 'Svg' in ui) {
    const { Svg } = ui
    // About 8 CSS px per reported column; the rest is the dismiss and its gap. No floor above the slot: a row wider than it would wrap.
    const width = Math.max(180, Math.min(1600, (e.props.bodyColumns || 100) * 8 - 40))
    // The time ties the line's motion to the clock: the app draws its image afresh at every redraw of the band.
    const clock = await $.clock.now().catch(() => undefined)
    // `3/5 steps`, then the workers.
    const said = label(f)
    const parts = /^(\S+) (\d+\/\d+)$/.exec(said)
    const img = progressLine({ width, title: f.title, count: parts ? `${parts[2]} ${parts[1]!.toLowerCase()}` : said.toLowerCase(), ratio: ratio(f), workers: running.length, fable: fableNow, isFinished: f.isFinished, isWorking, now: clock })
    return (
      <Box flexDirection="row" alignItems="center" gap={1}>
        <Svg source={img.source} alt={`${f.title}: ${said}, ${percent}${running.length > 0 ? `, ${running.length} ${workersWord(running.length)}` : ''}${fableNow > 0 ? `, ${fableNow} on Fable` : ''}`} width={img.width} height={img.height} />
        {dismiss}
      </Box>
    )
  }

  const cols = e.props.bodyColumns
  const titleW = Math.max(8, Math.min(30, f.title.length + 2, Math.floor(cols / 3)))
  const width = Math.max(6, Math.min(40, cols - titleW - 32))
  return (
    <Box flexDirection="column">
      <Box flexDirection="row" gap={2}>
        <Box width={titleW} flexShrink={0}>
          <Text color={f.isFinished ? DONE : ACCENT}>● </Text>
          <Text wrap="truncate-end">{f.title}</Text>
        </Box>
        <Text color={f.isFinished ? DONE : ACCENT}>{barText(f, width)}</Text>
        <Text bold>{label(f)}</Text>
        <Text dimColor>{percent}</Text>
        {crewButton}
        {fableMark}
        {dismiss}
      </Box>
    </Box>
  )
}

// What only this feature stands on.
export function own(on: On): void {
  on('tool.call', { tool: TOOL }, async ($, e) => {
    // The flow is the main session's: a call from a worker's loop carries its agentId
    // and changes nothing, or any subagent could rename, finish or reset the flow.
    if (e.agentId) return { result: 'ignored: only the main session reports the flow' }
    const input = progressOf(e)
    // Waited for: the answer is made of the flow as it stands, and the budget's line, added to it, reads the
    // flow from the state. Not for ever: a call that never answers is let go of (queue.ts).
    await caughtUp($, desk)
    let next: Flow | null | undefined
    let isNew = false
    let now: number | undefined
    note(async () => {
      // The moment a flow finishes is kept: the bar's flourish is timed from it (merge stays pure).
      const at = await ask(desk, () => $.clock.now())
      now = at
      const reported = (p: Flow | null): Flow => {
        isNew = isNewFlow(p, input)
        const merged = merge(p, input)
        // A new flow keeps when it started (living docs and the budget tell one job from the next by it).
        const started = isNewFlow(p, input) && at !== undefined ? { ...merged, startedAt: at } : merged
        // The late finished: true of a self-finished flow keeps its start and its end (merge carries both).
        return started.isFinished && started.doneAt === undefined && at !== undefined ? { ...started, doneAt: at } : started
      }
      next = await ask(desk, isLive => update($, flow, p => (isLive() ? sound<Flow | null>(reported)(p) : p)))
      if (next !== undefined) flowSeen = next
      return next !== undefined
    })
    await caughtUp($, desk)
    // A new flow starts with a clean list; agents still running stay.
    if (isNew && input.title !== undefined) note(() => changeAgents($, list => list.filter(a => a.status === 'running')))
    // After the answer, a note of background repeated in briefs, and at the job's end the checklist.
    const said = [...notes.splice(0), ...(input.finished === true ? [isDocs ? JOB_END_CHECKLIST : JOB_END_NO_DOCS] : [])]
    const result = [`ok: ${label(next ?? merge(null, input))}`, ...said].join('\n\n')
    if (isPaced && input.tasks !== undefined && next) {
      const tasks = next.tasks
      replanned(title => tasks.find(t => norm(t.title) === norm(title))?.minutes)
    }
    // The time by the clock, and who is past their planned time.
    return isPaced && now !== undefined && next ? { result, context: [leadNote(now, next.startedAt)] } : { result }
  })

  // A worker's own progress: the call runs in the worker's loop, so agentId names it.
  on('tool.call', { tool: STEP_TOOL }, async ($, e) => {
    const input = e as unknown as { done?: number; total?: number; note?: string }
    const agentId = e.agentId
    if (!agentId) return { result: 'ignored: only subagents report steps' }
    note(() =>
      changeAgents($, list =>
        list.map(a => {
          if (a.agentId !== agentId) return a
          const total = Math.max(0, Math.round(input.total ?? a.stepTotal ?? 0))
          const done = Math.max(0, Math.round(input.done ?? a.stepDone ?? 0))
          return { ...a, stepTotal: total, stepDone: total ? Math.min(total, done) : done, stepNote: input.note?.trim() || undefined }
        }),
      ),
    )
    // One that started since the load is known; for another the kept list is looked at.
    const isKnown = known.has(agentId) || (await inTime($, by => ask(by, () => read($, agents))))?.some(a => a.agentId === agentId) === true
    return { result: isKnown ? 'ok' : `ignored: no row for agent ${agentId}` }
  })

  // The always-on feed. The session's own task list, from whichever tool keeps it: the
  // desktop app's plan tool and its wrap-up, or the terminal's TodoWrite and TaskUpdate. The
  // call itself goes on untouched; a subagent's own list is not the session's.
  on('tool.call', { tool: ['mcp__ccd_turn__update_plan', 'mcp__ccd_turn__wrap_up', 'TodoWrite', 'TaskUpdate'] }, async ($, e, next) => {
    if (isAlways && !e.agentId) {
      const tool = String(e.tool)
      const input = e as unknown as Record<string, unknown>
      movePlan($, p =>
        tool === 'mcp__ccd_turn__update_plan'
          ? fromPlanCall(p, input)
          : tool === 'mcp__ccd_turn__wrap_up'
            ? wrappedUp(p, input)
            : tool === 'TodoWrite'
              ? fromTodos(p, input.todos)
              : withTaskUpdate(p, input),
      )
    }
    return next(e)
  })

  // The terminal's TaskCreate names its task only in the answer.
  on('tool.call', { tool: 'TaskCreate' }, async ($, e, next) => {
    const made = await next(e)
    if (isAlways && !e.agentId) {
      const id = (made as { result?: { task?: { id?: unknown } } }).result?.task?.id
      const subject = (e as unknown as { subject?: unknown }).subject
      movePlan($, p => withTask(p, id, subject))
    }
    return made
  })

  // Safety net: worker launches move a running houseflow's layer even if the lead forgets to report.
  // Only a flow already running: the agents are used outside /houseflow too (and the docs
  // feature starts the scribe by itself), so a lone launch must not start an empty flow that holds the
  // bar over the session's own list; the list's layer already counts running subagents.
  on('tool.call', { tool: 'Agent' }, async ($, e, next) => {
    const type = String(e.subagent_type ?? '')
    if (!isSavvy(type)) return next(e)

    // Neither the launch nor its end waits for the count; the two are counted in order.
    let isCounted = false
    note(() =>
      changeFlow($, prev => {
        isCounted = isRunning(prev)
        return isRunning(prev) ? { ...prev, running: prev.running + 1 } : prev
      }),
    )
    try {
      // Planning moves on to delegating in agentSpawn, once a worker really started (a foreground
      // call only returns when the worker ends).
      return await next(e)
    } finally {
      note(() => changeFlow($, prev => (isCounted && prev ? { ...prev, running: Math.max(0, prev.running - 1) } : prev)))
    }
  })
}
