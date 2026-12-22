// Budget: the plan-aware budget, wired. The pure part (budget.ts) turns the account's usage windows
// into dials; this file reads them at the three moments they may move and delivers them:
//  - tool.call: the budget line (and the advice) appended to the answer of the progress tool, at a new houseflow
//    job and whenever the dials changed since it was last said. It wraps savvy's own tool, which it never edits:
//    a shared tool.call handler is outside savvy's own handler and sees its answer.
//  - agent.spawn: past 92% of the 5-hour window a new agent is refused; a new agent on Fable is refused until the
//    user says yes (the lead retries with HOUSEFLOW_FABLE_OK=1 on a line of its own in the prompt), or is started on Opus and the
//    transcript says so. Order 78: the innermost spawn hook.
//  - /houseflow-budget: the readings, the dials and why, read only.
//  - The user is told when the dials move (a toast, `noticeOf`): at a progress call, a spawn, and whenever
//    the engine's session.measure says a rate-limit window moved, in a houseflow job or not. What was last said is
//    kept in module memory, one per session (a reload or a new session starts again from the plan's start).
//  - Past the 5-hour stop the user may say "go on anyway": the lead's retry with HOUSEFLOW_GO_ON=1 on a line of its own in the prompt,
//    after a stop refused in the same window, lifts the stop until that window resets (module memory, this session).
// The hysteresis state is kept in the store, one key per plan (budget.state.<plan>), written only from a progress
// call or a spawn and only when it changed: never at session start, never by the command. Every engine call is
// caught; a failure falls back to the plan's start positions.

import { atom, read } from 'claude-code'
import type { EngineInterface, On, PluginOptions } from 'claude-code'

import type { In, Next } from '../shared'
import { LEAD_TAIL, STATE_KEY, YES_WINDOW_MS, askAgainText, askText, budgetOf, budgetReport, exemptOf, goOnNote, hasAnyMarker, hasFableOk, hasGoOn, isSameWindow, isStateChanged, noticeKeyOf, noticeOf, opusNote, planOf, spawnRuleOf, stateOf, stopAgainText, stopText, withoutMarker } from './budget'
import type { Budget, BudgetOptions, BudgetState, NoticeMemory, RateLimit } from './budget'

const PROGRESS = 'mcp__houseflow__progress'
/** The most notes waiting for the next progress answer. */
const PENDING_MAX = 3

/** savvy's flow, read only: its `startedAt` names the houseflow job. */
const savvyFlow = atom({ plugin: 'houseflow', key: 'savvy.flow' } as const, null)

let opts: BudgetOptions = { plan: 'auto', adjust: true, fableWhenTight: 'ask', boost: true }
/** Fable denials waiting for the user's yes: normalized description to the time of the deny. */
const asked = new Map<string, number>()
/** Notes for the lead's next progress answer. */
let pending: string[] = []
/** The dials' signature last said in a progress answer. */
let lastSaid: string | null = null
/** savvy's `startedAt` last seen. */
let lastJob: number | null = null
/** What the user was last told of the dials (noticeOf). */
let toldUser: NoticeMemory | null = null
/** The 5-hour window (its `resetsAt`) in which a stop was last refused. */
let stopRefused: number | null = null
/** The 5-hour window the user's "go on anyway" lifted the stop for. */
let goOnUntil: number | null = null
/** A change of the dials held by the gap, waiting to be said: any measurement then looks again. */
let isHeld = false
/** How long the user's toasts stay. */
const TOAST_MS = 12_000

function forget(): void {
  asked.clear()
  pending = []
  lastSaid = null
  lastJob = null
  toldUser = null
  isHeld = false
  stopRefused = null
  goOnUntil = null
}

/** A line for the user: a toast over the transcript. Never throws. */
function tellUser($: EngineInterface, text: string): void {
  try {
    $.ui.toast(text, { timeoutMs: TOAST_MS })
  } catch {
    // Not shown; nothing else depends on it.
  }
}

/** The user told when the dials moved since they were last told (noticeOf decides). */
function announce($: EngineInterface, b: Budget, now: number | null): void {
  if (now === null) return
  const { text, memory } = noticeOf(b, toldUser, now)
  toldUser = memory
  isHeld = text === null && b.week !== null && memory !== null && memory.key !== noticeKeyOf(b)
  if (text !== null) tellUser($, text)
}

