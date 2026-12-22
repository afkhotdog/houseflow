import { expect, test } from 'claude-code/testing'
import type { On } from 'claude-code'

import { FEATURES } from '../features'
import { solo } from '../solo'
import { BOOK } from './book'

const start = (on: On) => on('session.start', (_, e) => ({ cwd: e.cwd }) as never)
const said = (answer: unknown): string => (answer as { text: string }).text

test('/houseflow-guide lists every feature with its switch, and explains one', { options: solo('guide') }, async ($, on) => {
  start(on)
  const named: string[] = []
  on('command.register', (_, e) => {
    named.push((e as { name: string }).name)
    return { value: undefined } as never
  })
  await $.session.start({ source: 'startup', cwd: '/', surface: 'desktop', isInteractive: true } as never)
  expect(named).toContain('houseflow-guide')
  const list = said(await $.command.run({ command: 'houseflow-guide', args: '' } as never))
  expect(list).toContain('on   guide')
  expect(list).toContain('off  gate')
  const one = said(await $.command.run({ command: 'houseflow-guide', args: 'gate' } as never))
  expect(one).toContain('Review gate (gate) is off.')
  expect(one).toContain('/houseflow-guide on gate')
  expect(said(await $.command.run({ command: 'houseflow-guide', args: 'nothing-like-this' } as never))).toContain('No feature called')
})

test("/houseflow-guide off <name> changes the plugin's own option, and the guide cannot switch itself off", { options: { ...solo('guide'), gate: 'on' } }, async ($, on) => {
  const sets: unknown[] = []
  on('config.set', (_, e) => {
    sets.push({ key: e.key, value: e.value })
    return { value: e.value } as never
  })
  expect(said(await $.command.run({ command: 'houseflow-guide', args: 'off gate' } as never))).toBe('Review gate is now off.')
  expect(sets).toEqual([{ key: 'houseflow.gate', value: 'off' }])
  expect(said(await $.command.run({ command: 'houseflow-guide', args: 'on gate' } as never))).toBe('Review gate is already on.')
  expect(said(await $.command.run({ command: 'houseflow-guide', args: 'off guide' } as never))).toContain('The guide stays on')
  expect(sets.length).toBe(1)
})

// (The kit passes over a hook that throws and then throws itself, with words of its own.)
for (const [how, answer] of [
  ['throws', () => { throw new Error('no /config row with key houseflow.docs ($.config.list names them)') }],
  ['refuses', () => ({ deny: 'no /config row with key houseflow.docs ($.config.list names them)' })],
] as const) {
  test(`a switch the engine ${how} is answered with the ways that do work`, { options: solo('guide') }, async ($, on) => {
    let asked = 0
    on('config.set', (() => (asked++, answer())) as never)
    const text = said(await $.command.run({ command: 'houseflow-guide', args: 'on docs' } as never))
    expect(asked).toBe(1)
    expect(text).toContain('Living docs could not be switched on from here; it is still off.')
    expect(text).toContain(`echo '{"docs":"on"}' | claude plugin configure houseflow@houseflow --values-stdin`)
    expect(text).toContain('In an interactive session: /plugin, then houseflow, then Configure.')
    expect(text).toContain('Then restart Claude Code.')
    expect(text).toMatch(how === 'refuses' ? /Claude Code said: no \/config row with key houseflow\.docs/ : /Claude Code said: \S/)
    expect(text).not.toContain('is now on')
  })
}

test('living docs are off until switched on, and every feature has a page of its own', async $ => {
  const list = said(await $.command.run({ command: 'houseflow-guide', args: '' } as never))
  expect(list).toContain('off  docs')
  for (const name of ['guide', 'gate', 'savvy', 'budget']) expect(list).toContain(`on   ${name}`)
  for (const name of FEATURES) expect(BOOK[name]?.length ?? 0).toBeGreaterThan(0)
  expect(Object.keys(BOOK).sort()).toEqual([...FEATURES].sort())
})
