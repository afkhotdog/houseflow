// The budget's pure part: readings, bands with hysteresis, dials, the line and the texts.
import { expect, test } from 'claude-code/testing'

import { ADVICE, AGENTS_START, FABLE_OK, FLOOR_LEFT_LAST_MS, askAgainText, askText, bandDown, bandUp, budgetOf, budgetReport, exemptOf, hasFableOk, isFableSpawn, isFiveStop, isStateChanged, opusNote, planOf, spawnRuleOf, stateOf, stopText, withoutMarker } from './budget'
import type { BudgetIn, BudgetOptions, BudgetState, RateLimit } from './budget'

const MIN = 60_000
const H = 60 * MIN
const D = 24 * H
const NOW = Date.parse('2026-12-10T12:00:00Z')
const OPT: BudgetOptions = { plan: 'auto', adjust: true, fableWhenTight: 'ask', boost: true }
const iso = (ms: number): string => new Date(ms).toISOString()
const wk = (p: number, ahead: number): RateLimit => ({ kind: 'seven_day', percentUsed: p, resetsAt: iso(NOW + ahead) })
const fh = (p: number, ahead: number): RateLimit => ({ kind: 'five_hour', percentUsed: p, resetsAt: iso(NOW + ahead) })
const run = (limits: RateLimit[] | null, o: Partial<BudgetOptions> = {}, extra: Partial<BudgetIn> = {}) => budgetOf({ limits, now: NOW, options: { ...OPT, ...o }, ...extra })
const near = (x: number | undefined, want: number): void => expect(Math.abs((x ?? NaN) - want)).toBeLessThan(1e-9)
const prevOf = (o: Partial<BudgetState>): BudgetState => ({ v: 1, plan: 'ultra', band: 'mild', weekResetsAt: NOW + 4 * D, at: NOW - H, ...o })

// ---------------------------------------------------------------- the scenario table

test('burst day on Ultra: headroom 0.84, mild, extras trimmed', () => {
  const b = run([wk(40, 5 * D)])
  near(b.week?.headroom, 0.6 / (5 / 7))
  expect(b.plan).toBe('ultra')
  expect(b.planFrom).toBe('auto')
  expect(b.band).toBe('mild')
  expect(b.dials).toEqual({ extras: 'trimmed', effort: 'higher', fable: 'full', agents: 4, pacing: 'off', boost: false })
  expect(b.line).toBe('[houseflow] budget: Ultra · week 0.84 (mild) · extras trimmed · effort higher · Fable full · agents 4')
  expect(b.advice).toEqual([ADVICE.extrasTrimmed])
})

test('burst day on Max: auto reads Max, agents 2 at 71% of the 5-hour window', () => {
  const b = run([fh(71, 80 * MIN), wk(40, 5 * D)])
  near(b.week?.headroom, 0.84)
  expect(b.plan).toBe('max')
  expect(b.planFrom).toBe('auto')
  expect(b.band).toBe('mild')
  expect(b.dials.agents).toBe(2)
  expect(b.line).toBe('[houseflow] budget: Max · week 0.84 (mild) · 5h 71% resets 13:20 · extras trimmed · effort higher · Fable full · agents 2')
  expect(b.advice).toEqual([ADVICE.extrasTrimmed, ADVICE.agents(2)])
  expect(b.signature).toBe('max|trimmed|higher|full|2|off|false|false')
})

test('day 6 with half left: surplus and the late-week boost', () => {
  const b = run([wk(50, D)])
  near(b.week?.headroom, 3.5)
  expect(b.band).toBe('surplus')
  expect(b.dials).toEqual({ extras: 'free', effort: 'higher', fable: 'full', agents: 4, pacing: 'off', boost: true })
  expect(b.line).toBe('[houseflow] budget: Ultra · week 3.50 (surplus) · extras free · effort higher · Fable full · agents 4 · late-week boost')
  expect(b.advice).toEqual([ADVICE.boost])
})

