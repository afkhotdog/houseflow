// How long a houseflow agent works and how long it only waits, and what it and the lead are told about it.
//
// Measured on one long job: of 86 hours of agents, 37 went on loops that look, sleep and look again, each look a
// request that reads the agent's whole context once more. Nothing noticed, and a rule in the skill alone was not kept.
// So a waiting call is timed: past WAIT_TELL_MS the agent is told, past WAIT_STOP_MS a further one is refused, and it
// hands the wait to the lead, whose background command costs nothing while it runs.
//
// The planned time (`minutes` in the plan) is a sign, never an end: work past it is said to the agent and the lead, and
// the waiting is taken off first, since an agent in a queue is not slow.
//
// Kept in module memory, never in the state: a reload forgets it, and an agent not known here is left alone.

/** Waiting in one run after which the agent is told, and after which a further waiting call is refused. */
export const WAIT_TELL_MS = 10 * 60_000
export const WAIT_STOP_MS = 30 * 60_000
/** One sleep of this many seconds is a wait by itself; a shorter one only inside a loop (`npm start & sleep 3` is not one). */
export const NAP_S = 20
/** An agent not heard of for this long is not named to the lead: its end may have been missed. */
const LOST_MS = 60 * 60_000
/** The longest command read for a wait, in characters. */
const COMMAND_MAX = 8000
/** The most agents kept, those over for longest the first to go. */
const KEPT_MAX = 100

export type Pace = {
  title: string
  /** Its planned minutes; null: none given. */
  minutes: number | null
  /** When this run began; null until the clock has answered. */
  startedAt: number | null
  isRunning: boolean
  /** Waiting in this run, in ms, and the waiting calls in flight: two at once are one wait. */
  waited: number
  waiting: number
  waitingFrom: number | null
  /** The most the calls in flight can have waited (`waitOf`). */
  waitingMost: number
  hasToldWait: boolean
  /** When it last came back from a call, as far as the clock has said; null: not yet. */
  seenAt: number | null
  /** How often it was told of its planned time: 1 once past it, 2 at twice. */
  told: 0 | 1 | 2
}

const paces = new Map<string, Pace>()

export const paceOf = (id: string): Pace | undefined => paces.get(id)
export const forgetPaces = (): void => paces.clear()

/** A run begins: a new agent, or one continued (its planned time and its counts start over). */
export function paceBegins(id: string, title: string, minutes: number | null): void {
  const was = paces.get(id)
  paces.delete(id)
  paces.set(id, { title: title || was?.title || 'agent', minutes: minutes ?? was?.minutes ?? null, startedAt: null, isRunning: true, waited: 0, waiting: 0, waitingFrom: null, waitingMost: 0, hasToldWait: false, seenAt: null, told: 0 })
  if (paces.size <= KEPT_MAX) return
  for (const [key, p] of paces) {
    if (paces.size <= KEPT_MAX) break
    if (!p.isRunning) paces.delete(key)
  }
}

export function paceStarted(id: string, at: number): void {
  const p = paces.get(id)
  if (p !== undefined && p.startedAt === null) p.startedAt = at
}

export function paceEnds(id: string): void {
  const p = paces.get(id)
  if (p !== undefined) p.isRunning = false
}

