import { expect, mock, test as kit } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { On } from 'claude-code'


import { calm, rest, solo } from '../solo'
import { JOB_END_CHECKLIST, JOB_END_NO_DOCS, agentSpawn, briefKeyOf, paragraphsOf, withBrief } from './register'

/** Looks once the plugin's work behind each event is done (solo.ts). */
const test = calm(kit)

const PLUGIN = 'houseflow'
const PROGRESS = 'mcp__houseflow__progress'

const band = { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 4, bodyColumns: 100, scroll: { offset: 0, bodyRows: 4 }, view: {} }
const pane = { title: '', isFocused: false, bodyColumns: 60, placement: 'dock', scroll: { offset: 0, bodyRows: 30 }, view: {} } as const

const plan = {
  tool: PROGRESS,
  title: 'Ship the thing',
  phase: 'delegate',
  tasks: [
    { title: 'Write the parser', tier: 'builder' },
    { title: 'Wire the CLI', tier: 'scout', after: [1] },
  ],
} as const

for (const surface of ['terminal', 'desktop'] as const) {
  test(`${surface}: the band shows what the flow reports`, { options: solo('savvy') }, async ($, on) => {
    // Reporting a plan opens nothing.
    const opened: string[] = []
    on('ui.open', (_$, e) => {
      opened.push(e.id)
      return { value: { isPlaced: true } }
    })

    const reported = await $.tool.call(plan as never)
    expect(reported).toMatchObject({ result: 'ok: Tasks 0/2' })

    const ui = await $.ui.mount({ plugin: PLUGIN, surface, component: 'AbovePrompt', props: band })
    // Two planned tasks, none started: the count says so, on the line (desktop) or in text (terminal).
    if (surface === 'desktop') expect(String((await ui.find({ type: 'Svg' }))?.props.source)).toContain('>0/2 tasks<')
    else expect(await ui.find({ type: 'Text', text: '×2 workers' })).toBeDefined()

    await $.tool.call({ tool: PROGRESS, done: 1 } as never)
    expect(opened).toEqual([])
    // The answer is kept first; the job-end checklist follows it.
    expect(String(((await $.tool.call({ tool: PROGRESS, finished: true } as never)) as { result?: unknown }).result)).toMatch(/^ok: Done\n\n\[houseflow\] Before you report:/)
  })

  // The schema's enum and bounds are advice to the model: a call outside them must still draw.
  test(`${surface}: input outside the tool's schema cannot break the drawing`, { options: solo('savvy') }, async ($, on) => {
    on('ui.open', () => ({ value: { isPlaced: true } }))
    const tasks = [
      { title: 'Odd one', tier: '__proto__' },
      { title: 'Odd two', tier: 'constructor' },
      ...Array.from({ length: 500 }, (_, i) => ({ title: `Task ${i}`, tier: 'light' })),
    ]
    const reported = await $.tool.call({ tool: PROGRESS, title: 'Odd input', phase: 'delegate', tasks, total: 1e9 } as never)
    expect(reported).toMatchObject({ result: 'ok: Tasks 0/200' })

    const bar = await $.ui.mount({ plugin: PLUGIN, surface, component: 'AbovePrompt', props: band })
    if (surface === 'desktop') expect(String((await bar.find({ type: 'Svg' }))?.props.source)).toContain('>0/200 tasks<')
    else expect(await bar.find({ type: 'Text', text: '×200 workers' })).toBeDefined()

    const drawn = (await bar.findAll({ type: 'Svg' })).map(el => String(el.props.source)).join('')
    expect(drawn).not.toContain('native code')
    expect(drawn).not.toContain('[object')
  })

  // The stored title is clipped, so the incoming one is clipped before the two are compared.
  test(`${surface}: a title past the cap is still the same flow`, { options: solo('savvy') }, async ($, on) => {
    on('ui.open', () => ({ value: { isPlaced: true } }))
    const long = 'L'.repeat(500)

    const first = await $.tool.call({ tool: PROGRESS, title: long, phase: 'delegate', total: 4, done: 2 } as never)
    expect(first).toMatchObject({ result: 'ok: Tasks 2/4' })

    // Repeating the long title keeps the counters instead of starting over at 0/0.
    expect(await $.tool.call({ tool: PROGRESS, title: long } as never)).toMatchObject({ result: 'ok: Tasks 2/4' })

    const started = await $.tool.call({ tool: PROGRESS, title: 'Another flow', phase: 'delegate', total: 3 } as never)
    expect(started).toMatchObject({ result: 'ok: Tasks 0/3' })
  })
}

const NOW = 86_400_000 * 3 + 12_345
const MODEL = 'claude-opus-5-6'
const spawnOne = (description: string, subagentType: string) =>
  ({ tool_use_id: `t-${description}`, prompt: 'p', description, subagentType, provider: 'engine', parentModel: MODEL, background: false, fork: false }) as never

