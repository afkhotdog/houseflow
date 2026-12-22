// The whole plugin at once. Each feature's own tests switch the others off; these run with the
// manifest's defaults, so every feature that is on by default registers together. A feature
// that stood on an event and matcher another already holds would fail the load right here.
import { expect, mock, test } from 'claude-code/testing'

import { FEATURES, FEATURE_INFO } from './features'

const BAND = { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 12, bodyColumns: 100, scroll: { offset: 0, bodyRows: 11 }, view: {} }

test('every feature loads together, and an empty band is left to the engine', async ($, on) => {
  mock.clock(on, { now: 1000 })
  const ui = await $.ui.mount({ plugin: 'houseflow', surface: 'desktop', component: 'AbovePrompt', props: BAND as never })
  expect(await ui.keepsBeneath()).toBe(true)
  await ui.unmount()
})

test('every feature loads together with the off-by-default ones switched on too', { options: Object.fromEntries(FEATURES.map(name => [name, 'on'])) }, async ($, on) => {
  mock.clock(on, { now: 1000 })
  for (const surface of ['desktop', 'terminal'] as const) {
    const ui = await $.ui.mount({ plugin: 'houseflow', surface, component: 'AbovePrompt', props: BAND as never })
    expect(await ui.keepsBeneath()).toBe(true)
    await ui.unmount()
  }
})

test('every feature has a switch, a title and a line saying what it does', () => {
  expect(FEATURE_INFO.map(f => f.name)).toEqual([...FEATURES])
  for (const f of FEATURE_INFO) {
    expect(f.title.length > 0).toBe(true)
    expect(f.about.length > 10).toBe(true)
  }
})
