// Budget: the plan-aware budget, the pure part. It turns the account's usage windows (the engine's
// `rateLimits`), the time, the options, the state kept from the last evaluation and whether a new houseflow
// job just started into the resolved plan, the week and 5-hour readings, five dials (extras, effort,
// Fable, agents at once, 5-hour pacing) plus the late-week boost, the reasons, the budget line Claude reads and the
// state to keep. No engine here: register.ts reads, writes and enforces.
//
// Week headroom is the share of the week left over the share of time left: 1 is on pace, under 1 runs fast. The
// band moves down whenever it is evaluated, and up only at a new job, after 6 h without an evaluation, at a new week
// or a plan change (hysteresis: the two thresholds differ, so a reading near one does not flap).

import { waysToSet } from '../configure'
import { isFableModel, tierOf } from '../savvy/roles'
import { span } from '../span'

export type Plan = 'ultra' | 'max' | 'pro'
export type BudgetOptions = { plan: 'auto' | Plan; adjust: boolean; fableWhenTight: 'ask' | 'opus'; boost: boolean }
export type RateLimit = { kind: string; percentUsed: number; resetsAt?: string }
/** Best first. */
export type Band = 'surplus' | 'pace' | 'mild' | 'tight' | 'floor'
export type Extras = 'free' | 'trimmed' | 'needed'
export type Effort = 'higher' | 'default'
export type FableDial = 'full' | 'limited' | 'ask' | 'opus'
export type Pacing = 'off' | 'hold' | 'stop'
export type Dials = { extras: Extras; effort: Effort; fable: FableDial; agents: number; pacing: Pacing; boost: boolean }
export type WeekReading = { used: number; left: number; timeLeft: number; headroom: number; resetsAt: number; resetsIn: number }
export type FiveReading = { used: number; resetsAt: number; resetsIn: number }
export type BudgetState = { v: 1; plan: Plan; band: Band; weekResetsAt: number; at: number }
export type BudgetIn = {
  limits: readonly RateLimit[] | null | undefined
  now: number
  options: BudgetOptions
  prev?: BudgetState | null
  /** A new houseflow job started (the caller's reading). */
  isNewJob?: boolean
  /** Local HH:MM; default UTC HH:MM (tests). */
  clockText?: (ms: number) => string
}
export type Budget = {
  plan: Plan
  planFrom: 'set' | 'auto' | 'default'
  week: WeekReading | null
  five: FiveReading | null
  /** A five_hour entry exists (pacing armed), usable or not. */
  hasFive: boolean
  /** Why the week's dials sit at the plan start; null when the week is read. */
  baseline: string | null
  /** Null on baseline. */
  band: Band | null
  start: Dials
  dials: Dials
  reasons: Partial<Record<'plan' | 'week' | 'five' | keyof Dials, string>>
  /** One sentence per dial below full, in dial order. */
  advice: string[]
  line: string
  /** `${plan}|${extras}|${effort}|${fable}|${agents}|${pacing}|${boost}|${baseline !== null}` */
  signature: string
  /** Null on baseline with no prev; prev itself on baseline with one. */
  state: BudgetState | null
  /** The clock the times were written with (BudgetIn's), so stopText and budgetReport write the same times. */
  clockText: (ms: number) => string
}

const MIN = 60_000
const H = 60 * MIN
const D = 24 * H

/** The weekly window. */
export const WEEK_MS = 7 * D
/** Time left is clamped to at least this (no division blow-up near the reset). */
export const TIME_LEFT_MIN_MS = H
/** A week `resetsAt` more than 7 d + this ahead is invalid; two readings whose `resetsAt` differ by more are different weeks. */
export const WEEK_SLACK_MS = H
/** A 5-hour `resetsAt` further ahead than this is invalid. */
export const FIVE_MS = 5 * H + 10 * MIN
/** Move down to the band named when headroom falls under its figure. */
export const DOWN: Readonly<Record<'pace' | 'mild' | 'tight' | 'floor', number>> = { pace: 1.3, mild: 0.9, tight: 0.75, floor: 0.55 }
/** Move up to the band named only when headroom is at least its figure, and only when rising is allowed. */
export const UP: Readonly<Record<'tight' | 'mild' | 'pace' | 'surplus', number>> = { tight: 0.65, mild: 0.85, pace: 1.0, surplus: 1.5 }
/** The absolute floor: this % left or less is the floor. */
export const FLOOR_LEFT = 12
/** The % left needed to leave the floor. */
export const FLOOR_UP_LEFT = 15
/** In the last this-much before the weekly reset the % left floor is off; the band comes from headroom alone. */
export const FLOOR_LEFT_LAST_MS = 24 * H
/** No evaluation for this long counts as a new sitting (rising allowed). */
export const RISE_IDLE_MS = 6 * H
/** The boost only this close to the weekly reset. */
export const BOOST_WITHIN_MS = 48 * H
/** 5-hour % used: agents to 2; agents to 1 and no new batch; stop new agents. */
export const FIVE_TWO = 60
export const FIVE_HOLD = 80
export const FIVE_STOP = 92
/** Agents-at-once advice at the start by plan. */
export const AGENTS_START: Readonly<Record<Plan, number>> = { ultra: 4, max: 3, pro: 2 }
/** The most agents at once the advice gives (Ultra's start; the boost lifts Ultra and Max to it). */
export const AGENTS_MAX = 4
/** The store keys, one per plan: STATE_KEY + plan. */
export const STATE_KEY = 'budget.state.'
/** With nothing moved, the state is written again at most this often. */
export const STATE_EVERY_MS = H
/** A Fable deny for a description waits this long for the retry with the yes marker. */
export const YES_WINDOW_MS = 2 * H
/** The user's yes, as the lead writes it on a line of its own in the prompt of the retried spawn. */
export const FABLE_OK = 'HOUSEFLOW_FABLE_OK=1'
/**
 * The user's "go on anyway" past the 5-hour stop, as the lead writes it in the prompt of the retried spawn.
 * Honoured only after a stop was refused in the same window; it then lifts the stop until that window resets.
 */
