// What the review gate and living docs must name alike, kept once.

import type { EngineInterface } from 'claude-code'

/**
 * The tools that carry a shell command in their `command`, by the shell that reads it. Bash, and
 * Monitor ("runs in the same shell environment as Bash"); PowerShell, and the Terminal panel's tool (the user's own
 * PowerShell on Windows).
 */
export const BASH_TOOLS = ['Bash', 'Monitor'] as const
export const PWSH_TOOLS = ['PowerShell', 'mcp__terminal__run_in_terminal'] as const

/** The shell a tool's `command` is read in, or null for a tool that carries none. */
export function shellOf(tool: string): 'bash' | 'pwsh' | null {
  if ((BASH_TOOLS as readonly string[]).includes(tool)) return 'bash'
  return (PWSH_TOOLS as readonly string[]).includes(tool) ? 'pwsh' : null
}

/** The Terminal panel's tool: a call opens a new tab in its `cwd` (the session's folder when none is given), or types into the tab `tab_id` names. */
export const TERMINAL_TOOL = 'mcp__terminal__run_in_terminal'

/** The folder a reused tab (`tab_id`) stands in, which earlier commands decided: a variable, so every reading takes it as unknown. */
export const TAB_FOLDER = '$HOUSEFLOW_TERMINAL_TAB'

/** The app's own auto-merge switch, which merges a pull request with no command line. */
export const AUTO_MERGE_TOOL = 'mcp__ccd_pr__set_auto_merge'

/**
 * A shell tool's line as the gate and living docs read it, or null
 * when the call carries no command. The Terminal panel's tool runs its line in a new tab opened in `cwd`, so with a
 * non-empty `cwd` the line reads as run there: `Set-Location -LiteralPath "<cwd>"; <command>` (parse.ts's cdOf follows
 * it). The folder goes in with forward slashes and no slash at the end (`C:\repo\` would read as an escaped quote),
 * double-quoted (a Windows path has no `"`; an apostrophe stays the folder's own), single-quoted if it holds a `"`.
 * Only for reading: the call itself and the refusal keep the real command. Without a `cwd`
 * on the call nothing changes. With a `tab_id` the line runs in a tab
 * opened before, in a folder that is not known (TAB_FOLDER); a `cwd` beside it is refused by the tool, so not read.
 */
export function lineOf(tool: string, input: { command?: unknown; cwd?: unknown; tab_id?: unknown }): string | null {
  if (typeof input.command !== 'string') return null
  if (tool === TERMINAL_TOOL && input.tab_id !== undefined && input.tab_id !== null && input.tab_id !== '') return `Set-Location ${TAB_FOLDER}; ${input.command}`
  if (tool !== TERMINAL_TOOL || typeof input.cwd !== 'string' || input.cwd.trim() === '') return input.command
  const trimmed = input.cwd.trim().replace(/\\/g, '/').replace(/\/+$/, '')
  const folder = trimmed === '' ? '/' : /^[a-zA-Z]:$/.test(trimmed) ? `${trimmed}/` : trimmed
  // A folder with both quotes can't be written back exactly: it reads as unknown (a variable).
  const quoted = !folder.includes('"') ? `"${folder}"` : !folder.includes("'") ? `'${folder}'` : '$HOUSEFLOW_TERMINAL_CWD'
  return `Set-Location -LiteralPath ${quoted}; ${input.command}`
}

/**
 * The documents the scribe writes, from a repository's root. Living docs counts no
 * commit of only these as news; the gate counts no edit or commit of only these (and its release pointers) as work.
 */
export const SCRIBE_DOCS = ['CLAUDE.md', 'docs/STATE.md', 'docs/DECISIONS.md', 'filemap.md', 'docs/AGENT-BRIEF.md'] as const

/** Living docs' own store keys beside its per-project `docs.<root>`, which are never roots. */
export const DOCS_KEYS = { job: 'docs.jobDone', started: 'docs.started', last: 'docs.last' } as const

/** The home folder (USERPROFILE, else HOME), forward slashes, no slash at the end; null when neither is set. */
export async function homeOf($: EngineInterface): Promise<string | null> {
  const home = (await $.env.get('USERPROFILE').catch(() => undefined)) || (await $.env.get('HOME').catch(() => undefined))
  return typeof home === 'string' && home !== '' ? home.replace(/\\/g, '/').replace(/\/+$/, '') : null
}
