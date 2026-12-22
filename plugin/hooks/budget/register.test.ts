// The budget wired to the engine: the line in the progress answer, the Fable ask and its yes, the Opus
// rewrite, the exemptions, the 5-hour stop, a refusal beneath, failing soft, and the state.
import { expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { On } from 'claude-code'

import { solo } from '../solo'
import { FABLE_OK, GO_ON, LEAD_TAIL, askAgainText, askText, budgetOf, goOnNote, opusNote, stopAgainText, stopText } from './budget'
import type { BudgetOptions, BudgetState, RateLimit } from './budget'

const MIN = 60_000
const H = 60 * MIN
const D = 24 * H
const NOW = Date.parse('2026-12-10T12:00:00Z')
const PROGRESS = 'mcp__houseflow__progress'
const START = { source: 'startup', cwd: 'C:\\work', surface: 'desktop', isInteractive: true }
const OPT: BudgetOptions = { plan: 'auto', adjust: true, fableWhenTight: 'ask', boost: true }

const iso = (ms: number): string => new Date(ms).toISOString()
const wk = (p: number, ahead: number): RateLimit => ({ kind: 'seven_day', percentUsed: p, resetsAt: iso(NOW + ahead) })
const fh = (p: number, ahead: number): RateLimit => ({ kind: 'five_hour', percentUsed: p, resetsAt: iso(NOW + ahead) })
/** The hook's own clock: local HH:MM. */
const local = (ms: number): string => `${String(new Date(ms).getHours()).padStart(2, '0')}:${String(new Date(ms).getMinutes()).padStart(2, '0')}`
/** The budget the hook should see for a reading. */
const expected = (limits: RateLimit[] | null, o: Partial<BudgetOptions> = {}, prev: BudgetState | null = null) => budgetOf({ limits, now: NOW, options: { ...OPT, ...o }, prev, clockText: local })

type Listed = { id: string; status: string }
type Spawned = { description: string; subagentType: string; model?: string; prompt: string }

/** The engine beneath the plugin: usage, store, spawns, the agent list, transcript lines. */
function world(on: On, o: { limits?: RateLimit[]; isUsageBroken?: boolean; isStoreBroken?: boolean } = {}) {
  const clock = mock.clock(on, { now: NOW })
  const w = { clock, limits: o.limits ?? ([] as RateLimit[]), store: {} as Record<string, unknown>, writes: [] as string[], spawned: [] as Spawned[], logs: [] as string[], toasts: [] as string[], list: [] as Listed[], ranOn: {} as Record<string, string> }
  const storeCheck = () => {
    if (o.isStoreBroken) throw new Error('store locked')
  }
  on('session.usage', () => {
    if (o.isUsageBroken) throw new Error('no usage')
    return { value: { startedAt: 0, context: { tokens: 0, window: 1_000_000, percent: 0 }, rateLimits: w.limits } } as never
  })
  on('session.id', () => ({ value: 'S1' }) as never)
  on('store.get', (_$, e) => (storeCheck(), { value: w.store[(e as { key: string }).key] }) as never)
  on('store.set', (_$, e) => {
    storeCheck()
    const key = (e as { key: string }).key
    w.writes.push(key)
    w.store[key] = (e as { value: unknown }).value
    return { value: undefined } as never
  })
  on('store.keys', () => (storeCheck(), { value: Object.keys(w.store) }) as never)
  on('store.delete', (_$, e) => {
    storeCheck()
    delete w.store[(e as { key: string }).key]
    return { value: undefined } as never
  })
  on('command.register', () => ({ value: undefined }) as never)
  on('ui.open', () => ({ value: { isPlaced: true } }) as never)
  on('ui.status', () => ({ value: undefined }) as never)
  on('ui.invalidate', () => ({ value: undefined }) as never)
  on('ui.log', (_$, e) => {
    w.logs.push((e as { text: string }).text)
    return { value: undefined } as never
  })
  on('ui.toast', (_$, e) => {
    w.toasts.push((e as { text: string }).text)
    return { value: undefined } as never
  })
  on('session.measure', (_$, e) => ({ changed: (e as { changed: unknown }).changed }) as never)
  on('agent.list', () => ({ value: w.list }) as never)
  on('agent.spawn', (_$, e) => {
    const call = e as unknown as Spawned & { resume?: { agentId?: string } }
    if (call.description === 'Refused') return { deny: 'not allowed' } as never
    w.spawned.push({ description: call.description, subagentType: call.subagentType, model: call.model, prompt: call.prompt })
    const id = call.resume?.agentId ?? String(call.description).toLowerCase().replace(/\W+/g, '-')
    return { model: w.ranOn[id] ?? (call.model === 'fable' ? 'claude-fable-5-2' : 'claude-opus-5-6'), agentId: id } as never
  })
  on('tool.call', () => ({ result: 'ok' }) as never)
  return w
}

/** A principal is asked for on Fable, unless `extra` says otherwise. */
const spawn = ($: Engine, description: string, subagentType: string, extra: Record<string, unknown> = {}) =>
  $.agent.spawn({ tool_use_id: `t-${description}`, prompt: 'Do the work', description, subagentType, provider: 'engine', parentModel: 'claude-opus-5-6', background: false, fork: false, ...(subagentType === 'houseflow:principal' ? { model: 'fable' } : {}), ...extra } as never)
const denied = (answer: unknown): string | undefined => (answer as { deny?: string }).deny
const progress = async ($: Engine, input: Record<string, unknown>): Promise<string> => String(((await $.tool.call({ tool: PROGRESS, ...input } as never)) as { result?: unknown }).result)
const block = (b: { line: string; advice: string[] }): string => [b.line, ...b.advice].join('\n')

// ---------------------------------------------------------------- 1. the line in the progress answer

test('the progress answer carries the budget line at a new job and when the dials move, never for a worker or at the end', { options: { ...solo('budget'), savvy: 'on' } }, async ($, on) => {
  const MILD = [fh(71, 80 * MIN), wk(40, 5 * D)]
  const w = world(on, { limits: MILD })
  const first = await progress($, { title: 'Job', phase: 'plan' })
  // savvy's own answer first, kept whole; then a blank line, the line and the advice.
  expect(first.startsWith('ok: ')).toBe(true)
  expect(first.endsWith(`\n\n${block(expected(MILD))}`)).toBe(true)
  expect(first).toContain('[houseflow] budget: Max · week 0.84 (mild) · 5h 71% resets ')
  // Nothing moved: nothing added.
  expect(await progress($, { done: 0 })).not.toContain('[houseflow] budget')
  // The week runs fast; a spawn reads it (a down move), and the next answer carries the new line.
  const TIGHT = [fh(71, 80 * MIN), wk(60, 4 * D)]
  w.limits = TIGHT
  expect(denied(await spawn($, 'Write the parser', 'houseflow:builder'))).toBeUndefined()
  const moved = await progress($, { done: 1 })
  expect(moved).toContain(`\n\n${block(expected(TIGHT))}`)
  expect(moved).toContain('(tight)')
  // A worker's own call is savvy's `ignored`, untouched.
  const worker = await progress($, { agentId: 'a1', done: 2 })
  expect(worker.startsWith('ignored')).toBe(true)
  expect(worker).not.toContain('[houseflow] budget')
  // The job's end says no line, even with the dials moved.
  w.limits = [fh(85, 80 * MIN), wk(60, 4 * D)]
  expect(await progress($, { finished: true })).not.toContain('[houseflow] budget:')
})

// ---------------------------------------------------------------- 2. the Fable ask and the user's yes

test('Pro: a principal on Fable is refused until the yes; the marker retry starts it, the marker stripped', { options: { ...solo('budget', { plan: 'pro' }), savvy: 'on' } }, async ($, on) => {
  const PRO = [fh(30, 3 * H), wk(20, 5 * D)]
  const w = world(on, { limits: PRO })
  const b = expected(PRO, { plan: 'pro' })
  expect(denied(await spawn($, 'Find the race', 'houseflow:principal'))).toBe(askText(b, 'Find the race'))
  expect(w.spawned).toEqual([])
  expect(denied(await spawn($, 'Find the race', 'houseflow:principal', { prompt: `Trace it\n${FABLE_OK}` }))).toBeUndefined()
  expect(w.spawned).toHaveLength(1)
  expect(w.spawned[0]!.prompt).toContain('Trace it')
  expect(w.spawned[0]!.prompt).not.toContain(FABLE_OK)
  expect(w.spawned[0]!.model).toBe('fable')
  // The yes is spent: the same description again asks again.
  expect(denied(await spawn($, 'Find the race', 'houseflow:principal', { prompt: `Again\n${FABLE_OK}` }))).toBe(askAgainText(b, 'Find the race'))
  // A marker on a description never refused is refused once, with the rule; the retry right after it starts.
  expect(denied(await spawn($, 'Map the  Screens', 'houseflow:principal', { prompt: `Map\n${FABLE_OK}` }))).toBe(askAgainText(b, 'Map the  Screens'))
  expect(denied(await spawn($, 'map the screens', 'houseflow:principal', { prompt: `Map\n${FABLE_OK}` }))).toBeUndefined()
  // Not on Fable: no ask, the principal with no model asked for included (it ships on Opus).
  expect(denied(await spawn($, 'Plan the core', 'houseflow:principal', { model: undefined }))).toBeUndefined()
  expect(denied(await spawn($, 'Write it', 'houseflow:builder'))).toBeUndefined()
})

// ---------------------------------------------------------------- 3. Fable on Opus

test('Pro with Fable when tight: opus: the principal starts on Opus, the transcript and the lead are told', { options: { ...solo('budget', { plan: 'pro', fable: 'opus' }), savvy: 'on' } }, async ($, on) => {
  const PRO = [fh(30, 3 * H), wk(20, 5 * D)]
  const w = world(on, { limits: PRO })
  const b = expected(PRO, { plan: 'pro', fableWhenTight: 'opus' })
  expect(denied(await spawn($, 'Hard bug', 'houseflow:principal', { prompt: `Fix it\n${FABLE_OK}` }))).toBeUndefined()
  expect(w.spawned[0]).toMatchObject({ model: 'opus' })
  expect(w.spawned[0]!.prompt).not.toContain(FABLE_OK)
  const note = opusNote(b, 'Hard bug', 'claude-opus-5-6')
  const answer = await progress($, { title: 'Job', phase: 'delegate' })
  expect(answer).toContain(note + LEAD_TAIL)
  expect(w.logs).toContain(note)
  // The session forces Fable: the note says it stayed there.
  w.ranOn['kept-one'] = 'claude-fable-5-2'
  await spawn($, 'Kept one', 'houseflow:principal')
  await progress($, { done: 0 })
  expect(w.logs).toContain(opusNote(b, 'Kept one', 'claude-fable-5-2'))
  expect(w.logs.some(l => l.includes('kept it on claude-fable-5-2'))).toBe(true)
})

// ---------------------------------------------------------------- 4. exemptions

test('exempt: reviewers off Pro, resumes, the scribe, user forks and workflow agents pass even at 93%', { options: solo('budget') }, async ($, on) => {
  const w = world(on, { limits: [fh(93, H), wk(30, 4 * D)] })
  expect(denied(await spawn($, 'Review it', 'houseflow:reviewer', { model: 'fable' }))).toBeUndefined()
  expect(w.spawned[w.spawned.length - 1]).toMatchObject({ model: 'fable' })
  expect(denied(await spawn($, 'Find the race', 'houseflow:principal', { resume: { agentId: 'p1' } }))).toBeUndefined()
  expect(denied(await spawn($, 'Refresh the docs', 'houseflow:scribe'))).toBeUndefined()
  expect(denied(await spawn($, 'Subtask', 'houseflow:builder', { tool_use_id: '' }))).toBeUndefined()
  expect(denied(await spawn($, 'Scripted', 'houseflow:builder', { workflow: { runId: 'r1' } }))).toBeUndefined()
  expect(w.spawned).toHaveLength(5)
})

test('Pro: a reviewer on Fable asks first, even at 93% and with opus; its yes starts it on Fable; a resume is never refused', { options: solo('budget', { plan: 'pro', fable: 'opus' }) }, async ($, on) => {
  const LIMITS = [fh(93, H), wk(30, 4 * D)]
  const w = world(on, { limits: LIMITS })
  const b = expected(LIMITS, { plan: 'pro', fableWhenTight: 'opus' })
  expect(denied(await spawn($, 'Release review', 'houseflow:reviewer', { model: 'fable' }))).toBe(askText(b, 'Release review'))
  expect(denied(await spawn($, 'Release review', 'houseflow:reviewer', { model: 'fable', prompt: `Review\n${FABLE_OK}` }))).toBeUndefined()
  expect(w.spawned[w.spawned.length - 1]).toMatchObject({ model: 'fable' })
  // A reviewer on Opus is exempt; a resumed Fable reviewer (the fix check) too.
  expect(denied(await spawn($, 'Plain review', 'houseflow:reviewer', { model: 'opus' }))).toBeUndefined()
  expect(denied(await spawn($, 'Fix check', 'houseflow:reviewer', { model: 'fable', resume: { agentId: 'r1' } }))).toBeUndefined()
})

// ---------------------------------------------------------------- 5. the 5-hour stop

test('the 5-hour stop: new agents are refused with the reset time; a reviewer starts', { options: solo('budget') }, async ($, on) => {
  const LIMITS = [fh(93, 52 * MIN), wk(30, 4 * D)]
  const w = world(on, { limits: LIMITS })
  const b = expected(LIMITS)
  expect(denied(await spawn($, 'Write it', 'houseflow:builder'))).toBe(stopText(b))
  expect(denied(await spawn($, 'Look around', 'houseflow:scout'))).toBe(stopText(b))
  expect(stopText(b)).toContain(`93% (resets ${local(NOW + 52 * MIN)}, in 52m)`)
  expect(w.spawned).toEqual([])
  expect(denied(await spawn($, 'Review it', 'houseflow:reviewer'))).toBeUndefined()
})

// ---------------------------------------------------------------- 6. a refusal beneath

test('a yes is kept when something beneath refuses the agent (another limit, a permission)', { options: solo('budget', { plan: 'pro' }) }, async ($, on) => {
  const PRO = [fh(30, 3 * H), wk(20, 5 * D)]
  const w = world(on, { limits: PRO })
  const b = expected(PRO, { plan: 'pro' })
  expect(denied(await spawn($, 'Refused', 'houseflow:principal'))).toBe(askText(b, 'Refused'))
  // The user said yes; what stands beneath refuses twice, and the budget does not ask again.
  for (let i = 0; i < 2; i++) expect(denied(await spawn($, 'Refused', 'houseflow:principal', { prompt: `Go\n${FABLE_OK}` }))).toBe('not allowed')
  expect(w.spawned).toHaveLength(0)
})

// ---------------------------------------------------------------- 7. failing soft

test('no usage reading: the plan start (auto lets a principal start)', { options: solo('budget') }, async ($, on) => {
  const w = world(on, { isUsageBroken: true })
  expect(denied(await spawn($, 'Find the race', 'houseflow:principal'))).toBeUndefined()
  expect(w.spawned).toHaveLength(1)
})

test('no usage reading on Pro: the ask', { options: solo('budget', { plan: 'pro' }) }, async ($, on) => {
  world(on, { isUsageBroken: true })
  expect(denied(await spawn($, 'Find the race', 'houseflow:principal'))).toBe(askText(expected(null, { plan: 'pro' }), 'Find the race'))
})

test('a broken store changes nothing else: the spawn starts and the line is said', { options: solo('budget') }, async ($, on) => {
  const LIMITS = [wk(40, 5 * D)]
  const w = world(on, { limits: LIMITS, isStoreBroken: true })
  expect(denied(await spawn($, 'Find the race', 'houseflow:principal'))).toBeUndefined()
  expect(w.spawned).toHaveLength(1)
  expect(await progress($, { title: 'Job' })).toBe(`ok\n\n${block(expected(LIMITS))}`)
})

// ---------------------------------------------------------------- 8. the state

test('the state: nothing at session start, written once for a reading, not again within the hour; the command writes nothing', { options: solo('budget') }, async ($, on) => {
  const LIMITS = [wk(40, 5 * D)]
  const w = world(on, { limits: LIMITS })
  on('session.start', (_$, e) => ({ cwd: (e as { cwd: string }).cwd }) as never)
  await $.session.start(START as never)
  expect(w.writes).toEqual([])
  expect(await progress($, { title: 'Job' })).toBe(`ok\n\n${block(expected(LIMITS))}`)
  expect(w.writes).toEqual(['budget.state.ultra'])
  expect(w.store['budget.state.ultra']).toEqual({ v: 1, plan: 'ultra', band: 'mild', weekResetsAt: NOW + 5 * D, at: NOW })
  await progress($, { done: 1 })
  await spawn($, 'Write it', 'houseflow:builder')
  expect(w.writes).toEqual(['budget.state.ultra'])
  const text = ((await $.command.run({ command: 'houseflow-budget', args: '' } as never)) as { text: string }).text
  expect(w.writes).toEqual(['budget.state.ultra'])
  for (const part of ['Plan: Ultra', 'Headroom 0.84', '\n  extras ', '\n  effort ', '\n  Fable ', '\n  agents ', '\n  pacing ']) expect(text).toContain(part)
})

// ---------------------------------------------------------------- 9. switched off

test('budget off: the progress answer is savvy alone', { options: solo('savvy') }, async ($, on) => {
  world(on, { limits: [fh(71, 80 * MIN), wk(40, 5 * D)] })
  const answer = await progress($, { title: 'Ship the thing', phase: 'delegate', tasks: [{ title: 'Write the parser', tier: 'builder' }, { title: 'Wire the CLI', tier: 'scout', after: [1] }] })
  expect(answer).toBe('ok: Tasks 0/2')
})

// ---------------------------------------------------------------- The user's notice when the dials move

const measure = ($: Engine, rateLimits: RateLimit[], changed: string[] = ['rateLimits']) =>
  ($.session.measure as (e: unknown) => Promise<unknown>)({ context: { tokens: 0, window: 1_000_000, percent: 0 }, rateLimits, changed })

test('the notice: a change tells the user once, outside any job; the same dials say nothing; only a window that moved is looked at', { options: solo('budget') }, async ($, on) => {
  const FLOOR = [wk(90, 5 * D)]
  const w = world(on)
  await measure($, FLOOR)
  expect(w.toasts).toHaveLength(1)
  expect(w.toasts[0]).toBe('[houseflow] budget: week running low (10% left, 5d 0h to go) · Fable now asks first · extras only when needed · effort at the default level')
  // The same dials again (a measurement, a spawn, a progress call): nothing more.
  await measure($, [wk(91, 5 * D)])
  await spawn($, 'Write it', 'houseflow:builder')
  expect(w.toasts).toHaveLength(1)
  // A measurement whose rate limits did not move is not looked at (the engine is not asked either).
  await measure($, [wk(10, 5 * D)], ['cost'])
  expect(w.toasts).toHaveLength(1)
})

test('the notice: the first reading at the plan start says nothing; no readable week says nothing', { options: solo('budget') }, async ($, on) => {
  const w = world(on)
  await measure($, [])
  await measure($, [wk(10, 5 * D)])
  expect(w.toasts).toEqual([])
})

test('the notice: back to full after the weekly reset; a change inside 10 minutes waits; the 5-hour stop is said at once', { options: solo('budget') }, async ($, on) => {
  const w = world(on)
  await measure($, [wk(90, 5 * D)])
  expect(w.toasts).toHaveLength(1)
  // Five minutes on, the 5-hour window passes 80%: held (inside the gap)...
  await w.clock.advance(5 * MIN)
  await measure($, [fh(81, 80 * MIN), wk(90, 5 * D)])
  expect(w.toasts).toHaveLength(1)
  // ...but past 92% it is said at once.
  await measure($, [fh(93, 80 * MIN), wk(90, 5 * D)])
  expect(w.toasts).toHaveLength(2)
  expect(w.toasts[1]).toContain(`5-hour window past 92%: new agents refused until ${local(NOW + 80 * MIN)}`)
  // Still at the stop, a step lower on agents? Nothing new to say inside the gap; the stop itself was said.
  // A change held by the gap is said at the next measurement after it, even one where no window moved.
  await measure($, [wk(90, 5 * D)])
  expect(w.toasts).toHaveLength(2)
  await w.clock.advance(11 * MIN)
  await measure($, [wk(90, 5 * D)], ['context'])
  expect(w.toasts).toHaveLength(3)
  expect(w.toasts[2]).toBe('[houseflow] budget: week running low (10% left, 4d 23h to go) · Fable now asks first · extras only when needed · effort at the default level')
  // After the weekly reset (and the 5-hour one): back to full, said once.
  await w.clock.advance(5 * D)
  const later = NOW + 5 * MIN + 5 * D
  const fresh: RateLimit[] = [{ kind: 'five_hour', percentUsed: 3, resetsAt: iso(later + 4 * H) }, { kind: 'seven_day', percentUsed: 2, resetsAt: iso(later + 7 * D - H) }]
  await measure($, fresh)
  expect(w.toasts).toHaveLength(4)
  expect(w.toasts[3]).toBe('[houseflow] budget: back to full after the weekly reset')
  await measure($, fresh)
  expect(w.toasts).toHaveLength(4)
})

// ---------------------------------------------------------------- Go on anyway past the 5-hour stop

test('go on anyway: no marker stops; the marker after a stop lifts it for the window, said once; the next agent starts too; a new window stops again', { options: solo('budget') }, async ($, on) => {
  const LIMITS = [fh(93, 80 * MIN), wk(30, 4 * D)]
  const w = world(on, { limits: LIMITS })
  const b = expected(LIMITS)
  expect(denied(await spawn($, 'Write it', 'houseflow:builder'))).toBe(stopText(b))
  expect(stopText(b)).toContain(`Only after they say go on anyway, spawn it again with ${GO_ON} on a line of its own in the prompt`)
  const goOn = await spawn($, 'Write it', 'houseflow:builder', { prompt: `Do the work\n${GO_ON}` })
  expect(denied(goOn)).toBeUndefined()
  expect(w.spawned[w.spawned.length - 1]?.prompt).toBe('Do the work')
  expect(w.toasts.filter(t => t === goOnNote(b))).toHaveLength(1)
  expect(goOnNote(b)).toBe(`[houseflow] budget: going on past the 5-hour limit until it resets at ${local(NOW + 80 * MIN)} (your word)`)
  // The rest of the window: no marker needed, nothing said again.
  expect(denied(await spawn($, 'Look around', 'houseflow:scout'))).toBeUndefined()
  expect(w.toasts.filter(t => t.startsWith('[houseflow] budget: going on'))).toHaveLength(1)
  // A new window re-arms the stop.
  await w.clock.advance(2 * H)
  w.limits = [{ kind: 'five_hour', percentUsed: 95, resetsAt: iso(NOW + 2 * H + 4 * H) }, wk(30, 4 * D)]
  expect(denied(await spawn($, 'Next one', 'houseflow:builder'))).toContain('The 5-hour limit is at 95%')
})

test('go on anyway: the marker with no stop refused before it is refused with a text to ask first, and sending it again does not lift the stop', { options: solo('budget') }, async ($, on) => {
  const LIMITS = [fh(93, 80 * MIN), wk(30, 4 * D)]
  const w = world(on, { limits: LIMITS })
  const answer = await spawn($, 'Write it', 'houseflow:builder', { prompt: `Do the work\n${GO_ON}` })
  expect(denied(answer)).toBe(stopAgainText(expected(LIMITS)))
  expect(denied(answer)).toContain('Ask the user first')
  // A refused marker does not arm the next one.
  expect(denied(await spawn($, 'Write it', 'houseflow:builder', { prompt: `Do the work\n${GO_ON}` }))).toBe(stopAgainText(expected(LIMITS)))
  expect(w.spawned).toHaveLength(0)
})

test('go on anyway: a brief that only mentions the marker inside a line lifts nothing and keeps its words', { options: solo('budget') }, async ($, on) => {
  const LIMITS = [fh(93, 80 * MIN), wk(30, 4 * D)]
  const w = world(on, { limits: LIMITS })
  expect(denied(await spawn($, 'Write it', 'houseflow:builder'))).toBe(stopText(expected(LIMITS)))
  expect(denied(await spawn($, 'Write it', 'houseflow:builder', { prompt: `Explain how ${GO_ON} lifts the stop` }))).toBe(stopText(expected(LIMITS)))
  expect(w.spawned).toHaveLength(0)
})

test('go on anyway lifts the stop only: a Fable spawn on a floor week still asks first', { options: solo('budget') }, async ($, on) => {
  const LIMITS = [fh(93, 80 * MIN), wk(90, 4 * D)]
  const w = world(on, { limits: LIMITS })
  expect(denied(await spawn($, 'Write it', 'houseflow:builder'))).toBe(stopText(expected(LIMITS)))
  expect(denied(await spawn($, 'Write it', 'houseflow:builder', { prompt: `Do the work\n${GO_ON}` }))).toBeUndefined()
  expect(denied(await spawn($, 'Find the race', 'houseflow:principal'))).toBe(askText(expected(LIMITS), 'Find the race'))
  expect(w.spawned.map(x => x.description)).toEqual(['Write it'])
})

// A brief that only mentions the Fable marker is not the user's yes, and reaches the agent unchanged.
test('a brief that mentions the Fable marker counts as no yes and keeps its words', { options: { ...solo('budget', { plan: 'pro' }), savvy: 'on' } }, async ($, on) => {
  const PRO = [fh(30, 3 * H), wk(20, 5 * D)]
  const w = world(on, { limits: PRO })
  const b = expected(PRO, { plan: 'pro' })
  const brief = `Fix how \`${FABLE_OK}\` counts.\nTest it.`
  expect(denied(await spawn($, 'Find the race', 'houseflow:principal', { prompt: brief }))).toBe(askText(b, 'Find the race'))
  expect(denied(await spawn($, 'Find the race', 'houseflow:principal', { prompt: brief }))).toBe(askText(b, 'Find the race'))
  expect(denied(await spawn($, 'Write it', 'houseflow:builder', { prompt: brief }))).toBeUndefined()
  expect(w.spawned.map(s => s.prompt.includes(brief))).toEqual([true])
  // The yes itself takes only its own line out.
  expect(denied(await spawn($, 'Find the race', 'houseflow:principal', { prompt: `${brief}\n${FABLE_OK}` }))).toBeUndefined()
  expect(w.spawned[1]!.prompt).toContain(brief)
  expect(w.spawned[1]!.prompt.split('\n')).not.toContain(FABLE_OK)
})