export const GO_ON = 'HOUSEFLOW_GO_ON=1'
/** Two 5-hour readings whose `resetsAt` differ by less than this are the same window (windows are 5 h apart). */
export const SAME_WINDOW_MS = 30 * MIN
/** The user's budget notices are at least this far apart, except the 5-hour stop, said at once. */
export const NOTICE_GAP_MS = 10 * MIN

const PLANS: readonly Plan[] = ['ultra', 'max', 'pro']
const BANDS: readonly Band[] = ['surplus', 'pace', 'mild', 'tight', 'floor']
const EXTRAS: readonly Extras[] = ['free', 'trimmed', 'needed']
const EFFORTS: readonly Effort[] = ['higher', 'default']
const FABLE_RANK: Readonly<Record<FableDial, number>> = { full: 0, limited: 1, ask: 2, opus: 2 }
const SEP = ' · '

const PLAN_NAME: Readonly<Record<Plan, string>> = { ultra: 'Ultra', max: 'Max', pro: 'Pro' }
const EXTRAS_WORD: Readonly<Record<Extras, string>> = { free: 'free', trimmed: 'trimmed', needed: 'when needed' }
const FABLE_WORD: Readonly<Record<FableDial, string>> = { full: 'full', limited: 'limited', ask: 'ask first', opus: 'Opus instead' }

/** Each band's positions for the week dials (`tight` Fable means ask or opus, by the option). */
const BAND_POS: Readonly<Record<Band, { extras: Extras; effort: Effort; fable: 'full' | 'limited' | 'tight' }>> = {
  surplus: { extras: 'free', effort: 'higher', fable: 'full' },
  pace: { extras: 'free', effort: 'higher', fable: 'full' },
  mild: { extras: 'trimmed', effort: 'higher', fable: 'full' },
  tight: { extras: 'needed', effort: 'default', fable: 'limited' },
  floor: { extras: 'needed', effort: 'default', fable: 'tight' },
}

/** The advice after the line: one sentence per dial below full. */
export const ADVICE = {
  extrasTrimmed: 'Extras trimmed: no second review and no tester on small jobs, one designer polish round; scout as usual.',
  extrasNeeded: 'Extras only when needed: one review per change, a tester only for what a person will see, no polish rounds; scout as usual.',
  effortDefault: 'Effort: when unsure, take the default level, not the higher one (never lower reviewer, debugger or security).',
  fableLimited: 'Fable only for the critical release review and a third attempt.',
  fableAsk: 'Fable needs the user first: a new agent on Fable is refused until they say yes (never a reviewer, except one on Fable on the Pro plan).',
  fableOpus: 'Fable cases run on Opus: a new agent on Fable starts on Opus and the transcript says so (never a reviewer; on the Pro plan a reviewer on Fable asks first).',
  agents: (n: number): string => `At most ${n} agents at once.`,
  hold: (at: string): string => `5-hour window past 80%: finish the batch in hand; start no new batch before it resets at ${at}.`,
  stop: (at: string): string => `5-hour window past 92%: no new agents; finish, commit, and write a handoff with the reset time ${at}.`,
  boost: 'Late-week surplus until the reset: a second review or a polish round is welcome.',
} as const

/** What the copy of an Opus note queued for the lead ends with. */
export const LEAD_TAIL = ' Tell the user in one line.'

const utcClock = (ms: number): string => (Number.isFinite(ms) ? new Date(ms).toISOString().slice(11, 16) : '?')
const clamp = (x: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, x))
const isNum = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x)
const timeOf = (iso: unknown): number => (typeof iso === 'string' && iso !== '' ? Date.parse(iso) : NaN)
const entriesOf = (limits: readonly RateLimit[] | null | undefined): RateLimit[] =>
  Array.isArray(limits) ? limits.filter((l): l is RateLimit => typeof l === 'object' && l !== null && typeof l.kind === 'string') : []

