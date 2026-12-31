// An agent's waiting and planned time (pace.ts), pure and through the mounted plugin.
import type { On } from 'claude-code'
import { expect, mock, test as kit } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'

import { calm, solo } from '../solo'
import { isWait, waitOf } from './pace'

const test = calm(kit)
const PROGRESS = 'mcp__houseflow__progress'
const MODEL = 'claude-opus-5-6'
const MIN = 60_000
const POLL = 'for i in $(seq 1 34); do sleep 5; grep -q done run.log && break; done; tail -1 run.log'

test('what counts as waiting: loops that sleep, long sleeps, followed files, a blocking look at a task', () => {
  const waits = [
    POLL,
    'cd /tmp/b; end=$((SECONDS+176)); until grep -q "server: exit" run.txt || [ $SECONDS -gt $end ]; do sleep 5; done; tail -n 2 server.txt',
    'sleep 172; cat out.log',
    'sleep 2m && cat out.log',
    'while true; do sleep $N; done',
    'while ! grep -q done run.log; do sleep 5; done',
    'while true; do for f in a b; do cat $f; done; sleep 5; done',
    'while true\ndo\n  sleep "5"\ndone',
    'bash -c "while true; do sleep 5; done"',
    'tail -f server.log',
    'tail -n 5 -F server.log',
  ]
  for (const command of waits) expect([command, isWait('Bash', { command })]).toEqual([command, true])
  expect(isWait('PowerShell', { command: 'while (-not (Test-Path x)) { Start-Sleep -Seconds 5 }' })).toBe(true)
  expect(isWait('PowerShell', { command: 'Start-Sleep 60; Get-Content x' })).toBe(true)
  expect(isWait('PowerShell', { command: 'Get-Content run.log -Wait' })).toBe(true)
  expect(isWait('TaskOutput', { task_id: 'a', block: true })).toBe(true)
  const works = ['npm test', 'npm start & sleep 3; curl localhost:3000', 'for f in *.ts; do wc -l $f; done', 'tail -n 20 run.log', 'grep -rn sleep src', 'python tools/sleepy.py 60', 'git log -f', 'npm start & sleep 3; for i in 1 2 3; do curl localhost; done', 'for i in 1 2; do echo $i; done; sleep 3', "cat > wait.sh <<'EOF'\nwhile true; do sleep 5; done\nEOF", 'git commit -m "retry for the socket: no sleep 60 in the loop; do sleep 5"', '(npm test > t.log; for i in 1; do sleep 1; done) &']
  for (const command of works) expect([command, isWait('Bash', { command })]).toEqual([command, false])
  expect(isWait('Bash', { command: POLL, run_in_background: true })).toBe(false)
  expect(isWait('TaskOutput', { task_id: 'a', block: false })).toBe(false)
  expect(isWait('Read', { file_path: 'sleep 60' })).toBe(false)
  expect(isWait('Bash', {})).toBe(false)
})

test('a sleep beside other work counts for its own length; what goes on in the background is left out', () => {
  const of = (command: string) => [waitOf('Bash', { command }) / 1000, isWait('Bash', { command })]
  expect(of('docker compose up -d && sleep 30 && pytest -q')).toEqual([30, false])
  expect(of('(npm start &) ; sleep 25; npx playwright test; sleep 20')).toEqual([45, false])
  expect(of("cat > a.txt <<'EOF'\nhello\nEOF\nsleep 90")).toEqual([90, false])
  expect(of('sleep 172; cat out.log')).toEqual([172, true])
  expect(of('sleep 300; npm start &')).toEqual([300, true])
  expect(of('while ! curl -s x; do sleep 5; done; npm run e2e &')).toEqual([Infinity, true])
  for (const command of ['X=$(for f in *; do cat $f; done); npm start & sleep 3; curl localhost', 'for f in *; do cat $f; done|sort; npm start & sleep 3; curl x', 'cd app && (npm test; while true; do sleep 1; done) &', 'while true; do sleep 5; done &', `cat > a <<'EOF'\n${'sleep 60\n'.repeat(2000)}EOF`]) expect(of(command)).toEqual([0, false])
})

