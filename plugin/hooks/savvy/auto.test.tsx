// Tests for the always-on feed: the bar following the session's own task list.
import { expect, mock, test as kit } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { On } from 'claude-code'

import { calm, solo } from '../solo'
import type { AutoPlan } from './types'
import { allDone, flowOf, fromPlanCall, fromTodos, isFinished, onNewTurn, stamped, withTask, withTaskUpdate } from './auto'

/** Looks once the plugin's work behind each event is done (solo.ts). */
const test = calm(kit)

const PLUGIN = 'houseflow'
const PLAN_TOOL = 'mcp__ccd_turn__update_plan'
const WRAP_UP = 'mcp__ccd_turn__wrap_up'
const BAND = { hasSurvey: false, isCollapsed: false, isWorking: true, maxRows: 4, bodyColumns: 100, scroll: { offset: 0, bodyRows: 4 }, view: {} }

const STEPS = [
  { content: 'Read the current code', status: 'in_progress' },
  { content: 'Build the feature', status: 'pending' },
  { content: 'Run the tests', status: 'pending' },
]

// Stands for the engine beneath: a clock, and the tools themselves answering.
function engine(on: On) {
  const clock = mock.clock(on, { now: Date.parse('2026-11-16T02:00:00Z') })
  mock.env(on, { LANG: 'en_US.UTF-8' })
  on('settings.read', async () => ({ value: {} }) as never)
  on('tool.call', () => ({ result: {} }) as never)
  on('turn.start', (_, e) => ({ turnId: (e as { turnId: string }).turnId }) as never)
  return clock
}

async function bar($: Engine, surface: 'desktop' | 'terminal' = 'desktop') {
  const ui = await $.ui.mount({ plugin: PLUGIN, surface, component: 'AbovePrompt', props: BAND as never })
  const svg = await ui.find({ type: 'Svg' })
  const isEmpty = await ui.keepsBeneath()
  const texts = (await ui.findAll({ type: 'Text' })).map(t => t.text)
  const crew = await ui.find({ key: 'savvy-agents' })
  await ui.unmount()
  return { alt: svg === undefined ? undefined : String(svg.props.alt), source: svg === undefined ? '' : String(svg.props.source), isEmpty, texts, hasCrew: crew !== undefined }
}

// ---------------------------------------------------------------- reducers

test('plan tool: items replace the list; advance, done and start move it', () => {
  const made = fromPlanCall(null, { items: STEPS, scope: 'first_task' })
  expect(made?.items.map(i => i.status)).toEqual(['in_progress', 'pending', 'pending'])
  const second = fromPlanCall(made, { advance: true })
  expect(second?.items.map(i => i.status)).toEqual(['completed', 'in_progress', 'pending'])
  const jumped = fromPlanCall(made, { done: [1, 2], start: 3 })
  expect(jumped?.items.map(i => i.status)).toEqual(['completed', 'completed', 'in_progress'])
  const last = fromPlanCall(fromPlanCall(second, { advance: true }), { advance: true })
  expect(isFinished(last)).toBe(true)
  expect(fromPlanCall(made, {})).toBe(made)
  expect(fromPlanCall(null, { advance: true })).toBe(null)
  expect(fromPlanCall(made, { items: [] })).toBe(null)
  expect(fromPlanCall(made, { items: [{ content: '  ' }, { status: 'pending' }, { content: 'Kept', status: 'odd' }] })?.items).toEqual([{ content: 'Kept', status: 'pending' }])
})

test('wrap-up checks off what is left; a new prompt clears a finished or dismissed list', () => {
  const made = fromPlanCall(null, { items: STEPS })
  const done = allDone(made)
  expect(isFinished(done)).toBe(true)
  expect(allDone(done)).toBe(done)
  expect(onNewTurn(done)).toBe(null)
  expect(onNewTurn(made)).toBe(made)
  expect(onNewTurn(made === null ? null : { ...made, isDismissed: true })).toBe(null)
})

test('the finish is stamped once, and unstamped if the list reopens', () => {
  const done = stamped(allDone(fromPlanCall(null, { items: STEPS })), 500)
  expect(done?.doneAt).toBe(500)
  expect(stamped(done, 900)?.doneAt).toBe(500)
  const reopened = stamped(done === null ? null : { ...done, items: [...done.items, { content: 'One more', status: 'pending' as const }] }, 900)
  expect(reopened?.doneAt).toBe(null)
})