/** Headroom as the line says it: two decimals, or `10+`. */
export const headroomText = (h: number): string => (h >= 10 ? '10+' : h.toFixed(2))

/** The plan: set by hand, else a 5-hour window means Max, a weekly one alone Ultra. None: the plan can't be read, and Max's positions are the careful start. Pro is never auto. */
export function planOf(limits: readonly RateLimit[] | null | undefined, option: BudgetOptions['plan']): { plan: Plan; from: 'set' | 'auto' | 'default' } {
  if (option === 'ultra' || option === 'max' || option === 'pro') return { plan: option, from: 'set' }
  const list = entriesOf(limits)
  if (list.some(l => l.kind === 'five_hour')) return { plan: 'max', from: 'auto' }
  if (list.some(l => l.kind === 'seven_day')) return { plan: 'ultra', from: 'auto' }
  return { plan: 'max', from: 'default' }
}

/** Whether the % left floor counts: only while more than 24 h remain before the weekly reset. */
const isLeftFloorOn = (resetsIn: number): boolean => resetsIn > FLOOR_LEFT_LAST_MS

/** The band a reading moves down to. */
export function bandDown(h: number, left: number, resetsIn: number): Band {
  if ((isLeftFloorOn(resetsIn) && left <= FLOOR_LEFT) || h < DOWN.floor) return 'floor'
  if (h < DOWN.tight) return 'tight'
  if (h < DOWN.mild) return 'mild'
  if (h < DOWN.pace) return 'pace'
  return 'surplus'
}

/** The band a reading may rise to (never better than bandDown). */
export function bandUp(h: number, left: number, resetsIn: number): Band {
  if ((isLeftFloorOn(resetsIn) && left < FLOOR_UP_LEFT) || h < UP.tight) return 'floor'
  if (h < UP.mild) return 'tight'
  if (h < UP.pace) return 'mild'
  if (h < UP.surplus) return 'pace'
  return 'surplus'
}

const bandRank = (b: Band): number => BANDS.indexOf(b)
const tightFable = (o: BudgetOptions): FableDial => (o.fableWhenTight === 'opus' ? 'opus' : 'ask')

/** The plan's start positions. */
function startOf(plan: Plan, options: BudgetOptions): Dials {
  return { extras: 'free', effort: 'higher', fable: plan === 'pro' ? tightFable(options) : 'full', agents: AGENTS_START[plan], pacing: 'off', boost: false }
}

/** The leaner of two Fable positions; ask and opus rank alike, and which one is the option's. */
function leanerFable(a: FableDial, b: FableDial | 'tight', options: BudgetOptions): FableDial {
  const bb: FableDial = b === 'tight' ? tightFable(options) : b
  const rank = Math.max(FABLE_RANK[a], FABLE_RANK[bb])
  return rank === 0 ? 'full' : rank === 1 ? 'limited' : tightFable(options)
}

const leaner = <T>(order: readonly T[], a: T, b: T): T => (order.indexOf(a) >= order.indexOf(b) ? a : b)

/** The week's reading, or why it cannot be read. */
function weekOf(list: readonly RateLimit[], now: number): { week: WeekReading } | { why: string } {
  if (list.length === 0) return { why: 'no usage reading' }
  const w = list.find(l => l.kind === 'seven_day')
  if (w === undefined) return { why: 'no weekly window' }
  const resetsAt = timeOf(w.resetsAt)
  if (!Number.isFinite(resetsAt)) return { why: 'the week has no reset time' }
  if (resetsAt <= now) return { why: 'the week reading is stale' }
  if (resetsAt - now > WEEK_MS + WEEK_SLACK_MS || !isNum(w.percentUsed)) return { why: 'the week reading is not readable' }
  const used = clamp(w.percentUsed, 0, 100)
  const left = 100 - used
  const resetsIn = resetsAt - now
  const timeLeft = Math.min(1, Math.max(resetsIn, TIME_LEFT_MIN_MS) / WEEK_MS)
  return { week: { used, left, timeLeft, headroom: left / 100 / timeLeft, resetsAt, resetsIn } }
}

/** The 5-hour reading, or null when there is none usable. */
function fiveOf(list: readonly RateLimit[], now: number): FiveReading | null {
  const f = list.find(l => l.kind === 'five_hour')
  if (f === undefined || !isNum(f.percentUsed)) return null
  const resetsAt = timeOf(f.resetsAt)
  if (!Number.isFinite(resetsAt) || resetsAt <= now || resetsAt - now > FIVE_MS) return null
  return { used: clamp(f.percentUsed, 0, 100), resetsAt, resetsIn: resetsAt - now }
}

const pct = (x: number): string => `${Math.round(x)}%`

/** Whether a reading puts the 5-hour window at the "stop new agents" mark (living docs starts no scribe then). */
export function isFiveStop(limits: readonly RateLimit[] | null | undefined, now: number): boolean {
  const five = fiveOf(entriesOf(limits), now)
  return five !== null && five.used >= FIVE_STOP
}

