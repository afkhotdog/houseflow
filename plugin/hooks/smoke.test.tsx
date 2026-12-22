// A whole session's first moments with every default-on feature on at once: the session starts,
// a turn runs and ends, and the band draws. Each feature's own tests run it alone; this is where
// one feature breaking an event the others share would show, and where the shields are proved.
import { expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { On } from 'claude-code'

import { rest } from './solo'

const BAND = { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 12, bodyColumns: 100, scroll: { offset: 0, bodyRows: 11 }, view: {} }
const START = { source: 'startup', cwd: 'C:\\work', surface: 'desktop', isInteractive: true }
// Living docs are off by default, so /houseflow-docs is not there.
const COMMANDS = ['houseflow-budget', 'houseflow-guide']

// Stands for the engine. Each event and call on $ is named: a catch-all would also answer the
// engine's own events, such as building $ itself.
function engine(on: On, breaking: { toolRegister?: boolean } = {}) {
  const commands: string[] = []
  const tools: string[] = []
  const toasts: string[] = []
  const store: Record<string, unknown> = {}
  mock.clock(on, { now: Date.parse('2026-11-16T12:00:00Z') })
  on('store.get', (_$, e) => ({ value: store[(e as { key: string }).key] }) as never)
  on('store.set', (_$, e) => {
    store[(e as { key: string }).key] = (e as { value: unknown }).value
    return { value: undefined } as never
  })
  on('command.register', (_$, e) => {
    commands.push((e as { name: string }).name)
    return { value: undefined } as never
  })
  on('tool.register', (_$, e) => {
    if (breaking.toolRegister) throw new Error('the tool could not be registered')
    tools.push((e as { name: string }).name)
    return { value: undefined } as never
  })
  on('ui.toast', (_$, e) => {
    toasts.push(String((e as { text?: unknown }).text))
    return { value: undefined } as never
  })
  on('session.start', (_$, e) => ({ cwd: (e as { cwd: string }).cwd }) as never)
  on('session.cwd', () => ({ value: 'C:\\work' }) as never)
  on('session.root', () => ({ value: 'C:\\work' }) as never)
  on('session.id', () => ({ value: 'S1' }) as never)
  on('session.model', () => ({ value: 'claude-fable-5-2' }) as never)
  on('session.version', () => ({ value: '2.1.325' }) as never)
  on('session.usage', () => ({ value: { startedAt: 0, context: { tokens: 250_000, window: 1_000_000, percent: 25 }, rateLimits: [] } }) as never)
  on('settings.read', () => ({ value: { effortLevel: 'high' } }) as never)
  on('config.list', () => ({ value: [{ key: 'fast', label: 'Fast mode', kind: 'boolean', value: false }, { key: 'theme', label: 'Theme', kind: 'enum', value: 'dark' }] }) as never)
  on('command.list', () => ({ value: [] }) as never)
  on('env.get', () => ({ value: undefined }) as never)
  on('fs.exists', () => ({ value: false }) as never)
  on('fs.read', () => ({ value: '' }) as never)
  on('process.run', () => ({ value: { code: 1, stdout: '', stderr: '' } }) as never)
  on('ui.status', () => ({ value: undefined }) as never)
  on('ui.log', () => ({ value: undefined }) as never)
  on('ui.invalidate', () => ({ value: undefined }) as never)
  on('ui.open', () => ({ value: { isPlaced: true } }) as never)
  on('ui.close', () => ({ value: undefined }) as never)
  on('tool.call', () => ({ result: {} }) as never)
  on('turn.start', (_$, e) => ({ turnId: (e as { turnId: string }).turnId }) as never)
  on('turn.complete', () => ({ text: '' }) as never)
  return { commands, tools, toasts, store }
}

const said = (answer: unknown): string => (answer as { text: string }).text
const problems = async ($: Engine) => said(await $.command.run({ command: 'houseflow-guide', args: 'problems' } as never))

test('smoke: with every default feature on, a session starts clean and registers every command and tool', async ($, on) => {
  const { commands, tools, toasts, store } = engine(on)
  await $.session.start(START as never)
  expect(await problems($)).toContain('No problems')
  expect([...commands].sort()).toEqual(COMMANDS)
  expect([...tools].sort()).toEqual(['progress', 'step'])
  expect(toasts).toEqual([])
  // One store for the whole plugin: every key carries its feature's name.
  expect(Object.keys(store).filter(k => !/^houseflow\./.test(k))).toEqual([])
  // Nothing failed, so no fault record was written.
  expect(store['houseflow.faults']).toBeUndefined()
})

test('smoke: a turn runs and ends without a problem, and the band draws on desktop and on the terminal', async ($, on) => {
  engine(on)
  await $.session.start(START as never)
  await $.turn.start({ text: 'hello', turnId: 'T1' } as never)
  await $.tool.call({ tool: 'TodoWrite', todos: [{ content: 'Say hello', status: 'in_progress' }] } as never)
  await rest()
  await $.turn.complete({ turnId: 'T1', reason: 'answer', text: 'hi', answer: 'hi', toolUses: [], usage: null } as never)
  expect(await problems($)).toContain('No problems')
  for (const surface of ['desktop', 'terminal'] as const) {
    const ui = await $.ui.mount({ plugin: 'houseflow', surface, component: 'AbovePrompt', props: BAND as never })
    const drawn = (await ui.findAll({ type: 'Svg' })).length + (await ui.findAll({ type: 'Text' })).length
    await ui.unmount()
    expect(drawn > 0).toBe(true)
  }
  expect(await problems($)).toContain('No problems')
})

test('smoke: one feature failing at session start is named, and every other feature still starts', async ($, on) => {
  const { commands, tools, toasts, store } = engine(on, { toolRegister: true })
  await $.session.start(START as never)
  expect(store['houseflow.faults']).toMatchObject([{ feature: 'savvy', event: 'session.start', count: 1 }])
  const report = await problems($)
  expect(report).toContain('savvy, at session.start')
  expect(report).toContain('tool.register')
  expect(report).not.toContain('budget,')
  // Everything the other features register is still there.
  expect([...commands].sort()).toEqual(COMMANDS)
  expect(tools).toEqual([])
  expect(toasts.some(t => t.includes('/houseflow-guide problems'))).toBe(true)
  expect(said(await $.command.run({ command: 'houseflow-guide', args: '' } as never))).toContain('1 problem this session')
})