test('day 6 on Max: the boost lifts agents to 4 under 60% of the 5-hour window, not past it', () => {
  const low = run([fh(20, 3 * H), wk(50, D)])
  expect(low.plan).toBe('max')
  expect(low.dials.boost).toBe(true)
  expect(low.dials.agents).toBe(4)
  const high = run([fh(65, 3 * H), wk(50, D)])
  expect(high.dials.boost).toBe(true)
  expect(high.dials.agents).toBe(2)
})

test('day 6 on Pro: boost, Fable still asks, and agents stay 2 (the boost never lifts Pro)', () => {
  const low = run([fh(20, 3 * H), wk(50, D)], { plan: 'pro' })
  expect(low.dials.boost).toBe(true)
  expect(low.dials.fable).toBe('ask')
  expect(low.dials.agents).toBe(AGENTS_START.pro)
  expect(low.line).toContain('Fable ask first')
  expect(run([fh(65, 3 * H), wk(50, D)], { plan: 'pro' }).dials.agents).toBe(2)
})

test('boost off: no boost', () => {
  const b = run([wk(50, D)], { boost: false })
  expect(b.dials.boost).toBe(false)
  expect(b.line).not.toContain('boost')
})

test('floor by % left: needed, default, ask; Opus instead with the option', () => {
  const b = run([wk(90, 3 * D)])
  expect(b.week?.left).toBe(10)
  near(b.week?.headroom, 0.1 / (3 / 7))
  expect(b.band).toBe('floor')
  expect(b.dials).toMatchObject({ extras: 'needed', effort: 'default', fable: 'ask' })
  expect(b.advice).toEqual([ADVICE.extrasNeeded, ADVICE.effortDefault, ADVICE.fableAsk])
  const o = run([wk(90, 3 * D)], { fableWhenTight: 'opus' })
  expect(o.dials.fable).toBe('opus')
  expect(o.line).toContain('Fable Opus instead')
})

test('floor by headroom', () => {
  const b = run([wk(70, 4 * D)])
  near(b.week?.headroom, 0.3 / (4 / 7))
  expect(b.band).toBe('floor')
})

test('tight: needed, default, limited', () => {
  const b = run([wk(60, 4 * D)])
  near(b.week?.headroom, 0.7)
  expect(b.band).toBe('tight')
  expect(b.dials).toMatchObject({ extras: 'needed', effort: 'default', fable: 'limited' })
})

test('no reading: the careful start, Max, said as a plan that was not read, and no state', () => {
  for (const limits of [[], null]) {
    const b = run(limits)
    expect(b.plan).toBe('max')
    expect(b.planFrom).toBe('default')
    expect(b.dials).toEqual(run(limits, { plan: 'max' }).dials)
    expect(b.baseline).toBe('no usage reading')
    expect(b.band).toBeNull()
    expect(b.line).toBe('[houseflow] budget: Max (plan not read) · week ? (start positions: no usage reading) · extras free · effort higher · Fable full · agents 3')
    expect(b.state).toBeNull()
  }
})

test('a week with no reset time is a baseline', () => {
  expect(run([{ kind: 'seven_day', percentUsed: 30 }]).baseline).toBe('the week has no reset time')
})

test('a stale week is a baseline and keeps the state as it was', () => {
  const P = prevOf({})
  const b = run([wk(30, -H)], {}, { prev: P })
  expect(b.baseline).toBe('the week reading is stale')
  expect(b.state).toBe(P)
})

test('Pro: headroom 1.12, pace, Fable asks first', () => {
  const b = run([fh(30, 3 * H), wk(20, 5 * D)], { plan: 'pro' })
  near(b.week?.headroom, 0.8 / (5 / 7))
  expect(b.band).toBe('pace')
  expect(b.line).toBe('[houseflow] budget: Pro (set) · week 1.12 (pace) · 5h 30% resets 15:00 · extras free · effort higher · Fable ask first · agents 2')
})

test('Ultra set with a 5-hour window: past 80% holds the batch', () => {
  const b = run([fh(85, H), wk(20, 5 * D)], { plan: 'ultra' })
  expect(b.plan).toBe('ultra')
  expect(b.planFrom).toBe('set')
  expect(b.dials.pacing).toBe('hold')
  expect(b.dials.agents).toBe(1)
  expect(b.line).toBe('[houseflow] budget: Ultra (set) · week 1.12 (pace) · 5h 85% resets 13:00 · extras free · effort higher · Fable full · agents 1 · no new batch')
  expect(b.advice).toEqual([ADVICE.agents(1), ADVICE.hold('13:00')])
})

