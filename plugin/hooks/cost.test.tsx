// What an event costs. The plugin stands on every tool call of every project, so its own work is counted here:
// the engine calls it makes (`$`), the state it writes, the redraws it brings, and how many of its engine calls the
// event waits for: before the engine's own work starts, and again before its answer goes back. A change that goes past a
// bound below does more work per event than it did, which should be on purpose.
//
// A redraw is worked out the way the app does it: a drawing is drawn again when a value it read is written, or when
// `ui.invalidate` asks. (Each is mounted only while it draws: one left mounted the kit draws again by itself, and its
// reads would count as the event's.) Each call lasts a while (100 ms), so its start and its end
// are two moments, as in a session. Only the progress line is on, the one feature that draws.
import { expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { On } from 'claude-code'

const NOW = 86_400_000 * 2 + 30_000
const MODEL = 'claude-opus-5-6'
const ON = { guide: 'off', gate: 'off', docs: 'off', budget: 'off' }

type Tally = { calls: number; writes: number; band: number; asks: number; drawing: number; waits: number; answer: number; later: number }
type Waits = { waits: number; answer: number }
type Mounted = { unmount: () => Promise<void> }

const NOUNS = [
  'state.get', 'state.set', 'store.get', 'store.set', 'store.keys', 'store.delete', 'clock.*', 'tool.check', 'config.list',
  'settings.read', 'session.cwd', 'session.id', 'session.model', 'session.usage', 'session.redact', 'agent.list', 'ui.invalidate', 'ui.open', 'ui.toast', 'ui.log', 'env.get',
] as const

const pause = (ms: number) => new Promise<void>(r => (globalThis as unknown as { setTimeout: (f: () => void, ms: number) => void }).setTimeout(r, ms))

/** The engine beneath the plugin, every call on `$` counted, and the band kept drawn as the app does. */
function world(on: On) {
  const tally = { calls: 0, writes: 0, band: 0, asks: 0, drawing: 0 }
  const by: Record<string, number> = {}
  const w = { tally, by, agents: [] as { id: string; status: string }[] }
  // Which state keys the band read, and whether it is to be drawn again.
  const reads = new Set<string>()
  let isStale = false
  let isDrawing = false
  // While held, each `$` call waits to be let go: one round is one wait the event stands through.
  let held: (() => void)[] | null = null
  let atEngine = 0
  let letEngine: (() => void) | null = null

  const answers: Record<string, (e: Record<string, unknown>) => unknown> = {
    'store.get': () => undefined,
    'store.set': () => undefined,
    'store.keys': () => [],
    'store.delete': () => undefined,
    'config.list': () => [{ key: 'fast', label: 'Fast mode', kind: 'boolean', value: false }],
    'settings.read': () => ({ effortLevel: 'high' }),
    'session.cwd': () => 'C:\\work',
    'session.id': () => 'S1',
    'session.model': () => MODEL,
    'session.usage': () => ({ startedAt: 0, cost: { usd: 1 }, context: { tokens: 250_000, window: 1_000_000, percent: 25 }, rateLimits: [] }),
    'session.redact': e => e.text,
    'agent.list': () => w.agents,
    'ui.invalidate': () => undefined,
    'ui.open': () => ({ isPlaced: true }),
    'ui.toast': () => undefined,
    'ui.log': () => undefined,
    'env.get': () => undefined,
  }
  for (const name of NOUNS) {
    on(name as never, (async (_$: unknown, e: Record<string, unknown>, next: (e: unknown) => Promise<unknown>) => {
      // The kit's own question about the call the test raised: not the plugin's.
      if (name === 'tool.check' && e.tool_use_id !== undefined) return { decision: 'allow' }
      if (isDrawing) tally.drawing++
      else {
        tally.calls++
        by[name] = (by[name] ?? 0) + 1
      }
      if (name === 'state.get' && isDrawing) reads.add(String(e.key))
      if (name === 'state.set') {
        tally.writes++
        by[`set ${String(e.key)}`] = (by[`set ${String(e.key)}`] ?? 0) + 1
        if (reads.has(String(e.key))) isStale = true
      }
      if (name === 'ui.invalidate') {
        tally.asks++
        isStale = true
      }
      if (held !== null) await new Promise<void>(r => held!.push(r))
      const answer = answers[name]
      if (name === 'tool.check') return { decision: 'ask', reason: '' }
      return answer === undefined ? next(e) : { value: answer(e) }
    }) as never)
  }
  // Beneath the counting hooks: the one registered first stands on top.
  const clock = mock.clock(on, { now: NOW })
  on('command.register', () => ({ value: undefined }) as never)
  on('tool.register', () => ({ value: undefined }) as never)
  on('ui.status', () => ({ value: undefined }) as never)
  on('session.start', (_$, e) => ({ cwd: (e as { cwd: string }).cwd }) as never)
  on('classic.PostToolUse', () => ({}) as never)
  const engine = async () => {
    atEngine++
    await new Promise<void>(r => (letEngine = r))
  }
  on('turn.start', async (_$, e) => {
    await engine()
    return { turnId: (e as { turnId: string }).turnId } as never
  })
  on('turn.complete', async () => {
    await engine()
    return { text: '' } as never
  })
  on('classic.UserPromptSubmit', async () => {
    await engine()
    return {} as never
  })
  on('tool.call', async () => {
    await engine()
    return { result: {} } as never
  })
  on('agent.spawn', async (_$, e) => {
    await engine()
    const id = String((e as { description?: string }).description)
    w.agents = [...w.agents, { id, status: 'running' }]
    return { model: MODEL, agentId: id } as never
  })
  on('turn.step', async function* (_$, e) {
    await engine()
    return { turnId: e.turnId, index: e.index, answer: '', toolUses: [], stopReason: 'end_turn', usage: { model: MODEL, input_tokens: 1000 + e.index, output_tokens: 10 } } as never
  })

  /** Real time until the plugin makes no more calls. */
  const settle = async () => {
    for (let still = 0, was = -1; still < 3; ) {
      const now = tally.calls + (held?.length ?? 0) + atEngine
      still = now === was ? still + 1 : 0
      was = now
      await pause(1)
    }
  }
  const draw = async ($: Engine) => {
    reads.clear()
    isDrawing = true
    const drawn = (await $.ui.mount({ plugin: 'houseflow', surface: 'desktop', component: 'AbovePrompt', props: { hasSurvey: false, isCollapsed: false, isWorking: true, maxRows: 12, bodyColumns: 100, scroll: { offset: 0, bodyRows: 11 }, view: {} } } as never)) as unknown as Mounted
    await drawn.unmount()
    isDrawing = false
  }
  const redraw = async ($: Engine) => {
    await settle()
    if (!isStale) return
    isStale = false
    tally.band++
    await draw($)
  }
  const open = async ($: Engine) => {
    await $.session.start({ source: 'startup', cwd: 'C:\\work', surface: 'desktop', isInteractive: true } as never)
    await draw($)
    await redraw($)
  }
  /** Lets the engine's answers go a round at a time until `isDone`: how many rounds that took. */
  const rounds = async (isDone: () => boolean, what: string): Promise<number> => {
    let n = 0
    held ??= []
    for (let turns = 0; ; turns++) {
      await settle()
      if (isDone()) break
      if (turns > 500) throw new Error(`${what} never came (${n} waits)`)
      const waiting = held.splice(0)
      if (waiting.length > 0) n++
      for (const go of waiting) go()
    }
    const rest: (() => void)[] = held
    held = null
    for (const go of rest) go()
    return n
  }
  /** One event through to its end: the waits the engine's own work stood behind, and its answer after it. */
  const through = async ($: Engine, raise: () => Promise<unknown>): Promise<Waits> => {
    const before = atEngine
    held = []
    let isAnswered = false
    const done = raise().then(() => (isAnswered = true))
    const waits = await rounds(() => atEngine > before, 'the engine')
    await redraw($)
    await clock.advance(100)
    await redraw($)
    held = []
    letEngine!()
    const answer = await rounds(() => isAnswered, 'the answer')
    await done
    await redraw($)
    return { waits, answer }
  }
  /** The same for a tool of the plugin's own, which answers it itself. */
  const answered = async ($: Engine, raise: () => Promise<unknown>): Promise<Waits> => {
    held = []
    let isAnswered = false
    const done = raise().then(() => (isAnswered = true))
    const answer = await rounds(() => isAnswered, 'the answer')
    await done
    await redraw($)
    return { waits: 0, answer }
  }
  /** What `run` cost, the waits the most any one event of it stood behind; `later`: the calls of the 3 seconds after it, redraws included. */
  const measured = async ($: Engine, run: () => Promise<Waits>): Promise<Tally> => {
    const was = { ...tally }
    for (const k of Object.keys(by)) delete by[k]
    const waits = await run()
    const now = { ...tally }
    await idle($, 3)
    return { calls: now.calls - was.calls, writes: now.writes - was.writes, band: now.band - was.band, asks: now.asks - was.asks, drawing: now.drawing - was.drawing, ...waits, later: tally.calls + tally.drawing - now.calls - now.drawing }
  }
  const idle = async ($: Engine, seconds: number) => {
    for (let s = 0; s < seconds; s++) {
      await clock.advance(1000)
      await redraw($)
    }
    return { waits: 0, answer: 0 }
  }
  return { by, open, through, answered, measured, idle, redraw }
}

/** The most any of them waited. */
const most = async (runs: (() => Promise<Waits>)[]): Promise<Waits> => {
  const out = { waits: 0, answer: 0 }
  for (const run of runs) {
    const w = await run()
    out.waits = Math.max(out.waits, w.waits)
    out.answer = Math.max(out.answer, w.answer)
  }
  return out
}
const five = (one: (i: number) => Promise<Waits>) => most([0, 1, 2, 3, 4].map(i => () => one(i)))

/** Every scenario, in one session: the figures by name. */
async function session($: Engine, on: On) {
  const s = world(on)
  const out: Record<string, Tally> = {}
  const detail: Record<string, Record<string, number>> = {}
  const take = async (name: string, run: () => Promise<Waits>) => {
    out[name] = await s.measured($, run)
    detail[name] = { ...s.by }
  }
  const call = (tool: string, input: Record<string, unknown>, agentId?: string) => async (i: number) => {
    const waits = await s.through($, () => $.tool.call({ tool, tool_use_id: `${tool}${agentId ?? ''}${i}`, ...input, ...(agentId ? { agentId } : {}) } as never))
    await $.classic.PostToolUse({ tool_name: tool, tool_input: input, tool_response: {}, tool_use_id: `${tool}${i}`, permission_mode: 'default', ...(agentId ? { agent_id: agentId } : {}) } as never)
    await s.redraw($)
    return waits
  }
  const step = (agentId?: string) => (i: number) =>
    s.through($, async () => {
      const stream = ($.turn.step as (e: unknown) => AsyncIterable<unknown>)({ turnId: agentId ?? 'T1', index: i, model: MODEL, effort: 'high', messageCount: 1, ...(agentId ? { agentId } : {}) })
      for await (const _ of stream) void _
    })
  const prompt = () => s.through($, () => $.classic.UserPromptSubmit({ prompt: 'go', permission_mode: 'default' } as never))
  const begin = () => s.through($, () => $.turn.start({ text: 'go', turnId: 'T1' } as never))
  const finish = (agentId?: string) =>
    s.through($, () => ($.turn.complete as (e: unknown) => Promise<unknown>)({ turnId: 'T1', reason: 'answer', answer: 'ok', durationMs: 1, isAborted: false, ...(agentId ? { agentId } : {}) }))
  await s.open($)
  await prompt()
  await begin()
  await finish()
  await take('20 s between turns, no agent', () => s.idle($, 20))
  await take('a prompt and its turn, empty', () => most([prompt, begin, finish]))
  await prompt()
  await begin()
  await take('5 Read, main loop', () => five(call('Read', { file_path: 'C:/work/a.ts' })))
  await take('5 Bash, main loop', () => five(call('Bash', { command: 'ls' })))
  await take('5 requests, main loop', () => five(step()))
  await take('20 s in a turn, no agent', () => s.idle($, 20))
  await take('1 agent spawn', () => s.through($, () => $.agent.spawn({ tool_use_id: 't1', prompt: 'Do it.', description: 'a1', subagentType: 'Explore', provider: 'engine', parentModel: MODEL, background: true, fork: false } as never)))
  await step('a1')(9)
  await take('5 Read, subagent', () => five(call('Read', { file_path: 'C:/work/a.ts' }, 'a1')))
  await take('5 requests, subagent', () => five(step('a1')))
  const others: [string, Record<string, unknown>, string?][] = [['Edit', { file_path: 'C:/work/a.ts', old_string: 'a', new_string: 'b' }], ['Grep', { pattern: 'x' }], ['WebFetch', { url: 'https://a.example/' }], ['Agent', { subagent_type: 'houseflow:builder', description: 'b', prompt: 'p' }], ['TodoWrite', { todos: [] }], ['Bash', { command: 'ls' }, 'a1'], ['PowerShell', { command: 'ls' }]]
  await take('7 calls of other tools', () => most(others.map(([tool, input, agentId]) => () => call(tool, input, agentId)(7))))
  await take('a step report, subagent', () => s.answered($, () => $.tool.call({ tool: 'mcp__houseflow__step', agentId: 'a1', done: 1, total: 3, note: 'Read' } as never)))
  await take('a progress report', () => s.answered($, () => $.tool.call({ tool: 'mcp__houseflow__progress', title: 'A job', total: 3, phase: 'delegate' } as never)))
  await finish()
  await take('20 s between turns, one agent', () => s.idle($, 20))
  await take('an agent ends', () => finish('a1'))
  return { out, detail }
}

/**
 * The most each may cost: [calls on `$`, state writes, band redraws, redraws asked for, calls made by the redraws, waits
 * before the engine's own work, waits of its answer after it, calls in the 3 seconds after]. As measured, but for the
 * calls, which have a tenth to spare.
 */
const BOUNDS: Record<string, readonly number[]> = {
  '20 s between turns, no agent': [0, 0, 0, 0, 0, 0, 0, 0],
  'a prompt and its turn, empty': [3, 0, 0, 0, 0, 0, 0, 0],
  '5 Read, main loop': [0, 0, 0, 0, 0, 0, 0, 0],
  '5 Bash, main loop': [0, 0, 0, 0, 0, 0, 0, 0],
  '5 requests, main loop': [0, 0, 0, 0, 0, 0, 0, 0],
  '20 s in a turn, no agent': [0, 0, 0, 0, 0, 0, 0, 0],
  '1 agent spawn': [11, 2, 1, 0, 4, 0, 0, 0],
  '5 Read, subagent': [15, 2, 1, 0, 4, 0, 0, 0],
  '5 requests, subagent': [22, 5, 0, 0, 0, 0, 0, 0],
  '7 calls of other tools': [15, 2, 1, 0, 4, 0, 0, 0],
  'a step report, subagent': [9, 2, 1, 0, 4, 0, 0, 0],
  'a progress report': [9, 2, 1, 0, 4, 0, 3, 0],
  '20 s between turns, one agent': [5, 0, 0, 0, 0, 0, 0, 0],
  'an agent ends': [10, 2, 1, 0, 4, 0, 0, 0],
}
const FIELDS = ['calls', 'writes', 'band', 'asks', 'drawing', 'waits', 'answer', 'later'] as const

function within(cost: Tally, bound: readonly number[], name: string, by: unknown): string[] {
  return FIELDS.flatMap((f, i) => (cost[f] > bound[i]! ? [`${name}: ${f} ${cost[f]}, was at most ${bound[i]}; by call ${JSON.stringify(by)}`] : []))
}

test('what an event costs', { options: ON, timeoutMs: 30_000 }, async ($, on) => {
  const { out, detail } = await session($, on)
  expect(Object.keys(out)).toEqual(Object.keys(BOUNDS))
  const over = Object.entries(out).flatMap(([name, cost]) => within(cost, BOUNDS[name]!, name, detail[name]))
  expect(over, over.join('\n')).toEqual([])
})