/** Everything the budget says, from one reading. */
export function budgetOf(input: BudgetIn): Budget {
  const { now, options } = input
  const clock = input.clockText ?? utcClock
  const list = entriesOf(input.limits)
  const prev = input.prev ?? null
  const { plan, from } = planOf(input.limits, options.plan)
  const reasons: Budget['reasons'] = {}

  let planWhy = from === 'set' ? `${PLAN_NAME[plan]} (set in Options)`
    : from === 'auto' ? (plan === 'max' ? 'Max (auto: a 5-hour window is reported)' : 'Ultra (auto: only a weekly window is reported)')
    : "could not be read (auto: no usage window is reported), so the dials start from Max's positions"

  // ---- readings
  const read = weekOf(list, now)
  const week = 'week' in read ? read.week : null
  const baseline = 'why' in read ? read.why : null
  const hasFive = list.some(l => l.kind === 'five_hour')
  const five = fiveOf(list, now)

  // ---- the band, with hysteresis
  let band: Band | null = null
  let isHeld = false
  if (week !== null) {
    const down = bandDown(week.headroom, week.left, week.resetsIn)
    const up = bandUp(week.headroom, week.left, week.resetsIn)
    const isFresh = prev === null || prev.plan !== plan || Math.abs(week.resetsAt - prev.weekResetsAt) > WEEK_SLACK_MS
    if (isFresh || prev === null) band = down
    else {
      const mayRise = input.isNewJob === true || now - prev.at >= RISE_IDLE_MS
      if (bandRank(down) > bandRank(prev.band)) band = down
      else if (mayRise && bandRank(up) < bandRank(prev.band)) band = up
      else {
        band = prev.band
        isHeld = bandRank(down) < bandRank(band)
      }
    }
    if (prev !== null && prev.plan !== plan) planWhy += `; the plan changed from ${PLAN_NAME[prev.plan]} to ${PLAN_NAME[plan]}, so the week is read afresh`
    const isLeftFloor = band === 'floor' && isLeftFloorOn(week.resetsIn) && week.left <= FLOOR_LEFT
    reasons.week = `headroom ${headroomText(week.headroom)}: ${band}` + (isLeftFloor ? ` (${pct(week.left)} left, ${FLOOR_LEFT}% or less)` : '')
      + (isHeld ? ' (held: it rises only at a new job, after 6 h idle or after the weekly reset)' : '')
  } else reasons.week = `start positions: ${baseline}`
  reasons.plan = planWhy

  // ---- dials: the start, then the week, then the 5-hour window, then the boost
  const start = startOf(plan, options)
  const dials: Dials = { ...start }
  if (plan === 'pro') reasons.fable = 'Pro plan: every Fable run costs usage credits'
  if (options.adjust && week !== null && band !== null) {
    const pos = BAND_POS[band]
    // A held band is above its threshold now: it says held, not under.
    // A band reached by rising (bandUp) can sit above its down figure; it then names the figure
    // needed to rise one band further, so /houseflow-budget does not contradict itself.
    const downAt = band === 'mild' ? DOWN.mild : band === 'tight' ? DOWN.tight : DOWN.floor
    const upNext = band === 'mild' ? UP.pace : band === 'tight' ? UP.mild : UP.tight
    const why = isHeld ? `week ${band} (held until a new job, 6 h idle or the weekly reset)`
      : week.headroom >= downAt ? `week ${band} (headroom ${headroomText(week.headroom)}, under ${upNext.toFixed(2)} to rise further)`
      : `week ${band} (headroom under ${downAt.toFixed(2)})`
    const floorWhy = `week at the floor: ${pct(week.left)} left, headroom ${headroomText(week.headroom)}`
    dials.extras = leaner(EXTRAS, start.extras, pos.extras)
    dials.effort = leaner(EFFORTS, start.effort, pos.effort)
    dials.fable = leanerFable(start.fable, pos.fable, options)
    if (dials.extras !== 'free') reasons.extras = band === 'floor' ? floorWhy : why
    if (dials.effort !== 'higher') reasons.effort = band === 'floor' ? floorWhy : why
    if (plan !== 'pro' && dials.fable !== 'full') reasons.fable = band === 'floor' ? floorWhy : why
  }
  if (five !== null) {
    reasons.five = `5-hour window at ${pct(five.used)}, resets ${clock(five.resetsAt)}`
    dials.pacing = five.used >= FIVE_STOP ? 'stop' : five.used >= FIVE_HOLD ? 'hold' : 'off'
    dials.agents = five.used >= FIVE_HOLD ? 1 : five.used >= FIVE_TWO ? Math.min(start.agents, 2) : start.agents
    if (dials.agents < start.agents) reasons.agents = `5-hour window at ${pct(five.used)} (${five.used >= FIVE_HOLD ? FIVE_HOLD : FIVE_TWO}% or more)`
    if (dials.pacing !== 'off') reasons.pacing = `5-hour window at ${pct(five.used)} (${dials.pacing === 'stop' ? FIVE_STOP : FIVE_HOLD}% or more)`
  } else reasons.five = hasFive ? 'a 5-hour window is reported but not readable: no pacing' : 'no 5-hour window reported: no pacing'
  if (options.adjust && options.boost && week !== null && band === 'surplus' && week.resetsIn <= BOOST_WITHIN_MS) {
    dials.boost = true
    reasons.boost = `late-week surplus: headroom ${headroomText(week.headroom)}, the week resets in ${span(week.resetsIn)}`
    // Never Pro's agents; never past a filling 5-hour window.
    if (plan !== 'pro' && (five === null || five.used < FIVE_TWO) && dials.agents < AGENTS_MAX) {
      dials.agents = AGENTS_MAX
      reasons.agents = 'late-week boost'
    }
  }

  // ---- the advice and the line
  const fiveAt = five === null ? '?' : clock(five.resetsAt)
  const advice: string[] = []
  if (dials.extras === 'trimmed') advice.push(ADVICE.extrasTrimmed)
  if (dials.extras === 'needed') advice.push(ADVICE.extrasNeeded)
  if (dials.effort === 'default') advice.push(ADVICE.effortDefault)
  if (dials.fable === 'limited') advice.push(ADVICE.fableLimited)
  if (dials.fable === 'ask') advice.push(ADVICE.fableAsk)
  if (dials.fable === 'opus') advice.push(ADVICE.fableOpus)
  if (dials.agents < AGENTS_MAX) advice.push(ADVICE.agents(dials.agents))
  if (dials.pacing === 'hold') advice.push(ADVICE.hold(fiveAt))
  if (dials.pacing === 'stop') advice.push(ADVICE.stop(fiveAt))
  if (dials.boost) advice.push(ADVICE.boost)

  const parts = [`[houseflow] budget: ${PLAN_NAME[plan]}${from === 'set' ? ' (set)' : from === 'default' ? ' (plan not read)' : ''}`]
  parts.push(week !== null && band !== null ? `week ${headroomText(week.headroom)} (${band})` : `week ? (start positions: ${baseline})`)
  if (hasFive) parts.push(five !== null ? `5h ${Math.round(five.used)}% resets ${fiveAt}` : '5h ?')
  parts.push(`extras ${EXTRAS_WORD[dials.extras]}`, `effort ${dials.effort}`, `Fable ${FABLE_WORD[dials.fable]}`, `agents ${dials.agents}`)
  if (dials.pacing === 'hold') parts.push('no new batch')
  if (dials.pacing === 'stop') parts.push('stop new agents')
  if (dials.boost) parts.push('late-week boost')
  if (!options.adjust) parts.push('fixed (adjust off)')

  const signature = `${plan}|${dials.extras}|${dials.effort}|${dials.fable}|${dials.agents}|${dials.pacing}|${dials.boost}|${baseline !== null}`
  const state: BudgetState | null = week !== null && band !== null ? { v: 1, plan, band, weekResetsAt: week.resetsAt, at: now } : prev

  return { plan, planFrom: from, week, five, hasFive, baseline, band, start, dials, reasons, advice, line: parts.join(SEP), signature, state, clockText: clock }
}