test('a worker reading file after file changes what the band draws only once', { options: solo('savvy') }, async ($, on) => {
  mock.clock(on, { now: NOW })
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('agent.spawn', () => ({ model: MODEL, agentId: 'w1' }))
  on('tool.call', () => ({ result: {}, text: 'ok' }) as never)
  const writes: string[] = []
  on('state.set', (_$, e, next) => {
    if (e.key === 'savvy.crew') writes.push(e.key)
    return next(e)
  })
  await $.agent.spawn(spawnOne('Read it all', 'Explore'))
  const before = writes.length
  for (const file of ['/a', '/b', '/c']) await $.tool.call({ tool: 'Read', file_path: file, agentId: 'w1' } as never)
  expect(writes.length - before).toBe(1)
  await $.tool.call({ tool: 'Edit', file_path: '/a', agentId: 'w1' } as never)
  expect(writes.length - before).toBe(2)
  // The main session's own calls are not a worker's.
  await $.tool.call({ tool: 'Bash', command: 'ls' } as never)
  expect(writes.length - before).toBe(2)
})


// A new flow keeps when it started; the
// same flow reported again keeps that start, and a new title starts afresh.
test('a new flow keeps its start; reporting the same flow keeps it; a new title starts again', { options: solo('savvy') }, async ($, on) => {
  const clock = mock.clock(on, { now: 5_000 })
  const flows: { startedAt?: number; title?: string }[] = []
  on('state.set', (_$, e, next) => {
    if ((e as { key?: string }).key === 'savvy.flow') {
      const v = (e as { value?: unknown }).value
      flows.push(((v !== null && typeof v === 'object' && 'value' in v ? (v as { value: unknown }).value : v) ?? {}) as never)
    }
    return next(e)
  })
  await $.tool.call(plan as never)
  expect(flows[flows.length - 1]).toMatchObject({ title: 'Ship the thing', startedAt: 5_000 })
  await clock.advance(1_000)
  await $.tool.call({ tool: PROGRESS, done: 1 } as never)
  expect(flows[flows.length - 1]?.startedAt).toBe(5_000)
  await $.tool.call({ tool: PROGRESS, title: 'Another job' } as never)
  expect(flows[flows.length - 1]).toMatchObject({ title: 'Another job', startedAt: 6_000 })
})

// ---------------------------------------------------------------- The job that finishes itself

function quietWorld(on: On, o: { list?: { id: string; status: string }[] } = {}) {
  const clock = mock.clock(on, { now: 100_000 })
  const flows: Record<string, unknown>[] = []
  on('state.set', (_$, e, next) => {
    if ((e as { key?: string }).key === 'savvy.flow') {
      const v = (e as { value?: unknown }).value
      flows.push(((v !== null && typeof v === 'object' && 'value' in v ? (v as { value: unknown }).value : v) ?? {}) as never)
    }
    return next(e)
  })
  on('agent.spawn', (_$, e) => ({ model: 'claude-opus-5-6', agentId: String((e as { description?: string }).description).toLowerCase().replace(/\W+/g, '-') }) as never)
  on('agent.list', () => ({ value: o.list ?? [] }) as never)
  on('turn.complete', () => ({ text: '' }) as never)
  return { clock, flows, last: () => flows[flows.length - 1] ?? {} }
}
const answered = ($: Engine, reason = 'answer') => ($.turn.complete as (e: unknown) => Promise<unknown>)({ reason, answer: 'ok' })
const ended = ($: Engine, agentId: string) => ($.turn.complete as (e: unknown) => Promise<unknown>)({ agentId, reason: 'answer', answer: 'ok' })
const work = ($: Engine, description: string) => $.agent.spawn({ tool_use_id: 't', prompt: 'p', description, subagentType: 'Explore', provider: 'engine', parentModel: 'claude-opus-5-6', background: false, fork: false } as never)

test('all done and no agent at work for 3 minutes, the job finishes itself at an answered turn; not before', { options: solo('savvy') }, async ($, on) => {
  const { clock, last } = quietWorld(on)
  await $.tool.call({ tool: PROGRESS, title: 'Quiet job', phase: 'delegate', total: 2 } as never)
  await work($, 'Write it')
  await clock.advance(60_000)
  await ended($, 'write-it')
  await $.tool.call({ tool: PROGRESS, done: 2 } as never)
  // Answered a minute after the last worker ended: still open.
  await clock.advance(60_000)
  await answered($)
  expect(last()).toMatchObject({ isFinished: false })
  // A turn that did not answer never finishes it.
  await clock.advance(5 * 60_000)
  await answered($, 'aborted')
  expect(last()).toMatchObject({ isFinished: false })
  await answered($)
  const at = 100_000 + 7 * 60_000
  expect(last()).toMatchObject({ title: 'Quiet job', isFinished: true, phase: 'close', doneAt: at, isSelfFinished: true, startedAt: 100_000 })
  // The lead's late finished: true is the same job: its end, its start, the checklist; no blank job.
  await clock.advance(30_000)
  const late = String(((await $.tool.call({ tool: PROGRESS, finished: true } as never)) as { result?: unknown }).result)
  expect(late).toBe(`ok: Done\n\n${JOB_END_NO_DOCS}`)
  expect(last()).toMatchObject({ title: 'Quiet job', isFinished: true, doneAt: at, startedAt: 100_000 })
  // A new title is a new job, as ever.
  await $.tool.call({ tool: PROGRESS, title: 'Next job' } as never)
  expect(last()).toMatchObject({ title: 'Next job', isFinished: false, startedAt: at + 30_000 })
})