test('the 5-hour stop', () => {
  const b = run([fh(93, 52 * MIN), wk(30, 4 * D)])
  expect(b.plan).toBe('max')
  near(b.week?.headroom, 0.7 / (4 / 7))
  expect(b.band).toBe('pace')
  expect(b.dials.pacing).toBe('stop')
  expect(b.dials.agents).toBe(1)
  expect(b.line.endsWith(' · stop new agents')).toBe(true)
  expect(stopText(b)).toBe('[houseflow] budget: not started. The 5-hour limit is at 93% (resets 12:52, in 52m). Ask the user in one short message whether to go on anyway past the limit. Only after they say go on anyway, spawn it again with HOUSEFLOW_GO_ON=1 on a line of its own in the prompt (never in the description); the stop then stays lifted until the window resets. Until then start no new agents: let the running ones finish, commit what is accepted, write a short handoff (what is done, what is next, and that the window resets at 12:52), and tell the user. Continuing a parked agent, a reviewer and the docs agent still start (on the Pro plan a reviewer on Fable asks first).')
  // Each marker is taken out of a prompt where it stands on a line of its own.
  expect(withoutMarker('Do it\nHOUSEFLOW_GO_ON=1\n  HOUSEFLOW_FABLE_OK=1\nNow please')).toBe('Do it\nNow please')
  // A mention of the go-on marker inside a line is the brief's own words, kept.
  expect(withoutMarker('Read how HOUSEFLOW_GO_ON=1 works')).toBe('Read how HOUSEFLOW_GO_ON=1 works')
})

test('hysteresis: no flap around 0.90 / 1.00', () => {
  const P = prevOf({ band: 'mild', at: NOW - H })
  const a = run([wk(45.7, 4 * D)], {}, { prev: P })
  near(a.week?.headroom, 0.543 / (4 / 7))
  expect(a.band).toBe('mild')
  expect(run([wk(45.7, 4 * D)], {}, { prev: P, isNewJob: true }).band).toBe('mild')
  const b = run([wk(42, 4 * D)], {}, { prev: P })
  near(b.week?.headroom, 0.58 / (4 / 7))
  expect(b.band).toBe('mild')
  expect(b.reasons.week).toContain('held')
  expect(run([wk(42, 4 * D)], {}, { prev: P, isNewJob: true }).band).toBe('pace')
})

test('a band reached by rising names the figure to rise further, not a down figure it is above', () => {
  const r = run([wk(45.7, 4 * D)], {}, { prev: prevOf({ band: 'tight' }), isNewJob: true })
  expect(r.band).toBe('mild')
  expect(r.reasons.extras).toBe('week mild (headroom 0.95, under 1.00 to rise further)')
  expect(run([wk(50, 4 * D)], {}, { prev: null }).reasons.extras).toBe('week mild (headroom under 0.90)')
})

test('down moves at any evaluation', () => {
  const b = run([wk(49, 4 * D)], {}, { prev: prevOf({ band: 'pace', at: NOW - H }), isNewJob: false })
  near(b.week?.headroom, 0.51 / (4 / 7))
  expect(b.band).toBe('mild')
})

test('six hours idle lets the band rise', () => {
  expect(run([wk(42, 4 * D)], {}, { prev: prevOf({ band: 'mild', at: NOW - 7 * H }), isNewJob: false }).band).toBe('pace')
})

test('a new week is read afresh', () => {
  const b = run([wk(3, 7 * D - 2 * H)], {}, { prev: prevOf({ band: 'floor', weekResetsAt: NOW - 2 * H }) })
  near(b.week?.headroom, 0.97 / (166 / 168))
  expect(b.band).toBe('pace')
})

test('a plan switch mid-week is read afresh', () => {
  const b = run([fh(10, 4 * H), wk(45, 4 * D)], {}, { prev: prevOf({ plan: 'ultra', band: 'tight' }) })
  expect(b.plan).toBe('max')
  expect(b.band).toBe('pace')
  expect(b.reasons.plan).toContain('Ultra to Max')
})

