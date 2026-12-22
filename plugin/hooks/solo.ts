// For tests: the plugin's options with one feature on and every other one off, so a feature's
// tests see that feature alone.

import { FEATURES } from './features'

type Value = string | number | boolean | readonly string[]

export function solo(feature: (typeof FEATURES)[number], own: Record<string, Value> = {}): Record<string, Value> {
  const out: Record<string, Value> = {}
  for (const name of FEATURES) if (name !== feature) out[name] = 'off'
  out[feature] = 'on'
  for (const key of Object.keys(own)) out[`${feature}_${key}`] = own[key] as Value
  return out
}

// ---------------------------------------------------------------- Tests of work done behind the events

type Body = ($: never, on: never) => unknown
type Kit = { (name: string, body: never): void; (name: string, options: never, body: never): void }

const pause = (ms: number): Promise<void> => new Promise(r => (globalThis as unknown as { setTimeout: (f: () => void, ms: number) => void }).setTimeout(r, ms))
/** Real time enough for what the plugin does behind an event: a dozen turns of the event loop, as long as each may take. */
export async function rest(turns = 12): Promise<void> {
  for (let i = 0; i < turns; i++) await pause(1)
}

/** Each call on the test's `$` comes back once the plugin's own work behind it is done, so a test can look right after it. */
function calmed<E extends object>($: E): E {
  const settled = (answer: unknown): unknown => {
    if (answer !== null && typeof answer === 'object' && Symbol.asyncIterator in answer) {
      return (async function* () {
        const out: unknown = yield* answer as AsyncGenerator<unknown, unknown>
        await rest()
        return out
      })()
    }
    return Promise.resolve(answer).then(async out => {
      await rest()
      return out
    })
  }
  const nouns = new Map<PropertyKey, unknown>()
  return new Proxy({} as E, {
    get(_target, noun) {
      const held = Reflect.get($, noun) as Record<PropertyKey, unknown>
      if (held === null || (typeof held !== 'object' && typeof held !== 'function')) return held
      if (!nouns.has(noun)) nouns.set(noun, new Proxy({}, { get: (_, verb) => (typeof held[verb] === 'function' ? (...args: unknown[]) => settled((held[verb] as (...a: unknown[]) => unknown)(...args)) : held[verb]) }))
      return nouns.get(noun)
    },
  })
}

/**
 * The kit's `test`, for a file whose tests look at what an event left behind: nothing the engine waits for waits for
 * that (queue.ts), so without this a test would look too early. What an answer does wait for is held in cost.test.tsx.
 */
export function calm<T>(kit: T): T {
  const run = kit as unknown as Kit
  return ((name: string, ...rest0: unknown[]) => {
    const body = rest0.pop() as Body
    run(name, ...([...rest0, ($: object, on: unknown) => body(calmed($) as never, on as never)] as [never, never]))
  }) as unknown as T
}