test('an agent at work in the engine or steps left: never finished by itself; after a self-finish a new plan is a new job', { options: solo('savvy') }, async ($, on) => {
  const engine = [{ id: 'bg', status: 'running' }]
  const { clock, last } = quietWorld(on, { list: engine })
  await $.tool.call({ tool: PROGRESS, title: 'Busy job', phase: 'delegate', total: 2, done: 2 } as never)
  await clock.advance(10 * 60_000)
  await answered($)
  expect(last()).toMatchObject({ isFinished: false })
  engine.length = 0
  await $.tool.call({ tool: PROGRESS, total: 3 } as never)
  await clock.advance(10 * 60_000)
  await answered($)
  expect(last()).toMatchObject({ isFinished: false, done: 2, total: 3 })
  await $.tool.call({ tool: PROGRESS, done: 3 } as never)
  await clock.advance(10 * 60_000)
  await answered($)
  expect(last()).toMatchObject({ isFinished: true, isSelfFinished: true })
  // A plan sent after the self-finish (no title) is a new job, as after any end: its own start, nothing carried.
  await $.tool.call({ tool: PROGRESS, phase: 'plan', total: 3 } as never)
  expect(last()).toMatchObject({ title: 'houseflow', isFinished: false, done: 0, total: 3, startedAt: 100_000 + 30 * 60_000 })
  expect(last().isSelfFinished).toBeUndefined()
})

// ---------------------------------------------------------------- Background repeated in briefs

const BACKGROUND = 'Repo: C:\work\app (the app, plugin id app). Branch feature/x is checked out. Read docs/AGENT-BRIEF.md first, then src/core/NOTES.md (newest sections). Never touch src/gate/ or the generated files; run the build, then the tests one filter at a time, never the whole suite at once.'
const OTHER = 'Task: add the export button to the toolbar, keep its tooltip short, and make the button disabled while an export is running; the test next to the toolbar proves both states. Do not change any other control in the toolbar, and keep the icon set as it is.'
const STEP_LINE = 'Progress reporting: before any other work, call `mcp__houseflow__step` with `total` (your plan in 3-8 steps) and `done: 0`; call it again with `done` and a few-word `note` as each step finishes. It only draws a progress bar.'
const DOCS_LINE = 'Project brief: read c:/work/app/docs/AGENT-BRIEF.md first: the project rules, test command and where things live, and everything else the agents need to know before they touch a single file in it.'

// Each launch its own task (a description met before is a return round of that task).
let launches = 0
const launch = ($: Engine, prompt: string, extra: Record<string, unknown> = {}) =>
  $.agent.spawn({ tool_use_id: 't', prompt, description: `Do it ${++launches}`, subagentType: 'houseflow:builder', provider: 'engine', parentModel: 'claude-opus-5-6', background: false, fork: false, ...extra } as never)

function briefWorld(on: On, o: { refuse?: boolean } = {}) {
  mock.clock(on, { now: 1_000 })
  mock.store(on)
  on('session.cwd', () => ({ value: 'C:\work\app' }) as never)
  on('agent.spawn', () => (o.refuse ? { deny: 'over the limit' } : { model: 'claude-opus-5-6', agentId: `a${Math.random()}` }) as never)
  return o
}

const progressText = async ($: Engine, input: Record<string, unknown> = { done: 1 }) => String(((await $.tool.call({ tool: PROGRESS, ...input } as never)) as { result?: unknown }).result)

test('paragraphs: the long ones only, each once; the lines the plugin adds never count', () => {
  const got = paragraphsOf(`${BACKGROUND}\n\nShort line.\n\n${BACKGROUND.replace(/ /g, '   ')}\n\n${STEP_LINE}\n\n${DOCS_LINE}`)
  expect(got).toHaveLength(1)
  expect(got[0]!.text.startsWith('Repo: C:\work\app')).toBe(true)
  expect(paragraphsOf(`${BACKGROUND.toUpperCase()}`)[0]!.hash).toBe(got[0]!.hash)
  expect(paragraphsOf(undefined)).toEqual([])
})

test('withBrief: a repeat in the same project is found once; another project is apart', () => {
  const [p] = paragraphsOf(BACKGROUND)
  const first = withBrief(undefined, 'c:/work/app', [p!], 1)
  expect(first.repeat).toBeNull()
  const second = withBrief(first.stored, 'c:/work/app', [p!], 2)
  expect(second.repeat?.hash).toBe(p!.hash)
  expect(withBrief(second.stored, 'c:/work/app', [p!], 3).repeat).toBeNull()
  expect(withBrief(first.stored, 'c:/work/other', [p!], 2).repeat).toBeNull()
  expect(withBrief('junk', 'c:/work/app', [p!], 1).repeat).toBeNull()
})