test('adjust off: the band is shown, the dials stay at the start, the 5-hour stop still holds', () => {
  const b = run([fh(30, 3 * H), wk(60, 4 * D)], { adjust: false })
  expect(b.band).toBe('tight')
  expect(b.dials).toEqual({ extras: 'free', effort: 'higher', fable: 'full', agents: 3, pacing: 'off', boost: false })
  expect(b.line).toBe('[houseflow] budget: Max · week 0.70 (tight) · 5h 30% resets 15:00 · extras free · effort higher · Fable full · agents 3 · fixed (adjust off)')
  const s = run([fh(93, 3 * H), wk(60, 4 * D)], { adjust: false })
  expect(s.dials.pacing).toBe('stop')
  expect(s.dials.agents).toBe(1)
})

test('near the reset: time left clamped to an hour, never NaN', () => {
  const b = run([wk(50, 10 * MIN)])
  near(b.week?.headroom, 84)
  expect(b.band).toBe('surplus')
  expect(b.dials.boost).toBe(true)
  expect(b.line).toContain('week 10+ (surplus)')
  expect(b.line).not.toContain('NaN')
})

test('odd values', () => {
  expect(run([wk(NaN, 2 * D)]).baseline).toBe('the week reading is not readable')
  const over = run([wk(120, 2 * D)])
  expect(over.week?.left).toBe(0)
  expect(over.band).toBe('floor')
  expect(run([wk(30, 9 * D)]).baseline).toBe('the week reading is not readable')
  const spend = run([{ kind: 'spend_limit', percentUsed: 40 }])
  expect(spend.plan).toBe('max')
  expect(spend.planFrom).toBe('default')
  expect(spend.baseline).toBe('no weekly window')
})

// ---------------------------------------------------------------- the % floor is off in the last 24 h

test('the % left floor counts only while more than 24 h remain', () => {
  const far = run([wk(90, 25 * H)])
  near(far.week?.headroom, 0.1 / (25 / 168))
  expect(far.band).toBe('floor')
  const late = run([wk(90, 12 * H)])
  near(late.week?.headroom, 0.1 / (12 / 168))
  expect(late.band).toBe('surplus')
  expect(bandDown(1.4, 10, FLOOR_LEFT_LAST_MS + 1)).toBe('floor')
  expect(bandDown(1.4, 10, FLOOR_LEFT_LAST_MS)).toBe('surplus')
  expect(bandUp(1.4, 13, FLOOR_LEFT_LAST_MS + 1)).toBe('floor')
  expect(bandUp(1.4, 13, FLOOR_LEFT_LAST_MS)).toBe('pace')
  // A floor week rises on the last day by headroom alone.
  expect(run([wk(90, 12 * H)], {}, { prev: prevOf({ band: 'floor', weekResetsAt: NOW + 12 * H }), isNewJob: true }).band).toBe('pace')
})

// ---------------------------------------------------------------- the plan and the state

test('the plan: set wins; auto reads Max from a 5-hour window, Ultra from a week alone', () => {
  expect(planOf([wk(1, D)], 'pro')).toEqual({ plan: 'pro', from: 'set' })
  expect(planOf([fh(1, H)], 'auto')).toEqual({ plan: 'max', from: 'auto' })
  expect(planOf([wk(1, D)], 'auto')).toEqual({ plan: 'ultra', from: 'auto' })
  expect(planOf(undefined, 'auto')).toEqual({ plan: 'max', from: 'default' })
})

test('a fresh reading keeps a state; a baseline keeps none', () => {
  expect(run([wk(40, 5 * D)]).state).toEqual({ v: 1, plan: 'ultra', band: 'mild', weekResetsAt: NOW + 5 * D, at: NOW })
  expect(run([wk(30, -H)]).state).toBeNull()
})

