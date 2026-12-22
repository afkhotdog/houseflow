/** What kind of work a tool call is, in one word: kept with a worker's row, so it is written only when the kind changes. */
export function kindOf(tool: string): string {
  if (tool.startsWith('mcp__')) return 'mcp'
  if (tool === 'Bash' || tool === 'PowerShell') return 'run'
  if (tool === 'Read') return 'read'
  if (tool === 'Write' || tool.endsWith('Edit')) return 'write'
  if (tool === 'Glob' || tool === 'Grep') return 'search'
  return tool === 'WebFetch' || tool === 'WebSearch' ? 'web' : 'other'
}