/** An engine whose tool calls last as long as `lasts` says. */
function world(on: On) {
  const clock = mock.clock(on, { now: 1_000_000 })
  const w = { lasts: 0, ran: 0 }
  on('agent.spawn', (_$, e) => ({ model: MODEL, agentId: (e as { resume?: { agentId?: string } }).resume?.agentId ?? String((e as { tool_use_id: string }).tool_use_id) }))
  on('tool.call', async () => {
    w.ran++
    if (w.lasts > 0) await clock.advance(w.lasts)
    return { result: {} } as never
  })
  on('turn.complete', () => ({ text: '' }) as never)
  return { clock, w }
}
const plan = ($: Engine, minutes?: number) => $.tool.call({ tool: PROGRESS, title: 'Job', phase: 'delegate', total: 1, tasks: [{ title: 'Wire the parser', tier: 'builder', ...(minutes ? { minutes } : {}) }] } as never)
const launch = ($: Engine, id: string, over: Record<string, unknown> = {}) =>
  $.agent.spawn({ tool_use_id: id, prompt: 'Do it.', description: 'Wire the parser', subagentType: 'houseflow:builder', provider: 'engine', parentModel: MODEL, background: true, fork: false, ...over } as never)
type Answer = { deny?: string; context?: readonly string[] }
const run = async ($: Engine, agentId: string | undefined, command: string) => (await $.tool.call({ tool: 'Bash', tool_use_id: `u${Math.random()}`, command, ...(agentId ? { agentId } : {}) } as never)) as Answer

test('an agent that only waits is told once after 10 minutes and refused after 30; a look without a loop still runs', { options: solo('savvy') }, async ($, on) => {
  const { w } = world(on)
  await launch($, 'a1')
  w.lasts = 4 * MIN
  expect((await run($, 'a1', POLL)).context).toBeUndefined()
  expect((await run($, 'a1', POLL)).context).toBeUndefined()
  expect((await run($, 'a1', POLL)).context).toBeUndefined()
  // Said with the next call's result: no call waits for the clock.
  const told = await run($, 'a1', POLL)
  expect(told.context?.length).toBe(1)
  expect(told.context?.[0]).toContain('12 minutes of this run only waiting')
  expect(told.context?.[0]).toContain('LEFT TO RUN:')
  for (let i = 0; i < 4; i++) expect((await run($, 'a1', POLL)).context).toBeUndefined()
  const ran = w.ran
  expect((await run($, 'a1', POLL)).deny).toContain('32 minutes')
  expect(w.ran).toBe(ran)
  expect((await run($, 'a1', 'tail -1 run.log')).deny).toBeUndefined()
  expect(w.ran).toBe(ran + 1)
})

test('a continued agent starts its waiting over; the main session and agents of no team or plan are left alone', { options: solo('savvy') }, async ($, on) => {
  const { w } = world(on)
  await launch($, 'a1')
  w.lasts = 31 * MIN
  await run($, 'a1', POLL)
  expect((await run($, 'a1', POLL)).deny).toBeDefined()
  await launch($, 'a1', { resume: { agentId: 'a1' } })
  expect((await run($, 'a1', POLL)).deny).toBeUndefined()
  await launch($, 'x1', { subagentType: 'Explore', description: 'Look round' })
  for (const id of ['x1', undefined, 'never-seen']) {
    for (let i = 0; i < 2; i++) {
      const out = await run($, id, POLL)
      expect([out.deny, out.context]).toEqual([undefined, undefined])
    }
  }
})

test("a project's own agent on a planned task is watched too, a workflow's never", { options: solo('savvy') }, async ($, on) => {
  const { w } = world(on)
  await plan($)
  await launch($, 'p1', { subagentType: 'doc-writer' })
  await launch($, 'w1', { workflow: { runId: 'r' } })
  w.lasts = 31 * MIN
  await run($, 'p1', POLL)
  await run($, 'w1', POLL)
  expect((await run($, 'p1', POLL)).deny).toBeDefined()
  expect((await run($, 'w1', POLL)).deny).toBeUndefined()
})

