// One feature failing must not take the others down. The engine skips a hook that throws, and
// the [houseflow] plugin stands on each shared event with ONE hook for all its features, so without
// this a single feature's error would cost every feature that event. Each feature's handler
// runs inside a shield here: its error is noted, and the event carries on to the next feature.

export type Fault = { feature: string; event: string; message: string; count: number; at: string }

const faults = new Map<string, Fault>()
let unseen = 0

/** Notes a feature's failure on an event. The same failure again only raises its count. */
export function note(feature: string, event: string, error: unknown): void {
  const message = (error instanceof Error ? `${error.name}: ${error.message}` : String(error)).slice(0, 300)
  const key = `${feature}|${event}|${message}`
  const known = faults.get(key)
  if (known) known.count += 1
  else {
    faults.set(key, { feature, event, message, count: 1, at: new Date().toISOString() })
    unseen += 1
  }
}

/** Every failure noted since the plugin loaded. */
export function listFaults(): Fault[] {
  return [...faults.values()]
}

/** How many failures are new since this was last asked; asking marks them seen. */
export function newFaults(): number {
  const n = unseen
  unseen = 0
  return n
}

/** A reload starts clean. */
export function resetFaults(): void {
  faults.clear()
  unseen = 0
}

type AnyNext = (e: never) => unknown

/**
 * Runs one feature's handler of a shared event. If it throws, the failure is noted and the
 * event goes on: with what `next` had already answered, or by calling `next` in its place.
 */
export async function shielded(feature: string, event: string, e: unknown, next: AnyNext, run: (e: never, next: never) => unknown): Promise<never> {
  let answer: { value: unknown } | undefined
  let isCalled = false
  const watched = async (e2: never) => {
    isCalled = true
    const value = await next(e2)
    answer = { value }
    return value
  }
  try {
    return (await run(e as never, watched as never)) as never
  } catch (error) {
    // The chain beneath failing is not this feature's fault: let it through.
    if (isCalled && answer === undefined) throw error
    note(feature, event, error)
    return (answer !== undefined ? answer.value : await next(e as never)) as never
  }
}

/**
 * The same for a streaming event, where the handler is an async generator. This is a plain
 * iterator that hands each call straight to the handler's own, not a generator around it: a
 * wrapping generator would add turns of the event loop between a chunk and its reader, and a
 * feature that times its chunks would read the clock a moment late.
 *
 * A handler that fails before it has asked for the stream beneath is replaced by that stream.
 * One that fails after is let through: its chunks are already out and cannot be taken back.
 */
export function shieldedStream(feature: string, event: string, e: unknown, next: AnyNext, run: (e: never, next: never) => unknown): AsyncGenerator<never, never, unknown> {
  type Stream = AsyncGenerator<never, never, unknown>
  let isCalled = false
  const watched = (e2: never) => {
    isCalled = true
    return next(e2)
  }
  let inner: Stream
  try {
    inner = run(e as never, watched as never) as Stream
  } catch (error) {
    note(feature, event, error)
    return next(e as never) as Stream
  }
  let instead: Stream | null = null
  const step = (method: 'next' | 'return' | 'throw', arg: unknown): Promise<IteratorResult<never, never>> => {
    if (instead !== null) return (instead[method] as (a: unknown) => Promise<IteratorResult<never, never>>)(arg)
    return (inner[method] as (a: unknown) => Promise<IteratorResult<never, never>>)(arg).catch((error: unknown) => {
      if (isCalled) throw error
      note(feature, event, error)
      instead = next(e as never) as Stream
      return instead.next()
    })
  }
  const shield = {
    next: (arg?: unknown) => step('next', arg),
    return: (arg?: unknown) => step('return', arg),
    throw: (arg?: unknown) => step('throw', arg),
    [Symbol.asyncIterator]() {
      return shield
    },
  }
  return shield as unknown as Stream
}