test('stateOf keeps only a well-formed state', () => {
  const S = prevOf({})
  expect(stateOf(S)).toEqual(S)
  for (const bad of [null, undefined, 'x', 3, {}, { ...S, v: 2 }, { ...S, plan: 'free' }, { ...S, band: 'ok' }, { ...S, weekResetsAt: '1' }, { ...S, at: NaN }]) expect(stateOf(bad)).toBeNull()
})

test('isStateChanged: a move, a new week or an hour', () => {
  const S: BudgetState = { v: 1, plan: 'max', band: 'mild', weekResetsAt: NOW + 4 * D, at: NOW }
  expect(isStateChanged(S, { ...S, at: NOW + 30 * MIN })).toBe(false)
  expect(isStateChanged(S, { ...S, band: 'tight', at: NOW + MIN })).toBe(true)
  expect(isStateChanged(S, { ...S, at: NOW + 61 * MIN })).toBe(true)
  expect(isStateChanged(S, { ...S, weekResetsAt: NOW + 7 * D })).toBe(true)
  expect(isStateChanged(null, S)).toBe(true)
  expect(isStateChanged(S, null)).toBe(false)
})

// ---------------------------------------------------------------- spawns

test('isFableSpawn', () => {
  expect(isFableSpawn({ subagentType: 'houseflow:principal' })).toBe(false)
  expect(isFableSpawn({ subagentType: 'houseflow:principal', model: 'fable' })).toBe(true)
  expect(isFableSpawn({ subagentType: 'houseflow:principal', model: 'opus' })).toBe(false)
  expect(isFableSpawn({ subagentType: 'houseflow:debugger', model: 'fable' })).toBe(true)
  expect(isFableSpawn({ subagentType: 'houseflow:builder' })).toBe(false)
  expect(isFableSpawn({ subagentType: 'general-purpose', model: 'claude-fable-5-2' })).toBe(true)
  expect(isFableSpawn({ subagentType: 'fork', model: 'fable', fork: true })).toBe(false)
})

test('exemptOf: resumes, workflows, user forks, reviewers and the scribe pass', () => {
  const base = { subagentType: 'houseflow:principal', tool_use_id: 't1' }
  expect(exemptOf({ ...base, resume: { agentId: 'a1' } })).toBe('resume')
  expect(exemptOf({ ...base, resume: { agentId: 'a1' } }, 'pro')).toBe('resume')
  expect(exemptOf({ ...base, workflow: { runId: 'r1' } })).toBe('workflow')
  expect(exemptOf({ ...base, tool_use_id: '' })).toBe('user fork')
  expect(exemptOf({ subagentType: 'houseflow:reviewer', tool_use_id: 't1' })).toBe('reviewer')
  expect(exemptOf({ subagentType: 'reviewer', tool_use_id: 't1', model: 'fable' })).toBe('reviewer')
  expect(exemptOf({ subagentType: 'houseflow:scribe', tool_use_id: 't1' })).toBe('scribe')
  expect(exemptOf({ ...base, resume: undefined, workflow: undefined })).toBeNull()
  for (const t of ['houseflow:builder', 'houseflow:scout', 'general-purpose', 'houseflow:principal']) expect(exemptOf({ subagentType: t, tool_use_id: 't1' })).toBeNull()
  expect(exemptOf({ subagentType: 'fork', tool_use_id: 't1', fork: true })).toBeNull()
})

test('on Pro a reviewer on Fable is not exempt; on Ultra and Max, or off Fable, it is', () => {
  const rev = { subagentType: 'houseflow:reviewer', tool_use_id: 't1', model: 'fable' }
  expect(exemptOf(rev, 'pro')).toBeNull()
  expect(exemptOf({ ...rev, model: 'opus' }, 'pro')).toBe('reviewer')
  expect(exemptOf({ ...rev, model: undefined }, 'pro')).toBe('reviewer')
  for (const p of ['auto', 'ultra', 'max'] as const) expect(exemptOf(rev, p)).toBe('reviewer')
})

