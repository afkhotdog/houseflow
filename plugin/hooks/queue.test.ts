// The work behind the events (queue.ts): in order, once, and never held up by an engine call that does not
// answer. What the features make of it is in their own tests, and in cost.test.tsx.
import { expect, test } from 'claude-code/testing'

import { ask, behind, caughtUp, inTime, lane, nudge } from './queue'
import type { Lane } from './queue'
import { rest } from './solo'

const never = <T>(): Promise<T> => new Promise<T>(() => {})
/** Makes the questions out look old enough to let go of. */
const age = (on: Lane): void => {
  for (const q of on.open) q.since -= 60_000
}
test('jobs run in the order they came, one at a time; one that fails costs itself alone', async () => {
  const on = lane()
  const did: string[] = []
  behind(on, async () => {
    await ask(on, () => rest(2))
    did.push('slow')
  })
  behind(on, async () => {
    throw new Error('no')
  })
  behind(on, async () => void did.push('quick'))
  expect(did).toEqual([])
  await rest()
  expect(did).toEqual(['slow', 'quick'])
  // With nothing before it a job starts at once.
  behind(on, async () => void did.push('now'))
  expect(did).toContain('now')
})

test('a question that never answers is let go of by a later event, not by the next one; its job goes on, once, in its place', async () => {
  const on = lane()
  const did: string[] = []
  let answer: (v: string) => void = () => {}
  let isLive: () => boolean = () => true
  behind(on, async () => {
    did.push(`first ${await ask(on, live => ((isLive = live), new Promise<string>(r => (answer = r))))}`)
  })
  behind(on, async () => void did.push('second'))
  await rest()
  expect(did).toEqual([])
  age(on)
  behind(on, async () => void did.push('third'))
  await rest()
  expect(did).toEqual(['first undefined', 'second', 'third'])
  expect(isLive()).toBe(false)
  answer('late')
  await rest()
  expect(did).toHaveLength(3)
})

test('with the engine deaf to everything the wait does not grow without end', async () => {
  const on = lane()
  let did = 0
  let asked = 0
  for (let i = 0; i < 1000; i++)
    behind(on, async () => {
      await ask(on, () => (asked++, never()))
      await ask(on, () => (asked++, never()))
      did++
    })
  nudge(on, true)
  await rest()
  // Past two hundred waiting the engine is not asked at all: the crowd is worked off at once.
  expect(did).toBeGreaterThan(700)
  expect(on.jobs.length).toBeLessThanOrEqual(200)
  expect(asked).toBeLessThan(5)
})

/** An engine whose timers go off by hand. */
function timers() {
  const out: { ms: number; go: () => void }[] = []
  const $ = { clock: { after: (ms: number, go: () => void) => (out.push({ ms, go }), { cancel: () => void out.splice(0) }) } }
  return { $: $ as never, out }
}

test('what waits for a lane waits some three seconds in all: after the first silence the engine is not asked again', async () => {
  const { $, out } = timers()
  const on = lane()
  let asked = 0
  let did = 0
  for (let i = 0; i < 20; i++)
    behind(on, async () => {
      await ask(on, () => (asked++, never()))
      await ask(on, () => (asked++, never()))
      did++
    })
  let isDone = false
  void caughtUp($, on).then(() => (isDone = true))
  await rest()
  expect({ isDone, timers: out.map(t => t.ms) }).toEqual({ isDone: false, timers: [3000] })
  out[0]!.go()
  await rest()
  expect({ isDone, did, asked, left: out.length }).toEqual({ isDone: true, did: 20, asked: 1, left: 0 })
  // The next piece of work asks as ever.
  behind(on, async () => void (await ask(on, async () => asked++)))
  await rest()
  expect(asked).toBe(2)
})

test("an event's own questions are let go of in the same time, and nobody else's with them", async () => {
  const { $, out } = timers()
  const other = lane()
  let isOther = false
  void ask(other, () => never()).then(() => (isOther = true))
  let asked = 0
  const answer = inTime($, async on => [await ask(on, () => (asked++, never<string>())), await ask(on, async () => (asked++, 'second')), 'counted'])
  await rest()
  out[0]!.go()
  expect(await answer).toEqual([undefined, undefined, 'counted'])
  expect({ asked, isOther, left: out.length }).toEqual({ asked: 1, isOther: false, left: 0 })
  expect(await inTime($, on => ask(on, async () => 'well'))).toBe('well')
})
