// The review gate: a merge, a release or a push to main is held until the plugin's reviewer has
// checked the work since this session last changed it; the user can skip it in words (the marker).
import type { On } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'

import { solo } from '../solo'
import { commands, changesHistory, historyDirs, hostRepo, innerOf, plainDir, repoName, steps } from './parse'
import { mayShip, shipping, shippingWith } from './register'

function world(on: On, branch = 'feature/x') {
  const ran: string[] = []
  on('session.cwd', async () => ({ value: '/repo' }) as never)
  on('process.run', async (_, e) => {
    const argv = [...(e as { argv: string[] }).argv]
    const isBranch = argv.includes('--abbrev-ref')
    return { value: { exitCode: isBranch ? 0 : 1, stdout: isBranch ? `${branch}\n` : '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } } as never
  })
  on('tool.call', (_, e) => {
    ran.push(String((e as { command?: unknown }).command ?? e.tool))
    return { result: { stdout: 'ok' } } as never
  })
  on('ui.toast', async () => ({ value: undefined }) as never)
  let n = 0
  // A resume (SendMessage) reaches agent.spawn with the same agentId (engine contract: e.resume.agentId).
  const spawning = { isDenied: false }
  on('agent.spawn', (_, e) =>
    (spawning.isDenied ? { deny: 'not allowed' } : { model: 'claude-opus-5-6', agentId: (e as { resume?: { agentId: string } }).resume?.agentId ?? `a${++n}` }) as never,
  )
  on('turn.complete', (_, e) => ({ text: String((e as { answer?: unknown }).answer ?? '') }) as never)
  return { ran, spawning }
}

const shell = ($: Engine, command: string, tool = 'Bash') => $.tool.call({ tool, command } as never) as Promise<{ deny?: string }>
const edit = ($: Engine, file_path: string) => $.tool.call({ tool: 'Edit', file_path, old_string: 'a', new_string: 'b' } as never)
// `prompt` is the reviewer's brief; the stored credit is kept only for the repositories it names.
const review = async ($: Engine, subagentType = 'houseflow:reviewer', reason = 'answer', resume?: string, prompt = 'review') => {
  const started = (await $.agent.spawn({ tool_use_id: 't', prompt, description: 'Review', subagentType, provider: 'engine', parentModel: 'claude-opus-5-6', background: false, fork: false, ...(resume ? { resume: { agentId: resume } } : {}) } as never)) as { agentId?: string }
  await $.turn.complete({ answer: 'ACCEPT', durationMs: 1, isAborted: false, turnId: 'R', reason, agentId: started.agentId ?? resume } as never)
  return started.agentId
}

// Lines that matching words would judge wrong, and near misses beside them. 1: ships (on a checkout of main where the target is the current branch).
const CASES: [string, 0 | 1][] = [
  ['gh api -X POST repos/o/r/pulls/3/ccr/ready_for_review', 1],
  ['gh api repos/o/r/pulls/3/ccr/ready_for_review', 0],
  ['git push origin +main', 1],
  ['git push --force origin main', 1],
  ['git push origin refs/heads/main', 1],
  ['git push origin HEAD:refs/heads/main', 1],
  ['git push origin feature:main', 1],
  ['git push -f origin main', 1],
  ['git push origin "main"', 1],
  ["git push origin 'main'", 1],
  ['git push origin main:main', 1],
  ['git push origin main\n', 1],
  ['git push origin `\n  main', 1],
  ['git -C repo push origin main', 1],
  ['git -c x=y push origin main', 1],
  ['git push --set-upstream origin main', 1],
  ['git push origin Main', 1],
  ['git push origin main)', 1],
  ['(git push origin main)', 1],
  ['git push origin main>out.txt', 1],
  ['git push origin main 2>&1', 1],
  ['git push origin main|tee x', 1],
  ['git push', 1],
  ['git push origin HEAD', 1],
  ['git push --all origin', 1],
  ['git push --mirror', 1],
  ['git.exe push origin main', 1],
  ['git push origin :main', 1],
  ['git push origin --delete main', 1],
  ['gh pr merge', 1],
  ['gh  pr   merge 3', 1],
  ['gh pr merge --auto 3', 1],
  ['gh pr ready 21 --repo o/r', 1],
  ['gh api repos/o/r/pulls/3/merge -X PUT', 1],
  ['gh api -X PUT /repos/o/r/pulls/3/merge', 1],
  ['gh api --method PUT repos/{owner}/{repo}/pulls/3/merge', 1],
  ['gh api repos/o/r/merges -f base=main -f head=x', 1],
  ['gh api graphql -f query="mutation { mergePullRequest(input: {}) { clientMutationId } }"', 1],
  ['gh release create v1.0', 1],
  ['gh release edit v1 --draft=false', 1],
  ['gh api repos/o/r/releases -f tag_name=v1', 1],
  ['gh workflow run publish-releases.yml', 1],
  ['git push origin v1.2.3', 1],
  ['git push --tags', 1],
  ['cd repo && git push origin master && echo done', 1],
  ['gh pr review --approve 3', 0],
  ['gh api repos/o/r/releases', 0],
  ['gh workflow run tests.yml', 0],
  ['git push -u origin claude/main-fix', 0],
  ['git push -u origin claude/v1.2.3', 0],
  ['git push origin main-feature', 0],
  ['git push origin feature/main', 0],
  ['git push origin fix-main', 0],
  ['git push origin claude/v2 && echo main', 0],
  ['git push origin claude/v2 && git log main', 0],
  ['git push origin claude/v2 -o "ci.skip main"', 0],
  ['git push origin claude/v2; git diff main', 0],
  ['git push origin x 2>&1 | grep main', 0],
  ['git push origin x\ngit checkout main', 0],
  ['git push origin x `\n; echo main', 0],
  ['git commit -m "fix: git push origin main later"', 0],
  ['git commit -m "1.2.3: refused with gh pr merge, the merge API"', 0],
  ['echo "git push origin main"', 0],
  ['gh pr view 3 --json mergeable # gh pr merge later', 0],
  ['grep -r "gh pr merge" docs', 0],
  ['git push origin x -m "main thing"', 0],
  ["cat > notes.md <<'EOF'\ngh pr merge 3\ngit push origin main\nEOF", 0],
  ['gh pr view 21', 0],
  ['gh pr create --draft', 0],
  ['git checkout main', 0],
]

// Commands behind a keyword, an assignment or another shell, Git Bash paths, and
// near-miss branch names. The third value: read as PowerShell.
const CASES_2: [string, 0 | 1, boolean][] = [
  ["$r = gh pr merge 3 --merge", 1, true],
  ["$out = git push origin main 2>&1", 1, true],
  ["$null = git push origin main", 1, true],
  ["if gh pr merge 3; then echo ok; fi", 1, false],
  ["if git push origin main; then echo ok; fi", 1, false],
  ["! git push origin main", 1, false],
  ["{ git push origin main; }", 1, false],
  ["timeout 60 git push origin main", 1, false],
  ["bash -c \"gh pr merge 3\"", 1, false],
  ["bash <<'EOF'\ngh pr merge 3\nEOF", 1, false],
  ["pwsh -Command \"gh pr merge 3\"", 1, true],
  ["x=`gh pr merge 3`", 1, false],
  ["x=$(gh pr merge 3)", 1, false],
  ["gh pr -R o/r merge 3", 1, false],
  ["gh api -X PATCH repos/o/r/releases/123 -f draft=false", 1, false],
  ["git push origin @:main", 1, false],
  ["B=main; git push origin $B", 1, false],
  ["cd \"C:\\repo\\\"; git push origin main", 1, true],
  ["& \"C:\\Program Files\\Git\\cmd\\git.exe\" push origin main", 1, true],
  ["git push origin main --force-with-lease", 1, false],
  ["git push -o ci.skip origin main", 1, false],
  ["git push origin -- main", 1, false],
  ["git commit -m \"$(cat <<'EOF'\n1.2.3: gh pr merge and git push origin main\nEOF\n)\"", 0, false],
  ["git push -u origin v1.2.3-gate", 0, false],
  ["git push -u origin 2.x-fixes", 0, false],
  ["git push -u origin 3.0-beta", 0, false],
  ["gh pr ready --undo 3", 0, false],
  ["gh pr merge --help", 0, false],
  ["gh api repos/o/r/pulls/3/merge", 0, false],
  ["git log --oneline main..HEAD && git push -u origin feat", 0, false],
  ["git push origin feat # then main", 0, false],
  ["git push origin feat\r\ngit checkout main", 0, false],
]

// PowerShell variables set to a literal, cmd /c, pushd/popd. The third value:
// read as PowerShell. The branch checked out is main in the session's folder and a feature branch anywhere else.
const CASES_3: [string, 0 | 1, boolean][] = [
  ["$B='main'; git push origin $B", 1, true],
  ['$b = "main"; git push origin $B', 1, true],
  ['$B = "main"; git push origin ${b}', 1, true],
  ['cmd /c gh pr merge 3', 1, false],
  ['cmd /c gh pr merge 3', 1, true],
  ['cmd //c "git push origin main"', 1, false],
  ['cmd /s /c "gh pr merge 3"', 1, false],
  ['cmd.exe /C "cd /d C:\\repo && git push origin main"', 1, true],
  ['C:\\Windows\\System32\\cmd.exe /d /c "gh pr merge 3"', 1, true],
  ['pushd /c/other && popd && git push', 1, false],
  ['Push-Location C:\\other; Pop-Location; git push', 1, true],
  ['cmd /c cd /d C:\\other && git push', 1, false], // that cd ended with cmd: the push runs in the session's folder
  ["$B='feat'; git push origin $B", 0, true],
  // A branch named by what the line works out is the one checked out, for all this reading knows.
  ['$B = git branch --show-current; git push origin $B', 1, true],
  ['B=main; git push origin $b', 1, false],
  ['cmd /c git commit -m "x; gh pr merge 3"', 0, false],
  ['cmd /c echo "a && gh pr merge 3"', 0, false],
  ['cmd /c "echo gh pr merge 3"', 0, false],
  ['pushd /c/other && git push && popd', 0, false],
]

test('gate: PowerShell variables, cmd /c and pushd/popd', async () => {
  const wrong: string[] = []
  const branchOf = async (dir: string | null) => (dir === null ? 'main' : 'feature/x')
  for (const [command, want, isPowerShell] of CASES_3) {
    const got = await shippingWith(command, branchOf, isPowerShell)
    if ((got !== null) !== (want === 1)) wrong.push(`${want ? 'missed' : 'held'}: ${JSON.stringify(command)} -> ${got}`)
  }
  expect(wrong).toEqual([])
  // A popd with nothing pushed moves nothing: the push runs where the line started and is asked about there.
  const asked: (string | null)[] = []
  expect(await shippingWith('popd; git push', async dir => (asked.push(dir), 'main'))).toBe('a push to main')
  expect(await shippingWith('Pop-Location; git push', async dir => (asked.push(dir), 'main'), true)).toBe('a push to main')
  expect(await shippingWith('popd; git push', async () => 'feat')).toBeNull()
  expect(asked).toEqual([null, null])
  // An explicit target still ships, wherever it runs.
  expect(await shippingWith('popd && git push origin main', async () => null)).toBe('a push to main')
  // A push with its own absolute folder is asked about there.
  expect(await shippingWith('popd && git -C C:/repo push', async dir => (dir === 'C:/repo' ? 'main' : null))).toBe('a push to main')
})

test('gate: what counts as shipping, command by command', async () => {
  const wrong: string[] = []
  for (const [command, want] of CASES) {
    const got = await shippingWith(command, async () => 'main')
    if ((got !== null) !== (want === 1)) wrong.push(`${want ? 'missed' : 'held'}: ${JSON.stringify(command)} -> ${got}`)
  }
  for (const [command, want, isPowerShell] of CASES_2) {
    const got = await shippingWith(command, async () => 'main', isPowerShell)
    if ((got !== null) !== (want === 1)) wrong.push(`${want ? 'missed' : 'held'}: ${JSON.stringify(command)} -> ${got}`)
  }
  expect(wrong).toEqual([])
  // A push with no target ships only when main is the branch checked out; when git cannot say, it passes.
  expect(await shippingWith('git push', async () => null)).toBeNull()
  // The method written as one word; a workflow field that mentions a release.
  expect(await shippingWith('gh api repos/o/r/pulls/3/merge --method=PUT', async () => null)).toBe('a merge')
  expect(await shippingWith('gh api -XPUT repos/o/r/pulls/3/merge', async () => null)).toBe('a merge')
  expect(await shippingWith('gh workflow run ci.yml -f ref=release/1.2', async () => null)).toBeNull()
  expect(await shippingWith('gh workflow run tests.yml --ref release-prep', async () => null)).toBeNull()
  expect(await shippingWith('gh workflow run publish-releases.yml', async () => null)).toBe('a release')
  expect(await shippingWith('git push', async () => 'feature/x')).toBeNull()
  expect(await shippingWith('git push origin HEAD', async () => 'master')).toBe('a push to main')
})

// Heredocs are found by a walk that knows quotes, comments and here-strings, so a mark in any of them
// hides no line; a body fed to a shell behind a path, env or sudo is read as commands; a quoted body is still data.
test('gate: a heredoc mark in quotes or a comment hides no line, and a shell behind env reads its body', async () => {
  const branchOf = async () => 'feature/x'
  const cases: [string, 0 | 1][] = [
    ["echo \"<<'EOF'\"\ngh pr merge 3\nEOF", 1],
    ["# <<'EOF'\ngit push origin main\nEOF", 1],
    ["cat <<<'EOF'\ngh pr merge 3\nEOF", 1],
    ["env bash <<'EOF'\ngh pr merge 3\nEOF", 1],
    ["/usr/bin/env -i bash <<'EOF'\ngh pr merge 3\nEOF", 1],
    ["x=$(bash <<'EOF'\ngh pr merge 3\nEOF\n)", 1],
    ["cat > notes.md <<'EOF'\ngh pr merge 3\nEOF", 0],
    ["git commit -m \"$(cat <<'EOF'\ngh pr merge 3 (later)\nEOF\n)\"", 0],
    ["cat <<EOF > notes.md\ngit push origin main\nEOF\ngit status", 0],
    ["cat <<-'EOF'\n\tgh pr merge 3\n\tEOF", 0],
  ]
  const wrong: string[] = []
  for (const [command, want] of cases) if (((await shippingWith(command, branchOf)) !== null) !== (want === 1)) wrong.push(`${want ? 'missed' : 'held'}: ${JSON.stringify(command)}`)
  expect(wrong).toEqual([])
})

// A redirection's target is one word however it is quoted; read up to its first space, the quote
// left over hid the rest of the line.
test('gate: a quoted redirection target with a space hides nothing after it', async () => {
  const cases: [string, 0 | 1, boolean][] = [
    ['ls > "my notes.txt" && git push origin main', 1, false],
    ['> "my notes.txt" && git push origin main', 1, false],
    ["ls >> 'my notes.txt'; gh pr merge 3", 1, false],
    ['ls 2> "a b"/c.txt && gh pr merge 3', 1, false],
    ['ls > x"a b"\'c d\'.txt && gh pr merge 3', 1, false],
    ['ls > my\\ notes.txt && gh pr merge 3', 1, false],
    ['ls > "a \\" b.txt" && gh pr merge 3', 1, false],
    ['cat < "my notes.txt" && gh pr merge 3', 1, false],
    ['ls &> "my notes.txt" && gh pr merge 3', 1, false],
    ['cat <<< "two words" && gh pr merge 3', 1, false],
    ['git status > "C:\\My Docs\\"; git push origin main', 1, true], // PowerShell: a backslash escapes nothing
    ['git status *> "a `" b.txt"; gh pr merge 3', 1, true], // and a backtick does
    ['git status > "a ""b"" c.txt"; gh pr merge 3', 1, true],
    ['git status > my` notes.txt; gh pr merge 3', 1, true],
    // What a target or a here-string runs as it is made is read too.
    ['grep -q rejected <<< "$(git push origin main 2>&1)"', 1, false],
    ['read -r out <<< "$(gh pr merge 3 2>&1)"', 1, false],
    ['echo hi > "log-$(gh pr merge 3).txt"', 1, false],
    ['echo hi > "log-`gh pr merge 3`.txt"', 1, false],
    ['echo hi > "it\'s $(gh pr merge 3)\'s.txt"', 1, false],
    ['echo hi > "$(gh pr merge 3)"', 1, true],
    ['echo hi > "$(date).txt" && gh pr merge 3', 1, false],
    ["echo hi > 'a $(gh pr merge 3).txt'", 0, false], // single quotes run nothing
    // cmd's apostrophe is a letter: one with no partner hides nothing.
    ['cmd /c "echo hi > it\'s.txt & git push origin main"', 1, false],
    ['cmd /c "echo hi > it\'s.txt & git push origin main"', 1, true],
    ['ls > "git push origin main"', 0, false], // the target itself is a name
    ['ls > "x && gh pr merge 3"', 0, false],
    ['git push origin feat > "for main.txt"', 0, false],
  ]
  const wrong: string[] = []
  for (const [command, want, isPowerShell] of cases) if (((await shippingWith(command, async () => 'feature/x', isPowerShell)) !== null) !== (want === 1)) wrong.push(`${want ? 'missed' : 'held'}: ${JSON.stringify(command)}`)
  expect(wrong).toEqual([])
  expect(commands('ls -la > "my notes.txt" 2>&1 && rm "a b"')).toEqual([['ls', '-la'], ['rm', 'a b']])
  expect(steps('ls > "$(cd /x).txt" && ls').map(s => [s.words[0], s.isAfterBreak])).toEqual([['$', true], ['cd', true], ['.txt', true], ['ls', true], ['ls', false]])
})

// When the gate's own check throws, the call goes on, but on a line that may ship the
// user is told by a toast. The kit skips a handler that throws, so the throw itself can't be raised here: the words
// are tested; the catch, toast and rethrow in toolCall were read.
test('gate: the lines whose failed check is told by a toast name a word of shipping', () => {
  for (const command of ['gh pr merge 3', 'git push origin main', 'gh release create v1', 'git merge x', 'GH api x']) expect(`${command}: ${mayShip(command)}`).toBe(`${command}: true`)
  for (const command of ['ls -la', 'git status', 'npm test', 'pushd x', 'git commit -m "highest"']) expect(`${command}: ${mayShip(command)}`).toBe(`${command}: false`)
})

test('gate: Git Bash paths are read as Windows git reads them', () => {
  expect(plainDir('/c/Users/me/proj', null)).toBe('C:/Users/me/proj')
  expect(plainDir('~/proj', 'C:\\Users\\me')).toBe('C:/Users/me/proj')
  expect(plainDir('repo', null)).toBe('repo')
})

test('gate: what changes the history a review must cover', () => {
  const changes = (c: string) => commands(c).some(changesHistory)
  expect(changes('git commit -am "x"')).toBe(true)
  expect(changes('git -C repo merge feature')).toBe(true)
  expect(changes('git pull --rebase')).toBe(true)
  expect(changes('git log --grep commit')).toBe(false)
  expect(changes('echo "git commit"')).toBe(false)
  expect(commands('$o = git commit -am fix 2>&1', true).some(changesHistory)).toBe(true)
  expect(changes('if git commit -m x; then echo ok; fi')).toBe(true)
  expect(changes('bash -c "git commit -am x"')).toBe(true)
  expect(changes('cmd /c git commit -m x')).toBe(true)
  expect(changes('cmd /c "git commit -m x"')).toBe(true)
  expect(changes('cmd /c echo "git commit"')).toBe(false)
})

test('gate: a commit through cmd /c is a change the next review must cover', { options: solo('gate') }, async ($, on) => {
  world(on)
  await review($)
  await shell($, 'cmd /c git commit -am "more"', 'PowerShell')
  expect((await shell($, 'gh pr merge 1')).deny).toContain('the work changed after the last review')
})

test('gate: a merge with no review in this session is held, and nothing runs', { options: solo('gate') }, async ($, on) => {
  const { ran } = world(on)
  const held = await shell($, 'gh pr merge 21 --merge')
  expect(held.deny).toContain('review gate: this is a merge, and no reviewer has checked the work in this session')
  expect(held.deny).toContain('houseflow:reviewer')
  expect(held.deny).toContain('HOUSEFLOW_SKIP_REVIEW=1')
  expect(ran).toEqual([])
})

test('gate: a finished review lets it through; a change after it holds it again', { options: solo('gate') }, async ($, on) => {
  const { ran } = world(on)
  await edit($, '/repo/src/a.ts')
  await review($)
  expect((await shell($, 'gh pr merge 21 --merge')).deny).toBeUndefined()
  expect(ran).toContain('gh pr merge 21 --merge')
  await edit($, '/repo/src/b.ts')
  expect((await shell($, 'git push origin main')).deny).toContain('the work changed after the last review')
  // A commit is a change too.
  await review($)
  await shell($, 'git commit -am "more"')
  expect((await shell($, 'gh release create v2')).deny).toContain('a release')
})

test('gate: the living-docs files changing is not a change to the work', { options: solo('gate') }, async ($, on) => {
  world(on)
  await review($)
  await edit($, '/repo/CLAUDE.md')
  await edit($, 'C:\\repo\\docs\\STATE.md')
  expect((await shell($, 'gh pr merge 1')).deny).toBeUndefined()
})

test("gate: a project's or another plugin's reviewer, or an interrupted review, does not count", { options: solo('gate') }, async ($, on) => {
  world(on)
  await review($, 'superpowers:reviewer')
  await review($, 'houseflow:reviewer', 'aborted')
  expect((await shell($, 'gh pr merge 1')).deny).toBeDefined()
  // A bare `reviewer` is an agent of the project's or the user's own, whatever its instructions say.
  await review($, 'reviewer')
  expect((await shell($, 'gh pr merge 1')).deny).toBeDefined()
  await review($, 'houseflow:reviewer')
  expect((await shell($, 'gh pr merge 1')).deny).toBeUndefined()
})

test('gate: the skip marker lets one command through; PowerShell is gated too; other commands are untouched', { options: solo('gate') }, async ($, on) => {
  const { ran } = world(on)
  expect((await shell($, '$env:HOUSEFLOW_SKIP_REVIEW=1; gh pr merge 3', 'PowerShell')).deny).toBeUndefined()
  expect((await shell($, 'gh pr merge 3', 'PowerShell')).deny).toBeDefined()
  expect((await shell($, 'git push -u origin claude/v1.2.3')).deny).toBeUndefined()
  expect(ran).toEqual(['$env:HOUSEFLOW_SKIP_REVIEW=1; gh pr merge 3', 'git push -u origin claude/v1.2.3'])
})

// Monitor and the Terminal panel's tool carry shell commands too (gate/names.ts); the gate reads
// them, Monitor's in Bash and the terminal's in PowerShell.
test('gate: a ship through Monitor or the Terminal panel tool is held like one through Bash', { options: solo('gate') }, async ($, on) => {
  const { ran } = world(on, 'main')
  expect((await shell($, 'gh pr merge 1 --merge', 'Monitor')).deny).toContain('this is a merge, and no reviewer has checked the work')
  expect((await shell($, 'git push origin main', 'mcp__terminal__run_in_terminal')).deny).toContain('this is a push to main')
  // Read as PowerShell there: a PowerShell variable set to main, then pushed.
  expect((await shell($, "$B = 'main'; git push origin $B", 'mcp__terminal__run_in_terminal')).deny).toContain('this is a push to main')
  expect(ran).toEqual([])
})

test('gate: a bare push is held on main and passes on a feature branch', { options: solo('gate') }, async ($, on) => {
  world(on, 'main')
  expect((await shell($, 'git push')).deny).toContain('a push to main')
})

test('gate: a bare push on a feature branch is not held', { options: solo('gate') }, async ($, on) => {
  const { ran } = world(on, 'claude/v1.2.3')
  expect((await shell($, 'git push')).deny).toBeUndefined()
  expect(ran).toEqual(['git push'])
})

// A reviewer continued with SendMessage is resumed through agent.spawn (e.resume.agentId, the same id and
// type). Its answered turn covers the change made before the resume; an aborted or refused
// resume covers nothing.
test('gate: a reviewer resumed after a change credits a later push', { options: solo('gate') }, async ($, on) => {
  world(on)
  await edit($, '/repo/src/a.ts')
  const id = await review($)
  await edit($, '/repo/src/b.ts')
  expect((await shell($, 'git push origin main')).deny).toContain('the work changed after the last review')
  await review($, 'houseflow:reviewer', 'answer', id)
  expect((await shell($, 'git push origin main')).deny).toBeUndefined()
})

test('gate: a resumed review that is aborted credits nothing', { options: solo('gate') }, async ($, on) => {
  world(on)
  const id = await review($)
  await edit($, '/repo/src/b.ts')
  await review($, 'houseflow:reviewer', 'aborted', id)
  expect((await shell($, 'git push origin main')).deny).toContain('the work changed after the last review')
})

test('gate: a resume whose spawn is refused credits nothing', { options: solo('gate') }, async ($, on) => {
  const { spawning } = world(on)
  const id = await review($)
  await edit($, '/repo/src/b.ts')
  spawning.isDenied = true
  await review($, 'houseflow:reviewer', 'answer', id)
  expect((await shell($, 'git push origin main')).deny).toContain('the work changed after the last review')
})

// A world where git answers for the repository at /repo. A commit moves HEAD to `next` and the diff between
// the two names `diff` (null: the diff fails); a ship reads the critical list and the range against the base.
type Git = {
  head: string
  branch: string
  next: { head: string; branch?: string }
  diff: string[] | null
  refs: string[]
  lists: Record<string, string>
  range: string[] | null
  tree: string[]
  // A file's blob at a commit, where it is not B0 ('-': not there).
  blobs: Record<string, Record<string, string>>
  // How long the first `rev-parse HEAD` takes to answer (ms), so a read can still be running when a commit comes.
  slowHead: number
  // The roots of other repositories (git names their root and origin, nothing else), the commands refused
  // beneath, and each root's origin (none named: git can't say).
  others: string[]
  refuse: RegExp | null
  origins: Record<string, string>
}

// Blobs as git names them (40 hex digits); the stored record keeps nothing else.
const B0 = 'b0'.repeat(20)
const B1 = 'b1'.repeat(20)

// (the timer is read from globalThis: the plugin's type check has no DOM or Node library)
const later = (globalThis as unknown as { setTimeout: (f: () => void, ms: number) => unknown }).setTimeout

/** The engine's store, kept in a Map the test can seed (a reload) and read, and a clock at 1000. */
function withStore(on: On, store: Map<string, unknown>) {
  const copy = (v: unknown): unknown => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)))
  on('store.get', async (_, e) => ({ value: copy(store.get(e.key)) }) as never)
  on('store.set', async (_, e) => {
    store.set(e.key, copy(e.value))
    return { value: undefined } as never
  })
  // The living docs' `docs.<root>` keys are roots a reviewer's prompt may name.
  on('store.keys', async () => ({ value: [...store.keys()] }) as never)
  mock.clock(on, { now: 1000 })
}