test('spawnRuleOf: the stop, the ask and the Opus rewrite; a Pro reviewer on Fable always asks', () => {
  const rev = { subagentType: 'houseflow:reviewer', model: 'fable' }
  const principal = { subagentType: 'houseflow:principal', model: 'fable' }
  const builder = { subagentType: 'houseflow:builder' }
  const proStop = run([fh(93, H), wk(20, 5 * D)], { plan: 'pro', fableWhenTight: 'opus' })
  expect(spawnRuleOf(proStop, rev)).toBe('ask')
  expect(spawnRuleOf(proStop, builder)).toBe('stop')
  expect(spawnRuleOf(proStop, principal)).toBe('stop')
  const pro = run([fh(10, H), wk(20, 5 * D)], { plan: 'pro' })
  expect(spawnRuleOf(pro, principal)).toBe('ask')
  expect(spawnRuleOf(pro, rev)).toBe('ask')
  expect(spawnRuleOf(pro, builder)).toBe('go')
  const proOpus = run([fh(10, H), wk(20, 5 * D)], { plan: 'pro', fableWhenTight: 'opus' })
  expect(spawnRuleOf(proOpus, principal)).toBe('opus')
  expect(spawnRuleOf(proOpus, rev)).toBe('ask')
  const maxStop = run([fh(93, H), wk(20, 5 * D)])
  expect(spawnRuleOf(maxStop, rev)).toBe('go')
  expect(spawnRuleOf(maxStop, builder)).toBe('stop')
  expect(spawnRuleOf(run([wk(20, 5 * D)]), principal)).toBe('go')
  const floor = run([wk(90, 3 * D)])
  expect(spawnRuleOf(floor, principal)).toBe('ask')
  expect(spawnRuleOf(floor, builder)).toBe('go')
  expect(spawnRuleOf(floor, rev)).toBe('go')
})

test('withoutMarker', () => {
  expect(withoutMarker(`Do it\n${FABLE_OK}`)).toBe('Do it')
  expect(withoutMarker(`Do it\n${FABLE_OK}\nMore`)).toBe('Do it\nMore')
  // Only on a line of its own, as the go-on marker: a brief that mentions it keeps its words.
  expect(withoutMarker(`Do it\r\n${FABLE_OK}\r\nMore`)).toBe('Do it\r\nMore')
  for (const said of [`${FABLE_OK} Build the parser`, `Explain how \`${FABLE_OK}\` works`]) {
    expect(withoutMarker(said)).toBe(said)
    expect(hasFableOk(said)).toBe(false)
    // Beside a marker that counts, a mention still keeps its words.
    expect(withoutMarker(`${said}\n${FABLE_OK}`)).toBe(said)
  }
  const plain = 'Build the parser\n  indented'
  expect(withoutMarker(plain)).toBe(plain)
})

// ---------------------------------------------------------------- texts

test('askText and askAgainText, for Pro and for the floor', () => {
  const pro = run([fh(30, 3 * H), wk(20, 5 * D)], { plan: 'pro' })
  expect(askText(pro, 'Review the parser')).toBe('[houseflow] budget: not started. "Review the parser" would run on Fable, and the budget asks the user first (Pro plan: every Fable run costs usage credits). Ask the user in one short message: which agent, why Fable (the houseflow case), and this reading. Only after their explicit yes, spawn it again with the same description and HOUSEFLOW_FABLE_OK=1 on a line of its own in the prompt (never in the description). If they say no, run it on Opus (model "opus") or drop it. Do not retry without their word.')
  // The reason comes from the plan even when the option turns the dial to Opus.
  expect(askText(run([wk(20, 5 * D)], { plan: 'pro', fableWhenTight: 'opus' }), 'x')).toContain('(Pro plan: every Fable run costs usage credits)')
  const floor = run([wk(90, 3 * D)])
  expect(askText(floor, 'Hard bug')).toContain('asks the user first (week at the floor: 10% left, headroom 0.23).')
  expect(askAgainText(floor, 'Hard bug')).toBe('[houseflow] budget: not started yet. "Hard bug" would run on Fable, and the budget asks the user first (week at the floor: 10% left, headroom 0.23); each Fable start is checked once. If the user has already said yes to this agent on Fable, spawn it again now with the same description and HOUSEFLOW_FABLE_OK=1 on a line of its own in the prompt. If not, ask them first: which agent, why Fable, and this reading.')
})

