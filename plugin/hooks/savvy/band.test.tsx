import { expect, mock, test as kit } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { On } from 'claude-code'


import { calm, solo } from '../solo'

/** Looks once the plugin's work behind each event is done (solo.ts). */
const test = calm(kit)

const NOW = Date.parse('2026-10-10T02:00:00Z')
const BAND = { component: 'AbovePrompt', props: { hasSurvey: false, isWorking: false, maxRows: 10, bodyColumns: 100 } as never } as const

async function session($: Engine, on: On) {
  mock.clock(on, { now: NOW })
  mock.env(on, { LANG: 'en_US.UTF-8' })
  on('settings.read', async () => ({ value: {} }) as never)
  on('session.start', async () => ({ cwd: '/repo' }) as never)
  await $.session.start({ source: 'startup', cwd: '/repo', surface: 'terminal', isInteractive: true } as never)
  await $.tool.call({ tool: 'mcp__houseflow__progress', title: 'Ship it', total: 4, done: 1, phase: 'delegate' } as never)
}

async function band($: Engine, surface: 'terminal' | 'desktop') {
  const ui = await $.ui.mount({ plugin: 'houseflow', surface, ...BAND })
  const svg = await ui.findAll({ type: 'Svg' })
  const title = await ui.findAll({ type: 'Text', text: /^Ship it$/ })
  const label = await ui.findAll({ type: 'Text', text: /^Tasks 1\/4$/ })
  await ui.unmount()
  return { svg: svg.length, title: title.length, label: label.length }
}

test('terminal: the row draws the title, bar and label as text, not an Svg', { options: solo('savvy') }, async ($, on) => {
  await session($, on)
  expect(await band($, 'terminal')).toEqual({ svg: 0, title: 1, label: 1 })
})

test('desktop: the row is one Svg, the progress line', { options: solo('savvy') }, async ($, on) => {
  await session($, on)
  expect(await band($, 'desktop')).toEqual({ svg: 1, title: 0, label: 0 })
})

test("a worker's model requests and steps leave what the band reads unwritten", { options: solo('savvy') }, async ($, on) => {
  const MODEL = 'claude-opus-5-6'
  // Every hook beneath the plugin is in place before the test first calls $.
  const writes: string[] = []
  const reads: string[] = []
  let isWatchingReads = false
  on('state.set', (_$, e, next) => {
    if (e.key === 'savvy.crew' || e.key === 'savvy.agents') writes.push(e.key)
    return next(e)
  })
  on('state.get', (_$, e, next) => {
    if (isWatchingReads) reads.push(e.key)
    return next(e)
  })
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('agent.spawn', () => ({ model: MODEL, agentId: 'a1' }))
  on('turn.complete', () => ({ text: '' }) as never)
  on('turn.step', async function* (_$, e) {
    const usage = { model: MODEL, input_tokens: 1000, output_tokens: 200, cache_read_input_tokens: 5000, cache_creation_input_tokens: 100 }
    return { turnId: e.turnId, index: e.index, answer: '', toolUses: [], stopReason: 'end_turn', usage } as never
  })
  mock.clock(on, { now: NOW })
  mock.env(on, { LANG: 'en_US.UTF-8' })
  await $.agent.spawn({ tool_use_id: 't1', prompt: 'p', description: 'Write the parser', subagentType: 'houseflow:builder', provider: 'engine', parentModel: MODEL, background: false, fork: false } as never)
  expect(writes.filter(k => k === 'savvy.crew'), 'the spawn adds the run to the band').toHaveLength(1)

  const crewAt = writes.length
  for (let i = 0; i < 3; i++) {
    const stream = ($.turn.step as (e: unknown) => AsyncIterable<unknown>)({ turnId: 'turn', index: i, model: MODEL, messageCount: 1, agentId: 'a1' })
    for await (const _ of stream) void _
  }
  // Three model requests: savvy's own list is written each time, the band's slice never.
  expect(writes.slice(crewAt).filter(k => k === 'savvy.agents').length, "savvy's own list is written").toBe(3)
  expect(writes.slice(crewAt).filter(k => k === 'savvy.crew'), "the band's slice is not").toHaveLength(0)
  // A step reported moves the worker along the bar: one write of the slice. The same step again
  // with another note does not move it, so does not write it.
  expect(await $.tool.call({ tool: 'mcp__houseflow__step', agentId: 'a1', done: 1, total: 3, note: 'Reading' } as never)).toMatchObject({ result: 'ok' })
  expect(writes.slice(crewAt).filter(k => k === 'savvy.crew')).toHaveLength(1)
  expect(await $.tool.call({ tool: 'mcp__houseflow__step', agentId: 'a1', done: 1, total: 3, note: 'Still reading' } as never)).toMatchObject({ result: 'ok' })
  expect(writes.slice(crewAt).filter(k => k === 'savvy.crew')).toHaveLength(1)

  // The band reads its slice, never the whole list, and still counts and walks with the run.
  isWatchingReads = true
  const ui = await $.ui.mount({ plugin: 'houseflow', surface: 'desktop', ...BAND })
  const source = (await ui.findAll({ type: 'Svg' })).map(el => String(el.props.source)).join('')
  // The line says the worker after the count.
  expect(source).toContain('>1 worker<')
  await ui.unmount()
  isWatchingReads = false
  expect(reads).toContain('savvy.crew')
  expect(reads).not.toContain('savvy.agents')

  // The run finishing is a change the band draws: one write more.
  await ($.turn.complete as (e: unknown) => Promise<unknown>)({ agentId: 'a1', reason: 'answer', answer: 'ok' })
  expect(writes.slice(crewAt).filter(k => k === 'savvy.crew'), 'finishing is written once').toHaveLength(2)
})

// Fable is the reserve model. A worker running on it is said in gold at the end of the line
// (and in the terminal's row); one on Opus is not.
test('a worker on Fable is said in gold; one on Opus is not', { options: solo('savvy') }, async ($, on) => {
  const models: Record<string, string> = { p1: 'claude-fable-5-2', b1: 'claude-opus-5-6' }
  on('agent.spawn', (_$, e) => {
    const id = e.description === 'Hard bug' ? 'p1' : 'b1'
    return { model: models[id], agentId: id } as never
  })
  await session($, on)
  const spawn = (description: string, subagentType: string) =>
    $.agent.spawn({ tool_use_id: description, prompt: 'p', description, subagentType, provider: 'engine', parentModel: 'claude-opus-5-6', background: false, fork: false } as never)
  await spawn('Plain fix', 'houseflow:builder')
  let ui = await $.ui.mount({ plugin: 'houseflow', surface: 'desktop', ...BAND })
  expect(String((await ui.find({ type: 'Svg' }))!.props.alt)).not.toContain('Fable')
  await ui.unmount()

  await spawn('Hard bug', 'houseflow:principal')
  ui = await $.ui.mount({ plugin: 'houseflow', surface: 'desktop', ...BAND })
  const svg = (await ui.find({ type: 'Svg' }))!
  expect(String(svg.props.alt)).toContain('2 workers, 1 on Fable')
  expect(String(svg.props.source)).toContain('>1 on Fable<')
  expect(String(svg.props.source)).toContain('#E0A458')
  await ui.unmount()

  const row = await $.ui.mount({ plugin: 'houseflow', surface: 'terminal', ...BAND })
  expect(await row.findAll({ type: 'Text', text: /^✦ 1 on Fable$/ })).toHaveLength(1)
  await row.unmount()
})