// `store` gives the world the engine's store (the gate's stored credit); without it every store call fails.
function gitWorld(on: On, start: Partial<Git> = {}, spawnModel = 'claude-opus-5-6', store?: Map<string, unknown>) {
  const g: Git = { head: 'h0', branch: 'feat', next: { head: 'h1' }, diff: [], refs: ['origin/HEAD'], lists: {}, range: [], tree: [], blobs: {}, slowHead: 0, others: [], refuse: null, origins: {}, ...start }
  const gits: string[][] = []
  const ran: string[] = []
  const out = (stdout: string, exitCode = 0) => ({ value: { exitCode, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }) as never
  on('session.cwd', async () => ({ value: '/repo' }) as never)
  if (store !== undefined) withStore(on, store)
  on('process.run', async (_, e) => {
    const argv = [...(e as { argv: string[] }).argv]
    gits.push(argv)
    const dir = String(argv[2])
    const sub = argv.slice(3)
    const has = (...w: string[]) => w.every(x => sub.includes(x))
    const other = g.others.find(r => dir.toLowerCase().startsWith(r.toLowerCase()))
    const origin = g.origins[other ?? dir]
    // `remote -v` lists origin's fetch and push URLs; `remote get-url origin` gives it alone.
    if (sub[0] === 'remote' && origin !== undefined) return out(sub[1] === '-v' ? `origin\t${origin} (fetch)\norigin\t${origin} (push)\n` : `${origin}\n`)
    if (other !== undefined) return has('--show-toplevel') ? out(`${other}\n`) : out('', 128)
    if (!/^(\/repo|C:\/repo)/i.test(dir)) return out('', 128)
    if (has('--show-toplevel')) return out('/repo\n')
    if (has('--abbrev-ref')) return out(`${g.branch}\n`)
    if (has('--verify')) return g.refs.includes(sub.at(-1)!) ? out('beef\n') : out('', 1)
    if (sub[0] === 'rev-parse' && sub[1] === 'HEAD') {
      // Only the first read is slow: the reviewer's start, not the commit's own reads after it.
      const ms = g.slowHead
      g.slowHead = 0
      if (ms > 0) await new Promise<void>(resolve => later(resolve, ms))
      return out(`${g.head}\n`)
    }
    if (has('diff')) {
      const isRange = sub.some(a => a.includes('...'))
      const names = isRange ? g.range : g.diff
      return names === null ? out('', 128) : out(names.map(n => `${n}\0`).join(''))
    }
    if (sub[0] === 'show') {
      // A commit read by its name (h0, h1…) has the list HEAD has.
      const ref = sub[1]!.replace(/:\.claude\/houseflow-critical$/, '')
      const list = g.lists[ref] ?? (/^h\d+$/.test(ref) ? g.lists.HEAD : undefined)
      return list === undefined ? out('', 128) : out(list)
    }
    // The blobs of the paths asked, at a commit (HEAD: the current one).
    if (sub[0] === '--literal-pathspecs' && has('ls-tree')) {
      const rev = sub[sub.indexOf('-z') + 1]!
      const at = g.blobs[rev === 'HEAD' ? g.head : rev] ?? {}
      const paths = sub.slice(sub.indexOf('--') + 1).filter(p => at[p] !== '-')
      return out(paths.map(p => `100644 blob ${at[p] ?? B0}\t${p}\0`).join(''))
    }
    if (has('ls-tree')) return out(g.tree.map(n => `${n}\0`).join(''))
    return out('', 1)
  })
  on('tool.call', (_, e) => {
    const command = String((e as { command?: unknown }).command ?? e.tool)
    const file = (e as { file_path?: unknown }).file_path
    if (g.refuse !== null && (g.refuse.test(command) || (typeof file === 'string' && g.refuse.test(file)))) return { deny: 'refused' } as never
    ran.push(command)
    if (/git (commit|merge|pull|checkout)/.test(command)) {
      g.head = g.next.head
      if (g.next.branch !== undefined) g.branch = g.next.branch
    }
    return { result: { stdout: 'ok' } } as never
  })
  on('ui.toast', async () => ({ value: undefined }) as never)
  let n = 0
  on('agent.spawn', (_, e) => ({ model: spawnModel, agentId: (e as { resume?: { agentId: string } }).resume?.agentId ?? `a${++n}` }) as never)
  on('turn.complete', (_, e) => ({ text: String((e as { answer?: unknown }).answer ?? '') }) as never)
  return { g, gits, ran }
}

test('gate: a docs-only commit or amend after a review is not a change', { options: solo('gate') }, async ($, on) => {
  const { g, gits } = gitWorld(on, { diff: ['docs/STATE.md', 'CLAUDE.md'] })
  await review($)
  await shell($, 'git add -A && git commit -m "docs: living docs update"')
  expect((await shell($, 'gh pr merge 1')).deny).toBeUndefined()
  // The diff was asked with renames as a delete and an add, paths unquoted, NUL-separated.
  const diff = gits.find(a => a.includes('diff') && a.includes('h0'))!
  expect(diff).toEqual(['git', '-C', '/repo', '-c', 'core.quotepath=off', 'diff', '--name-only', '--no-renames', '--ignore-submodules=none', '-z', 'h0', 'h1'])
  g.next = { head: 'h2' }
  g.diff = ['Docs/Decisions.md', 'filemap.md', '.github/releases/plan.tsv', '.github/releases/notes/1.2.3.md']
  await shell($, 'git commit --amend --no-edit')
  expect((await shell($, 'gh pr merge 1')).deny).toBeUndefined()
  // A message-only amend: HEAD moved, no file changed.
  g.next = { head: 'h3' }
  g.diff = []
  await shell($, 'git commit --amend -m "better words"')
  expect((await shell($, 'gh pr merge 1')).deny).toBeUndefined()
  // An edit of a release note is not a change either.
  await edit($, '/repo/.github/releases/notes/1.2.3.md')
  await edit($, 'C:\\repo\\.github\\releases\\plan.tsv')
  expect((await shell($, 'gh pr merge 1')).deny).toBeUndefined()
})

// The agent brief the scribe writes is a living doc: editing it is not a change, nor is a commit of only it.
test('gate: the agent brief is a living doc: an edit or a commit of only it after a review is not a change', { options: solo('gate') }, async ($, on) => {
  const { gits } = gitWorld(on, { diff: ['Docs/Agent-Brief.md'] })
  await review($)
  await edit($, '/repo/docs/AGENT-BRIEF.md')
  await edit($, 'C:\\repo\\docs\\agent-brief.md')
  expect((await shell($, 'gh pr merge 1')).deny).toBeUndefined()
  await shell($, 'git commit -m "docs: agent brief" docs/AGENT-BRIEF.md')
  expect(gits.some(a => a.includes('diff') && a.includes('h0') && a.includes('h1'))).toBe(true)
})

const stillHeld: [string, Partial<Git>, string][] = [
  ['a mixed commit', { diff: ['docs/STATE.md', 'plugin/hooks/gate/register.ts'] }, 'git commit -am x'],
  ['a code file renamed onto a doc', { diff: ['src/a.ts', 'docs/STATE.md'] }, 'git mv -f src/a.ts docs/STATE.md && git commit -m x'],
  ['a doc deeper than the root', { diff: ['plugin/docs/STATE.md'] }, 'git commit -am x'],
  ['a brief deeper than the root', { diff: ['plugin/docs/AGENT-BRIEF.md'] }, 'git commit -am x'],
  ['a note outside the notes folder', { diff: ['.github/releases/notes/old/x.md'] }, 'git commit -am x'],
  ['a HEAD that did not move', { diff: ['docs/STATE.md'], next: { head: 'h0' } }, 'git commit -am x'],
  // A squash merge leaves HEAD put and changes what the next commit ships.
  ['a squash merge', { diff: ['docs/STATE.md'], next: { head: 'h0' } }, 'git merge --squash feature'],
  ['a branch switched on the same line', { diff: ['docs/STATE.md'], next: { head: 'h1', branch: 'main' } }, 'git commit -am x && git checkout main'],
  ['a failed diff', { diff: null }, 'git commit -am x'],
  ['a folder that cannot be known', { diff: ['docs/STATE.md'] }, 'cd $X && git commit -am x'],
  ['a folder that is not a repository', { diff: ['docs/STATE.md'] }, 'git -C /elsewhere commit -am x'],
  // A `cd` in a subshell or a background job does not carry over: the folder after it is unknown.
  ['a cd in a subshell', { diff: ['docs/STATE.md'] }, '(cd ../other && git commit -m d docs/STATE.md); git commit -am code'],
  ['a cd sent to the background', { diff: ['docs/STATE.md'] }, 'cd /repo/docs & git commit -am code'],
]

for (const [name, start, command] of stillHeld) {
  test(`gate: still a change after a review: ${name}`, { options: solo('gate') }, async ($, on) => {
    gitWorld(on, start)
    await review($)
    await shell($, command)
    expect((await shell($, 'gh pr merge 1')).deny).toContain('the work changed after the last review')
  })
}

// The gate counts only writes that can ship. After a review: a scratch file in a temp folder, a memory
// note, a file in another repository, a review report under docs/reviews/ and a commit refused beneath (it never ran)
// are not changes; a write inside the repository that ships still is.
test('gate: after a review, writes no ship can carry are not changes; a write in the shipped repository still is', { options: solo('gate') }, async ($, on) => {
  mock.env(on, { USERPROFILE: 'C:\\Users\\me' })
  const { g } = gitWorld(on, { others: ['/other'], refuse: /refused/, origins: { '/repo': 'https://github.com/me/repo.git', '/other': 'git@github.com:me/other.git' } })
  await review($)
  await edit($, 'C:\\Users\\me\\AppData\\Local\\Temp\\claude\\s\\scratch\\notes.md')
  await edit($, 'C:\\Users\\me\\.claude\\projects\\C--work-x\\memory\\MEMORY.md')
  await edit($, '/other/src/a.ts')
  await edit($, '/repo/docs/reviews/2026-12-11-fable.md')
  expect((await shell($, 'git commit -am refused')).deny).toBe('refused')
  expect(g.head).toBe('h0')
  expect((await shell($, 'gh pr merge 1')).deny).toBeUndefined()
  // A commit of only review reports is not a change either.
  g.diff = ['docs/reviews/2026-12-11-fable.md']
  await shell($, 'git commit -m "review report" docs/reviews/2026-12-11-fable.md')
  expect((await shell($, 'gh pr merge 1')).deny).toBeUndefined()
  await edit($, '/repo/src/a.ts')
  expect((await shell($, 'gh pr merge 1')).deny).toContain('the work changed after the last review')
})

// A linked worktree or another clone has a root of its own but is the same repository: a
// change there can ship from here. Only a repository whose origin git reads and differs is left out.
test('gate: after a review, a change in a linked worktree or clone of the same origin still holds a ship from the main checkout', { options: solo('gate') }, async ($, on) => {
  const { g } = gitWorld(on, { others: ['/repo-wt', '/other'], origins: { '/repo': 'https://github.com/me/repo.git', '/repo-wt': 'https://github.com/me/repo.git' } })
  await review($)
  await edit($, '/repo-wt/src/a.ts')
  expect((await shell($, 'gh pr merge 1')).deny).toContain('the work changed after the last review')
  expect((await shell($, 'git push origin feat:main')).deny).toContain('the work changed after the last review')
  // Another repository whose origin git can't read may be the same one: it counts too.
  await review($)
  await edit($, '/other/src/a.ts')
  expect((await shell($, 'gh pr merge 1')).deny).toContain('the work changed after the last review')
  // With the origins read and different, it is left out.
  g.origins['/other'] = 'https://github.com/me/other.git'
  await review($)
  await edit($, '/other/src/b.ts')
  expect((await shell($, 'gh pr merge 1')).deny).toBeUndefined()
})

// Several repositories at once, each with its root, branch and remotes (`git remote -v` and
// `git remote get-url`); HEAD moves at every commit, and every diff names a code file. A tool call whose command or file
// matches `failing` rejects (the call beneath failed).
type Repos = Record<string, { remotes?: [string, string][]; branch?: string }>
function remotesWorld(on: On, cwd: string, repos: Repos, failing: RegExp | null = null) {
  let head = 0
  const ran: string[] = []
  const out = (stdout: string, exitCode = 0) => ({ value: { exitCode, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }) as never
  const low = (p: string) => p.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
  on('session.cwd', async () => ({ value: cwd }) as never)
  on('process.run', async (_, e) => {
    const argv = [...(e as { argv: string[] }).argv]
    const dir = low(String(argv[2]))
    const sub = argv.slice(3)
    const root = Object.keys(repos)
      .filter(r => dir === low(r) || dir.startsWith(`${low(r)}/`))
      .sort((a, b) => b.length - a.length)[0]
    if (root === undefined) return out('', 128)
    const remotes = repos[root]!.remotes ?? []
    if (sub[0] === 'remote' && sub[1] === '-v') return out(remotes.map(([n, u]) => `${n}\t${u} (fetch)\n${n}\t${u} (push)\n`).join(''))
    if (sub[0] === 'remote' && sub[1] === 'get-url') {
      const named = remotes.find(([n]) => n === sub[2])
      return named === undefined ? out('', 2) : out(`${named[1]}\n`)
    }
    if (sub.includes('--show-toplevel')) return out(`${root}\n`)
    if (sub.includes('--abbrev-ref')) return out(`${repos[root]!.branch ?? 'feat'}\n`)
    if (sub[0] === 'rev-parse' && sub[1] === 'HEAD') return out(`h${head}\n`)
    if (sub.includes('diff')) return out('src/x.ts\0')
    return out('', 1)
  })
  on('tool.call', (_, e) => {
    const call = e as { command?: unknown; file_path?: unknown }
    const what = String(call.command ?? call.file_path ?? e.tool)
    if (failing !== null && failing.test(what)) throw new Error('the tool failed')
    ran.push(what)
    if (/git (commit|merge|pull)/.test(what)) head++
    return { result: { stdout: 'ok' } } as never
  })
  on('ui.toast', async () => ({ value: undefined }) as never)
  let n = 0
  on('agent.spawn', (_, e) => ({ model: 'claude-opus-5-6', agentId: (e as { resume?: { agentId: string } }).resume?.agentId ?? `a${++n}` }) as never)
  on('turn.complete', (_, e) => ({ text: String((e as { answer?: unknown }).answer ?? '') }) as never)
  return { ran }
}

const CHANGED = 'the work changed after the last review'
const terminal = ($: Engine, command: string, cwd: string) => $.tool.call({ tool: 'mcp__terminal__run_in_terminal', command, cwd } as never) as Promise<{ deny?: string }>

// A clone in a temp folder whose origin is the session's own repository, by a local path.
test('gate: after a review, a commit in a clone whose origin is a local path still holds a merge', { options: solo('gate') }, async ($, on) => {
  remotesWorld(on, 'C:/Users/me/proj', {
    'C:/Users/me/proj': { remotes: [['origin', 'https://github.com/o/r.git']] },
    'C:/Users/me/AppData/Local/Temp/clone': { remotes: [['origin', 'C:/Users/me/proj']] },
  })
  await review($)
  await shell($, 'git -C /c/Users/me/AppData/Local/Temp/clone commit -am x')
  await shell($, 'git -C /c/Users/me/AppData/Local/Temp/clone push origin HEAD:feat')
  expect((await shell($, 'gh pr merge 1')).deny).toContain(CHANGED)
})

// The clone's origin a relative path.
test('gate: after a review, a change in a clone whose origin is a relative path still holds a push to main', { options: solo('gate') }, async ($, on) => {
  remotesWorld(on, 'C:/Users/me/proj', {
    'C:/Users/me/proj': { remotes: [['origin', 'https://github.com/o/r.git']] },
    'C:/work/clone': { remotes: [['origin', '../../Users/me/proj']] },
  })
  await review($)
  await edit($, 'C:\\work\\clone\\src\\x.ts')
  await shell($, 'cd /c/work/clone && git commit -am x && git push origin HEAD:feat')
  expect((await shell($, 'git push origin feat:main')).deny).toContain(CHANGED)
})

// A fork (origin me/r) merged into the upstream a gh command names (o/r).
test('gate: after a review, a change in a fork still holds a merge of the upstream it names', { options: solo('gate') }, async ($, on) => {
  remotesWorld(on, 'Z:/work', {
    'C:/fork': { remotes: [['origin', 'https://github.com/me/r.git']] },
    'C:/up': { remotes: [['origin', 'https://github.com/o/r.git']] },
  })
  await edit($, 'C:\\up\\README.md')
  await review($)
  await edit($, 'C:\\fork\\src\\x.ts')
  await shell($, 'cd /c/fork && git commit -am x && git push origin feat')
  expect((await shell($, 'gh pr merge 3 -R o/r')).deny).toContain(CHANGED)
})

// A repository whose remotes all name a host and another repository is left out;
// one with no remote, or a `file://` one, counts.
test('gate: after a review, an edit in an unrelated repository with host remotes only is not a change', { options: solo('gate') }, async ($, on) => {
  remotesWorld(on, 'C:/a', {
    'C:/a': { remotes: [['origin', 'https://github.com/o/a.git'], ['upstream', 'git@github.com:up/a.git']] },
    'C:/z': { remotes: [['origin', 'git@github.com:me/z.git'], ['mirror', 'ssh://git@git.example.com:2222/o/zz.git'], ['lab', 'https://gitlab.com/g/zed']] },
    'C:/lonely': {},
    'C:/filed': { remotes: [['origin', 'file:///C:/elsewhere/q']] },
    'C:/partial': { remotes: [['origin', 'https://github.com/me/p.git (fetch) [blob:none]\norigin\thttps://github.com/me/p.git']] },
  })
  await review($)
  await edit($, 'C:\\z\\src\\x.ts')
  // A partial clone's `remote -v` lines end with their filter.
  await edit($, 'C:\\partial\\x.ts')
  expect((await shell($, 'git push origin feat:main')).deny).toBeUndefined()
  expect((await shell($, 'gh pr merge 1')).deny).toBeUndefined()
  await edit($, 'C:\\lonely\\x.ts')
  expect((await shell($, 'gh pr merge 1')).deny).toContain(CHANGED)
  await review($)
  await edit($, 'C:\\filed\\x.ts')
  expect((await shell($, 'gh pr merge 1')).deny).toContain(CHANGED)
})

test('gate: the remotes that name a host, and those that do not', () => {
  const cases: [string, string | null][] = [
    ['https://github.com/o/r.git', 'o/r'],
    ['https://user:tok@github.com/O/R', 'o/r'],
    ['ssh://git@host.example:22/o/r.git', 'o/r'],
    ['git://host/o/r', 'o/r'],
    ['git@github.com:o/r.git', 'o/r'],
    ['host.example:o/r', 'o/r'],
    ['https://gitlab.com/g/sub/r.git', 'sub/r'],
    ['C:/Users/me/proj', null],
    ['C:\\Users\\me\\proj', null],
    ['../../Users/me/proj', null],
    ['/home/me/proj', null],
    ['\\\\server\\share\\proj', null],
    ['file:///C:/x/proj', null],
    ['https://github.com/r', null],
    ['C:repo', null],
  ]
  for (const [url, want] of cases) expect(`${url} -> ${hostRepo(url)}`).toBe(`${url} -> ${want}`)
})

// A deny is the only answer that means the call did not run; one that fails beneath counts.
test('gate: after a review, an edit or a commit whose call fails beneath is still a change', { options: solo('gate') }, async ($, on) => {
  remotesWorld(on, 'C:/a', { 'C:/a': { remotes: [['origin', 'https://github.com/o/a.git']] } }, /never/)
  await review($)
  expect(await edit($, 'C:\\a\\src\\never.ts').then(() => 'ran', () => 'failed')).toBe('failed')
  expect((await shell($, 'gh pr merge 1')).deny).toContain(CHANGED)
  await review($)
  expect(await shell($, 'git commit -am never').then(() => 'ran', () => 'failed')).toBe('failed')
  expect((await shell($, 'gh pr merge 1')).deny).toContain(CHANGED)
})

// The Terminal panel's tool runs its line in a new tab opened in `cwd`.
test('gate: a bare push through the Terminal panel tool is read in the folder its tab opens in', { options: solo('gate') }, async ($, on) => {
  const { ran } = remotesWorld(on, 'Z:/work', {
    'C:/repo': { branch: 'main', remotes: [['origin', 'https://github.com/o/r.git']] },
    "C:/work/O'Brien/repo": { branch: 'main', remotes: [['origin', 'https://github.com/o/q.git']] },
  })
  expect((await terminal($, 'git push', 'C:\\repo')).deny).toContain('this is a push to main')
  expect((await terminal($, 'git push', 'C:\\repo\\')).deny).toContain('this is a push to main')
  expect((await terminal($, 'git push', "C:\\work\\O'Brien\\repo")).deny).toContain('this is a push to main')
  // No cwd: the session's folder, which is no repository.
  expect((await shell($, 'git push', 'mcp__terminal__run_in_terminal')).deny).toBeUndefined()
  // The call keeps its own command.
  expect(ran).toEqual(['git push'])
})

const AB: Repos = {
  'C:/a': { remotes: [['origin', 'https://github.com/o/a.git']] },
  'C:/b': { remotes: [['origin', 'https://github.com/o/b.git']] },
}

// The work is in C:/b, and the terminal pushes from there.
test('gate: after a review, a push through the Terminal panel tool is read in its cwd', { options: solo('gate') }, async ($, on) => {
  remotesWorld(on, 'C:/a', AB)
  await review($)
  await edit($, 'C:\\b\\src\\x.ts')
  await shell($, 'cd /c/b && git commit -am x')
  expect((await terminal($, 'git push origin main', 'C:\\b')).deny).toContain(CHANGED)
})

// A commit through the terminal in C:/b is a change there.
test('gate: after a review, a commit through the Terminal panel tool counts in its cwd', { options: solo('gate') }, async ($, on) => {
  remotesWorld(on, 'C:/a', AB)
  await review($)
  await terminal($, 'git commit -am x', 'C:\\b')
  expect((await shell($, 'cd /c/b && git push origin main')).deny).toContain(CHANGED)
})

test('gate: a write refused beneath is not a change; a memory note outside the home folder still is',{ options: solo('gate') }, async ($, on) => {
  mock.env(on, { USERPROFILE: 'C:\\Users\\me' })
  gitWorld(on, { refuse: /never/ })
  await review($)
  await edit($, '/repo/src/never.ts')
  // A commit refused where git can't say whether HEAD moved (a folder that is no repository) never ran either.
  expect((await shell($, 'git -C /elsewhere commit -am never')).deny).toBe('refused')
  expect((await shell($, 'gh pr merge 1')).deny).toBeUndefined()
  await edit($, '/repo/.claude/projects/x/memory/a.md')
  expect((await shell($, 'gh pr merge 1')).deny).toContain('the work changed after the last review')
})

test('gate: a docs-only commit in a Git Bash path is read where it runs', { options: solo('gate') }, async ($, on) => {
  const { gits } = gitWorld(on, { diff: ['CLAUDE.md'] })
  await review($)
  await shell($, 'cd /c/repo && git commit -m docs')
  expect((await shell($, 'gh pr merge 1')).deny).toBeUndefined()
  expect(gits.some(a => a[2] === 'C:/repo' && a.includes('--show-toplevel'))).toBe(true)
})

// A range that touches a file in .claude/houseflow-critical ships only after a review on Fable.
const SEED = '# critical\nplugin/hooks/gate/\nplugin/hooks/core/engine*\nplugin/hooks/hooks.json\n.github/workflows/\n'
const CRITICAL_RANGE = ['README.md', 'plugin/hooks/gate/register.ts', 'plugin/hooks/core/engine.ts', 'plugin/hooks/hooks.json', '.github/workflows/publish-releases.yml']

/** A review whose answer names the model that answered (usage), or none. */
const reviewAnswered = async ($: Engine, usageModel?: string, prompt = 'review') => {
  const started = (await $.agent.spawn({ tool_use_id: 't', prompt, description: 'Review', subagentType: 'houseflow:reviewer', model: 'fable', provider: 'engine', parentModel: 'claude-opus-5-6', background: false, fork: false } as never)) as { agentId?: string }
  const usage = usageModel === undefined ? {} : { usage: { model: usageModel, input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } }
  await $.turn.complete({ answer: 'ACCEPT', durationMs: 1, isAborted: false, turnId: 'R', reason: 'answer', agentId: started.agentId, ...usage } as never)
}

test('gate: an Opus review of a critical range is held; a review on Fable lets it through', { options: solo('gate') }, async ($, on) => {
  const { gits, ran } = gitWorld(on, { lists: { HEAD: SEED }, range: CRITICAL_RANGE })
  await review($)
  const held = (await shell($, 'git push origin main')).deny
  expect(held).toContain('this is a push to main, and it touches critical files (plugin/hooks/gate/register.ts, plugin/hooks/core/engine.ts, plugin/hooks/hooks.json and 1 more)')
  expect(held).toContain('no reviewer on Fable has checked the work in this session')
  expect(held).toContain('spawn a new houseflow:reviewer with model "fable"')
  expect(held).toContain('a continued Opus reviewer keeps its model')
  expect(held).toContain('HOUSEFLOW_SKIP_REVIEW=1')
  expect(gits).toContainEqual(['git', '-C', '/repo', '-c', 'core.quotepath=off', 'diff', '--name-only', '--no-renames', '--ignore-submodules=none', '-z', 'origin/HEAD...HEAD'])
  expect(ran).toEqual([])
  await reviewAnswered($, 'claude-fable-5')
  expect((await shell($, 'git push origin main')).deny).toBeUndefined()
  // A change after it holds the critical range again; the skip marker still lets one command through.
  await edit($, '/repo/plugin/hooks/gate/parse.ts')
  expect((await shell($, 'gh pr merge 3')).deny).toContain('the work changed after the last review on Fable')
  expect((await shell($, 'HOUSEFLOW_SKIP_REVIEW=1 gh pr merge 3')).deny).toBeUndefined()
})

test('gate: a Fable spawn whose answer reports Opus is not a review on Fable; one reporting nothing is', { options: solo('gate') }, async ($, on) => {
  gitWorld(on, { lists: { HEAD: SEED }, range: CRITICAL_RANGE }, 'claude-fable-5')
  await reviewAnswered($, 'claude-opus-5-6')
  expect((await shell($, 'git push origin main')).deny).toContain('touches critical files')
  await reviewAnswered($)
  expect((await shell($, 'git push origin main')).deny).toBeUndefined()
})

test('gate: deleting or narrowing the list in the range does not escape it', { options: solo('gate') }, async ($, on) => {
  const { g } = gitWorld(on, { lists: { 'origin/HEAD': SEED }, range: ['.claude/houseflow-critical'] })
  await review($)
  expect((await shell($, 'git push origin main')).deny).toContain('touches critical files (.claude/houseflow-critical)')
  g.lists = { 'origin/HEAD': SEED, HEAD: '# nothing is critical now\n' }
  g.range = ['.claude/houseflow-critical', 'plugin/hooks/gate/register.ts']
  expect((await shell($, 'gh pr merge 3')).deny).toContain('touches critical files (.claude/houseflow-critical, plugin/hooks/gate/register.ts)')
})

const opusPasses: [string, Partial<Git>, string][] = [
  ['no list at the base or at HEAD', { range: CRITICAL_RANGE }, 'git push origin main'],
  ['a range with no critical file', { lists: { HEAD: SEED }, range: ['README.md', 'plugin/hooks/core/register.tsx'] }, 'git push origin main'],
  ['a diff that fails', { lists: { HEAD: SEED }, range: null }, 'git push origin main'],
  ['a folder that cannot be known', { lists: { HEAD: SEED }, range: CRITICAL_RANGE }, 'cd $X && git push origin main'],
  ['a folder that is not a repository', { lists: { HEAD: SEED }, range: CRITICAL_RANGE }, 'git -C /elsewhere push origin main'],
]

for (const [name, start, command] of opusPasses) {
  test(`gate: an Opus review is enough with ${name}`, { options: solo('gate') }, async ($, on) => {
    gitWorld(on, start)
    await review($)
    expect((await shell($, command)).deny).toBeUndefined()
  })
}

test('gate: with no remote the range starts at the local main; a first push of main takes every file', { options: solo('gate') }, async ($, on) => {
  const { g, gits } = gitWorld(on, { refs: ['main'], lists: { HEAD: SEED }, range: ['plugin/hooks/hooks.json'] })
  await review($)
  expect((await shell($, 'git push origin main')).deny).toContain('touches critical files (plugin/hooks/hooks.json)')
  expect(gits.some(a => a.includes('main...HEAD'))).toBe(true)
  g.refs = []
  g.branch = 'main'
  g.range = []
  g.tree = ['README.md', 'plugin/hooks/gate/parse.ts']
  expect((await shell($, 'git push -u origin main')).deny).toContain('touches critical files (plugin/hooks/gate/parse.ts)')
  expect(gits).toContainEqual(['git', '-C', '/repo', '-c', 'core.quotepath=off', 'ls-tree', '-r', '--full-tree', '--name-only', '-z', 'HEAD'])
})

test('gate: the range is read in the folder the line moves to', { options: solo('gate') }, async ($, on) => {
  const { gits } = gitWorld(on, { lists: { HEAD: SEED }, range: CRITICAL_RANGE })
  await review($)
  expect((await shell($, 'cd /c/repo/app && gh pr merge 3')).deny).toContain('touches critical files')
  expect(gits.some(a => a[2] === 'C:/repo/app' && a.includes('HEAD:.claude/houseflow-critical'))).toBe(true)
  // A relative cd goes on from the one before it.
  expect((await shell($, 'cd /c/repo && cd app && gh pr merge 3')).deny).toContain('touches critical files')
  expect(gits.filter(a => a[2] === 'C:/repo/app' && a.includes('HEAD:.claude/houseflow-critical')).length).toBe(2)
})

// Where a line runs, and which repository a gh command names.
test('gate: a relative cd goes on from the last one; a gh command names its repository', async () => {
  const where = async (c: string, ps = false) => (await shipping(c, async () => 'main', ps))?.dir
  expect(await where('cd /c/repo && cd app && gh pr merge 3')).toBe('/c/repo/app')
  expect(await where('cd /c/repo && bash -c "cd app && gh pr merge 3"')).toBe('/c/repo/app')
  expect(await where('cd /c/repo && git -C app push origin main')).toBe('/c/repo/app')
  expect(await where('pushd /c/repo && pushd app && gh pr merge 3')).toBe('/c/repo/app')
  expect(await where('Set-Location C:\\repo\\; Set-Location app; gh pr merge 3', true)).toBe('C:\\repo/app')
  expect(await where('cd /c/repo && cd /c/other && gh pr merge 3')).toBe('/c/other')
  expect(await where('cd $R && cd app && gh pr merge 3')).toBe('$R/app')
  expect(await where('gh pr merge 3')).toBeNull()
  const repo = async (c: string) => (await shipping(c, async () => null))?.repo
  expect(await repo('gh pr merge 3 -R O/R')).toBe('o/r')
  expect(await repo('gh pr merge 3 --repo=github.com/o/r')).toBe('o/r')
  expect(await repo('gh api -X PUT repos/o/r/pulls/3/merge -f merge_method=merge')).toBe('o/r')
  expect(await repo('gh api -X PUT repos/{owner}/{repo}/pulls/3/merge')).toBeNull()
  expect(await repo('gh pr merge https://github.com/o/r/pull/3')).toBe('o/r')
  expect(await repo('gh pr merge 3')).toBeNull()
  expect(await repo('git push origin main')).toBeNull()
  expect(repoName('git@github.com:Some-One/Big_Repo.git\n')).toBe('some-one/big_repo')
  expect(repoName('https://github.com/o/r.git')).toBe('o/r')
  expect(repoName('ssh://git@github.com/o/r')).toBe('o/r')
})

// A subshell or a background job makes the folder unknown for what a commit changed; && and
// redirections do not, nor PowerShell's call operator.
test('gate: a subshell or a background job makes the folder of a commit unknown', () => {
  const at = (c: string, ps = false) => historyDirs(c, ps, '/repo', null)
  expect(at('(cd /c/x && git commit -m a); git commit -m b')).toEqual(['C:/x', null])
  expect(at('(cd /c/x && git commit -m a); cd /c/y && git commit -m b')).toEqual(['C:/x', 'C:/y'])
  expect(at('(git commit -m a)')).toEqual([null])
  expect(at('cd /c/x & git commit -m b')).toEqual([null])
  expect(at('git commit -m a & git commit -m b')).toEqual(['/repo', null])
  expect(at('x=`cd /c/y`; git commit -m a')).toEqual([null])
  expect(at('cd /c/x && git commit -m a 2>&1 && git commit -m b')).toEqual(['C:/x', 'C:/x'])
  expect(at('cd /c/x && git commit -m a &>/dev/null; git commit -m b')).toEqual(['C:/x', 'C:/x'])
  expect(at('cd /c/x && git commit -m a |& tee log; git commit -m b')).toEqual(['C:/x', 'C:/x'])
  expect(at('cd C:\\x; & git commit -m a', true)).toEqual(['C:/x'])
  expect(at('cd C:\\x; & "C:\\Program Files\\Git\\cmd\\git.exe" commit -m a', true)).toEqual(['C:/x'])
  expect(at('git commit -m "$(cat <<\'EOF\'\nwords (with brackets) & more\nEOF\n)"')).toEqual(['/repo'])
  // The commands themselves are read the same.
  expect(commands('cd x & git push origin main')).toEqual([['cd', 'x'], ['git', 'push', 'origin', 'main']])
})

// The session's folder is not a repository. git answers only
// for the repositories given, each with its origin, its range against origin/HEAD and its critical list.
type Repo = { origin: string; range: string[]; list?: string }

function reposWorld(on: On, repos: Record<string, Repo>, cwd = 'Z:/session', store?: Map<string, unknown>) {
  const gits: string[][] = []
  const out = (stdout: string, exitCode = 0) => ({ value: { exitCode, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }) as never
  on('session.cwd', async () => ({ value: cwd }) as never)
  if (store !== undefined) withStore(on, store)
  on('process.run', async (_, e) => {
    const argv = [...(e as { argv: string[] }).argv]
    gits.push(argv)
    const dir = String(argv[2]).toLowerCase()
    const root = Object.keys(repos).find(r => dir === r.toLowerCase() || dir.startsWith(`${r.toLowerCase()}/`))
    if (root === undefined) return out('', 128)
    const repo = repos[root]!
    const sub = argv.slice(3)
    if (sub.includes('--show-toplevel')) return out(`${root}\n`)
    if (sub[0] === 'remote') return out(sub[1] === '-v' ? `origin\t${repo.origin} (fetch)\norigin\t${repo.origin} (push)\n` : `${repo.origin}\n`)
    if (sub.includes('--abbrev-ref')) return out('feat\n')
    if (sub.includes('--verify')) return sub.at(-1) === 'origin/HEAD' ? out('beef\n') : out('', 1)
    if (sub[0] === 'rev-parse') return out('h0\n')
    // Every path asked has the blob B0 (a review on Fable's record).
    if (sub[0] === '--literal-pathspecs') return out(sub.slice(sub.indexOf('--') + 1).map(p => `100644 blob ${B0}\t${p}\0`).join(''))
    if (sub.includes('diff')) return out(repo.range.map(n => `${n}\0`).join(''))
    if (sub[0] === 'show') return repo.list === undefined ? out('', 128) : out(repo.list)
    return out('', 1)
  })
  on('tool.call', () => ({ result: { stdout: 'ok' } }) as never)
  on('ui.toast', async () => ({ value: undefined }) as never)
  let n = 0
  on('agent.spawn', () => ({ model: 'claude-opus-5-6', agentId: `a${++n}` }) as never)
  on('turn.complete', (_, e) => ({ text: String((e as { answer?: unknown }).answer ?? '') }) as never)
  return { gits }
}

// A merge through the API, run without a cd.
const MERGE = 'gh api -X PUT repos/o/r/pulls/3/merge -f merge_method=merge'
const RANGE_DIFF = ['git', '-C', 'C:/repo-a', '-c', 'core.quotepath=off', 'diff', '--name-only', '--no-renames', '--ignore-submodules=none', '-z', 'origin/HEAD...HEAD']

const workedIn: [string, ($: Engine) => Promise<unknown>][] = [
  ['a commit', $ => shell($, 'cd /c/repo-a && git commit -am code')],
  ['an edit', $ => edit($, 'C:\\repo-a\\plugin\\hooks\\gate\\parse.ts')],
]

for (const [name, work] of workedIn) {
  test(`gate: from a folder that is not a repository, a merge after ${name} in one is read there`, { options: solo('gate') }, async ($, on) => {
    const { gits } = reposWorld(on, { 'C:/repo-a': { origin: 'https://github.com/o/r.git', range: CRITICAL_RANGE, list: SEED } })
    await work($)
    await review($)
    expect((await shell($, MERGE)).deny).toContain('this is a merge, and it touches critical files (plugin/hooks/gate/register.ts, plugin/hooks/core/engine.ts')
    expect(gits).toContainEqual(RANGE_DIFF)
    expect((await shell($, 'gh pr merge 3')).deny).toContain('touches critical files')
    // A folder that cannot be known is read the same way (the holding side).
    expect((await shell($, 'cd $X && gh pr merge 3')).deny).toContain('touches critical files')
    await reviewAnswered($, 'claude-fable-5')
    expect((await shell($, MERGE)).deny).toBeUndefined()
    expect((await shell($, 'gh pr merge 3')).deny).toBeUndefined()
  })
}

test('gate: a ship that names its repository reads the one whose origin it is', { options: solo('gate') }, async ($, on) => {
  reposWorld(on, {
    'C:/repo-a': { origin: 'https://github.com/o/a.git', range: CRITICAL_RANGE, list: SEED },
    'C:/repo-b': { origin: 'git@github.com:o/B.git', range: ['README.md'], list: SEED },
  })
  await shell($, 'cd /c/repo-a && git commit -am a')
  await edit($, 'C:\\repo-b\\README.md')
  await review($)
  const deny = async (c: string) => (await shell($, c)).deny
  expect(await deny('gh pr merge 3 -R o/b')).toBeUndefined()
  expect(await deny('gh api -X PUT repos/O/B/pulls/3/merge -f merge_method=merge')).toBeUndefined()
  expect(await deny('gh pr merge https://github.com/o/b/pull/3')).toBeUndefined()
  expect(await deny('gh pr merge 3 --repo o/a')).toContain('touches critical files')
  // Naming none, or one that none of them is: every repository this load worked in is read.
  expect(await deny('gh pr merge 3')).toContain('touches critical files')
  expect(await deny('gh pr merge 3 -R o/c')).toContain('touches critical files')
})

test('gate: from a folder that is not a repository, with none worked in, any review is enough', { options: solo('gate') }, async ($, on) => {
  const { gits } = reposWorld(on, { 'C:/repo-a': { origin: 'https://github.com/o/r.git', range: CRITICAL_RANGE, list: SEED } })
  await edit($, 'Z:\\notes\\plan.ts')
  const held = (await shell($, MERGE)).deny
  expect(held).toContain('no reviewer has checked the work in this session')
  expect(held).not.toContain('critical')
  await review($)
  expect((await shell($, MERGE)).deny).toBeUndefined()
  expect(gits.some(a => a.includes('origin/HEAD...HEAD'))).toBe(false)
})

test('gate: from a folder that is not a repository, a range with no critical file passes on any review', { options: solo('gate') }, async ($, on) => {
  reposWorld(on, { 'C:/repo-a': { origin: 'https://github.com/o/r.git', range: ['README.md', 'plugin/hooks/core/register.tsx'], list: SEED } })
  await shell($, 'cd /c/repo-a && git commit -am code')
  await review($)
  expect((await shell($, MERGE)).deny).toBeUndefined()
  expect((await shell($, 'gh pr merge 3')).deny).toBeUndefined()
})

// A review on Fable is also stored (gate.credit) with the blob of each critical file it saw, so a reload (a
// fresh test with a seeded store) does not lose what it covers. Only that: the stored record stands
// in for the review on Fable alone, and a ship after a reload still needs a review in this load.
const CRITICAL_HITS = ['plugin/hooks/gate/register.ts', 'plugin/hooks/core/engine.ts', 'plugin/hooks/hooks.json', '.github/workflows/publish-releases.yml']
const FABLE_CREDIT = { '/repo': { root: '/repo', at: 1000, fable: Object.fromEntries(CRITICAL_HITS.map(p => [p, B0])) } }
const CRITICAL = { lists: { HEAD: SEED }, range: CRITICAL_RANGE }
const seeded = (credit: unknown) => new Map<string, unknown>([['gate.credit', JSON.parse(JSON.stringify(credit))]])
// A brief that names the repository (the credit is stored only for the ones named).
const BRIEF = 'Review /repo, range origin/HEAD..HEAD.'

test('gate: a review on Fable is stored with the blobs of the critical files at the commit it started on', { options: solo('gate') }, async ($, on) => {
  const store = new Map<string, unknown>()
  const { gits } = gitWorld(on, { ...CRITICAL, blobs: { h1: { 'plugin/hooks/gate/register.ts': B1 } } }, 'claude-opus-5-6', store)
  await reviewAnswered($, 'claude-fable-5', BRIEF)
  expect(store.get('gate.credit')).toEqual(FABLE_CREDIT)
  expect(gits).toContainEqual(['git', '-C', '/repo', '--literal-pathspecs', 'ls-tree', '--full-tree', '-z', 'h0', '--', ...CRITICAL_HITS])
  // An Opus review after it stores nothing, and the record on Fable stays.
  await shell($, 'git commit -am code')
  await review($, 'houseflow:reviewer', 'answer', undefined, BRIEF)
  expect(store.get('gate.credit')).toEqual(FABLE_CREDIT)
})

test('gate: after a reload, a stored review on Fable and an Opus review let a critical ship through', { options: solo('gate') }, async ($, on) => {
  gitWorld(on, CRITICAL, 'claude-opus-5-6', seeded(FABLE_CREDIT))
  await review($)
  expect((await shell($, 'git push origin main')).deny).toBeUndefined()
  expect((await shell($, 'gh pr merge 3')).deny).toBeUndefined()
})

test('gate: after a reload, a critical file changed since the stored review on Fable is held by name', { options: solo('gate') }, async ($, on) => {
  gitWorld(on, { ...CRITICAL, head: 'h5', blobs: { h5: { 'plugin/hooks/hooks.json': B1 } } }, 'claude-opus-5-6', seeded(FABLE_CREDIT))
  await review($)
  const held = (await shell($, 'git push origin main')).deny
  expect(held).toContain('touches critical files (plugin/hooks/hooks.json), which ship only after a review on Fable; no review on Fable covers their current content')
})

test('gate: after a reload, a critical file deleted since the stored review on Fable is held', { options: solo('gate') }, async ($, on) => {
  gitWorld(on, { ...CRITICAL, head: 'h5', blobs: { h5: { 'plugin/hooks/core/engine.ts': '-' } } }, 'claude-opus-5-6', seeded(FABLE_CREDIT))
  await review($)
  expect((await shell($, 'git push origin main')).deny).toContain('touches critical files (plugin/hooks/core/engine.ts)')
})

test('gate: after a reload, a critical file the stored review on Fable saw deleted is covered', { options: solo('gate') }, async ($, on) => {
  const fable = { ...FABLE_CREDIT['/repo'].fable, 'plugin/hooks/hooks.json': '-' }
  gitWorld(on, { ...CRITICAL, blobs: { h0: { 'plugin/hooks/hooks.json': '-' } } }, 'claude-opus-5-6', seeded({ '/repo': { ...FABLE_CREDIT['/repo'], fable } }))
  await review($)
  expect((await shell($, 'git push origin main')).deny).toBeUndefined()
})

test('gate: a blob of a SHA-256 repository is read as a blob too', { options: solo('gate') }, async ($, on) => {
  const C = 'c'.repeat(64)
  const fable = Object.fromEntries(CRITICAL_HITS.map(p => [p, C]))
  gitWorld(on, { ...CRITICAL, blobs: { h0: fable } }, 'claude-opus-5-6', seeded({ '/repo': { root: '/repo', at: 5, fable } }))
  await review($)
  expect((await shell($, 'git push origin main')).deny).toBeUndefined()
})

// Whatever the store holds (a field it does not know, `head`, included), a ship after a reload needs a review in this load.
const OLD_AND_FABLE = { '/repo': { ...FABLE_CREDIT['/repo'], head: 'h0' } }
const storedHeld: [string, Partial<Git>, string][] = [
  ['a critical ship while HEAD is the commit reviewed', CRITICAL, 'git push origin main'],
  ['a ship with no critical file', {}, 'gh pr merge 3'],
  ['only the release pointers committed since', { head: 'h2', diff: ['.github/releases/plan.tsv', '.github/releases/notes/1.2.3.md'] }, 'gh pr merge 3'],
  ['code committed since', { head: 'h2', diff: ['docs/STATE.md', 'src/a.ts'] }, 'gh pr merge 3'],
  ['a line that commits before it pushes', {}, 'git commit -am x && git push origin main'],
  ['a line that pulls before it merges', {}, 'git pull && gh pr merge 3'],
]

for (const [name, start, command] of storedHeld) {
  test(`gate: after a reload, with no review in this load, the stored credit does not cover ${name}`, { options: solo('gate') }, async ($, on) => {
    gitWorld(on, start, 'claude-opus-5-6', seeded(OLD_AND_FABLE))
    expect((await shell($, command)).deny).toContain('no reviewer has checked the work in this session')
  })
}

test('gate: after a reload, a review in this load that a change outdates is not made good by the stored record', { options: solo('gate') }, async ($, on) => {
  gitWorld(on, CRITICAL, 'claude-opus-5-6', seeded(FABLE_CREDIT))
  await review($)
  await edit($, '/repo/src/a.ts')
  expect((await shell($, 'git push origin main')).deny).toContain('the work changed after the last review')
})

test('gate: a line that commits before it pushes does not ship on a stored review on Fable', { options: solo('gate') }, async ($, on) => {
  gitWorld(on, CRITICAL, 'claude-opus-5-6', seeded(FABLE_CREDIT))
  await review($)
  // The verdict runs before the commit: the blobs read now are not what ships.
  expect((await shell($, 'git commit -am x && git push origin main')).deny).toContain('touches critical files')
})

// Nor a line that moves HEAD before it ships: the blobs read now are not what ships.
test('gate: a line that checks out, switches or resets before it pushes does not ship on a stored review on Fable', { options: solo('gate') }, async ($, on) => {
  gitWorld(on, CRITICAL, 'claude-opus-5-6', seeded(FABLE_CREDIT))
  await review($)
  for (const command of [
    'git checkout other && git push origin HEAD:main',
    'git switch other && git push origin HEAD:main',
    'git reset --hard other && git push origin main',
    'bash -c "git checkout other && git push origin HEAD:main"',
  ])
    expect((await shell($, command)).deny).toContain('touches critical files')
  expect((await shell($, 'git push origin HEAD:main')).deny).toBeUndefined()
})

test('gate: a commit made while the review on Fable runs is not in its credit', { options: solo('gate') }, async ($, on) => {
  const store = new Map<string, unknown>()
  const { gits } = gitWorld(on, { ...CRITICAL, diff: ['plugin/hooks/gate/register.ts'], blobs: { h1: { 'plugin/hooks/gate/register.ts': B1 } }, slowHead: 40 }, 'claude-fable-5', store)
  const started = (await $.agent.spawn({ tool_use_id: 't', prompt: BRIEF, description: 'Review', subagentType: 'houseflow:reviewer', model: 'fable', provider: 'engine', parentModel: 'claude-opus-5-6', background: true, fork: false } as never)) as { agentId?: string }
  await shell($, 'git commit -am code')
  await $.turn.complete({ answer: 'ACCEPT', durationMs: 1, isAborted: false, turnId: 'R', reason: 'answer', agentId: started.agentId } as never)
  // The record is the commit before: the blob it had then.
  expect(store.get('gate.credit')).toEqual(FABLE_CREDIT)
  expect(gits.some(a => a.includes('ls-tree') && a.includes('h1'))).toBe(false)
  expect((await shell($, 'git push origin main')).deny).toContain('touches critical files (plugin/hooks/gate/register.ts)')
})

test('gate: a checkout made while the review on Fable runs is not in its record', { options: solo('gate') }, async ($, on) => {
  const store = new Map<string, unknown>()
  gitWorld(on, { ...CRITICAL, blobs: { h1: { 'plugin/hooks/gate/register.ts': B1 } }, slowHead: 40 }, 'claude-fable-5', store)
  const started = (await $.agent.spawn({ tool_use_id: 't', prompt: BRIEF, description: 'Review', subagentType: 'houseflow:reviewer', model: 'fable', provider: 'engine', parentModel: 'claude-opus-5-6', background: true, fork: false } as never)) as { agentId?: string }
  await shell($, 'git checkout other')
  await $.turn.complete({ answer: 'ACCEPT', durationMs: 1, isAborted: false, turnId: 'R', reason: 'answer', agentId: started.agentId } as never)
  expect(store.get('gate.credit')).toEqual(FABLE_CREDIT)
})

// docs-only commits are read only while a review in this load exists or runs, not because
// something is stored.
test('gate: after a reload, a docs commit with no review in this load asks git nothing, and a merge is held', { options: solo('gate') }, async ($, on) => {
  const { g, gits } = gitWorld(on, { diff: ['docs/STATE.md', 'CLAUDE.md'] }, 'claude-opus-5-6', seeded(OLD_AND_FABLE))
  await shell($, 'git add -A && git commit -m "docs: living docs update"')
  expect(g.head).toBe('h1')
  expect(gits.some(a => a.includes('diff') && a.includes('h0') && a.includes('h1'))).toBe(false)
  expect((await shell($, 'gh pr merge 3')).deny).toContain('no reviewer has checked the work in this session')
})

const R_FABLE = { 'c:/repo-a': { root: 'C:/repo-a', at: 5, fable: Object.fromEntries(CRITICAL_HITS.map(p => [p, B0])) } }

test('gate: after a reload, a ship naming its repository from a folder that is not one reads the stored root', { options: solo('gate') }, async ($, on) => {
  const { gits } = reposWorld(on, { 'C:/repo-a': { origin: 'https://github.com/o/r.git', range: CRITICAL_RANGE, list: SEED } }, 'Z:/session', seeded(R_FABLE))
  expect((await shell($, MERGE)).deny).toContain('this is a merge, and no reviewer has checked the work in this session')
  await review($)
  expect((await shell($, MERGE)).deny).toBeUndefined()
  expect(gits).toContainEqual(RANGE_DIFF)
  // Another repository named: not read, and the review in this load covers it.
  expect((await shell($, 'gh pr merge 3 -R o/other')).deny).toBeUndefined()
})

// A record is read only when every part is well formed; a blob is 40 or 64 hex digits
// or '-'. Anything else is dropped, so the critical file it names is held, even where this world's git answers the same
// word (the third column: the blobs git gives at h0).
const ODD = { ...FABLE_CREDIT['/repo'].fable, 'plugin/hooks/hooks.json': '--output=x' }
const SHORT = Object.fromEntries(CRITICAL_HITS.map(p => [p, 'b0']))
const malformed: [string, unknown, Record<string, string>][] = [
  ['blobs that are not hashes', { '/repo': { root: '/repo', at: 5, fable: SHORT } }, SHORT],
  ['a blob git would read as an option', { '/repo': { root: '/repo', at: 5, fable: ODD } }, ODD],
  ['a blob in capitals', { '/repo': { root: '/repo', at: 5, fable: { ...FABLE_CREDIT['/repo'].fable, 'plugin/hooks/hooks.json': B0.toUpperCase() } } }, {}],
  ['a key that is not its root', { '/other': { ...FABLE_CREDIT['/repo'] } }, {}],
  ['no time', { '/repo': { root: '/repo', fable: FABLE_CREDIT['/repo'].fable } }, {}],
  ['not a record', [FABLE_CREDIT['/repo']], {}],
  ['a record on Fable that is a list', { '/repo': { root: '/repo', at: 5, fable: [B0] } }, {}],
]

for (const [name, credit, blobs] of malformed) {
  test(`gate: a stored record with ${name} is no record`, { options: solo('gate') }, async ($, on) => {
    gitWorld(on, { ...CRITICAL, blobs: { h0: blobs } }, 'claude-opus-5-6', seeded(credit))
    await review($)
    expect((await shell($, 'git push origin main')).deny).toContain('touches critical files')
  })
}

test('gate: a store that cannot be written keeps nothing in memory either', { options: solo('gate') }, async ($, on) => {
  gitWorld(on, CRITICAL)
  on('store.get', async () => ({ value: undefined }) as never)
  on('store.set', async () => {
    throw new Error('disk full')
  })
  await reviewAnswered($, 'claude-fable-5', BRIEF)
  await edit($, '/repo/plugin/hooks/gate/parse.ts')
  expect((await shell($, 'gh pr merge 3')).deny).toContain('the work changed after the last review on Fable')
})

test('gate: the stored credit keeps the 20 newest roots', { options: solo('gate') }, async ($, on) => {
  const old = Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`/old${i}`, { root: `/old${i}`, at: i, fable: {} }]))
  const store = seeded(old)
  gitWorld(on, CRITICAL, 'claude-opus-5-6', store)
  await reviewAnswered($, 'claude-fable-5', BRIEF)
  const kept = store.get('gate.credit') as Record<string, { at: number }>
  expect(Object.keys(kept).length).toBe(20)
  expect(kept['/old0']).toBeUndefined()
  expect(kept['/repo']).toEqual(FABLE_CREDIT['/repo'])
})