test('a background written into two briefs is said once, on the next progress call; resumes and refusals do not count', { options: { ...solo('savvy'), docs: 'on' } }, async ($, on) => {
  briefWorld(on)
  await $.tool.call(plan as never)
  await launch($, `${BACKGROUND}\n\n${OTHER}`)
  // A resume's message is not a brief.
  await launch($, BACKGROUND, { resume: { agentId: 'a-old' } })
  expect(await progressText($)).toBe('ok: Tasks 1/2')
  await launch($, `${BACKGROUND}\n\nTask: something else entirely.`)
  const said = await progressText($, { done: 2 })
  expect(said.startsWith('ok: Tasks 2/2\n\n[houseflow] You wrote the same background into two agent briefs ("Repo: C:\work\app (the app, plugin id app).')).toBe(true)
  expect(said).toContain('…"). Make it a project agent (houseflow project-agents.md) or add it to the project\'s docs/AGENT-BRIEF.md, then tell the user.')
  // Said once: a third brief with it, and the next call, say nothing more.
  await launch($, `${BACKGROUND}\n\nTask: a third one.`)
  expect(await progressText($, { done: 2 })).toBe('ok: Tasks 2/2')
  // The step line savvy adds, written into every brief, never matches.
  await launch($, `${STEP_LINE}\n\n${DOCS_LINE}`)
  await launch($, `${STEP_LINE}\n\n${DOCS_LINE}`)
  expect(await progressText($, { done: 2 })).toBe('ok: Tasks 2/2')
})

test('a refused spawn keeps nothing, so its retry is not a repeat; a subagent’s progress call takes no note', { options: solo('savvy') }, async ($, on) => {
  const o = briefWorld(on, { refuse: true })
  await $.tool.call(plan as never)
  expect(await launch($, BACKGROUND)).toMatchObject({ deny: 'over the limit' })
  expect(await launch($, BACKGROUND)).toMatchObject({ deny: 'over the limit' })
  // Let through at last: its first real start, not a repeat.
  o.refuse = false
  expect((await launch($, BACKGROUND)) as { agentId?: string }).toHaveProperty('agentId')
  expect(await progressText($)).toBe('ok: Tasks 1/2')
  expect(await $.tool.call({ tool: PROGRESS, agentId: 'w1', done: 2 } as never)).toMatchObject({ result: 'ignored: only the main session reports the flow' })
  await launch($, BACKGROUND)
  expect(await $.tool.call({ tool: PROGRESS, agentId: 'w1', done: 2 } as never)).toMatchObject({ result: 'ignored: only the main session reports the flow' })
  expect(await progressText($)).toContain('[houseflow] You wrote the same background')
})

test('the scribe’s brief (the living docs write it, the same each time) never counts as background', { options: solo('savvy') }, async ($, on) => {
  briefWorld(on)
  await $.tool.call(plan as never)
  await launch($, BACKGROUND, { subagentType: 'houseflow:scribe' })
  await launch($, BACKGROUND, { subagentType: 'houseflow:scribe' })
  expect(await progressText($)).toBe('ok: Tasks 1/2')
})

test('finished: true answers with the job-end checklist after the answer', { options: { ...solo('savvy'), docs: 'on' } }, async ($, on) => {
  briefWorld(on)
  await $.tool.call(plan as never)
  expect(await progressText($, { finished: true })).toBe(`ok: Done\n\n${JOB_END_CHECKLIST}`)
  expect(JOB_END_CHECKLIST).toContain("under '## Lessons' in docs/AGENT-BRIEF.md, outside the houseflow-docs markers")
  // A worker's call is still ignored, with no checklist.
  expect(await $.tool.call({ tool: PROGRESS, agentId: 'w1', finished: true } as never)).toMatchObject({ result: 'ignored: only the main session reports the flow' })
})

test('with the living docs off neither note leads to a new docs/AGENT-BRIEF.md', { options: solo('savvy') }, async ($, on) => {
  briefWorld(on)
  await $.tool.call(plan as never)
  await launch($, BACKGROUND)
  await launch($, BACKGROUND)
  const said = await progressText($, { done: 2 })
  expect(said).toContain('[houseflow] You wrote the same background')
  expect(said).toContain('only if the project already has a docs/AGENT-BRIEF.md, add it there (do not create that file), then tell the user.')
  expect(await progressText($, { finished: true })).toBe(`ok: Done\n\n${JOB_END_NO_DOCS}`)
  expect(JOB_END_NO_DOCS).toContain('in your report to the user')
  expect(JOB_END_NO_DOCS).toContain('only if the project already has a docs/AGENT-BRIEF.md')
  expect(JOB_END_NO_DOCS).toContain('do not create that file')
})

// ----------------------------------------------------------------

test('withBrief: a return round (a description met before) keeps and says nothing', () => {
  const [p] = paragraphsOf(BACKGROUND)
  const key = briefKeyOf('c:/work/app', 'builder')
  const first = withBrief(undefined, key, [p!], 1, 'Add the toggle')
  const again = withBrief(first.stored, key, [p!], 2, '  add the   toggle ')
  expect(again).toMatchObject({ repeat: null, isChanged: false })
  expect(withBrief(first.stored, key, [p!], 3, 'Another task').repeat?.hash).toBe(p!.hash)
})