test('past its planned time an agent is told once, and once more at twice; waiting is taken off', { options: solo('savvy') }, async ($, on) => {
  const { w } = world(on)
  await plan($, 45)
  await launch($, 'a1')
  w.lasts = 25 * MIN
  await run($, 'a1', POLL)
  expect((await run($, 'a1', 'npm test')).context).toEqual([expect.stringContaining('25 minutes of this run only waiting')])
  // 50 minutes gone, 25 of them waiting.
  expect((await run($, 'a1', 'npm test')).context).toBeUndefined()
  const once = await run($, 'a1', 'npm test')
  expect(once.context?.length).toBe(1)
  expect(once.context?.[0]).toContain('planned at 45 minutes and you have worked 50')
  expect((await run($, 'a1', 'npm test')).context).toBeUndefined()
  expect((await run($, 'a1', 'npm test')).context?.[0]).toContain('Stop at the next safe point')
  expect((await run($, 'a1', 'npm test')).context).toBeUndefined()
})

test('the lead reads the clock with each report, and who is past their planned time', { options: solo('savvy') }, async ($, on) => {
  const { w } = world(on)
  expect(((await plan($, 45)) as Answer).context?.[0]).toMatch(/^\[houseflow\] It is \d\d:\d\d \(UTC[^)]*\), 0 minutes into this job/)
  await launch($, 'a1')
  w.lasts = 50 * MIN
  await run($, 'a1', 'npm test')
  const said = ((await $.tool.call({ tool: PROGRESS, done: 0 } as never)) as Answer).context?.[0]
  expect(said).toContain('50 minutes into this job')
  expect(said).toContain('"Wire the parser" has worked 50 of 45 planned minutes')
  await ($.turn.complete as (e: unknown) => Promise<unknown>)({ turnId: 'T1', reason: 'answer', answer: 'ok', durationMs: 1, isAborted: false, agentId: 'a1' })
  expect(((await $.tool.call({ tool: PROGRESS, done: 1 } as never)) as Answer).context?.[0]).not.toContain('Past their planned time')
})

test('a tester whose runs begin with a sleep is not taken for one that waits', { options: solo('savvy') }, async ($, on) => {
  const { w } = world(on)
  await plan($, 45)
  await launch($, 'a1')
  w.lasts = 12 * MIN
  for (let i = 0; i < 4; i++) expect((await run($, 'a1', 'npm start & sleep 30; npx playwright test')).context).toBeUndefined()
  // 48 minutes, of which 2 were sleep: it has worked 46 of its 45.
  const told = await run($, 'a1', 'npm start & sleep 30; npx playwright test')
  expect(told.deny).toBeUndefined()
  expect(told.context).toEqual([expect.stringContaining('you have worked 46')])
})

test('new minutes for a task reach the agent at work on it', { options: solo('savvy') }, async ($, on) => {
  const { w } = world(on)
  await plan($, 45)
  await launch($, 'a1')
  w.lasts = 50 * MIN
  await run($, 'a1', 'npm test')
  expect((await run($, 'a1', 'npm test')).context?.[0]).toContain('planned at 45')
  expect(((await plan($, 200)) as Answer).context?.[0]).not.toContain('Past their planned time')
  expect((await run($, 'a1', 'npm test')).context).toBeUndefined()
  await run($, 'a1', 'npm test')
  expect((await run($, 'a1', 'npm test')).context?.[0]).toContain('planned at 200 minutes')
})

for (const [name, answer] of [['fails', () => Promise.reject(new Error('no clock'))], ['never answers', () => new Promise(() => {})]] as const) {
  test(`with a clock that ${name} every call runs at once and nothing is said or refused`, { options: solo('savvy') }, async ($, on) => {
    let ran = 0
    on('clock.now', answer as never)
    on('agent.spawn', () => ({ model: MODEL, agentId: 'a1' }))
    on('tool.call', () => {
      ran++
      return { result: {} } as never
    })
    await launch($, 'a1')
    const began = Date.now()
    for (let i = 0; i < 4; i++) {
      const out = await run($, 'a1', i % 2 ? POLL : 'npm test')
      expect([out.deny, out.context]).toEqual([undefined, undefined])
    }
    expect(ran).toBe(4)
    expect(Date.now() - began).toBeLessThan(2000)
  })
}

test('switched off nothing is timed, said or refused', { options: solo('savvy', { pace: 'off' }) }, async ($, on) => {
  const { w } = world(on)
  expect(((await plan($, 5)) as Answer).context).toBeUndefined()
  await launch($, 'a1')
  w.lasts = 31 * MIN
  for (let i = 0; i < 3; i++) {
    const out = await run($, 'a1', POLL)
    expect([out.deny, out.context]).toEqual([undefined, undefined])
  }
})
