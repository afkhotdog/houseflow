// How a person sets one of the plugin's options outside this session: for where the engine takes no change from here.

/** The plugin and the marketplace it is installed from, as Claude Code's own command names them. */
const INSTALLED = 'houseflow@houseflow'

/** The line that sets one option from a terminal (Bash or PowerShell). `key` and `value` are the plugin's own words, never typed ones. */
export const configureLine = (key: string, value: string): string => `echo '${JSON.stringify({ [key]: value })}' | claude plugin configure ${INSTALLED} --values-stdin`

/** The two ways to set it, as lines of an answer. */
export const waysToSet = (key: string, value: string): string[] => [
  '1. In a terminal (Bash or PowerShell):',
  `   ${configureLine(key, value)}`,
  '2. In an interactive session: /plugin, then houseflow, then Configure.',
  '',
  'Then restart Claude Code.',
]
