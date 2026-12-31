# Project agents: when and how the lead makes its own

The ten houseflow agents are generalists. A project that has grown specific (a game's script language, a Blender
export pipeline, a strict file format, a house style for one app, a test rig only this repo has) makes every
brief carry the same paragraphs of context, and generalists still get those details wrong. A **project
agent** holds that knowledge once, in the project, for every future session.

## When to make one

Make one when all three hold:

1. **Repeated**: you are writing the same background into a brief for the second time, the same kind of task has come up at least twice, or the plan has three or more tasks of it. The houseflow progress tool tells you when two briefs in a project share a paragraph: treat that note as this test passing. At a project's first houseflow job, one that has its own tests and rules passes it too.
2. **Specific knowledge**: doing it well needs facts that are not in the code's shape and that a houseflow agent
   would otherwise get wrong: file formats, engine quirks, naming rules, a pipeline's order, a verification
   rig, a list of traps from `docs/DECISIONS.md` or a feature's NOTES.
3. **Stable**: the knowledge will stay true for weeks, not change with the next commit.

Don't make one:
- for a one-off task (write a good brief instead);
- to restate what CLAUDE.md or a project skill already says (point to it);
- that duplicates a houseflow agent with a new name (adjust the brief or the effort instead).

## Where it goes

- `<project>/.claude/agents/<name>.md`, committed with the project, so every session and every machine has it.
  Claude Code watches this folder: a new or edited file is used by the next delegation in the same session,
  with no restart. If the Agent tool does not list it, restart, or for this session run a `general-purpose`
  agent whose prompt is the file's body followed by the brief, passing the file's model and effort on the Agent call.
- A personal agent meant for every project goes in `~/.claude/agents/` only when the user says so.
- These files may be pushed: no user names, computer names, emails, absolute paths or secrets.

## Name and frontmatter

- Name: lowercase, hyphenated, specific: what it knows and does (`shader-porter`, `blender-exporter`,
  `invoice-parser`), not a generic role (`helper`, `expert`). Never reuse a houseflow agent's name.
- `description`: when to use it, and when not, in the words the user and the lead would use. This is how
  Claude routes work to it, so make the trigger concrete.
- `model` and `effort`: the cheapest pair that gets the task right the first time. Knowledge-heavy but routine:
  `sonnet` / `medium`. Judgment or delicate edits: `opus` / `medium` or `high`. Never `fable` by default; the
  lead can still pass `model: "fable"` for one task that justifies it.
- Read-only work: `disallowedTools: Edit, Write, NotebookEdit` (not a `tools` allowlist, which would also drop
  the MCP and progress tools).

## Template

```markdown
---
name: <specific-name>
description: "<What it does> (<Model>, <effort> effort). Use when <concrete triggers>. Not for <what belongs to a houseflow agent or the lead>."
model: <sonnet|opus>
effort: <low|medium|high>
color: <red|blue|green|yellow|purple|orange|pink|cyan>
---

You are the <role> for <project>, a specialist on <domain>. <One sentence on what good work means here.>

## What you must know
- <Fact the code does not make obvious, with its source: `path` or `docs/DECISIONS.md` entry>
- <Trap, and what to do instead>
- <Format, naming or ordering rule>
(Point to files for anything longer than a line; don't paste them.)

## How to work
1. <Read first: the files or docs for this kind of task>
2. <The steps, in this project's order>
3. <Verify: the exact command, render or check that proves it>

Change only what the brief asks. Never commit, push or touch git history unless the brief says to.
Never sit and wait: end with your report and `LEFT TO RUN:` (the exact command) when nothing else is left; no loops that sleep and look again.
Progress: if `mcp__houseflow__step` is available (load it with ToolSearch if deferred), call it with your plan's
step count as `total` and `done: 0`, then again as each step finishes.

## Report (summary in at most 10 lines; then, in the report itself, every failure, deviation, assumption and unchecked item in full, never cut to fit)
1. **Status**: `DONE`, `DONE_WITH_CONCERNS`, `NEEDS_CONTEXT` or `BLOCKED`.
2. **Files changed**: one line each.
3. **Verification**: commands run and their results.
4. **Concerns or questions**: write "none" if none.
```

Keep the body under about 80 lines: it is read on every spawn of the agent.

## After writing it

1. **Try it** on the real task that prompted it, and review the result as you would any agent's.
2. **Record it**, where the project keeps `docs/DECISIONS.md`: an entry (why the agent exists, what it knows). The scribe lists project
   agents in CLAUDE.md's managed block, so the next session knows to use it.
3. **Tell the user** in your report: its name, what it is for, and that it lives in the project.
4. **Keep it true**: when a fact in it changes, edit the file in the same change; when the project stops
   needing it, delete it (with the user's OK) and record that too.

In houseflow plans and `progress` calls, give the project agent's name as the task's `tier`; the progress bar
draws it as "other".