// The stored credit is kept only for the repositories the reviewer's prompt names, by path
// or by its origin's owner/repo; candidates are the known roots, the stored credit's, the living docs' and the session
// folder's own. A prompt naming none stores nothing; the credit in memory is unchanged.
const TWO: Record<string, Repo> = {
  'C:/repo-a': { origin: 'https://github.com/o/a.git', range: CRITICAL_RANGE, list: SEED },
  'C:/repo-b': { origin: 'git@github.com:o/b.git', range: CRITICAL_RANGE, list: SEED },
}
const A_FABLE = { 'c:/repo-a': { root: 'C:/repo-a', at: 1000, fable: Object.fromEntries(CRITICAL_HITS.map(p => [p, B0])) } }

test('gate: a review on Fable briefed on one repository is stored for it alone', { options: solo('gate') }, async ($, on) => {
  const store = new Map<string, unknown>()
  reposWorld(on, TWO, 'Z:/session', store)
  await shell($, 'cd /c/repo-a && git commit -am a')
  await shell($, 'cd /c/repo-b && git commit -am b')
  await reviewAnswered($, 'claude-fable-5', 'Review C:\\Repo-A\\plugin\\hooks\\gate, range origin/HEAD..HEAD.')
  expect(store.get('gate.credit')).toEqual(A_FABLE)
})