/** A stored state, checked; anything else is null. */
export function stateOf(value: unknown): BudgetState | null {
  if (typeof value !== 'object' || value === null) return null
  const v = value as Record<string, unknown>
  if (v.v !== 1 || !PLANS.includes(v.plan as Plan) || !BANDS.includes(v.band as Band) || !isNum(v.weekResetsAt) || !isNum(v.at)) return null
  return { v: 1, plan: v.plan as Plan, band: v.band as Band, weekResetsAt: v.weekResetsAt, at: v.at }
}

/** Whether the state is worth writing: something moved, or an hour went by. */
export function isStateChanged(prev: BudgetState | null, next: BudgetState | null): boolean {
  if (next === null) return false
  if (prev === null) return true
  return prev.plan !== next.plan || prev.band !== next.band || prev.weekResetsAt !== next.weekResetsAt || next.at - prev.at >= STATE_EVERY_MS
}

/** A spawn asked to run on Fable: its model names it. Every agent of the plugin ships on another model. Never a fork. */
export function isFableSpawn(e: { subagentType: string; model?: string; fork?: boolean }): boolean {
  return e.fork !== true && isFableModel(e.model)
}

/**
 * Why a spawn passes the budget untouched (no reading at all), or null. `plan` is the Plan option:
 * on Pro a reviewer that would run on Fable is not exempt (it goes through the ask, see spawnRuleOf).
 */