test("a builder's brief pasted into a reviewer's, security's or another tier's brief is no repeat; a return round is none either", { options: solo('savvy') }, async ($, on) => {
  briefWorld(on)
  await $.tool.call(plan as never)
  await launch($, BACKGROUND, { description: 'Build the toggle' })
  for (const subagentType of ['houseflow:reviewer', 'houseflow:security', 'houseflow:tester']) await launch($, BACKGROUND, { subagentType })
  // The builder's return round: the same task sent again.
  await launch($, BACKGROUND, { description: 'Build the toggle' })
  expect(await progressText($)).toBe('ok: Tasks 1/2')
  // A second tester task with it: the same tier, a new task: said.
  await launch($, BACKGROUND, { subagentType: 'houseflow:tester' })
  expect(await progressText($)).toContain('[houseflow] You wrote the same background')
})

// ----------------------------------------------------------------

// What `$.state` holds of savvy, as its writes leave it.
function savvyState(on: On) {
  const held: Record<string, unknown> = {}
  on('state.set', { plugin: PLUGIN }, (_$, e, next) => {
    const v = e.value as { shape?: unknown; value?: unknown } | null
    held[e.key] = v !== null && typeof v === 'object' && 'shape' in v ? v.value : v
    return next(e)
  })
  return held
}

for (const reason of ['clear', 'resume', 'logout'] as const) {
  test(`session.end (${reason}): ${reason === 'logout' ? 'nothing is emptied' : 'the plan and the flow go, the running agents stay'}`, { options: solo('savvy') }, async ($, on) => {
    briefWorld(on)
    const held = savvyState(on)
    on('session.end', (_$, e) => ({ sessionId: (e as { sessionId: string }).sessionId }) as never)
    on('turn.complete', () => ({ text: '' }) as never)
    on('tool.call', () => ({ result: {} }) as never)
    await $.tool.call(plan as never)
    await $.tool.call({ tool: 'TodoWrite', todos: [{ content: 'One', status: 'in_progress' }, { content: 'Two', status: 'pending' }] } as never)
    await launch($, 'Task: a short one.')
    await launch($, 'Task: another.')
    const [done, going] = held['savvy.agents'] as { agentId: string }[]
    await ($.turn.complete as (e: unknown) => Promise<unknown>)({ agentId: done!.agentId, turnId: 'w', reason: 'answer', answer: 'ok' })
    expect(held['savvy.flow']).toMatchObject({ title: 'Ship the thing' })
    expect((held['savvy.plan'] as { items: unknown[] }).items).toHaveLength(2)
    await $.session.end({ reason, sessionId: 's-old', resume: { id: 's-old' } } as never)
    if (reason === 'logout') {
      expect(held['savvy.flow']).toMatchObject({ title: 'Ship the thing' })
      expect(held['savvy.plan']).not.toBeNull()
      expect(held['savvy.agents']).toHaveLength(2)
      return
    }
    expect(held['savvy.flow']).toBeNull()
    expect(held['savvy.plan']).toBeNull()
    expect((held['savvy.agents'] as { agentId: string }[]).map(a => a.agentId)).toEqual([going!.agentId])
    // The band's own slice follows, so the line shows the running agent alone.
    expect(held['savvy.crew']).toHaveLength(1)
  })
}

// The engine (and the kit) keeps a resume's prompt whatever a hook sends down, so what the hook passes on is looked at.
test('a resumed agent is sent its message as it is: the step paragraph goes into a first brief only', async () => {
  const passed = async (extra: Record<string, unknown>) => {
    let prompt = ''
    const e = { tool_use_id: 't', prompt: 'Go on.', description: 'Do it', subagentType: 'houseflow:builder', provider: 'engine', parentModel: 'm', background: false, fork: false, ...extra }
    await agentSpawn({} as never, e as never, (async (ev: { prompt: string }) => {
      prompt = ev.prompt
      return { deny: 'only looking' }
    }) as never)
    return prompt
  }
  expect(await passed({})).toContain('mcp__houseflow__step')
  expect(await passed({ resume: { agentId: 'a1' } })).toBe('Go on.')
})

// ---------------------------------------------------------------- the workers on the line

const lineAlt = async ($: Engine): Promise<string> => {
  const ui = await $.ui.mount({ plugin: PLUGIN, surface: 'desktop', component: 'AbovePrompt', props: band })
  const alt = String((await ui.find({ type: 'Svg' }))?.props.alt ?? '')
  await ui.unmount()
  return alt
}

test('an agent whose end is never heard leaves the line once the engine no longer lists it; one still listed stays, however quiet', { options: solo('savvy'), timeoutMs: 30_000 }, async ($, on) => {
  const engine = [{ id: 'lost', status: 'running' }, { id: 'going', status: 'running' }, { id: 'over', status: 'running' }]
  const { clock } = quietWorld(on, { list: engine })
  await $.tool.call({ tool: PROGRESS, title: 'A job', phase: 'delegate', total: 4, done: 1 } as never)
  for (const one of ['Lost', 'Going', 'Over']) await work($, one)
  expect(await lineAlt($)).toBe('A job: Tasks 1/4, 25%, 3 workers')
  // One is gone from the list, another the engine says is over.
  engine.splice(0, 1)
  engine[1]!.status = 'completed'
  await clock.advance(30_000)
  await rest()
  expect(await lineAlt($), 'one look is not enough').toBe('A job: Tasks 1/4, 25%, 3 workers')
  await clock.advance(30_000)
  await rest()
  expect(await lineAlt($)).toBe('A job: Tasks 1/4, 25%, 2 workers')
  for (let i = 0; i < 6; i++) {
    await clock.advance(30_000)
    await rest()
  }
  expect(await lineAlt($)).toBe('A job: Tasks 1/4, 25%, 1 worker')
})