test('gate: after a reload, a stored review on Fable of one repository does not cover another', { options: solo('gate') }, async ($, on) => {
  // The store the test above leaves.
  reposWorld(on, TWO, 'Z:/session', seeded(A_FABLE))
  await review($)
  expect((await shell($, 'cd /c/repo-b && git push origin main')).deny).toContain('touches critical files (plugin/hooks/gate/register.ts')
  expect((await shell($, 'cd /c/repo-a && git push origin main')).deny).toBeUndefined()
})

// The stored record counts only for a repository the ship is known to ship: the one its
// folder is in when it names none, or the one whose origin it names; never the pool read when it names one none is.
test('gate: after a reload, a stored review on Fable covers only the repository a ship runs in or names', { options: solo('gate') }, async ($, on) => {
  reposWorld(on, TWO, 'C:/repo-a', seeded(A_FABLE))
  await review($)
  const deny = async (c: string) => (await shell($, c)).deny
  expect(await deny('gh pr merge 5')).toBeUndefined()
  expect(await deny('gh pr merge 5 -R o/a')).toBeUndefined()
  expect(await deny('gh pr merge 5 -R me/other')).toContain('touches critical files')
})

test('gate: after a reload, from a folder that is not a repository, a ship naming none does not use the stored record', { options: solo('gate') }, async ($, on) => {
  reposWorld(on, TWO, 'Z:/session', seeded(A_FABLE))
  await edit($, 'C:\\repo-a\\README.md')
  await review($)
  expect((await shell($, 'gh pr merge 3')).deny).toContain('touches critical files')
  expect((await shell($, 'gh pr merge 3 -R o/a')).deny).toBeUndefined()
})

