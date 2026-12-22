// An agent whose end was never heard (its loop killed, a hook skipped) would stay "running" on the progress line for
// good. So while one is thought to be at work, savvy looks at the engine's own list every LOOK_MS and ends the rows it
// no longer has. Pure but for the marks kept here: register.tsx has the timer and the writes.

/** One look at the engine's list. */
export const LOOK_MS = 30_000
/** The looks in a row, with nothing heard of an agent between them, that end its row: listed as ended by the engine, ... */
const LISTED_ENDED = 2
/** ... not listed at all, ... */
const UNLISTED = 4
/** ... or not listed with a call of its own still out (the longest shell command takes 10 minutes). */
const UNLISTED_BUSY = 24

/** By agent: the looks since it last did something, and its calls that have not come back. */
const quiet = new Map<string, { looks: number; calls: number }>()

/** The agent did something: its quiet starts again. `calls`: 1 as a tool call goes out, -1 as it comes back. */
export function didWork(id: string, calls = 0): void {
  quiet.set(id, { looks: 0, calls: Math.max(0, (quiet.get(id)?.calls ?? 0) + calls) })
}

/** A load starts with nothing remembered. */
export function resetGhosts(): void {
  quiet.clear()
}

/**
 * One look: which of the agents thought `running` are over, and how. `list` is the engine's answer; one that is no list
 * says nothing: nobody is ended, and the look does not count.
 */
export function overOf(running: readonly string[], list: unknown): Map<string, 'done' | 'failed'> {
  const over = new Map<string, 'done' | 'failed'>()
  if (!Array.isArray(list)) return over
  for (const id of [...quiet.keys()]) if (!running.includes(id)) quiet.delete(id)
  for (const id of running) {
    const was = quiet.get(id) ?? { looks: 0, calls: 0 }
    const now = { ...was, looks: was.looks + 1 }
    quiet.set(id, now)
    const found = (list as unknown[]).find(a => a !== null && typeof a === 'object' && (a as { id?: unknown }).id === id) as { status?: unknown } | undefined
    if (found === undefined) {
      if (now.looks >= (now.calls > 0 ? UNLISTED_BUSY : UNLISTED)) over.set(id, 'failed')
    } else if (found.status === 'completed' || found.status === 'failed' || found.status === 'killed') {
      if (now.looks >= LISTED_ENDED) over.set(id, found.status === 'completed' ? 'done' : 'failed')
    } else quiet.set(id, { ...was, looks: 0 })
  }
  return over
}