test('an agent not in the list that still works is not ended, and one ended too early is back with its next request', { options: solo('savvy'), timeoutMs: 30_000 }, async ($, on) => {
  const { clock } = quietWorld(on, { list: [] })
  answers(on)
  await work($, 'Busy')
  for (let i = 0; i < 8; i++) {
    await clock.advance(30_000)
    await rest()
    await asks($, 'busy')
  }
  expect(await lineAlt($)).toBe('Busy: 1 running, 0%, 1 worker')
  for (let i = 0; i < 4; i++) {
    await clock.advance(30_000)
    await rest()
  }
  expect(await lineAlt($)).toBe('')
  await asks($, 'busy')
  expect(await lineAlt($)).toBe('Busy: 1 running, 0%, 1 worker')
})

test('after /clear an agent that was at work and is gone from the list leaves the line too', { options: solo('savvy'), timeoutMs: 30_000 }, async ($, on) => {
  const engine = [{ id: 'left-over', status: 'running' }]
  const { clock } = quietWorld(on, { list: engine })
  on('session.end', (_$, e) => ({ sessionId: (e as { sessionId: string }).sessionId }) as never)
  await work($, 'Left over')
  await $.session.end({ reason: 'clear', sessionId: 's-old' } as never)
  expect(await lineAlt($)).toBe('Left over: 1 running, 0%, 1 worker')
  engine.length = 0
  for (let i = 0; i < 4; i++) {
    await clock.advance(30_000)
    await rest()
  }
  expect(await lineAlt($)).toBe('')
})

for (const [how, answer] of [
  ['is refused', () => ({ deny: 'cut' })],
  ['is no list', () => ({ value: 'soon' })],
  ['never answers', () => new Promise(() => {})],
] as const) {
  kit(`the engine's list that ${how} ends nobody; with nobody at work it is not asked for`, { options: solo('savvy'), timeoutMs: 30_000 }, async ($, on) => {
    let asked = 0
    on('agent.*' as never, ((_: unknown, e: { tool_use_id?: string }, next: (e: unknown) => unknown) => (e.tool_use_id !== undefined ? next(e) : (asked++, answer()))) as never)
    const { clock } = quietWorld(on)
    await clock.advance(120_000)
    await rest(20)
    expect(asked).toBe(0)
    await work($, 'Quiet')
    await rest(20)
    for (let i = 0; i < 8; i++) {
      await clock.advance(30_000)
      await rest(20)
    }
    expect(asked).toBeGreaterThan(0)
    expect(await lineAlt($)).toBe('Quiet: 1 running, 0%, 1 worker')
    // Its end heard after all: the looks stop with it.
    void ended($, 'quiet')
    await clock.advance(30_000)
    await rest(20)
    const at = asked
    await clock.advance(120_000)
    await rest(20)
    expect(asked).toBe(at)
  })
}

test('an agent at work through /clear stays on the line, the finished go; the terminal counts those since the houseflow started', { options: solo('savvy') }, async ($, on) => {
  const { clock } = quietWorld(on, { list: [{ id: 'early', status: 'running' }, { id: 'new', status: 'running' }] })
  on('session.end', (_$, e) => ({ sessionId: (e as { sessionId: string }).sessionId }) as never)
  const count = async () => {
    const ui = await $.ui.mount({ plugin: PLUGIN, surface: 'terminal', component: 'AbovePrompt', props: band })
    const text = String((await ui.find({ type: 'Text', text: /^×/ }))?.text ?? '')
    await ui.unmount()
    return text
  }
  await work($, 'Old')
  await work($, 'Early')
  await ended($, 'old')
  expect(await count()).toBe('×2 workers')
  await clock.advance(1_000)
  await $.tool.call({ tool: PROGRESS, title: 'A job', phase: 'delegate', total: 3 } as never)
  expect(await count()).toBe('×1 worker')
  await clock.advance(1_000)
  await work($, 'New')
  await ended($, 'early')
  expect(await count()).toBe('×2 workers')
  await $.session.end({ reason: 'clear', sessionId: 's-old' } as never)
  expect(await lineAlt($)).toBe('New: 1 running, 0%, 1 worker')
})

// ----------------------------------------------------------------

type Kept = { agentId: string; status: string; steps: number }[]
const asks = async ($: Engine, agentId: string) => {
  for await (const _ of ($.turn.step as (e: unknown) => AsyncIterable<unknown>)({ turnId: agentId, index: 0, model: MODEL, messageCount: 1, agentId })) void _
}
const answers = (on: On) =>
  on('turn.step', async function* (_$, e) {
    return { turnId: e.turnId, index: e.index, answer: '', toolUses: [], stopReason: 'end_turn', usage: { model: MODEL, input_tokens: 1000, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } } as never
  })