// Two clones of one origin. A prompt that names one by path names it alone; one that
// names only the origin names neither.
const CLONES: Record<string, Repo> = {
  'C:/repo-a': { origin: 'https://github.com/o/r.git', range: CRITICAL_RANGE, list: SEED },
  'C:/repo-b': { origin: 'https://github.com/o/r.git', range: CRITICAL_RANGE, list: SEED },
}

test('gate: a prompt naming a clone by path stores it alone; naming only an origin two clones share stores neither', { options: solo('gate') }, async ($, on) => {
  const store = new Map<string, unknown>([['docs.C:/repo-b', { base: 'h0', stamp: null }]])
  reposWorld(on, CLONES, 'Z:/session', store)
  await shell($, 'cd /c/repo-a && git commit -am a')
  await reviewAnswered($, 'claude-fable-5', 'Repository: C:/repo-a (origin o/r). Review origin/HEAD..HEAD.')
  expect(store.get('gate.credit')).toEqual(A_FABLE)
  store.delete('gate.credit')
  await reviewAnswered($, 'claude-fable-5', 'Review pull request 3 on o/r.')
  expect(store.get('gate.credit')).toBeUndefined()
})

test('gate: a prompt that names a root by path names no other by origin', { options: solo('gate') }, async ($, on) => {
  const store = new Map<string, unknown>()
  reposWorld(on, TWO, 'Z:/session', store)
  await shell($, 'cd /c/repo-a && git commit -am a')
  await shell($, 'cd /c/repo-b && git commit -am b')
  await reviewAnswered($, 'claude-fable-5', 'Review C:/repo-a; it follows the pull request on o/b.')
  expect(store.get('gate.credit')).toEqual(A_FABLE)
})

