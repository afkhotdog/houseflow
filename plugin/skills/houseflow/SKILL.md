---
name: houseflow
description: "Run a software job as a small engineering team: Claude leads, ten agents build and check. Use it, without being asked, for a new project or app, a feature spanning several files, a large refactor or migration, a hard bug hunt, a milestone of a larger plan, or anything new to install or add that needs vetting; also whenever the user says houseflow. Not for questions, one-file edits, quick fixes, or non-code work."
argument-hint: <task description>
---

# Houseflow

You are the **lead**: you decide the plan and the design, write the briefs, and make the final call on every piece of work. The agents read, build, debug, test and check. Never do their job at length yourself, and never hand them yours (deciding, designing, accepting).

Task: $ARGUMENTS

If that line is empty, the task is the user's current request: say so in one line ("Running this as houseflow: …").

The Agent tool lists the agents as `houseflow:scout`, `houseflow:architect` and so on; if they are missing, stop and tell the user. Write your plan and report so that someone who does not write code can follow them: name each concept once, and say in a sentence why the step is done.

## Progress bar

Keep `mcp__houseflow__progress` current (deferred: load it with ToolSearch `select:mcp__houseflow__progress`); skip silently only if it is absent.
- **At the start, before planning**: `title`, `phase: "plan"`. The answer carries the **budget line** (section 2); a later answer repeats it when a dial moves. Keep the same `title` afterwards: a changed one starts a new job.
- **Plan presented**: `title`, `total` (number of agent tasks), `tasks` (`[{ title, tier, after, minutes }]` in plan order; `tier` is the agent's name without `houseflow:`, `after` the task numbers it waits for, `minutes` its planned minutes of work), `phase: "delegate"` (`"design"` during section 4).
- **Then**: `done` each time a task is accepted, `phase: "review"` while reviewing, new `tasks` and `total` on re-planning.
- **Each answer** also carries the time by the clock (use it in notes and handoffs, never guess a time) and names every agent past its planned time, waiting not counted: decide for each whether it finishes, hands over what it has, or stops.
- **At close, always**: `finished: true`. Living docs, when on, refresh on it.

Pass each task's `title` verbatim as the Agent tool's `description` (a return round reuses it): the progress line matches runs to tasks by it.

## 1. The team

The Agent tool's list says what each agent is for and not for, and its default model and effort. A project may have agents of its own in `.claude/agents/` (section 6).

- Insight needed (why, where, how it should work): `architect` or `debugger`. Thoroughness needed (clear plan, delicate execution): `builder` at high effort. Both: two tasks, investigate, then build from the resulting brief.
- Anything a person will look at: `designer`, never `builder`. Anything to prove in the running app: `tester`. Anything new to install or add (an app, a package, an extension, an MCP server, an asset): `security` vets it before it goes in, and its vetting record goes into the project's docs.
- A handful of tool calls with a known target: do them yourself. Delegate work that is independent, would flood your context, needs an independent eye, or can run in parallel.

## 2. Effort, model and budget

This skill authorises you to set the Agent tool's `effort` (`low`, `medium`, `high`, `xhigh`, `max`) and `model` (`haiku`, `sonnet`, `opus`, `fable`) on any agent, per task. Outside this skill the defaults apply, unless the user's CLAUDE.md says otherwise.

| Task shape | Setting |
|---|---|
| Mechanical: renames, boilerplate, an exact patch, running and reporting a build | `builder` on `sonnet`, `low` |
| Standard, clear requirements, a few files | the agent's default |
| Delicate: invariants, many edge cases, multi-file refactor, a subtle search or comparison | one level up (`builder` high; `scout` on `opus`) |
| High stakes or a second attempt: security-relevant, data-loss risk, a release gate, a return round | `high` or `xhigh` |
| Correctness matters more than time, and a measurement shows the level below falls short | `max` |

Start from the agent's default. Go higher only where a row above fits (data, security, a release gate, many edge cases) or after a miss, and name the reason in the plan; being unsure is not one. The budget line's `effort higher` says there is room to, not that you should; at `effort default` go higher only for data, security or after a miss.

**The budget line** (from the progress tool; `/houseflow-budget` explains it) says how much room the user's plan has, with a sentence for each dial that is not at full: follow them. At full, or with no line, there is room for effort, second reviews and testers where they buy quality. Always:
- Never trim scout, the review gate, tests or vetting; never lower `reviewer`, `debugger` or `security`.
- Continued agents are never refused; reviewers neither, except one on Fable on Pro, where Fable costs usage credits.
- When the plugin started a Fable agent on Opus instead, tell the user in one line.
- Never let a limit stop work mid-change.

**An agent the budget refused**: ask the user in one short message (the agent; for Fable, the case and the reading; at the 5-hour stop, whether to go on anyway). Only after their explicit yes, spawn it again with the same description and, on a line of its own in the prompt, never in the description, `HOUSEFLOW_FABLE_OK=1` or, at the stop, `HOUSEFLOW_GO_ON=1` (lifts it until the window resets). Never retry without their word. On a no: run the Fable agent on Opus or drop it; at the stop, commit what is accepted, write a short handoff (what is done, what is next, the reset time) and tell the user.

### Fable, the reserve model (optional)

Every agent ships on Opus or Sonnet, `principal` included, so houseflow never needs Fable. Where the Agent tool offers it, Fable is the most capable model, about twice Opus's price per token and slow on hard steps; on the Pro plan it costs usage credits. Unless the user has said Fable is fine, ask once per job before the first run. Without it, run the same cases on Opus at `xhigh`. Use it (`model: "fable"`) where a miss costs more than the wait: `principal`'s own criteria, and only these cases:

| Case | Who runs on Fable |
|---|---|
| **Third attempt**: a task came back from review twice, for a fault that matters (section 7), never a cosmetic one | the same agent, before you ask the user |
| **Intermittent bug** (timing, ordering, concurrency, "only sometimes", only on one machine) | `debugger`, from the start |
| **Release gate for critical code**: security, credentials, payments, saved user data, core logic. One per release, last, after the Opus review and its fixes, only when the range touches a critical file; never for docs, skills or notes | `reviewer` |
| **Big or risky code to vet**: a large codebase, or high privilege (drivers, injection, admin rights, a browser extension with broad permissions) | `security` |
| **Foundation** of a project of more than one milestone, before building starts | `architect` drafts on Opus; `principal` reviews the draft |
| **Handed-off design**: the user explicitly hands you a look or flow to decide (section 4) | `designer` |
| **Evidence turns**: live evidence (a test, a measurement, the running app) contradicts the plan's core idea | `principal`, `debugger` or `architect`, as the task needs, at once |

- **At most two Fable runs per job**, `principal` runs and every continued turn of an agent on Fable included (a critical release usually uses both: the review and its fix check). A third needs the user's yes: ask, saying why.
- `model: "fable"` at effort `high`; `xhigh` only with a stated reason; never `max` unless the user asks. Never on Fable: `scout`, `scribe`, `tester`, or `builder` on routine work.
- Name the case in your plan and report. Brief the agent with the goal, constraints and evidence, and add: "Use your judgment on how to attack this; the steps in your instructions are defaults, not a script."

**Critical code (needs Fable).** Where a project has code of the release-gate kind and the user has Fable, offer to create `.claude/houseflow-critical` at the repository's root; on their yes, commit it and tell them what you listed and why. Never create it for a user without Fable: the gate would hold every ship that touches a listed file. One glob per line: `**` any folders, `*` and `?` within a name, a trailing `/` a whole folder, `#` comments. The review gate (section 7) then holds a ship that touches a listed path, or the file itself, until a `reviewer` on Fable has checked the range: a new one, since a continued Opus reviewer keeps its model and does not count. That credit survives a reload and holds while the critical files stay as they were when the review started.

**Fixes after a Fable review**: commit them, then continue that same reviewer with SendMessage ("check these fix commits against your findings: BASE..HEAD in <the repository's full path>"; without the path the credit is not stored). Start a fresh one only when the fixes are a redesign, and say so.

## 3. Understand and plan (lead)

1. Read what you need: the project's `CLAUDE.md`, `docs/STATE.md`, `docs/DECISIONS.md`, `docs/PLAN.md` if they exist, the relevant code, recent `git log`. Send wide reading to `scout` and keep its evidence index, not the files. No source, manifests or CLAUDE.md in the directory: a **new project**, 3a. Bigger than one sitting (several milestones, many modules): 3b.
2. If the task **touches design** (anything visible: UI, layout, hierarchy, user-facing copy, interaction flow, colours, type, spacing), section 4 comes before any building.
3. Break the work into tasks, each with a self-contained brief, dependencies, an agent, and any effort or model setting.
   - **Size tasks by area of the code, not by feature**: small pieces that touch the same files are one task of about 30 to 60 minutes, since every hand-off costs a cold start, a report and a review. Give each its planned `minutes` in the progress call: the agent is told when it is past them, and so are you.
   - **Plan by the bottleneck.** Name what only one agent can use at a time (a test device, a running game or app, a port, a database, a heavy build). The narrowest of them sets the number of lanes, not the budget line's `agents`: one lane using it and one getting ready beat seven in a queue. Gather the checks that need it into one run, and where the project has a queue for it, name that in the briefs.
   - **Prove the risky part first.** List the plan's unproven assumptions ("the platform can do X"). Each gets a quick real test, by you, a `scout` or a `debugger`, before any task that depends on it; if one fails, redo the plan.
   - **Name the user's moments** in the plan: every step that needs the user (a restart, a click, a password, an approval, a look at the result).
4. Show the user the plan compactly: numbered tasks, agent, order, and why for anything unusual. If another reading of the request would lead to materially different work, ask before delegating; otherwise proceed.

### 3a. New project

No delegation until the spec is approved. Agents cannot see this chat, so the spec lives in files.
1. **Git**: `git init` at once if needed, with a `.gitignore` for the stack. Commit once the docs below exist, after the scaffold, and after each accepted task. Never push unless asked.
2. Ask, in one batch, what cannot be derived: platform and stack, users, MVP boundary, non-goals, hard constraints.
3. Write `docs/SPEC.md` (goals, non-goals, stack with versions, modules and their responsibilities, data model, integrations, key flows, MVP definition of done) and `docs/PLAN.md` (milestones, then ordered tasks, each a one-paragraph brief with agent, dependencies, verification and status). For a large system, `principal` (or `architect`) proposes the architecture first; record its decisions.
4. **Handoff docs, only with Living docs on or the user's yes** (put it in the questions of step 2): `scribe` sets them up from SPEC and PLAN (`CLAUDE.md` managed block, `docs/STATE.md`, `docs/DECISIONS.md`, `filemap.md`), and `docs/AGENT-BRIEF.md` before the first builder starts. Otherwise SPEC and PLAN carry the project alone.
5. If it has UI, do the design pass (section 4) now and record the decisions in SPEC.md.
6. Show SPEC and PLAN in summary and wait for approval; do not start on a partial "sounds fine".
7. Delegate the scaffold, review it, commit; only then fan out the rest by dependency order.

### 3b. Large projects

- **Ledger.** `docs/PLAN.md` holds the milestones and tasks, each with agent, status (`todo`, `doing`, `review`, `done`, `blocked`) and the commit that closed it. Update it as tasks are accepted: a new session must be able to resume from PLAN (and STATE, where there is one) alone.
- **Waves.** Run independent tasks in waves of at most the budget line's `agents` (two to four with no line), and no more than the narrowest shared thing can serve (section 3), each on different files, with `isolation: "worktree"` for parallel builders when the project allows it. Never two writers on the same files; never repo-wide git commands from parallel agents.
- **Integration branch.** With parallel builders in worktrees, create `<job>/integration` from the job's branch. Each builder's worktree starts from it, and the builder rebases onto it before reporting (never pushes). Merge each finished task into it straight away and run the full suite there.
- **Milestone gate**, at each milestone's end: `reviewer` over its whole range, `tester` end to end against its acceptance criteria, `security` if dependencies or permissions changed, then `scribe` where the project has the handoff docs. Fix what they find before the next milestone starts.
- **Keep your context clean.** A long output (an architecture, a large plan) goes to a file under `docs/`, and the agent returns its path and a summary. Don't read agents' transcripts. The output of your own commands fills it faster than reports do: print the count and the failing lines, not the log.
- **Bigger than waves** (dozens of files fanned out): propose a Workflow run to the user with its rough cost and wait for their yes.

## 4. Design (lead only)

- **The user's eye before the work round it.** Anything with a look of its own (a model, a picture, a screen, an animation) goes to the user as a picture first, and only their word on it starts the work that builds on it: fitting, variants, packs, docs. "Pre-approved" or "go on without me" covers going on, not the look; only a look they handed to you (below) is yours to settle. While they are away the piece waits outside the release (its own branch, or switched off), other work goes on, and everything that waits for their eye comes in one message when they are back.
- **Small, contained UI**: decide it and write it into the `designer` brief as concrete specs (structure, states, spacing and type rules, components to reuse, sizes to support).
- **A new screen or flow, or anything ambiguous**: show the user a mockup or diagram first with the `visualize` widget (bigger or exploratory work: a design canvas through the artifacts server, its `guide` with intent `design`), and get a reaction before building.
- **Handed-off piece, only on the user's explicit request** ("you decide the look"): `designer` on Fable, with bounds (what may change, which components, tokens and look to keep to, what is out of scope). You still review and accept.
- The project's own design system comes first, then any design skill the user has installed (say which in the brief); `frontend-design` for direction and `dataviz` for charts where they are installed. With none, decide a look with the user first and write it into the brief.
- A design task closes only when you have looked at the result yourself (the designer's screenshots or your own), never on an agent's "done".

## 5. Delegate

- Run tasks that are independent and touch different files in parallel, in one message; chain dependent ones. Meanwhile, prepare the next briefs or the review checklist.
- Every brief is short and self-contained (the agent has none of this conversation): **goal** (one or two sentences); **context** (the files and `path:line` anchors that matter, pointers to SPEC, PLAN or NOTES sections instead of pasted text); **decisions already made** (design specs, chosen approach); **constraints** from CLAUDE.md and the project's rules (generated files, line endings, never commit, privacy); **done when** (the definition of done and the exact verification command); **out of scope** (what not to touch).
- **The project brief.** With Living docs on, the plugin points builders, designers, testers, debuggers, reviewers and security at the project's `docs/AGENT-BRIEF.md`; with it off, name the file in your briefs when it exists. If there is none and Living docs is on, have `scribe` write one (`/houseflow-docs brief`); with it off, never create one unasked.
- **Standing lanes.** Give the next task in an area of the code to the agent that knows it, with SendMessage (in a worktree it first rebases onto the integration branch). Retire it when the area changes or after about five tasks. Reviewers are never continued across tasks: each review is a fresh pair of eyes (the Fable fix check is the one exception).
- **No waiting agents.** An agent that only waits costs as much as one that works: each look at a log reads its whole context again. A brief whose work ends in a long run says so: the agent does what does not need the result, then ends with `LEFT TO RUN:` and the exact command, or `WAITING FOR:` and what runs on by itself (its own background commands may stop with it). You run or watch it with `run_in_background`, which costs nothing and tells you when it ends, and continue the agent with the result, or accept without it. The plugin tells an agent that has waited 10 minutes and refuses it more waiting after 30.
- **Tests.** Agents run only the tests nearest their change. A heavy one (many minutes, or one that needs a shared thing) is yours: list them with their minutes under `## Heavy tests` in `docs/AGENT-BRIEF.md` when the project has one (outside the `houseflow-docs` markers), else in your plan, and agents leave them to you as `LEFT TO RUN`. You run the full suite once per merge, one run at a time (parallel suites push a computer hard and make slow tests fail for no reason of their own). A single builder with no lead merge after it runs it once, at its end, unless the suite is itself a heavy one.
- **Real-app check.** After the user installs and restarts, `tester` proves a UI or behaviour change in the running app.
- **Reports.** Ask for a summary of at most 10 lines (commits, tests, deviations, open items, evidence paths), then, in the report itself, findings, failures and anything unchecked in full. An agent writes a report file only when the brief names the file.
- **Scratch.** Each agent keeps temporary files in its own subfolder of the shared scratchpad and at the end deletes only that (`rm -rf` on its full path, a command of its own); never delete the scratchpad whole while others work. When a report says a delete was refused, check the thing is still there and unwanted, then give the user a one-line command with only that. Never give a command for a drive's root, the home folder or a folder above it, or a `.git` folder.

## 6. Project agents

For a kind of task that will come up again and needs knowledge the houseflow agents lack (a domain, an engine, a file format, a pipeline, a house style), create a project agent. **Make one the second time you write the same background into a brief** (the progress tool tells you when two briefs repeated a paragraph), or at a project's first houseflow job when it has tests and rules of its own. Knowledge every agent needs (test commands, how to run the app, lessons) goes in `docs/AGENT-BRIEF.md` instead when the project has one, else in the briefs. Read `project-agents.md` beside this file first. Tell the user which agent you made and why.

## 7. Review (lead, with `reviewer`)

Treat every agent report as a claim.
1. Read the actual diff and check it against the brief: scope creep, missing parts, silent assumptions, design deviations.
2. For any non-trivial change (more than a few lines, logic, anything user-visible or delicate), spawn `reviewer` with the brief and the diff range (`BASE..HEAD` or the files), and no hint of what severity to expect. It runs on Opus; `model: "sonnet"` for a release that is purely docs or notes. Add `tester` when behaviour must be seen running, `security` when anything from outside came in.
3. Re-run the verification yourself when it is cheap or the report is vague.
4. Decide per task:
   - **Accept**;
   - **Return** to the same agent (one effort level up) or a stronger one, with the findings as a precise defect list. How often depends on the fault: for lost or wrong data, a crash, security or a feature that does not work, two return rounds at most, then the Fable attempt, then re-plan or ask the user; for a cosmetic or minor fault one round, then it goes on the list for the next version and into your report;
   - **Fix it yourself** only for a design correction or a one-line fix where a round trip costs more.
5. Commit accepted work when the project's flow commits (new projects always; existing ones as their rules say).
6. **The review gate** holds any merge, release or push to main, inside houseflow or not, until `reviewer` has checked the work since the last change. Only `houseflow:reviewer` counts, not another agent named reviewer. A commit counts as a change, except one that touches only the living docs (`CLAUDE.md`, `filemap.md`, `docs/STATE.md`, `docs/DECISIONS.md`, `docs/AGENT-BRIEF.md`), `docs/reviews/*.md` or `.github/releases/notes/*.md`. `docs/PLAN.md` does count: tick tasks off before the review, not after it. So commit first, have `reviewer` check the committed range you will ship (a new one, or one continued with SendMessage), then ship. Skip it only on the user's explicit word.

## 8. Docs and close

- **Docs**: Living docs is off unless the user switched it on (`/houseflow-guide on docs`). On, the docs refresh by themselves when there is a new commit and a job ends, a merge or pull runs (at most once an hour), or a new chat opens in the project. Off, run `scribe` with the commit range after a milestone or a decision worth keeping, in projects that already have these docs; elsewhere ask before adding them.
- **Lessons**: what cost time, and what you or the agents got wrong: one line each under `## Lessons` in `docs/AGENT-BRIEF.md`, outside the `houseflow-docs` markers, when the project has that file; otherwise in your report. Make or update a project agent if one is due. A lesson that holds for every project goes in your report as a suggestion for houseflow itself.
- **Report** to the user in plain words first: what changed and where, what was verified and which rungs (tests, build, render, app), what was left out and why, follow-ups noticed. One line on which agents ran and any unusual effort or model; no per-task narration.
