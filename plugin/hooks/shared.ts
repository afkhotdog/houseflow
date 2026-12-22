// What every feature of the [houseflow] plugin shares with the one hooks module.

import type { EventName, Hook, MatchedHook, PluginOptions } from 'claude-code'

/** The input of a hook on event N, for a handler written as a function declaration. */
export type In<N extends EventName> = Parameters<Hook<N>>[1]
/** The `next` of a hook on event N. */
export type Next<N extends EventName> = Parameters<Hook<N>>[2]
/** The input of the band above the prompt. A feature answers its row for it, or null. */
export type BandIn = Parameters<MatchedHook<'ui.render', { readonly component: 'AbovePrompt' }>>[1]

/** A feature's own options: the plugin's options named `<prefix>…`, with the prefix taken off. */
export function sub(options: PluginOptions, prefix: string): PluginOptions {
  const out: Record<string, PluginOptions[string]> = {}
  for (const key of Object.keys(options)) {
    const value = options[key]
    if (key.startsWith(prefix) && value !== undefined) out[key.slice(prefix.length)] = value
  }
  return out
}