export function exemptOf(e: { subagentType: string; tool_use_id?: string; resume?: unknown; workflow?: unknown; model?: string; fork?: boolean }, plan?: BudgetOptions['plan']): string | null {
  if (e.resume !== undefined && e.resume !== null) return 'resume'
  if (e.workflow !== undefined && e.workflow !== null) return 'workflow'
  if (e.tool_use_id === '') return 'user fork'
  const tier = tierOf(e.subagentType)
  if (tier === 'reviewer') return plan === 'pro' && isFableSpawn(e) ? null : 'reviewer'
  if (tier === 'scribe') return 'scribe'
  return null
}

export type SpawnRule = 'go' | 'stop' | 'ask' | 'opus'

/**
 * What the budget does with a spawn exemptOf did not let through: start it (`go`), refuse it at the 5-hour stop,
 * refuse it until the user says yes (`ask`), or start it on Opus. A reviewer on Fable on Pro
 * always asks, never stopped and never moved to Opus; any other reviewer goes.
 */
export function spawnRuleOf(b: Budget, e: { subagentType: string; model?: string; fork?: boolean }, isStopLifted = false): SpawnRule {
  const isFable = isFableSpawn(e)
  if (tierOf(e.subagentType) === 'reviewer') return isFable && b.plan === 'pro' ? 'ask' : 'go'
  // Past the user's "go on anyway" the stop is lifted, and the Fable rules below still apply.
  if (b.dials.pacing === 'stop' && !isStopLifted) return 'stop'
  if (!isFable) return 'go'
  if (b.dials.fable === 'ask') return 'ask'
  if (b.dials.fable === 'opus') return 'opus'
  return 'go'
}

/**
 * The go-on marker counts only on a line of its own, so a brief that merely mentions it
 * lifts nothing and keeps its words.
 */
export const hasGoOn = (prompt: string): boolean => prompt.split('\n').some(line => line.trim() === GO_ON)

/**
 * The Fable yes likewise only on a line of its own: a brief that only mentions it (houseflow's rules
 * quoted, say) keeps its words and is not taken for the user's yes.
 */
export const hasFableOk = (prompt: string): boolean => prompt.split('\n').some(line => line.trim() === FABLE_OK)

/** Whether a prompt carries any of the markers. */
export const hasAnyMarker = (prompt: string): boolean => hasFableOk(prompt) || hasGoOn(prompt)

/** The prompt without the markers (the Fable yes, the go-on); the same string when it has none. */
export function withoutMarker(prompt: string): string {
  if (!hasAnyMarker(prompt)) return prompt
  return prompt
    .split('\n')
    .filter(line => line.trim() !== GO_ON && line.trim() !== FABLE_OK)
    .join('\n')
    .trim()
}

/** Whether two 5-hour `resetsAt` name the same window. */
export const isSameWindow = (a: number, b: number): boolean => Math.abs(a - b) < SAME_WINDOW_MS

/** Why Fable is held back, for the texts: the plan first (Pro), else the week. */
function fableWhy(b: Budget): string {
  if (b.plan === 'pro') return 'Pro plan: every Fable run costs usage credits'
  if (b.band === 'floor' && b.week !== null) return `week at the floor: ${pct(b.week.left)} left, headroom ${headroomText(b.week.headroom)}`
  return b.reasons.fable ?? 'the week is tight'
}

export function askText(b: Budget, description: string): string {
  return `[houseflow] budget: not started. "${description}" would run on Fable, and the budget asks the user first (${fableWhy(b)}). Ask the user in one short message: which agent, why Fable (the houseflow case), and this reading. Only after their explicit yes, spawn it again with the same description and ${FABLE_OK} on a line of its own in the prompt (never in the description). If they say no, run it on Opus (model "opus") or drop it. Do not retry without their word.`
}

/** A marker with no earlier deny for this description. */
export function askAgainText(b: Budget, description: string): string {
  return `[houseflow] budget: not started yet. "${description}" would run on Fable, and the budget asks the user first (${fableWhy(b)}); each Fable start is checked once. If the user has already said yes to this agent on Fable, spawn it again now with the same description and ${FABLE_OK} on a line of its own in the prompt. If not, ask them first: which agent, why Fable, and this reading.`
}

export function stopText(b: Budget): string {
  const p = b.five === null ? '?' : String(Math.round(b.five.used))
  const at = b.five === null ? '?' : b.clockText(b.five.resetsAt)
  const inS = b.five === null ? '?' : span(b.five.resetsIn)
  return `[houseflow] budget: not started. The 5-hour limit is at ${p}% (resets ${at}, in ${inS}). Ask the user in one short message whether to go on anyway past the limit. Only after they say go on anyway, spawn it again with ${GO_ON} on a line of its own in the prompt (never in the description); the stop then stays lifted until the window resets. Until then start no new agents: let the running ones finish, commit what is accepted, write a short handoff (what is done, what is next, and that the window resets at ${at}), and tell the user. Continuing a parked agent, a reviewer and the docs agent still start (on the Pro plan a reviewer on Fable asks first).`
}

