// Guide: the /houseflow-guide command. It lists the plugin's features with their switches, explains
// one, and turns one on or off by changing the plugin's own option (which reloads the plugin).

import type { EngineInterface, On, PluginOptions } from 'claude-code'

import { waysToSet } from '../configure'
import { listFaults } from '../faults'
import { FEATURE_INFO } from '../features'
import type { In, Next } from '../shared'
import { BOOK } from './book'

// The plugin's options as this load received them: which features are on.
let all: PluginOptions = {}

const isOn = (name: string): boolean => {
  const info = FEATURE_INFO.find(f => f.name === name)
  const value = all[name]
  return value === 'on' || (value !== 'off' && (info?.isOnByDefault ?? true))
}

const find = (asked: string) => {
  const word = asked.trim().toLowerCase()
  return FEATURE_INFO.find(f => f.name === word) ?? FEATURE_INFO.find(f => f.title.toLowerCase() === word) ?? FEATURE_INFO.find(f => word !== '' && f.title.toLowerCase().startsWith(word))
}

export function overview(): string {
  const width = Math.max(...FEATURE_INFO.map(f => f.name.length))
  const rows = FEATURE_INFO.map(f => `${isOn(f.name) ? 'on ' : 'off'}  ${f.name.padEnd(width)}  ${f.title}: ${f.about}`)
  const bad = listFaults().length
  const trouble = bad > 0 ? ['', `${bad} problem${bad === 1 ? '' : 's'} this session: /houseflow-guide problems`] : []
  return [
    '[houseflow] features',
    '',
    ...rows,
    ...trouble,
    '',
    '/houseflow-guide <name>       how one works',
    '/houseflow-guide off <name>   switch one off',
    '/houseflow-guide on <name>    switch one on',
    '/houseflow-guide problems     what failed this session, if anything',
    '',
    '/houseflow <task>             runs a bigger job with the team',
  ].join('\n')
}

/** What failed since the plugin loaded: one line per feature, moment and error. */
export function problems(): string {
  const list = listFaults()
  if (list.length === 0) return 'No problems: every feature that is on has run without an error since the plugin loaded.'
  const rows = list.map(f => `${f.feature}, at ${f.event}${f.count > 1 ? ` (${f.count} times)` : ''}: ${f.message}`)
  return ['[houseflow] problems this session', '', ...rows, '', 'The other features carried on. /houseflow-guide off <name> switches a failing one off until it is fixed.'].join('\n')
}

export function page(name: string): string {
  const info = FEATURE_INFO.find(f => f.name === name)
  if (info === undefined) return `No feature called "${name}". /houseflow-guide lists them.`
  const lines = BOOK[name] ?? [info.about]
  const other = isOn(name) ? 'off' : 'on'
  return [`${info.title} (${info.name}) is ${isOn(name) ? 'on' : 'off'}.`, '', ...lines, '', `/houseflow-guide ${other} ${info.name} switches it ${other}.`].join('\n')
}

async function flip($: EngineInterface, word: 'on' | 'off', asked: string): Promise<string> {
  const info = find(asked)
  if (info === undefined) return `No feature called "${asked.trim()}". /houseflow-guide lists them.`
  if (info.name === 'guide' && word === 'off') return "The guide stays on: it is how you switch the others back. Switch it off in the plugin's options if you really want it gone."
  if (isOn(info.name) === (word === 'on')) return `${info.title} is already ${word}.`
  // A plugin option's row is `<plugin>.<option>`: the name is asked of the engine, so a rename cannot leave this behind.
  let why: string | undefined
  try {
    const set = await $.config.set({ key: `${$.plugin.name}.${info.name}`, value: word })
    if (set.deny !== undefined) why = String(set.deny)
  } catch (error) {
    // A session with nobody at it (claude -p, a script) has no such setting to change.
    why = error instanceof Error ? error.message : String(error)
  }
  return why === undefined ? `${info.title} is now ${word}.` : notSwitched(info, word, why)
}

/** The answer when the engine would not take the change: it is still as it was, and what does change it. */
function notSwitched(info: { name: string; title: string }, word: 'on' | 'off', why: string): string {
  return [`${info.title} could not be switched ${word} from here; it is still ${isOn(info.name) ? 'on' : 'off'}. Two ways to do it:`, '', ...waysToSet(info.name, word), '', `(Claude Code said: ${why.replace(/\s+/g, ' ').trim().slice(0, 300)})`].join('\n')
}

export function setup(options: PluginOptions): void {
  all = options
}

export async function sessionStart($: EngineInterface, e: In<'session.start'>, next: Next<'session.start'>) {
  await $.command.register({ name: 'houseflow-guide', description: 'The [houseflow] plugin: list its features, explain one (/houseflow-guide <name>), switch one (/houseflow-guide off <name>, /houseflow-guide on <name>), or say what failed (/houseflow-guide problems)' })
  return next(e)
}

export function own(on: On): void {
  on('command.run', { command: 'houseflow-guide' }, async ($, e) => {
    const [first = '', ...rest] = e.args.trim().split(/\s+/)
    const word = first.toLowerCase()
    if (word === '') return { text: overview() }
    if (word === 'problems') return { text: problems() }
    if (word === 'on' || word === 'off') return { text: rest.length > 0 ? await flip($, word, rest.join(' ')) : `Which feature? /houseflow-guide ${word} <name>` }
    const info = find(e.args)
    return { text: info === undefined ? `No feature called "${e.args.trim()}". /houseflow-guide lists them.` : page(info.name) }
  })
}