test('gate: after a reload in the other clone, a review on Fable stored for one does not cover it', { options: solo('gate') }, async ($, on) => {
  // The store the test above leaves.
  reposWorld(on, CLONES, 'C:/repo-b', seeded(A_FABLE))
  await review($)
  expect((await shell($, 'git push origin main')).deny).toContain('touches critical files')
  expect((await shell($, 'gh pr merge 3 -R o/r')).deny).toContain('touches critical files')
})

test('gate: a prompt naming the repository by its origin stores it; a near miss does not', { options: solo('gate') }, async ($, on) => {
  const store = new Map<string, unknown>()
  reposWorld(on, TWO, 'Z:/session', store)
  await shell($, 'cd /c/repo-a && git commit -am a')
  await reviewAnswered($, 'claude-fable-5', 'Review the pull request on o/ab and on o/a-fork.')
  expect(store.get('gate.credit')).toBeUndefined()
  await reviewAnswered($, 'claude-fable-5', 'Review pull request 3 (gh pr diff 3 -R o/a).')
  expect(store.get('gate.credit')).toEqual(A_FABLE)
  store.delete('gate.credit')
  await reviewAnswered($, 'claude-fable-5', 'Review https://github.com/O/A/pull/3.')
  expect(store.get('gate.credit')).toEqual(A_FABLE)
})

test('gate: a path that ends a sentence names its root; a longer name does not', { options: solo('gate') }, async ($, on) => {
  const store = new Map<string, unknown>()
  reposWorld(on, TWO, 'Z:/session', store)
  await shell($, 'cd /c/repo-a && git commit -am a')
  await reviewAnswered($, 'claude-fable-5', 'Look at C:/repo-a.bak and C:/repo-a_old only.')
  expect(store.get('gate.credit')).toBeUndefined()
  await reviewAnswered($, 'claude-fable-5', 'The repository is C:\\repo-a.')
  expect(store.get('gate.credit')).toEqual(A_FABLE)
})

test('gate: after a reload with no root known, a prompt naming a root the living docs keeps stores it', { options: solo('gate') }, async ($, on) => {
  const store = new Map<string, unknown>([
    ['docs.C:/repo-a', { base: 'h0', stamp: null }],
    ['docs.jobDone', 'x'],
    ['docs.started', []],
    ['docs.last', 'C:/repo-b'],
  ])
  reposWorld(on, TWO, 'Z:/session', store)
  await reviewAnswered($, 'claude-fable-5', 'Review c:/repo-a (cd repo-a && python tools/release.py) and the last one, C:/repo-b-old.')
  expect(store.get('gate.credit')).toEqual(A_FABLE)
})

test('gate: a prompt naming a nested repository stores it and not the one around it', { options: solo('gate') }, async ($, on) => {
  // The nested one is known from the living docs (a folder under a known root is not asked for its own).
  const store = new Map<string, unknown>([['docs.C:/repo-a/sub', { base: 'h0', stamp: null }]])
  const repos = { 'C:/repo-a/sub': { origin: 'https://github.com/o/sub.git', range: CRITICAL_RANGE, list: SEED }, 'C:/repo-a': { origin: 'https://github.com/o/a.git', range: CRITICAL_RANGE, list: SEED } }
  reposWorld(on, repos, 'Z:/session', store)
  await shell($, 'cd /c/repo-a && git commit -am a')
  await reviewAnswered($, 'claude-fable-5', 'Review C:/repo-a/sub/src.')
  expect(Object.keys(store.get('gate.credit') as object)).toEqual(['c:/repo-a/sub'])
})

test('gate: a prompt naming no repository stores nothing; the review in this load still counts', { options: solo('gate') }, async ($, on) => {
  const store = new Map<string, unknown>()
  gitWorld(on, CRITICAL, 'claude-opus-5-6', store)
  await reviewAnswered($, 'claude-fable-5', 'Review the gate change (see the brief).')
  expect(store.get('gate.credit')).toBeUndefined()
  expect((await shell($, 'git push origin main')).deny).toBeUndefined()
  await edit($, '/repo/plugin/hooks/gate/parse.ts')
  expect((await shell($, 'gh pr merge 3')).deny).toContain('the work changed after the last review on Fable')
})

