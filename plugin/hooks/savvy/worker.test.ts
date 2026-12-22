// A savvy worker is told by its agent name, the part after the last `:`. The agents ship
// with the plugin `houseflow`, so the Agent tool lists them as `houseflow:builder`.
import type { On } from 'claude-code'
import { expect, mock, test as kit } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'

import { calm, solo } from '../solo'

/** Looks once the plugin's work behind each event is done (solo.ts). */
const test = calm(kit)

const PLUGIN = 'houseflow'
const STEP = 'mcp__houseflow__step'
const MODEL = 'claude-opus-5-6'
const band = { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 4, bodyColumns: 100, scroll: { offset: 0, bodyRows: 4 }, view: {} }
const pane = { title: '', isFocused: false, bodyColumns: 60, placement: 'dock', scroll: { offset: 0, bodyRows: 30 }, view: {} } as const

// One spawn of `subagentType`: the brief the engine beneath received, and the panes opened.
const spawn = async ($: Engine, on: On, subagentType: string) => {
  mock.clock(on)
  const opened: string[] = []
  const briefs: string[] = []
  on('ui.open', (_$, e) => {
    opened.push(e.id)
    return { value: { isPlaced: true } }
  })
  on('agent.spawn', (_$, e) => {
    briefs.push(e.prompt)
    return { model: MODEL, agentId: 'a1' }
  })
  await $.agent.spawn({ tool_use_id: 't1', prompt: 'Do the task.', description: 'Delicate work', subagentType, provider: 'engine', parentModel: MODEL, background: false, fork: false } as never)
  return { opened, brief: briefs[0] ?? '' }
}


// The roles (`houseflow:builder`, or bare from ~/.claude/agents); Savvy Flow's own names count too.
for (const type of ['houseflow:builder', 'houseflow:principal', 'houseflow:designer', 'houseflow:tester', 'houseflow:security', 'reviewer', 'houseflow:savvy-careful', 'savvy-flow:savvy-careful', 'savvy-careful']) {
  test(`worker: a ${type} spawn is a savvy worker`, { options: solo('savvy') }, async ($, on) => {
    const { opened, brief } = await spawn($, on, type)
    // The step-reporting request is added to its brief.
    expect(brief.startsWith('Do the task.')).toBe(true)
    expect(brief).toContain(STEP)
    // It opens nothing by itself.
    expect(opened).toEqual([])
  })
}

// A plugin's name alone does not make a worker: only the agent's own name counts.
// Another plugin's agent of the same name is not one of the plugin's workers.
for (const type of ['general-purpose', 'houseflow:general-purpose', 'savvy-flow:reviewer', 'superpowers:reviewer', 'houseflow:reviewers']) {
  test(`worker: a ${type} spawn is not a savvy worker`, { options: solo('savvy') }, async ($, on) => {
    const { opened, brief } = await spawn($, on, type)
    expect(brief).toBe('Do the task.')
    expect(opened).toEqual([])
  })
}

// The Agent tool call itself: a savvy worker's launch starts the flow's bar, another agent's does not.
// (`always: off`, so nothing but the flow can draw the bar.)
const launch = async ($: Engine, on: On, subagentType: string, before?: () => Promise<unknown>) => {
  on('tool.call', () => ({ result: {} }) as never)
  await before?.()
  await $.tool.call({ tool: 'Agent', subagent_type: subagentType, description: 'Delicate work', prompt: 'Do the task.' } as never)
  const ui = await $.ui.mount({ plugin: PLUGIN, surface: 'desktop', component: 'AbovePrompt', props: band })
  const svg = await ui.find({ type: 'Svg' })
  return svg === undefined ? undefined : String(svg.props.alt)
}

test('worker: a lone houseflow:savvy-careful launch starts no flow either', { options: solo('savvy', { always: 'off' }) }, async ($, on) => {
  expect(await launch($, on, 'houseflow:savvy-careful')).toBeUndefined()
})

test('worker: launching houseflow:general-purpose through the Agent tool does not', { options: solo('savvy', { always: 'off' }) }, async ($, on) => {
  expect(await launch($, on, 'houseflow:general-purpose')).toBeUndefined()
})

// The agents are used outside /houseflow too, so a lone launch starts no flow of its own;
// inside a flow the lead has reported, a launch still counts.
test('worker: a lone houseflow:builder launch starts no flow', { options: solo('savvy', { always: 'off' }) }, async ($, on) => {
  expect(await launch($, on, 'houseflow:builder')).toBeUndefined()
})

test('worker: inside a reported flow a houseflow:builder launch keeps it on the bar', { options: solo('savvy', { always: 'off' }) }, async ($, on) => {
  const report = () => $.tool.call({ tool: 'mcp__houseflow__progress', title: 'Ship it', total: 2, phase: 'delegate' } as never)
  expect(await launch($, on, 'houseflow:builder', report)).toBe('Ship it: Tasks 0/2, 0%')
})

// Planning moves on to delegating only once a worker really started.
test('worker: a refused or failed launch leaves a planning flow at Plan; one that starts moves it on', { options: solo('savvy', { always: 'off' }) }, async ($, on) => {
  let answer: Record<string, unknown> = { deny: 'over the limit' }
  on('tool.call', () => answer as never)
  // The phase moves when the worker really starts (agent.spawn), not when the Agent call returns.
  let spawnAnswer: Record<string, unknown> = { deny: 'over the limit' }
  on('agent.spawn', () => spawnAnswer as never)
  const spawn = () => $.agent.spawn({ tool_use_id: 't9', prompt: 'Do the task.', description: 'Delicate work', subagentType: 'houseflow:builder', provider: 'engine', parentModel: MODEL, background: false, fork: false } as never)
  await $.tool.call({ tool: 'mcp__houseflow__progress', title: 'Ship it', total: 2 } as never)
  const alt = async () => {
    const ui = await $.ui.mount({ plugin: PLUGIN, surface: 'desktop', component: 'AbovePrompt', props: band })
    const svg = await ui.find({ type: 'Svg' })
    await ui.unmount()
    return String(svg?.props.alt)
  }
  const go = () => $.tool.call({ tool: 'Agent', subagent_type: 'houseflow:builder', description: 'Delicate work', prompt: 'Do the task.' } as never)
  await go()
  await spawn()
  expect(await alt()).toBe('Ship it: Plan, 0%')
  answer = { result: 'Agent refused: over the limit', isError: true }
  await go()
  expect(await alt()).toBe('Ship it: Plan, 0%')
  // A foreground call returns only when its worker ends: the start itself moves the phase.
  spawnAnswer = { model: MODEL, agentId: 'w9' }
  await spawn()
  // (this world has no clock; the worker is on the line all the same.)
  expect(await alt()).toBe('Ship it: Tasks 0/2, 0%, 1 worker')
})