for (const where of ['read', 'write'] as const) {
  kit(`agents ending close together, the state's ${where} slow: each is ended, and its requests counted once`, { options: solo('savvy') }, async ($, on) => {
    let kept: Kept = []
    let isSlow = false
    on('state.*' as never, (async (_: unknown, e: { key: string; value?: unknown }, next: (e: unknown) => Promise<unknown>) => {
      const out = await next(e)
      if (e.key !== 'savvy.agents') return out
      if ('value' in e) kept = e.value as Kept
      if (isSlow && 'value' in e === (where === 'write')) await rest(4)
      return out
    }) as never)
    quietWorld(on)
    answers(on)
    const ids = ['a1', 'a2', 'a3']
    for (const id of ids) await work($, id)
    await rest()
    for (const id of ids) await asks($, id)
    isSlow = true
    await Promise.all(
      ids.map(async (id, i) => {
        await rest(i * 2)
        await ended($, id)
      }),
    )
    await rest(40)
    expect(kept.map(a => `${a.agentId}:${a.status}:${a.steps}`)).toEqual(['a1:done:1', 'a2:done:1', 'a3:done:1'])
  })
}

test("a change that is refused is tried again ahead of the next one, in order: the figures and the ends are not lost", { options: solo('savvy') }, async ($, on) => {
  let kept: Kept = []
  let refusals = 0
  on('state.set', { plugin: PLUGIN, key: 'savvy.agents' }, ((_: unknown, e: { value: Kept }, next: (e: unknown) => unknown) => {
    if (refusals > 0) return refusals--, { deny: 'cut' }
    kept = e.value
    return next(e)
  }) as never)
  quietWorld(on)
  answers(on)
  for (const id of ['a1', 'a2']) await work($, id)
  for (const id of ['a1', 'a1', 'a2']) await asks($, id)
  refusals = 1
  await ended($, 'a1')
  expect(kept.map(a => a.status)).toEqual(['running', 'running'])
  await asks($, 'a2')
  await ended($, 'a2')
  expect(kept.map(a => `${a.agentId}:${a.status}:${a.steps}`)).toEqual(['a1:done:2', 'a2:done:2'])
})

kit('a write of the houseflow that never answers holds up no launch and no turn; the next report says the flow as it is, and a late one changes nothing', { options: solo('savvy'), timeoutMs: 20_000 }, async ($, on) => {
  let hang = false
  let late: (() => void) | null = null
  on('state.*' as never, ((_: unknown, e: { key: string; value?: unknown }, next: (e: unknown) => unknown) => {
    if (!hang || e.key !== 'savvy.flow' || !('value' in e)) return next(e)
    hang = false
    return new Promise(r => (late = () => r(next(e))))
  }) as never)
  const { last } = quietWorld(on)
  on('tool.call', () => ({ result: {} }) as never)
  const progress = async (input: Record<string, unknown>) => String(((await $.tool.call({ tool: PROGRESS, ...input } as never)) as { result?: unknown }).result)
  expect(await progress({ title: 'A job', total: 4, phase: 'delegate' })).toBe('ok: Tasks 0/4')
  hang = true
  // The launch's count is the write that hangs.
  expect(await $.tool.call({ tool: 'Agent', subagent_type: 'houseflow:builder', description: 'x', prompt: 'p' } as never)).toMatchObject({ result: {} })
  await rest()
  expect(late === null).toBe(false)
  await new Promise<void>(r => (globalThis as unknown as { setTimeout: (f: () => void, ms: number) => void }).setTimeout(r, 3100))
  // Two events: one lets go of the first try, the job's end in the same line follows it.
  await $.tool.call({ tool: 'TodoWrite', todos: [] } as never)
  await rest(20)
  expect(await progress({ done: 2 })).toBe('ok: Tasks 2/4')
  late!()
  await rest(20)
  expect(await progress({ done: 3 })).toBe('ok: Tasks 3/4')
  expect(last()).toMatchObject({ title: 'A job', done: 3, running: 0 })
})

// ----------------------------------------------------------------

const stale = () => new Promise<void>(r => (globalThis as unknown as { setTimeout: (f: () => void, ms: number) => void }).setTimeout(r, 3100))

for (const [how, bad] of [
  ['its tasks a JSON text', { tasks: '[{"title":"A","tier":"builder"}]' }],
  ['a task that is null, one that is a word, one without a title', { tasks: [null, 'A', { tier: 'builder' }] }],
  ['odd fields in a task', { tasks: [{ title: 7, tier: 'builder' }, { title: 'Real', tier: 3, after: 'x' }] }],
  ['a number for a title', { title: 7 }],
  ['words for numbers', { total: 'three', done: {} }],
] as const) {
  test(`a progress call with ${how} holds nothing up: it and the calls after it reach the flow`, { options: solo('savvy') }, async ($, on) => {
    const { last } = quietWorld(on)
    const said = async (input: Record<string, unknown>) => String(((await $.tool.call({ tool: PROGRESS, ...input } as never)) as { result?: unknown }).result)
    expect(await said({ title: 'Job', total: 3, phase: 'delegate', ...bad })).toMatch(/^ok: Tasks/)
    expect(last()).toMatchObject({ phase: 'delegate', isFinished: false })
    if (how === 'odd fields in a task') expect(last().tasks).toMatchObject([{ title: 'Real', after: [] }])
    expect(await said({ title: 'Job', total: 3, done: 1, phase: 'delegate' })).toBe('ok: Tasks 1/3')
    expect(last()).toMatchObject({ title: 'Job', total: 3, done: 1 })
  })
}

