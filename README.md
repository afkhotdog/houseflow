<p align="center">
  <img src="assets/hero.svg" width="100%" alt="[houseflow]. Claude leads. Ten agents build. Nothing ships unread. A light travels along five stops: plan, delegate, build, review, ship, and waits at review until a gate opens.">
</p>

**Claude Code can accomplish a great deal by itself, however it should not be the only one checking its own work.** [houseflow] is a plugin that turns Claude into a small engineering team: a lead who plans and decides, ten agents who build and verify, and a review gate that holds a merge, a release, or a push to main until a reviewer has read what is about to ship.

```
claude plugin marketplace add afkhotdog/houseflow
claude plugin install houseflow@houseflow
```

Restart Claude Code, then type `/houseflow` followed by what you want built.

## Why it exists

Handing an entire project to a single chat is often treated as the simplest approach, and for a small fix, it is. The problem emerges as the work grows. The same mind that wrote the code is also the one judging it, its memory fills with everything it had to read along the way, and "done" gradually begins to mean "it looks done."

[houseflow] exists to correct this in three ways: it separates the work, it verifies the work, and it paces the work.

First, **it separates the work.** Claude takes on the role of the lead. It writes the plan, makes the design decisions, and hands each agent one clear brief containing only what that agent needs. The lead's own memory stays clear for the decisions, rather than being spent on every file somebody had to open.

Furthermore, **it verifies the work.** Every agent's report is treated as a claim and not as a fact. The lead reads the actual change, a separate reviewer reads it again without having been told what to expect, and the tester runs the real thing rather than assuming it works.

Finally, **it paces the work.** A team costs more usage than a single chat, so the budget reads how much of your plan is left and adjusts the team to match. A heavy week slows down instead of running dry in the middle of a change.

It is true that ten agents are excessive for fixing a typo, and that is precisely why [houseflow] is instructed to stay out of questions, quick fixes, and one-file edits. It earns its place on work with real uncertainty in it: a new project, a feature that touches several files, a bug nobody can explain.

## The gate

<p align="center">
  <img src="assets/gate.svg" width="100%" alt="Two terminals. On the left, git push origin main is held because no reviewer has read the work since its last change. On the right, after the review, the same command passes.">
</p>

Instructions alone are easily forgotten, even by the best models. The gate is not an instruction. It is code that reads each command before it runs, and it holds these until the reviewer has checked everything since the last change:

- `gh pr merge` and `gh pr ready`
- `git push` to `main` or `master`, and pushes of a version tag
- `gh release create` and `gh release edit`
- the same things done another way: through the GitHub API, by switching on auto-merge, or by running a workflow named for a release or a publish

If you would rather skip a review, tell Claude so and it will. It is instructed to never make that decision by itself.

The gate is a seat belt and not a wall. It catches Claude shipping too early, which is what it was made for. It confirms that the work was read, yet what to do about the findings is left to Claude and to you, and an unusual enough command can still slip past it. Keep branch protection on for anything that truly matters.

## The team

<p align="center">
  <img src="assets/team.svg" width="100%" alt="The ten agents: scout, architect, builder, designer, debugger, tester, reviewer, security, scribe and principal, each with what it is for.">
</p>

Every agent runs on Opus or Sonnet, at an effort suited to its job. The lead raises that effort for delicate work and lowers it for anything mechanical. If your plan includes Fable, it can be used as a reserve for the hardest problems, but nothing here depends on it.

When the same kind of task keeps returning in your project, the lead writes a new agent for it, one that already knows your project's rules and traps.

## The progress line

<p align="center">
  <img src="assets/line.svg" width="100%" alt="The line above the message box, early in a job, halfway through with three workers running, and finished.">
</p>

A single line above the message box shows the step in hand, how far along the plan is, and how many agents are working. Nothing else about the way Claude Code looks is changed.

## What is included

| Part | What it does | Starts |
| --- | --- | --- |
| `/houseflow` | Runs a job from the plan to the final report | when you ask, or when the work calls for it |
| Review gate | Holds unread work from shipping | on |
| Progress line | Shows the plan as it advances | on |
| Time watch | Stops an agent from sitting and waiting at your expense, and says when one is past its planned time | on |
| Budget | Adjusts the team to the usage you have left. `/houseflow-budget` explains its choices | on |
| Living docs | Keeps notes in your project so the next chat knows where the work stands. `/houseflow-docs` refreshes them | **off** |

Living docs is off for a reason: it writes a `CLAUDE.md`, a `filemap.md`, and a few files under `docs/` into the projects you work on, and that should be your choice. `/houseflow-guide on docs` switches it on, and wherever a switch cannot be changed from the chat, it answers with the command that will. `/houseflow-guide` by itself lists every part, explains it, and switches it on or off.

Separately, a brand new project begins with a written specification and plan, `docs/SPEC.md` and `docs/PLAN.md`, which you approve before anything is built.

## Before you install

- **It needs a recent Claude Code:** 2.1.299 or later.
- **It uses more of your plan** than a single chat would. That is the trade it makes for better work. If you are on Pro, set the budget's plan to `pro` in the plugin's options, as it cannot tell Pro and Max apart by itself.
- **It is code that runs with your permissions,** as is the case with every plugin of this kind. All of it is in [`plugin/`](plugin), and I would encourage reading it first.
- **It has only been tested on Windows and Linux.** Version 1.0.0 passed its own test suite and a clean install on Windows (Claude Code 2.1.354), and 1.1.0 passed its test suite on Linux (2.1.358). macOS should work but has not been tried yet, so reports are welcome.

To remove it: `claude plugin uninstall houseflow@houseflow`, then `claude plugin marketplace remove houseflow`.

## Credits

The progress line grew out of [Savvy Progress and Savvy Flow](https://github.com/JohnnyVizz/claude-kit) by JohnnyVizz, used under the MIT licence. [THIRD-PARTY.md](THIRD-PARTY.md) has the details. Claude Code itself is made by Anthropic, and this project is not affiliated with them.

Released under the [MIT licence](LICENSE).

Ultimately, no process can make a poor idea worth building. What it can do is give a good one a far better chance of being finished properly.