// ---- lines that are easy to misread ----------------------------------------

/** The lines of `cases` judged wrong, with `branch` checked out: 1 ships, 0 does not; the third value: read as PowerShell. */
const misjudged = async (branch: string, cases: readonly (readonly [string, 0 | 1, boolean])[]) => {
  const wrong: string[] = []
  for (const [command, want, isPowerShell] of cases) {
    const got = await shippingWith(command, async () => branch, isPowerShell)
    if ((got !== null) !== (want === 1)) wrong.push(`${want ? 'missed' : 'held'}: ${JSON.stringify(command)} -> ${got}`)
  }
  return wrong
}

const inTab = ($: Engine, command: string, tab_id = '2', cwd?: string) => $.tool.call({ tool: 'mcp__terminal__run_in_terminal', command, tab_id, ...(cwd === undefined ? {} : { cwd }) } as never) as Promise<{ deny?: string }>

test('gate: in a reused terminal tab, a push that leans on its folder is held; one that names its folder is asked there', { options: solo('gate') }, async ($, on) => {
  const { ran } = world(on) // the session's folder is on feature/x
  for (const line of ['git push', 'git push origin HEAD', 'Set-Location sub; git push', 'cmd /c "git push"', 'bash -c "git push"', 'git -C sub push', 'git push origin main', 'gh pr merge 3']) {
    expect(`${line}: ${(await inTab($, line)).deny !== undefined}`).toBe(`${line}: true`)
  }
  const held = (await inTab($, 'git push')).deny
  expect(held).toContain('reused terminal tab')
  expect(held).toContain('git -C <full path> push')
  // cwd can't be combined with tab_id: the tab's own folder stands, wherever it is.
  expect((await inTab($, 'git push', '2', 'C:\\repo')).deny).toBeDefined()
  expect(ran).toEqual([])
  const fine = ['git -C /repo push', 'Set-Location C:/repo; git push', 'git push -u origin feat', 'git status']
  for (const line of fine) expect(`${line}: ${(await inTab($, line)).deny}`).toBe(`${line}: undefined`)
  // An empty tab_id names no tab: a new one in cwd, as before.
  expect((await inTab($, 'git push', '', 'C:\\repo')).deny).toBeUndefined()
  expect(ran).toEqual([...fine, 'git push'])
  // A review covers it like any other ship.
  await review($)
  expect((await inTab($, 'git push')).deny).toBeUndefined()
})

test('gate: a commit in a reused terminal tab is a change in a folder that is not known', { options: solo('gate') }, async ($, on) => {
  remotesWorld(on, 'C:/a', AB)
  await review($)
  await inTab($, 'git commit -am x')
  expect((await shell($, 'cd /c/b && git push origin main')).deny).toContain(CHANGED)
})

test('gate: a shell whose switches hold -c among others is opened like -c', { options: solo('gate') }, async ($, on) => {
  const cases = [
    ['bash -lc "git push origin main"', 1, false],
    ['sh -ec "git push origin main"', 1, false],
    ['bash -euxc "gh pr merge 3"', 1, true],
    ['bash -euo pipefail -c "gh pr merge 3"', 1, false],
    ['bash -euo pipefail -lc "gh pr merge 3"', 1, false],
    ['bash -euoc pipefail "gh pr merge 3"', 1, false],
    ['bash -c -e "gh pr merge 3"', 1, false],
    ['bash --norc -lc "gh pr merge 3"', 1, false],
    ['bash --rcfile x -lc "gh pr merge 3"', 1, false],
    ['bash -lc "bash -ec \'gh pr merge 3\'"', 1, false],
    ['bash -c "gh pr merge 3"', 1, false],
    ['bash -lc "echo gh pr merge 3"', 0, false],
    ['bash -lc "git push origin feat"', 0, false],
    ['bash -l script.sh', 0, false],
    ['pwsh -NoProfile -ec "gh pr merge 3"', 0, true], // EncodedCommand: no command line to read
    ['pwsh -NoProfile -c "gh pr merge 3"', 1, true],
  ] as const
  expect(await misjudged('feature/x', cases)).toEqual([])
  expect(commands('bash -lc "git commit -am x"').some(changesHistory)).toBe(true)
  expect(historyDirs('bash -lc "cd /other && git commit -am x"', false, '/repo', null)).toEqual(['/other'])
  // innerOf reads as it did: a login shell stays a line it does not follow.
  expect(innerOf(['bash', '-lc', 'rm -rf /tmp/x'])).toBeNull()
  remotesWorld(on, 'C:/a', AB)
  await review($)
  await shell($, 'bash -lc "git commit -am x"')
  expect((await shell($, 'gh pr merge 1')).deny).toContain(CHANGED)
})

test('gate: an escaped quote hides nothing after it', { options: solo('gate') }, async ($, on) => {
  const cases = [
    ['Write-Host "5`" gap"; git push origin main', 1, true],
    ['git commit -m "a 5`" bar"; gh pr merge 3 --merge', 1, true],
    ['Write-Host "a``"; git push origin main', 1, true],
    ['Write-Host "C:\\"; git push origin main', 1, true],
    ['Write-Host `"; git push origin main', 1, true],
    ["Write-Host it`'s; git push origin main", 1, true],
    ['Write-Host "say `"git push origin main`" now"', 0, true],
    ['Write-Host "x`"; git push origin main"', 1, true], // text, but the earlier version held it
    ["echo $'it\\'s'; git push origin main", 1, false],
    ["echo $'a\\\\'; git push origin main", 1, false],
    ["echo $'it\\'s; git push origin main'", 1, false], // text, but the earlier version held it
    ["echo \"$'\"; git push origin main", 1, false], // inside double quotes $' is two letters
    ["git push origin $'main'", 1, false],
    ["ls > $'it\\'s.txt'; git push origin main; echo 'x'", 1, false],
    ["echo $'it\\'s <<EOF '\ngit push origin main\nEOF", 1, false],
    ["echo it\\'s; git push origin main", 1, false],
    ['echo 5\\"; git push origin main', 1, false],
    ['echo \\\\"x"; git push origin main', 1, false], // an escaped backslash, then a quote
  ] as const
  expect(await misjudged('feature/x', cases)).toEqual([])
  remotesWorld(on, 'C:/a', AB)
  await review($)
  await shell($, 'Write-Host "5`" wide"; git commit -am x', 'PowerShell')
  expect((await shell($, 'gh pr merge 1')).deny).toContain(CHANGED)
})

test('gate: a refspec that names what is checked out, or that the line works out, asks which branch that is', async () => {
  const cases = [
    ['git push origin @', 1, false],
    ['git push origin +@', 1, false],
    ['git push origin "$(git branch --show-current)"', 1, false],
    ['git push origin $(git branch --show-current)', 1, false],
    ['git push origin "$BRANCH"', 1, false],
    ['git push origin ${BRANCH}', 1, false],
    ['git push -u origin HEAD:$BRANCH', 1, false],
    ['git push origin $env:BRANCH', 1, true],
    ['git push origin "$(git rev-parse --abbrev-ref HEAD)"', 1, true],
    ['git push origin feat', 0, false],
    ['B=feat; git push origin $B', 0, false],
  ] as const
  expect(await misjudged('main', cases)).toEqual([])
  expect(await misjudged('feature/x', cases.map(([c, , p]) => [c, 0, p] as const))).toEqual([])
  // Another ref on the same push that is main still ships from any branch.
  expect(await shippingWith('git push origin "$B" main', async () => 'feature/x')).toBe('a push to main')
  expect(await shippingWith('git push origin HEAD v1.2', async () => 'feature/x')).toBe('a release (a version tag pushed)')
})

test('gate: a wrapper with switches before git or gh hides nothing, and its folder is the one read', async () => {
  const cases = [
    ['env -u X git push origin main', 1, false],
    ['env -i PATH=/bin git push origin main', 1, false],
    ['/usr/bin/env -u X git push origin main', 1, false],
    ['env --unset=X git push origin main', 1, false],
    ['sudo -u me git push origin main', 1, false],
    ['sudo -nu me git push origin main', 1, false],
    ['sudo -ume gh pr merge 3', 1, false],
    ['sudo -u me -- gh pr merge 3', 1, false],
    ['timeout -s KILL 10 gh pr merge 3', 1, false],
    ['nice -n 5 gh pr merge 3', 1, false],
    ['time -p gh pr merge 3', 1, false],
    ['if env -u X gh pr merge 3; then echo ok; fi', 1, false],
    ['env -u X bash -lc "gh pr merge 3"', 1, false],
    ['env -u X git push origin feat', 0, false],
    ['sudo -u git echo push origin main', 0, false],
    ['env -u X echo gh pr merge 3', 0, false],
  ] as const
  expect(await misjudged('feature/x', cases)).toEqual([])
  expect(commands('env -u X git commit -am x').some(changesHistory)).toBe(true)
  expect(historyDirs('env -u X git commit -am x', false, '/repo', null)).toEqual(['/repo'])
  expect(historyDirs('env -C /other git commit -am x', false, '/repo', null)).toEqual(['/other'])
  expect(historyDirs('sudo --chdir=/other git -C sub commit -am x', false, '/repo', null)).toEqual(['/other/sub'])
  const asked: (string | null)[] = []
  const branchOf = async (dir: string | null) => (asked.push(dir), 'main')
  for (const line of ['env -C /other git push', 'sudo -D /other git -C sub push', 'env -C /other bash -c "git push"', 'cd /x && env -C y git push']) expect(await shippingWith(line, branchOf)).toBe('a push to main')
  expect(asked).toEqual(['/other', '/other/sub', '/other', '/x/y'])
})

test('gate: a dry run and turning auto-merge off ship nothing; their words as a value do not count', async () => {
  const cases = [
    ['git push origin main --dry-run', 0, false],
    ['git push --dry-run', 0, false],
    ['git push -n origin main', 0, false],
    ['git push -fn origin main', 0, false],
    ['git push -nu origin main', 0, false],
    ['git push --tags -n', 0, false],
    ['git push -o --dry-run origin main', 1, false],
    ['git push -o -n origin main', 1, false],
    ['git push -fo -n origin main', 1, false],
    ['git push -on origin main', 1, false],
    ['git push --push-opt -n origin main', 1, false],
    ['git push --repo -n origin main', 1, false],
    ['git push --dry-run --no-dry-run origin main', 1, false],
    ['git push origin main -- -n', 1, false],
    ['git push --dry-run && git push', 1, false],
    ['git push --no-verify origin main', 1, false],
    ['gh pr merge 3 --disable-auto', 0, false],
    ['gh pr merge --disable-auto 3 -R o/r', 0, false],
    ['gh pr merge 3 --auto --squash', 1, false],
    ['gh pr merge 3 --subject --disable-auto', 1, false],
    ['gh pr merge 3 -dt --disable-auto', 1, false],
    ['gh pr merge 3 -m -b --disable-auto', 1, false],
    ['gh pr merge --merge -- 3 --disable-auto', 1, false],
    ['gh pr merge 3 --disable-auto=false', 1, false],
    ['gh pr merge 3 --disable-auto; gh pr merge 3', 1, false],
  ] as const
  expect(await misjudged('main', cases)).toEqual([])
})

test('gate: a line that ends in an escaped escape or a comment is not joined to the next one', async () => {
  const cases = [
    ['echo C:\\\\\ngit push origin main', 1, false],
    ['echo C:\\\\\r\ngit push origin main', 1, false],
    ['echo a\\\\\\\\\ngit push origin main', 1, false],
    ['# note \\\ngit push origin main', 1, false],
    ['ls # note \\\ngh pr merge 3', 1, false],
    ['echo "a # b" # note \\\ngh pr merge 3', 1, false],
    ['Write-Host a``\ngit push origin main', 1, true],
    ['ls # note `\ngit push origin main', 1, true],
    ['echo a\\\\\\\ngit push origin main', 0, false], // an escaped backslash, then a continuation
    ['echo a \\\ngit push origin main', 0, false],
    ['git push \\\n origin \\\n main', 1, false],
    ['git push origin "x # y" \\\nmain', 1, false],
    ['git push origin x#y \\\nmain', 1, false],
    ['git push `\r\n origin main', 1, true],
  ] as const
  expect(await misjudged('feature/x', cases)).toEqual([])
  expect(commands('echo C:\\\\\ngit commit -am x').some(changesHistory)).toBe(true)
  // The one wrapper list.
  expect(await misjudged('feature/x', [['ionice -c 3 gh pr merge 3', 1, false], ['setsid -w gh pr merge 3', 1, false], ['winpty gh pr merge 3', 1, false]])).toEqual([])
})

// The walk over a line's rows carries its quotes; what it reads apart is read joined too.
test('gate: a row of a quoted message that looks like a comment hides no continuation after it', { options: solo('gate') }, async ($, on) => {
  const messages = ['"Fix\ncloses #12"', '"Fix\n# heading"', "'Fix\n# heading'", "$'it\\'s\n# heading'", '"say \\"hi\\"\n# heading"', '"$(cat <<\'EOF\'\nit\'s # one\nEOF\n)"']
  const cases = messages.flatMap(m => [
    [`git commit -m ${m} && git push origin \\\n  main`, 1, false],
    [`git commit -m ${m} && gh pr \\\n  merge 3 --squash`, 1, false],
    [`git commit -m ${m} && git push origin \\\r\n  main`, 1, false],
    [`git commit -m ${m} && git push origin feat`, 0, false],
  ] as const)
  const pwsh = ['"Fix\n# heading"', "'Fix\n# heading'", "'it''s\n# heading'", '"say `"hi`"\n# heading"', "@'\nit's # one\n'@"].flatMap(m => [
    [`git commit -m ${m}; gh pr \`\n  merge 3 --squash`, 1, true],
    [`git commit -m ${m}; git push origin feat`, 0, true],
  ] as const)
  expect(await misjudged('feature/x', [...cases, ...pwsh])).toEqual([])
  // An escape doubled for an inner shell: the inner one goes on with the next row, or not.
  expect(await misjudged('feature/x', [
    ['bash -lc "git push origin \\\\\nmain"', 1, false],
    ['bash -c "echo C:\\\\\\\\\ngit push origin main"', 1, false],
    ["bash -c 'echo C:\\\\\ngit push origin main'", 1, false],
    ["bash -c 'git push origin \\\nmain'", 1, false],
    ['bash -c "git push origin \\\nmain"', 1, true],
    ['pwsh -Command "git push origin ``\nmain"', 1, true],
  ])).toEqual([])
  // A heredoc's last row never swallows the row that closes it; its apostrophe opens no quote in the walk.
  expect(await misjudged('feature/x', [
    ["cat <<'EOF'\nit's \\\nEOF\ngit push origin main", 1, false],
    ["cat <<'EOF'\nit's one\nEOF\ngit push origin \\\n main # it's \\\ngit push origin feat", 1, false],
    ["cat <<'EOF'\nit's one\nEOF\nls # note \\\ngit push origin main", 1, false],
    ["cat <<'EOF'\ngit push origin main \\\nEOF\nls", 1, false], // text, but held as before: joined, the heredoc never closes
    ["bash <<'EOF'\ngit push origin \\\n main\nEOF", 1, false],
    ["git commit -m @'\nit's # x `\n'@\ngit push origin main", 1, true],
    ["git commit -m @'\nit's # x\n'@; git push origin `\n main", 1, true],
    ["git commit -m @'\nit's one\n'@\nls # note `\ngit push origin main", 1, true],
  ])).toEqual([])
  // A commit is seen the same way.
  remotesWorld(on, 'C:/a', AB)
  await review($)
  await shell($, 'git log -m "Fix\n# heading" && git \\\n commit -am x')
  expect((await shell($, 'gh pr merge 1')).deny).toContain(CHANGED)
})