const NAP = /(?:^|[\s;&|({`])(?:sleep\s+["']?(\d+(?:\.\d+)?)?([smhd])?|Start-Sleep\b(?:\s+-s(?:econds)?)?(?:\s+(\d+(?:\.\d+)?))?)/gi
const FOLLOW = /(?:^|[\s;&|({])tail\s+(?:-\S+\s+(?:\+?\d+\s+)?)*(?:-\w*f\w*|--follow\S*)(?:\s|$)|\bGet-Content\b[^|;]*\s-Wait\b/i
/** A shell loop's `do` and `done`, where a command begins; PowerShell's loop words. */
const DO = /(?:^|[;&|\n({])\s*(do|done)(?=[\s;)}|&]|$)/g
const PS_LOOP = /(?:^|[\s;&|({])(?:while|until|for|foreach|do)\b/i
const UNIT: Readonly<Record<string, number>> = { s: 1, m: 60, h: 3600, d: 86_400 }

/** The command with what it only writes or says taken out: a heredoc's body and quoted words, but for a line given to a shell (`bash -c "..."`) and a plain value (`sleep "5"`). */
const bare = (command: string): string =>
  command
    .replace(/<<-?\s*(['"]?)(\w+)\1([^\n]*)\n(?:[\s\S]*?\n)??[ \t]*\2(?=\s|$)/g, '$3')
    .replace(/"((?:\\.|[^"\\])*)"|'([^']*)'/g, (all: string, double: string | undefined, single: string | undefined, at: number, whole: string) => {
      const inner = double ?? single ?? ''
      return /^[\w.$]*$/.test(inner) || /\s-(?:\w*c|Command)\s+$/i.test(whole.slice(Math.max(0, at - 20), at)) ? ` ${inner} ` : "''"
    })

/** Whether the loop it stands in, if any, is still open at `end`. */
function isInLoop(command: string, end: number, isPowerShell: boolean): boolean {
  const before = command.slice(0, end)
  if (isPowerShell) return PS_LOOP.test(before)
  let depth = 0
  for (const m of before.matchAll(DO)) depth = Math.max(0, depth + (m[1] === 'do' ? 1 : -1))
  return depth > 0
}

/** The command without its last part, when that goes on in the background (`...; npm start &`, `(...) &`, `while ...; done &`). */
function inFront(command: string): string {
  const m = /(?:^|[^&])(&\s*)$/.exec(command)
  if (m === null) return command
  const kept = command.slice(0, command.length - m[1]!.length).trimEnd()
  if (/[)}]$/.test(kept)) {
    let depth = 0
    for (let i = kept.length - 1; i >= 0; i--) {
      if (')}'.includes(kept[i]!)) depth++
      else if ('({'.includes(kept[i]!) && --depth === 0) return kept.slice(0, i)
    }
    return kept
  }
  if (/(?:^|[;&|\n\s])done$/.test(kept)) {
    let depth = 0
    for (const d of [...kept.matchAll(DO)].reverse()) {
      depth += d[1] === 'done' ? 1 : -1
      if (depth === 0) return kept.slice(0, Math.max(0, ...[...kept.slice(0, d.index).matchAll(/(?:^|[;&|\n({\s])(?:while|until|for)\b/g)].map(l => l.index)))
    }
    return kept
  }
  return kept.replace(/[^;&|\n]*$/, '')
}

/**
 * How much of a call's time is only waiting for something else, at the most, in ms: all of it (Infinity) for a loop that
 * sleeps, a followed file, a blocking look at a task; for a long sleep beside other work (`sleep 30 && npm test`) the
 * sleep's own length; 0: it is no wait.
 */
export function waitOf(tool: string, input: Readonly<Record<string, unknown>>): number {
  if (tool === 'TaskOutput') return input.block !== false ? Infinity : 0
  if (tool !== 'Bash' && tool !== 'PowerShell') return 0
  // In the background it holds nobody up. (A command this long is a script being written, not a look at a log.)
  if (input.run_in_background === true || typeof input.command !== 'string' || input.command.length > COMMAND_MAX || !/sleep|tail|-wait/i.test(input.command)) return 0
  const command = inFront(bare(input.command))
  if (FOLLOW.test(command)) return Infinity
  let naps = 0
  for (const n of command.matchAll(NAP)) {
    if (isInLoop(command, n.index + 1, tool === 'PowerShell')) return Infinity
    const seconds = Number(n[1] ?? n[3] ?? 0) * (UNIT[(n[2] ?? 's').toLowerCase()] ?? 1)
    if (seconds >= NAP_S) naps += seconds * 1000
  }
  return naps
}

/** Whether waiting is all a call is for: a sleep with work after it is not. */
export const isWait = (tool: string, input: Readonly<Record<string, unknown>>): boolean => {
  const ms = waitOf(tool, input)
  return ms === Infinity || (ms > 0 && /^\s*(?:Start-)?sleep\b/i.test(String(input.command)))
}

/** A waiting call begins. When, the clock says behind it (`waitFrom`): no call stands still for the clock. */
export function waitStarts(p: Pace, most: number): void {
  p.waiting++
  p.waitingMost = Math.max(p.waitingMost, most)
}

export function waitFrom(p: Pace, at: number): void {
  if (p.waiting > 0 && p.waitingFrom === null) p.waitingFrom = at
}

export function waitEnds(p: Pace, at: number | undefined): void {
  p.waiting = Math.max(0, p.waiting - 1)
  if (p.waiting > 0) return
  if (p.waitingFrom !== null && at !== undefined) p.waited += Math.min(p.waitingMost, Math.max(0, at - p.waitingFrom))
  p.waitingFrom = null
  p.waitingMost = 0
}

/** The plan came again: an agent at work has the minutes its task has now, and is told of them anew. */
export function replanned(minutesOf: (title: string) => number | undefined): void {
  for (const p of paces.values()) {
    const minutes = p.isRunning ? minutesOf(p.title) : undefined
    if (minutes === undefined || minutes === p.minutes) continue
    p.minutes = minutes
    p.told = 0
  }
}

/** Its waiting so far, the wait under way with it. */
const waitedBy = (p: Pace, now: number): number => p.waited + (p.waitingFrom === null ? 0 : Math.min(p.waitingMost, Math.max(0, now - p.waitingFrom)))
/** Its time at work in this run: the waiting taken off. */
export const workedBy = (p: Pace, now: number): number => (p.startedAt === null ? 0 : Math.max(0, now - p.startedAt - waitedBy(p, now)))
export const isOverPlan = (p: Pace, now: number): boolean => p.minutes !== null && workedBy(p, now) >= p.minutes * 60_000

const mins = (ms: number): number => Math.round(ms / 60_000)

const HAND_OVER =
  'First do whatever does not need the result. When nothing is left, end your run with your report: what is done, then a line `LEFT TO RUN:` with the exact command, or `WAITING FOR:` with what runs on by itself, its log and how to read it (a background command of yours may stop when your run ends: leave that as `LEFT TO RUN`). The lead runs or watches it, which costs nothing, and continues you with the result.'

export const waitNote = (p: Pace): string =>
  `[houseflow] You have spent ${mins(p.waited)} minutes of this run only waiting. Every look at a log reads your whole context again. ${HAND_OVER} After ${mins(WAIT_STOP_MS)} minutes in all, waiting calls are refused.`

export const waitRefusal = (p: Pace): string =>
  `[houseflow] Not run: you have spent ${mins(p.waited)} minutes of this run only waiting, and more waiting is the lead's. ${HAND_OVER} One look without a sleep or a loop still goes through.`

/** What an agent past its planned time is told: once past it, and once at twice; null: nothing new. */
export function planNote(p: Pace, now: number): string | null {
  if (p.minutes === null || p.startedAt === null || p.told === 2) return null
  const share = workedBy(p, now) / (p.minutes * 60_000)
  const told = share >= 2 ? 2 : share >= 1 ? 1 : 0
  if (told <= p.told) return null
  p.told = told
  const so = `[houseflow] This task was planned at ${p.minutes} minutes and you have worked ${mins(workedBy(p, now))} (waiting not counted).`
  return told === 1
    ? `${so} Finish the piece in hand, start no new one, then report: what is done, what is left, and what took longer. If the rest is short, finish it and say so.`
    : `${so} Stop at the next safe point, with nothing half written, and report now: what is done, what is left, and what took longer. The lead decides how it goes on.`
}

/** The time where the session runs, with its zone: a cloud machine's is seldom the user's. */
const clock = (ms: number): string => {
  const d = new Date(ms)
  const east = -d.getTimezoneOffset()
  const zone = east === 0 ? 'UTC' : `UTC${east < 0 ? '-' : '+'}${Math.floor(Math.abs(east) / 60)}${east % 60 === 0 ? '' : `:${String(Math.abs(east) % 60).padStart(2, '0')}`}`
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')} (${zone})`
}

/** What the lead reads beside a progress report's answer: the time by the clock, and the agents past their planned time. */
export function leadNote(now: number, startedAt: number | undefined): string {
  const over = [...paces.values()].filter(p => p.isRunning && isOverPlan(p, now) && now - (p.seenAt ?? p.startedAt ?? now) < LOST_MS)
  const said = over.map(p => `"${p.title}" has worked ${mins(workedBy(p, now))} of ${p.minutes} planned minutes${waitedBy(p, now) >= 60_000 ? ` and waited ${mins(waitedBy(p, now))} more` : ''}`)
  return [
    `[houseflow] It is ${clock(now)}${startedAt === undefined ? '' : `, ${mins(now - startedAt)} minutes into this job`} (use these times in notes, don't guess them).`,
    ...(said.length > 0 ? [`Past their planned time: ${said.join('; ')}. For each, decide: let it finish, take what it has, or stop it.`] : []),
  ].join(' ')
}