test("the terminal's tools: TodoWrite replaces; TaskCreate and TaskUpdate go by id", () => {
  const todos = fromTodos(null, [{ content: 'A', status: 'completed', activeForm: 'Doing A' }, { content: 'B', status: 'in_progress', activeForm: 'Doing B' }])
  expect(flowOf(todos, [])).toMatchObject({ title: 'B', total: 2, done: 1, isAuto: true })
  let plan: AutoPlan | null = withTask(null, '1', 'First task')
  plan = withTask(plan, '2', 'Second task')
  expect(withTask(plan, '2', 'Second task')).toBe(plan)
  expect(withTask(plan, undefined, 'No id')).toBe(plan)
  plan = withTaskUpdate(plan, { taskId: '1', status: 'in_progress' })
  expect(flowOf(plan, [])).toMatchObject({ title: 'First task', total: 2, done: 0 })
  plan = withTaskUpdate(plan, { taskId: '1', status: 'completed' })
  plan = withTaskUpdate(plan, { taskId: '2', status: 'completed', subject: 'Second, renamed' })
  expect(flowOf(plan, [])).toMatchObject({ title: 'Second, renamed', isFinished: true })
  expect(withTaskUpdate(plan, { taskId: '9', status: 'completed' })).toBe(plan)
  expect(withTaskUpdate(plan, { taskId: '1', status: 'deleted' })?.items.length).toBe(1)
  // A list that finished starts over with the next task created.
  expect(withTask(plan, '3', 'A new job')?.items).toEqual([{ id: '3', content: 'A new job', status: 'pending' }])
})

test('the flow: the step in progress is the title; with no list, running subagents are the work', () => {
  const made = fromPlanCall(null, { items: STEPS })
  expect(flowOf(made, [])).toMatchObject({ title: 'Read the current code', total: 3, done: 0, running: 0, isFinished: false, isAuto: true })
  expect(flowOf(allDone(made), [])).toMatchObject({ title: 'Run the tests', done: 3, isFinished: true })
  expect(flowOf(null, [])).toBe(null)
  expect(flowOf(null, [{ description: 'Map the call sites' }, { description: 'x' }])).toMatchObject({ title: 'Map the call sites', total: 0, running: 2, isAuto: true })
  expect(flowOf({ items: [], isDismissed: true, doneAt: null }, [{ description: 'x' }])).toBe(null)
})

// ---------------------------------------------------------------- the bar

test('a task list draws the bar with no houseflow at all, and moves with the list', { options: solo('savvy') }, async ($, on) => {
  engine(on)
  expect((await bar($)).isEmpty).toBe(true)

  await $.tool.call({ tool: PLAN_TOOL, items: STEPS, scope: 'first_task' } as never)
  const first = await bar($)
  expect(first.alt).toBe('Read the current code: Steps 0/3, 0%')
  expect(first.source).toContain('Read the current code')
  expect(first.hasCrew).toBe(false) // no subagents: no crew count

  await $.tool.call({ tool: PLAN_TOOL, advance: true } as never)
  expect((await bar($)).alt).toBe('Build the feature: Steps 1/3, 33%')

  await $.tool.call({ tool: WRAP_UP, recap: 'All done.' } as never)
  expect((await bar($)).alt).toBe('Run the tests: Done, 100%')
})

test('a finished bar leaves by itself after a while, and a new list brings it back', { options: solo('savvy') }, async ($, on) => {
  const clock = engine(on)
  await $.tool.call({ tool: PLAN_TOOL, items: STEPS } as never)
  await $.tool.call({ tool: WRAP_UP, recap: 'Done.' } as never)
  expect((await bar($)).isEmpty).toBe(false)
  await clock.advance(16_000)
  expect((await bar($)).isEmpty).toBe(true)
  await $.tool.call({ tool: PLAN_TOOL, items: [{ content: 'Next job', status: 'in_progress' }] } as never)
  expect((await bar($)).alt).toBe('Next job: Steps 0/1, 0%')
})

test('a new prompt clears a finished list at once', { options: solo('savvy') }, async ($, on) => {
  engine(on)
  await $.tool.call({ tool: PLAN_TOOL, items: STEPS } as never)
  await $.tool.call({ tool: WRAP_UP, recap: 'Done.' } as never)
  await $.turn.start({ text: 'next thing', turnId: 'T2' } as never)
  expect((await bar($)).isEmpty).toBe(true)
})