// What the earlier reading held is held, at every depth, whatever the new one makes of it.
test('gate: what the earlier reading caught stays caught where the new one reads the quotes otherwise', { options: solo('gate') }, async ($, on) => {
  const Q = "'\\''"
  expect(await misjudged('feature/x', [
    ['echo "$(echo "run `date`")"; git push origin main', 1, true],
    ['git commit -m "$(echo "see `npm test`")"; git push origin main', 1, true],
    ...['-c', '-lc', '-ec'].flatMap(c => [
      [`bash ${c} 'echo it\\${Q}s && git push origin main'`, 1, false],
      [`bash ${c} 'echo it\\${Q}s && gh pr merge 3 --squash'`, 1, false],
      [`bash ${c} 'echo it\\${Q}s && bash -c "gh pr ready 4"'`, 1, false],
    ] as const),
    [`bash -c '# don${Q}t\ngit push origin main'`, 1, false],
    // A dry run that only the old reading's joining makes: the push is real.
    ['git push origin main C:\\\\\necho -n', 1, false],
    ['bash -c "git push -o \\\\\\\n -n origin main"', 1, false], // the option's value is ` -n`
    ['git push $X -n origin main', 1, false], // and `$X` may be `-o`
    ['gh pr merge 3\\\n--disable-auto', 1, false], // one word to Bash, and to PowerShell with a newline in it
    ['gh pr merge 3`\n--disable-auto', 1, true],
    ['gh pr merge 3 \\\n--disable-auto', 0, false],
    ['git push --dry-run `\n origin main', 0, true],
    ["echo it\\'s; git push --dry-run origin main", 0, false],
    [`bash -c 'echo it\\${Q}s; git push -n origin main'`, 0, false],
    ['timeout -k 5 git push origin main', 1, false], // timeout refuses to run so, but the earlier version held it
    ['git push -fo origin main', 1, false],
  ])).toEqual([])
  const counts = (line: string, isPowerShell = false) => commands(line, isPowerShell).some(changesHistory)
  expect(counts('echo "$(echo "tail `")"; git commit -am x', true)).toBe(true)
  expect(counts(`bash -c 'echo it\\${Q}s && git commit -am x'`)).toBe(true)
  expect(counts('timeout -k 5 git commit -am x')).toBe(true)
  remotesWorld(on, 'C:/a', AB)
  await review($)
  await shell($, 'echo "$(echo "tail `")"; git commit -am x', 'PowerShell')
  expect((await shell($, 'gh pr merge 1')).deny).toContain(CHANGED)
})

// Every ship on a line is judged, not the first alone.
test('gate: a line that ships from two repositories is held when either is not covered', { options: solo('gate') }, async ($, on) => {
  const main = (r: string) => ({ branch: 'main', remotes: [['origin', `https://github.com/o/${r}.git`]] as [string, string][] })
  const { ran } = remotesWorld(on, 'C:/a', { 'C:/a': main('a'), 'C:/b': main('b') })
  await edit($, 'C:\\a\\x.ts')
  await edit($, 'C:\\b\\x.ts')
  await review($)
  await edit($, 'C:\\b\\src\\x.ts')
  ran.length = 0
  for (const line of [
    'git -C C:/a push origin @ && git -C C:/b push origin main',
    'git -C C:/a push origin "$B" && git -C C:/b push origin main',
    'git push origin @; cd C:/b && git push',
    'git push origin "$B" && gh pr merge 3 -R o/b',
    'git -C C:/a push origin main; git -C C:/b push origin main', // main named in both
    'bash -lc "git -C C:/a push origin main"; git -C C:/b push origin main',
    'bash -c "git -C C:/a push origin main; git -C C:/b push origin main"',
    'cd C:/a && bash -c "git push; cd C:/b; git push"',
    'timeout -s KILL 60 git -C C:/a push origin main; cd C:/b; bash -c "git push"',
  ]) {
    const { deny } = await shell($, line)
    expect(`${line}: ${deny?.includes(CHANGED)}`).toBe(`${line}: true`)
  }
  expect(ran).toEqual([])
  for (const line of ['git -C C:/a push origin main; git push', 'git -C C:/a push origin main; git -C C:/b push origin feat']) expect(`${line}: ${(await shell($, line)).deny}`).toBe(`${line}: undefined`)
})

// Each place costs git some eight questions: a line with dozens of them could outlast the hook, and then run unchecked.
test('gate: a line that ships from more places than can be checked in time is held, to be split', { options: solo('gate') }, async ($, on) => {
  const dirs = Array.from({ length: 12 }, (_, k) => `C:/r${k}`)
  const { ran } = remotesWorld(on, 'C:/r0', Object.fromEntries(dirs.map((d, k) => [d, { branch: 'main', remotes: [['origin', `https://github.com/o/r${k}.git`]] as [string, string][] }])))
  await edit($, 'C:\\r0\\x.ts')
  await review($)
  ran.length = 0
  const push = (n: number, what: string) => dirs.slice(0, n).map(d => `git -C ${d} ${what}`).join('; ')
  for (const what of ['push origin main', 'push']) {
    expect((await shell($, push(12, what))).deny).toContain('more than 8 places')
    expect((await shell($, push(8, what))).deny).toBeUndefined()
  }
  expect(ran.length).toBe(2)
})

test('gate: git is asked once about a folder, however often a line ships from it', { options: solo('gate') }, async ($, on) => {
  const { gits } = gitWorld(on, { branch: 'main', lists: { HEAD: SEED, 'origin/HEAD': SEED }, range: ['README.md'], origins: { '/repo': 'https://github.com/o/r.git' } })
  await edit($, '/repo/a.ts')
  await review($)
  gits.length = 0
  expect((await shell($, 'git push origin main; git push; git push origin HEAD; gh pr merge 3; bash -c "git push; git push --tags"; git -C /repo push')).deny).toBeUndefined()
  const seen = gits.map(a => a.join(' '))
  expect(seen.length).toBeGreaterThan(0)
  expect(seen.filter((a, k) => seen.indexOf(a) !== k)).toEqual([])
})

test('gate: a dry run is let go only when all its words are plain and nothing is made on its command', async () => {
  const f = 'git push -n origin main'
  expect(await misjudged('main', [
    [`${f} \`echo --no-dry-run\``, 1, false],
    [`${f} $(cat flags)`, 1, false],
    [`${f} --{no-dry-run,no-dry-run}`, 1, false],
    [`${f} $X`, 1, false],
    [`${f} <(ls)`, 1, false],
    [`$a = @('--no-dry-run'); ${f} @a`, 1, true],
    [`${f} (Get-Flags)`, 1, true],
    ['cmd /c "git push -n %O% origin main"', 1, true],
    ['cmd /c "git push -n %O% origin main"', 1, false],
    [`${f}; ${f} \`echo --no-dry-run\``, 1, false], // the same words once let go, once not
    [`bash -lc "${f} \\$X"`, 1, false],
    [`echo it\\'s; ${f} \`echo --no-dry-run\``, 1, false], // hidden from the old reading
    ['gh pr merge 3 --disable-auto $X', 1, false],
    [f, 0, false],
    [`${f} 2>&1 | tail -2`, 0, false],
    [`timeout 60 ${f} && echo ok`, 0, false],
    [`bash -lc "${f}"`, 0, false],
    ['git -C C:/repo push --dry-run origin HEAD:main > out.txt', 0, false],
    [`X=$(${f}); echo "$X"`, 0, false],
    ['gh pr merge https://github.com/o/r/pull/3 --disable-auto', 0, true],
  ])).toEqual([])
})

test('gate: when one reading fails, the other still speaks', async () => {
  const failing = (where: string | null) => async (dir: string | null) => {
    if (dir === where) throw new Error('no answer')
    return 'main'
  }
  // The new reading alone asks about /x; the old one alone about the session's folder.
  expect((await shipping('env -C /x git push; git push origin main', failing('/x')))?.what).toBe('a push to main')
  expect((await shipping('cd /x && bash -c "git push"', failing(null)))?.what).toBe('a push to main')
  expect(await shipping('env -C /x git push', failing('/x')).then(() => 'answered', () => 'failed')).toBe('failed')
})

test('gate: many continued rows are read in a moment', () => {
  const line = `echo a \\\n${'  --opt "value with # some text to eighty characters or so, and a bit more" \\\n'.repeat(8000)} end`
  const start = Date.now()
  expect(commands(line).length).toBe(1)
  expect(Date.now() - start).toBeLessThan(1500)
})

test('gate: a timeout with any duration, and a wrapper it cannot step through for sure, hide no ship', async () => {
  const wrappers = ['timeout .5', 'timeout 5.', 'timeout infinity', 'timeout $T', 'timeout "$T"', 'timeout ${T}s', 'timeout "${T:-5}"', 'timeout --sig KILL 5', 'timeout --odd', 'env $VARS', 'env A=1 $VARS', 'sudo $O', 'sudo --odd x', 'nice -n $N']
  const cases = wrappers.flatMap(w => [
    [`${w} git push origin main`, 1, false],
    [`${w} gh pr merge 3`, 1, false],
    [`${w} bash -c "git push origin main"`, 1, false],
    [`${w} git push origin feat`, 0, false],
    [`${w} npm test`, 0, false],
  ] as const)
  expect(await misjudged('feature/x', cases)).toEqual([])
  expect(commands('timeout --sig KILL 5 git commit -am x').some(changesHistory)).toBe(true)
})

const autoMerge = ($: Engine, url: unknown, enabled: unknown = true) => $.tool.call({ tool: 'mcp__ccd_pr__set_auto_merge', url, enabled } as never) as Promise<{ deny?: string }>

test("gate: turning on the app's auto-merge is a merge of the repository its URL names", { options: solo('gate') }, async ($, on) => {
  const { ran } = remotesWorld(on, 'C:/a', AB)
  const held = (await autoMerge($, 'https://github.com/o/b/pull/7')).deny
  expect(held).toContain('this is a merge (auto-merge turned on), and no reviewer has checked the work in this session')
  expect(held).toContain('HOUSEFLOW_SKIP_REVIEW=1 gh pr merge')
  expect(held).not.toContain('rerun the same command')
  expect((await autoMerge($, undefined, undefined)).deny).toBeDefined()
  expect((await autoMerge($, 'https://github.com/o/b/pull/7', 'true')).deny).toBeDefined()
  expect(ran).toEqual([])
  expect((await autoMerge($, 'https://github.com/o/b/pull/7', false)).deny).toBeUndefined()
  await edit($, 'C:\\b\\src\\x.ts')
  await review($)
  expect((await autoMerge($, 'https://github.com/o/b/pull/7')).deny).toBeUndefined()
  await edit($, 'C:\\b\\src\\x.ts')
  expect((await autoMerge($, 'https://github.com/o/b/pull/7')).deny).toContain(CHANGED)
  expect((await autoMerge($, 'https://github.com/o/a/pull/7')).deny).toBeUndefined()
  // A URL that names no repository: every one this load worked in is read.
  expect((await autoMerge($, 'https://example.com/x')).deny).toContain(CHANGED)
})

test("gate: the app's auto-merge of a critical range needs a review on Fable", { options: solo('gate') }, async ($, on) => {
  gitWorld(on, { lists: { HEAD: SEED, 'origin/HEAD': SEED }, range: CRITICAL_RANGE, origins: { '/repo': 'https://github.com/o/r.git' } })
  await edit($, '/repo/src/a.ts')
  await reviewAnswered($, 'claude-opus-5-6')
  expect((await autoMerge($, 'https://github.com/o/r/pull/7')).deny).toContain('touches critical files')
  await reviewAnswered($, 'claude-fable-5-1')
  expect((await autoMerge($, 'https://github.com/o/r/pull/7')).deny).toBeUndefined()
})

// The engine's list says where a loop stands; `waiting` after a turn's end is on background work it owns.
const listed = (on: On, at: { status: string | null }) =>
  on('agent.list', () => {
    if (at.status === null) throw new Error('no list')
    return { value: [{ id: 'a1', status: at.status, taskStatus: 'completed', type: 'houseflow:reviewer', description: 'Review', cwd: 'C:/a' }] } as never
  })
const turnOf = ($: Engine, agentId: string, reason = 'answer') => $.turn.complete({ answer: 'x', durationMs: 1, isAborted: false, turnId: 'R2', reason, agentId } as never)

test('gate: a reviewer that ends a turn while it waits on background work is credited at its later finishing turn', { options: solo('gate') }, async ($, on) => {
  remotesWorld(on, 'C:/a', AB)
  const at = { status: 'waiting' as string | null }
  listed(on, at)
  const id = (await review($))!
  expect((await shell($, 'gh pr merge 1')).deny).toContain('no reviewer has checked the work')
  await turnOf($, id) // still waiting
  expect((await shell($, 'gh pr merge 1')).deny).toBeDefined()
  at.status = 'running' // the engine may still say so at the turn's own end
  await turnOf($, id)
  expect((await shell($, 'gh pr merge 1')).deny).toBeUndefined()
})

test('gate: a change made while a reviewer waits is not in its credit, woken by a resume or not', { options: solo('gate') }, async ($, on) => {
  remotesWorld(on, 'C:/a', AB)
  const at = { status: 'waiting' as string | null }
  listed(on, at)
  const id = (await review($))!
  await edit($, 'C:\\a\\src\\x.ts')
  at.status = 'completed'
  await review($, 'houseflow:reviewer', 'answer', id)
  expect((await shell($, 'gh pr merge 1')).deny).toContain(CHANGED)
  // Continued once it has finished, it covers the change.
  await review($, 'houseflow:reviewer', 'answer', id)
  expect((await shell($, 'gh pr merge 1')).deny).toBeUndefined()
})

test('gate: a waiting reviewer that is then stopped credits nothing; with a list that cannot be read the review is credited', { options: solo('gate') }, async ($, on) => {
  remotesWorld(on, 'C:/a', AB)
  const at = { status: 'waiting' as string | null }
  listed(on, at)
  const id = (await review($))!
  at.status = 'killed'
  await turnOf($, id, 'aborted')
  await turnOf($, id)
  expect((await shell($, 'gh pr merge 1')).deny).toBeDefined()
  at.status = null
  await review($)
  expect((await shell($, 'gh pr merge 1')).deny).toBeUndefined()
})