/** The go-on marker with no stop refused before it in this window. */
export function stopAgainText(b: Budget): string {
  const at = b.five === null ? '?' : b.clockText(b.five.resetsAt)
  return `[houseflow] budget: not started. The 5-hour stop is on (resets ${at}), and ${GO_ON} counts only after a stop was refused in this window and the user then said go on anyway. Ask the user first: the limit, the reset time and why the agent cannot wait. Only after they say go on anyway, spawn it again with ${GO_ON} on a line of its own in the prompt.`
}

/** What the user is told once when their "go on anyway" lifts the stop. */
export function goOnNote(b: Budget): string {
  const at = b.five === null ? '?' : b.clockText(b.five.resetsAt)
  return `[houseflow] budget: going on past the 5-hour limit until it resets at ${at} (your word)`
}

// ---------------------------------------------------------------- The user's notice when the dials move

/** What was last said to the user (module memory in register.ts, one per session). `at` null: recorded, not said. */
export type NoticeMemory = { key: string; at: number | null; weekResetsAt: number | null; fiveResetsAt: number | null }

/** The dials as the user's notice compares them (the line's signature without its baseline flag). */
export const noticeKeyOf = (b: Budget): string => `${b.plan}|${b.dials.extras}|${b.dials.effort}|${b.dials.fable}|${b.dials.agents}|${b.dials.pacing}|${b.dials.boost}`

const isAtStart = (b: Budget): boolean =>
  b.dials.extras === b.start.extras && b.dials.effort === b.start.effort && b.dials.fable === b.start.fable && b.dials.agents >= b.start.agents && b.dials.pacing === 'off' && !b.dials.boost

/** The notice for dials below (or above) the plan's start: the cause, then each dial that moved. */
function movedText(b: Budget): string {
  const clock = b.clockText
  const parts: string[] = []
  const w = b.week
  const isWeekDown = b.dials.extras !== b.start.extras || b.dials.effort !== b.start.effort || b.dials.fable !== b.start.fable
  if (w !== null && isWeekDown && b.band !== null) {
    const how = b.band === 'floor' ? 'week running low' : b.band === 'tight' ? 'week running fast' : 'week a little fast'
    parts.push(`${how} (${pct(w.left)} left, ${span(w.resetsIn)} to go)`)
  }
  if (b.five !== null && b.dials.pacing === 'stop') parts.push(`5-hour window past ${FIVE_STOP}%: new agents refused until ${clock(b.five.resetsAt)}`)
  else if (b.five !== null && b.dials.pacing === 'hold') parts.push(`5-hour window past ${FIVE_HOLD}%: no new batch until ${clock(b.five.resetsAt)}`)
  else if (b.five !== null && b.dials.agents < b.start.agents) parts.push(`5-hour window past ${FIVE_TWO}%`)
  if (b.dials.fable !== b.start.fable) parts.push(b.dials.fable === 'ask' ? 'Fable now asks first' : b.dials.fable === 'opus' ? 'Fable now runs on Opus' : b.dials.fable === 'limited' ? 'Fable only for the critical cases' : 'Fable free again')
  if (b.dials.extras !== b.start.extras) parts.push(b.dials.extras === 'trimmed' ? 'extras trimmed' : 'extras only when needed')
  if (b.dials.effort !== b.start.effort) parts.push('effort at the default level')
  if (b.dials.agents < b.start.agents) parts.push(`at most ${b.dials.agents} agent${b.dials.agents === 1 ? '' : 's'} at once`)
  if (b.dials.boost) parts.push(`late-week surplus: a second review or a polish round is welcome${b.dials.agents > b.start.agents ? `, up to ${b.dials.agents} agents at once` : ''}`)
  return `[houseflow] budget: ${parts.join(SEP)}`
}

/**
 * What the user is told when the dials move, and what to remember. Said only on a change from what was
 * last said, never twice for the same dials; at least NOTICE_GAP_MS apart (a change inside the gap is held, not
 * dropped: the memory keeps the last said, so a later look says it), except the 5-hour stop, said at once. The first
 * reading of a session compares with the plan's start: at the start nothing is said. With no readable week nothing
 * is said or remembered (the dials would fall back to the start positions and read as a false "back to full").
 */
export function noticeOf(b: Budget, was: NoticeMemory | null, now: number): { text: string | null; memory: NoticeMemory | null } {
  if (b.week === null) return { text: null, memory: was }
  const key = noticeKeyOf(b)
  const memory: NoticeMemory = { key, at: now, weekResetsAt: b.week.resetsAt, fiveResetsAt: b.five?.resetsAt ?? null }
  if (was === null) return isAtStart(b) ? { text: null, memory: { ...memory, at: null } } : { text: movedText(b), memory }
  if (was.key === key) return { text: null, memory: was }
  // The gap is skipped only on the way into the 5-hour stop (the pacing last said was not the stop).
  const isIntoStop = b.dials.pacing === 'stop' && was.key.split('|')[5] !== 'stop'
  if (was.at !== null && now - was.at < NOTICE_GAP_MS && !isIntoStop) return { text: null, memory: was }
  if (!isAtStart(b)) return { text: movedText(b), memory }
  const after = was.weekResetsAt !== null && was.weekResetsAt <= now ? ' after the weekly reset' : was.fiveResetsAt !== null && was.fiveResetsAt <= now ? ' after the 5-hour reset' : ''
  return { text: `[houseflow] budget: back to full${after}`, memory }
}

