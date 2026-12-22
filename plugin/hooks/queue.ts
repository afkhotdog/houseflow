// Work done behind the events. Nothing the engine or Claude waits for is held by the plugin's own bookkeeping, so
// a hook hands it over here and goes on: `behind` keeps the order the events came in, `ask` puts a question to the
// engine that can be let go of.
//
// A call to the engine can fail to answer at all (its session ended, a hook of somebody else's hangs). It would hold up
// everything after it for good. So whatever comes in next lets go of a question older than `STALE_MS`: the work goes on
// without the answer, in its place in the order and once, and an answer that comes after all is not looked at. Where an
// event has to wait for an answer (`caughtUp`, `inTime`) a timer does the same, for that wait as a whole.

import type { EngineInterface } from 'claude-code'

/** A question to the engine this old is let go of by the next event. */
export const STALE_MS = 3000
/** With more than this waiting, the engine is not asked at all until it is worked off: the wait cannot grow for ever. */
const CROWD = 200

type Question = { since: number; letGo: () => void }
/** A line of work, one piece at a time. `isDeaf`: somebody waits for it and the engine fell silent, so it is not asked any more. */
export type Lane = { jobs: (() => Promise<void>)[]; isBusy: boolean; isDeaf: boolean; open: Set<Question>; idle: (() => void)[] }

export const lane = (): Lane => ({ jobs: [], isBusy: false, isDeaf: false, open: new Set(), idle: [] })

/** Lets go of the questions that got no answer: the old ones, or (`isAll`) every one. */
export function nudge(on: Lane, isAll = false): void {
  // (Either way round: the PC's clock can be set back.)
  for (const q of [...on.open]) if (isAll || Math.abs(Date.now() - q.since) > STALE_MS) q.letGo()
}

/**
 * The engine's answer, or undefined: it failed, was let go of, or is not asked (too much waits, or `isDeaf`). `isLive` turns false once it was let
 * go of, for a call that would still change something with a late answer.
 */
export async function ask<T>(on: Lane, call: (isLive: () => boolean) => Promise<T>): Promise<T | undefined> {
  if (on.isDeaf || on.jobs.length > CROWD) return undefined
  let isLive = true
  let question: Question | undefined
  const gone = new Promise<undefined>(resolve => {
    question = {
      since: Date.now(),
      letGo: () => {
        isLive = false
        resolve(undefined)
      },
    }
    on.open.add(question)
  })
  try {
    return await Promise.race([call(() => isLive), gone])
  } catch {
    return undefined
  } finally {
    on.open.delete(question!)
  }
}

/** `job` after everything handed over before it. It never fails, and it waits for the engine through `ask` alone. */
export function behind(on: Lane, job: () => Promise<void>): void {
  nudge(on)
  on.jobs.push(job)
  if (!on.isBusy) void work(on)
}

async function work(on: Lane): Promise<void> {
  on.isBusy = true
  for (let job = on.jobs.shift(); job !== undefined; job = on.jobs.shift()) {
    try {
      await job()
    } catch {
      // One piece of work that fails costs that piece alone.
    }
  }
  on.isBusy = false
  on.isDeaf = false
  for (const say of on.idle.splice(0)) say()
}

/** `STALE_MS` from now the questions out are let go of and no more are asked, however many the work still has. */
function giveUpLater($: EngineInterface, on: Lane): { cancel: () => void } | undefined {
  try {
    return $.clock.after(STALE_MS, () => {
      on.isDeaf = true
      nudge(on, true)
    })
  } catch {
    // No timer: the next event lets go of them.
    return undefined
  }
}

/**
 * Once everything handed over is done: for the few places whose own answer is made from it. Usually at once. No event
 * may come meanwhile to let go of a question without an answer, so a timer does: some three seconds at the most in all.
 */
export async function caughtUp($: EngineInterface, on: Lane): Promise<void> {
  if (!on.isBusy) return
  const idle = new Promise<void>(resolve => on.idle.push(resolve))
  const timer = giveUpLater($, on)
  await idle
  timer?.cancel()
}

/** Questions the event itself waits for, on a lane of their own: some three seconds at the most in all, like `caughtUp`. */
export async function inTime<T>($: EngineInterface, work: (on: Lane) => Promise<T>): Promise<T> {
  const on = lane()
  const timer = giveUpLater($, on)
  try {
    return await work(on)
  } finally {
    timer?.cancel()
  }
}