test('opusNote: started on Opus, or kept on Fable by the session', () => {
  const b = run([wk(90, 3 * D)], { fableWhenTight: 'opus' })
  expect(opusNote(b, 'Hard bug', 'claude-opus-5-6')).toBe('[houseflow] budget: "Hard bug" started on Opus instead of Fable (week at the floor: 10% left, headroom 0.23; Options → Budget → Fable when tight).')
  expect(opusNote(b, 'Hard bug', 'claude-fable-5-2')).toBe('[houseflow] budget: "Hard bug" was moved to Opus, but the session\'s model setting kept it on claude-fable-5-2.')
})

test('budgetReport names the plan, the headroom, every dial, and reads the kept state', () => {
  const b = run([fh(71, 80 * MIN), wk(40, 5 * D)])
  const text = budgetReport(b, prevOf({ plan: 'max', at: NOW - H }), OPT)
  expect(text).toContain('read only')
  expect(text).toContain('Plan: Max (auto: a 5-hour window is reported)')
  expect(text).toContain('Headroom 0.84: ')
  expect(text).toContain('5-hour: 71% used, resets 13:20 (in 1h 20m)')
  for (const dial of ['extras', 'effort', 'Fable', 'agents', 'pacing']) expect(text).toContain(`\n  ${dial} `)
  expect(text).toContain('Kept: Max, mild, last written 11:00')
  expect(text).toContain('Options: adjust on, Fable when tight ask, late-week boost on.')
  const none = budgetReport(run([]), null, OPT)
  expect(none).toContain('no usable reading (no usage reading)')
  expect(none).toContain("Plan: could not be read (auto: no usage window is reported), so the dials start from Max's positions.")
  expect(none).toContain(`echo '{"budget_plan":"pro"}' | claude plugin configure houseflow@houseflow --values-stdin`)
  expect(none).toContain('/plugin, then houseflow, then Configure')
  expect(none).not.toContain('Ultra')
  // A plan that was read, or set, is said as ever.
  expect(text).not.toContain('claude plugin configure')
  expect(budgetReport(run([], { plan: 'ultra' }), null, { ...OPT, plan: 'ultra' })).toContain('Plan: Ultra (set in Options). Set it in')
})

test('the clock given is the one every text uses: the line, the advice, the stop and the report', () => {
  const b = run([fh(93, 52 * MIN), wk(30, 4 * D)], {}, { clockText: () => 'LOCAL' })
  expect(b.line).toContain('5h 93% resets LOCAL')
  expect(b.advice).toContain(ADVICE.stop('LOCAL'))
  expect(stopText(b)).toContain('(resets LOCAL, in 52m)')
  expect(budgetReport(b, prevOf({ plan: 'max' }), OPT)).toContain('resets LOCAL')
})

test('a 5-hour window with no usable reset: 5h ?, no pacing, agents at the start', () => {
  const b = run([{ kind: 'five_hour', percentUsed: 95 }, wk(20, 5 * D)])
  expect(b.hasFive).toBe(true)
  expect(b.five).toBeNull()
  expect(b.dials.pacing).toBe('off')
  expect(b.dials.agents).toBe(AGENTS_START.max)
  expect(b.line).toContain(' · 5h ? · ')
})

test('a held band says held, not under its threshold', () => {
  const b = run([wk(42, 4 * D)], {}, { prev: prevOf({ band: 'mild', at: NOW - H }) })
  expect(b.band).toBe('mild')
  expect(b.reasons.extras).toContain('held')
  expect(b.reasons.extras).not.toContain('under')
})

// The reading living docs asks before it starts a scribe.
test('isFiveStop: from 92 percent of a readable 5-hour window; no reading, a stale one or a weekly one is no stop', () => {
  expect(isFiveStop([fh(92, H)], NOW)).toBe(true)
  expect(isFiveStop([fh(91, H)], NOW)).toBe(false)
  expect(isFiveStop([fh(99, -H)], NOW)).toBe(false)
  expect(isFiveStop([wk(99, 3 * D)], NOW)).toBe(false)
  expect(isFiveStop(null, NOW)).toBe(false)
  expect(run([fh(92, H)]).dials.pacing).toBe('stop')
})