/** The transcript note after a Fable spawn was moved to Opus; `ranOn` is the model the engine answered. */
export function opusNote(b: Budget, description: string, ranOn: string): string {
  if (isFableModel(ranOn)) return `[houseflow] budget: "${description}" was moved to Opus, but the session's model setting kept it on ${ranOn}.`
  return `[houseflow] budget: "${description}" started on Opus instead of Fable (${fableWhy(b)}; Options → Budget → Fable when tight).`
}

const DIAL_WORD = (d: Dials): Record<'extras' | 'effort' | 'Fable' | 'agents' | 'pacing', string> => ({
  extras: EXTRAS_WORD[d.extras],
  effort: d.effort,
  Fable: FABLE_WORD[d.fable],
  agents: String(d.agents),
  pacing: d.pacing === 'hold' ? 'no new batch' : d.pacing === 'stop' ? 'stop new agents' : 'off',
})

const upFirst = (t: string): string => t.charAt(0).toUpperCase() + t.slice(1)

/** /houseflow-budget: the readings, the dials and why. Read only. */
export function budgetReport(b: Budget, prev: BudgetState | null, options: BudgetOptions): string {
  const clockText = b.clockText
  const out = ['[houseflow] budget (read only: changes nothing)']
  if (b.planFrom === 'default') out.push(`Plan: ${b.reasons.plan}. If you know yours (ultra, max or pro), set it, for example for Pro:`, '', ...waysToSet('budget_plan', 'pro'), '')
  else out.push(`Plan: ${b.reasons.plan ?? PLAN_NAME[b.plan]}. Set it in Options → Budget → Plan; Pro must be set by hand.`)
  if (b.week !== null) {
    const w = b.week
    out.push(`Week: ${pct(w.used)} used, ${pct(w.left)} left, ${pct(w.timeLeft * 100)} of the week left (resets in ${span(w.resetsIn)}). ${upFirst(b.reasons.week ?? `headroom ${headroomText(w.headroom)}: ${b.band}`)}.`)
  } else out.push(`Week: no usable reading (${b.baseline}): the dials sit at the plan start.`)
  if (b.five !== null) out.push(`5-hour: ${pct(b.five.used)} used, resets ${clockText(b.five.resetsAt)} (in ${span(b.five.resetsIn)}).`)
  else out.push(b.hasFive ? '5-hour: reported but not readable (no pacing).' : '5-hour: no window reported (no pacing).')
  if (prev !== null) out.push(`Kept: ${PLAN_NAME[prev.plan]}, ${prev.band}, last written ${clockText(prev.at)}.`)
  out.push('Dials:')
  const words = DIAL_WORD(b.dials)
  const why: Record<keyof typeof words, string | undefined> = { extras: b.reasons.extras, effort: b.reasons.effort, Fable: b.reasons.fable, agents: b.reasons.agents, pacing: b.reasons.pacing }
  for (const k of Object.keys(words) as (keyof typeof words)[]) {
    const r = why[k]
    out.push(r === undefined ? `  ${k.padEnd(7)} ${words[k]}` : `  ${k.padEnd(7)} ${words[k].padEnd(15)} ${r}`)
  }
  if (b.dials.boost) out.push(`  boost   on              ${b.reasons.boost ?? ''}`.trimEnd())
  const fableNow = b.dials.pacing === 'stop' ? 'refused (the 5-hour stop)' : b.dials.fable === 'ask' ? 'refused until you say yes' : b.dials.fable === 'opus' ? 'starts on Opus instead' : 'starts'
  out.push(`A new agent on Fable now: ${fableNow}. Past ${FIVE_STOP}% of the 5-hour window new agents are refused (reviewers, the docs agent and continued agents excepted) until you say go on anyway (Claude then retries with ${GO_ON} on a line of its own; lifted until that window resets).`)
  out.push(`Moves: down at ${DOWN.mild.toFixed(2)} / ${DOWN.tight.toFixed(2)} / ${DOWN.floor.toFixed(2)} or ${FLOOR_LEFT}% left (the % only while more than 24 h remain); up at ${UP.pace.toFixed(2)} / ${UP.mild.toFixed(2)} / ${UP.tight.toFixed(2)} and ${FLOOR_UP_LEFT}% left, only at a new job, after 6 h idle or after the weekly reset.`)
  out.push(`Options: adjust ${options.adjust ? 'on' : 'off'}, Fable when tight ${options.fableWhenTight}, late-week boost ${options.boost ? 'on' : 'off'}.`)
  return out.join('\n')
}