export function setup(options: PluginOptions): void {
  const plan = options.plan
  opts = {
    plan: plan === 'ultra' || plan === 'max' || plan === 'pro' ? plan : 'auto',
    adjust: options.adjust !== 'off',
    fableWhenTight: options.fable === 'opus' ? 'opus' : 'ask',
    boost: options.boost !== 'off',
  }
  // A load starts with nothing remembered (the module may outlive a reload).
  forget()
}

/** Local HH:MM. */
function localClock(ms: number): string {
  if (!Number.isFinite(ms)) return '?'
  const d = new Date(ms)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

/** A description as the yes is keyed: lower case, whitespace collapsed. */
const keyOf = (description: unknown): string => (typeof description === 'string' ? description.replace(/\s+/g, ' ').trim().toLowerCase() : '')

function queue(note: string): void {
  pending.push(note)
  if (pending.length > PENDING_MAX) pending = pending.slice(-PENDING_MAX)
}

/**
 * The budget now. `isWrite`: keep the state when it changed (never from the command or a measurement). `pushed`: the
 * windows session.measure carried, instead of asking the engine again.
 */
async function evaluate($: EngineInterface, isNewJob: boolean, isWrite: boolean, pushed?: unknown): Promise<{ b: Budget; prev: BudgetState | null; now: number | null }> {
  let now: number | null = null
  try {
    const t = await $.clock.now()
    now = typeof t === 'number' && Number.isFinite(t) ? t : null
  } catch {
    now = null
  }
  let usage: unknown = null
  if (pushed === undefined) {
    try {
      usage = await $.session.usage()
    } catch {
      usage = null
    }
  }
  const reported = pushed !== undefined ? pushed : (usage as { rateLimits?: unknown } | null)?.rateLimits
  // No clock: no reading can be judged, so the plan's start.
  const limits = now !== null && Array.isArray(reported) ? (reported as RateLimit[]) : null
  const plan = planOf(limits, opts.plan).plan
  let kept: unknown = null
  try {
    kept = await $.store.get(STATE_KEY + plan)
  } catch {
    kept = null
  }
  const prev = stateOf(kept)
  const b = budgetOf({ limits, now: now ?? 0, options: opts, prev, isNewJob, clockText: localClock })
  if (isWrite && isStateChanged(prev, b.state)) {
    try {
      await $.store.set(STATE_KEY + plan, b.state)
    } catch {
      // Not kept: the next evaluation reads the old state again.
    }
  }
  return { b, prev, now }
}

/** The plan's start positions, when nothing can be read. */
const startOnly = (): Budget => budgetOf({ limits: null, now: 0, options: opts, clockText: localClock })

/** savvy's job start, or null. */
async function jobOf($: EngineInterface): Promise<number | null> {
  try {
    const raw = (await read($, savvyFlow)) as unknown
    const flow = raw !== null && typeof raw === 'object' && 'shape' in raw && 'value' in raw ? (raw as { value: unknown }).value : raw
    const at = (flow as { startedAt?: unknown } | null)?.startedAt
    return typeof at === 'number' ? at : null
  } catch {
    return null
  }
}

async function houseflowBudget($: EngineInterface): Promise<{ text: string }> {
  try {
    const { b, prev } = await evaluate($, false, false)
    return { text: budgetReport(b, prev, opts) }
  } catch {
    return { text: budgetReport(startOnly(), null, opts) }
  }
}

export function own(on: On): void {
  on('command.run', { command: 'houseflow-budget' }, async ($, _e) => houseflowBudget($))
}

export async function sessionStart($: EngineInterface, e: In<'session.start'>, next: Next<'session.start'>) {
  try {
    await $.command.register({ name: 'houseflow-budget', description: 'The budget: the usage readings, the dials houseflow follows and why (changes nothing)' })
  } catch {
    // The command is missing this session; the rest of the budget still works.
  }
  forget()
  return next(e)
}

/**
 * A rate-limit window moved (the engine pushes it, in a job or not): the user told if the dials moved. Read
 * only: the hysteresis state is still written only from a progress call or a spawn.
 */
export async function sessionMeasure($: EngineInterface, e: In<'session.measure'>, next: Next<'session.measure'>) {
  const m = e as unknown as { changed?: unknown; rateLimits?: unknown }
  // A window moved, or a change held by the gap waits (a measurement also follows every main-loop turn).
  if (Array.isArray(m.changed) && (m.changed.includes('rateLimits') || isHeld)) {
    try {
      const { b, now } = await evaluate($, false, false, Array.isArray(m.rateLimits) ? m.rateLimits : [])
      announce($, b, now)
    } catch {
      // Nothing said; the next measurement or spawn looks again.
    }
  }
  return next(e)
}

type SpawnIn = { subagentType: string; description?: string; prompt?: string; model?: string; fork?: boolean; tool_use_id?: string; resume?: unknown; workflow?: unknown }

export async function agentSpawn($: EngineInterface, e: In<'agent.spawn'>, next: Next<'agent.spawn'>) {
  const input = e as unknown as SpawnIn
  // Resumes, workflow agents, user-started forks, reviewers (but a Pro one on Fable) and the scribe: no reading.
  if (exemptOf(input, opts.plan) !== null) return next(e)
  let b: Budget
  let now: number | null = null
  try {
    const r = await evaluate($, false, true)
    b = r.b
    now = r.now
    announce($, b, now)
  } catch {
    b = startOnly()
  }
  const description = typeof input.description === 'string' ? input.description : ''
  const prompt = typeof input.prompt === 'string' ? input.prompt : ''
  const hasMarker = hasFableOk(prompt)
  // The 5-hour stop, and the user's "go on anyway" through it (keyed on the window's reset time).
  let isLifted = false
  if (spawnRuleOf(b, input) === 'stop') {
    const window = b.five?.resetsAt ?? null
    if (window !== null && goOnUntil !== null && isSameWindow(goOnUntil, window)) isLifted = true
    else if (window !== null && hasGoOn(prompt) && stopRefused !== null && isSameWindow(stopRefused, window)) {
      goOnUntil = window
      isLifted = true
      tellUser($, goOnNote(b))
    } else {
      // Only a spawn without the marker arms it, so a marker refused here can't be sent again
      // with no user's turn between.
      if (window !== null && !hasGoOn(prompt)) stopRefused = window
      return { deny: hasGoOn(prompt) ? stopAgainText(b) : stopText(b) }
    }
  }
  const rule = spawnRuleOf(b, input, isLifted)
  if (rule === 'ask') {
    const key = keyOf(description)
    const at = asked.get(key)
    const isYes = hasMarker && at !== undefined && (now === null || now - at <= YES_WINDOW_MS)
    if (isYes) {
      const started = await next({ ...e, prompt: withoutMarker(prompt) })
      // The yes is spent only by a spawn that really started (a limit refusal keeps it for the retry).
      if (started.deny === undefined) asked.delete(key)
      return started
    }
    asked.set(key, now ?? 0)
    return { deny: hasMarker ? askAgainText(b, description) : askText(b, description) }
  }
  if (rule === 'opus') {
    const started = await next({ ...e, model: 'opus', prompt: withoutMarker(prompt) })
    if (started.deny === undefined) {
      const ranOn = typeof (started as { model?: unknown }).model === 'string' ? String((started as { model?: unknown }).model) : 'opus'
      const note = opusNote(b, description, ranOn)
      try {
        $.ui.log(note)
      } catch {
        // The lead's copy below still says it.
      }
      queue(note + LEAD_TAIL)
    }
    return started
  }
  return next(hasAnyMarker(prompt) ? { ...e, prompt: withoutMarker(prompt) } : e)
}

export async function toolCall($: EngineInterface, e: In<'tool.call'>, next: Next<'tool.call'>) {
  const call = e as unknown as { tool?: unknown; agentId?: unknown; finished?: unknown }
  if (call.tool !== PROGRESS || (typeof call.agentId === 'string' && call.agentId !== '')) return next(e)
  const answer = await next(e)
  const got = answer as { deny?: unknown; result?: unknown }
  if (got.deny !== undefined || typeof got.result !== 'string' || got.result.startsWith('ignored')) return answer
  const job = await jobOf($)
  const isNewJob = job !== null && job !== lastJob
  if (job !== null) lastJob = job
  let b: Budget | null = null
  try {
    const r = await evaluate($, isNewJob, true)
    b = r.b
    announce($, b, r.now)
  } catch {
    b = null
  }
  const isSaid = b !== null && (isNewJob || b.signature !== lastSaid) && call.finished !== true
  if (isSaid && b !== null) lastSaid = b.signature
  const extra = [...(isSaid && b !== null ? [b.line, ...b.advice] : []), ...pending.splice(0)]
  if (extra.length === 0) return answer
  return { ...answer, result: `${got.result}\n\n${extra.join('\n')}` } as typeof answer
}