test('tasks that cannot be read leave the plan as it was', { options: solo('savvy') }, async ($, on) => {
  const { last } = quietWorld(on)
  await $.tool.call(plan as never)
  await $.tool.call({ tool: PROGRESS, tasks: [null] } as never)
  expect(last()).toMatchObject({ total: 2, tasks: [{ title: 'Write the parser' }, { title: 'Wire the CLI' }] })
})

for (const [what, key] of [['the read of the houseflow', 'savvy.flow'], ['the clock', 'clock'], ["the engine's list", 'list']] as const) {
  kit(`${what} never answers at the main turn's end: the turn ends all the same`, { options: solo('savvy'), timeoutMs: 15_000 }, async ($, on) => {
    let hang = false
    const holds = (isIt: (e: { key?: string; ms?: number; tool_use_id?: string }) => boolean) => ((_: unknown, e: { key?: string }, next: (e: unknown) => unknown) => (hang && isIt(e) ? ((hang = false), new Promise(() => {})) : next(e))) as never
    on('state.get', holds(e => key === 'savvy.flow' && e.key === key))
    on('clock.*' as never, holds(e => key === 'clock' && e.ms === undefined))
    on('agent.*' as never, holds(e => key === 'list' && e.tool_use_id === undefined))
    const { clock } = quietWorld(on)
    await $.tool.call({ tool: PROGRESS, title: 'Job', total: 1, done: 1, phase: 'delegate' } as never)
    await rest()
    hang = true
    let isEnded = false
    void answered($).then(() => (isEnded = true))
    await rest(20)
    expect({ isEnded, hang }).toEqual({ isEnded: false, hang: false })
    // No other event comes: the engine's own timer lets go of it.
    await clock.advance(3000)
    await rest(20)
    expect(isEnded).toBe(true)
  })
}

kit('with no houseflow at work the main turn\'s end asks savvy nothing', { options: solo('savvy') }, async ($, on) => {
  let reads = 0
  on('state.get', { plugin: PLUGIN, key: 'savvy.flow' }, (_, e, next) => (reads++, next(e)))
  quietWorld(on)
  await answered($)
  await rest()
  const first = reads
  for (let i = 0; i < 3; i++) await answered($)
  expect({ first, after: reads - first }).toEqual({ first: 1, after: 0 })
})

kit('a step report of an agent not known is answered though the state is not', { options: solo('savvy'), timeoutMs: 15_000 }, async ($, on) => {
  let hang = true
  on('state.get', { plugin: PLUGIN, key: 'savvy.agents' }, ((_: unknown, e: unknown, next: (e: unknown) => unknown) => (hang ? new Promise(() => {}) : next(e))) as never)
  const { clock } = quietWorld(on)
  let said: unknown
  void $.tool.call({ tool: 'mcp__houseflow__step', agentId: 'ghost', done: 1, total: 2 } as never).then(r => (said = r))
  await rest(20)
  expect(said).toBeUndefined()
  await clock.advance(3000)
  await rest(20)
  hang = false
  expect(said).toMatchObject({ result: 'ignored: no row for agent ghost' })
})

kit('the finished list cleared at a session\'s start, its write answered late, does not take a newer list away', { options: solo('savvy'), timeoutMs: 15_000 }, async ($, on) => {
  let hang = false
  let late: (() => void) | null = null
  const held = savvyState(on)
  on('state.*' as never, ((_: unknown, e: { key: string; value?: unknown }, next: (e: unknown) => unknown) => {
    if (!hang || e.key !== 'savvy.plan' || !('value' in e)) return next(e)
    hang = false
    return new Promise(r => (late = () => r(next(e))))
  }) as never)
  quietWorld(on)
  on('settings.read', () => ({ value: {} }) as never)
  on('tool.register', () => ({ value: undefined }) as never)
  on('session.start', (_$, e) => ({ cwd: (e as { cwd: string }).cwd }) as never)
  on('tool.call', () => ({ result: {} }) as never)
  const todos = (status: string, content: string) => $.tool.call({ tool: 'TodoWrite', todos: [{ content, status }] } as never)
  await todos('completed', 'Old')
  await rest()
  hang = true
  await $.session.start({ source: 'resume', cwd: '/w', surface: 'desktop', isInteractive: true } as never)
  await rest()
  expect(late === null).toBe(false)
  await stale()
  await todos('in_progress', 'New')
  await rest(20)
  late!()
  await rest(20)
  expect(held['savvy.plan']).toMatchObject({ items: [{ content: 'New', status: 'in_progress' }] })
})