test('a running houseflow owns the bar; its finish hands the bar back to the list', { options: solo('savvy') }, async ($, on) => {
  engine(on)
  on('ui.open', () => ({ value: { isPlaced: true } }))
  await $.tool.call({ tool: PLAN_TOOL, items: STEPS } as never)
  await $.tool.call({ tool: 'mcp__houseflow__progress', title: 'Ship it', total: 4, done: 1, phase: 'delegate' } as never)
  expect((await bar($)).alt).toBe('Ship it: Tasks 1/4, 25%')
  await $.tool.call({ tool: 'mcp__houseflow__progress', finished: true } as never)
  expect((await bar($)).alt).toBe('Read the current code: Steps 0/3, 0%')
})

test('the terminal draws the same feed as text', { options: solo('savvy') }, async ($, on) => {
  engine(on)
  await $.tool.call({ tool: PLAN_TOOL, items: STEPS } as never)
  await $.tool.call({ tool: PLAN_TOOL, advance: true } as never)
  const drawn = await bar($, 'terminal')
  expect(drawn.source).toBe('')
  expect(drawn.texts).toContain('Build the feature')
  expect(drawn.texts).toContain('Steps 1/3')
})

test('with the option off, only /houseflow feeds the bar', { options: solo('savvy', { always: 'off' }) }, async ($, on) => {
  engine(on)
  await $.tool.call({ tool: PLAN_TOOL, items: STEPS } as never)
  expect((await bar($)).isEmpty).toBe(true)
})

test('the dismiss button hides the list until a new one is written', { options: solo('savvy') }, async ($, on) => {
  engine(on)
  await $.tool.call({ tool: PLAN_TOOL, items: STEPS } as never)
  const ui = await $.ui.mount({ plugin: PLUGIN, surface: 'desktop', component: 'AbovePrompt', props: BAND as never })
  await ui.press({ key: 'savvy-dismiss' })
  await ui.unmount()
  expect((await bar($)).isEmpty).toBe(true)
  await $.tool.call({ tool: PLAN_TOOL, advance: true } as never)
  expect((await bar($)).isEmpty).toBe(true) // still the dismissed list
  await $.tool.call({ tool: PLAN_TOOL, items: STEPS } as never)
  expect((await bar($)).isEmpty).toBe(false)
})

// The agents work outside /houseflow too: a lone launch (a scout, or the scribe the docs feature
// starts) leaves the session's own list on the bar instead of an empty flow.
test("a lone agent launch leaves the session's list on the bar", { options: solo('savvy') }, async ($, on) => {
  engine(on)
  await $.tool.call({ tool: PLAN_TOOL, items: STEPS } as never)
  for (const type of ['houseflow:scout', 'houseflow:scribe']) {
    await $.tool.call({ tool: 'Agent', subagent_type: type, description: 'Look around', prompt: 'Find it.' } as never)
    expect((await bar($)).alt).toBe('Read the current code: Steps 0/3, 0%')
  }
})


// ----------------------------------------------------------------

test('a wrap-up that is blocked leaves the line where the work stands: the step in hand, not finished', { options: solo('savvy') }, async ($, on) => {
  engine(on)
  await $.tool.call({ tool: PLAN_TOOL, items: STEPS } as never)
  await $.tool.call({ tool: WRAP_UP, blocked: true, summary: 'Waiting for your key' } as never)
  const drawn = async () => {
    const ui = await $.ui.mount({ plugin: PLUGIN, surface: 'desktop', component: 'AbovePrompt', props: BAND as never })
    const alt = String((await ui.find({ type: 'Svg' }))?.props.alt)
    await ui.unmount()
    return alt
  }
  expect(await drawn()).toBe('Read the current code: Steps 0/3, 0%')
  // The user answered and the work ended after all.
  await $.tool.call({ tool: WRAP_UP, summary: 'Done' } as never)
  expect(await drawn()).toContain('Done, 100%')
})

test('two task updates at once each keep the other\'s change', { options: solo('savvy') }, async ($, on) => {
  let n = 0
  on('tool.call', { tool: 'TaskCreate' } as never, (() => ({ result: { task: { id: `t${++n}` } } })) as never)
  engine(on)
  const held: Record<string, unknown> = {}
  on('state.set', (_$, e, next) => {
    held[e.key] = e.value
    return next(e)
  })
  for (const subject of ['One', 'Two', 'Three']) await $.tool.call({ tool: 'TaskCreate', subject } as never)
  await Promise.all(['t1', 't2'].map(taskId => $.tool.call({ tool: 'TaskUpdate', taskId, status: 'completed' } as never)))
  expect((held['savvy.plan'] as AutoPlan).items.map(i => i.status)).toEqual(['completed', 'completed', 'pending'])
})
