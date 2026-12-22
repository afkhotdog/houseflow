// The workers' roles: which agent names count as the
// mod's workers, the role each stands for, and the colour each role is drawn in.

// The workers are roles (agents/*.md). The progress tool's `tier` field takes a role; the tier names of Savvy
// Flow, which houseflow grew out of, still read as the role that took each one's place.
export const ROLES: readonly string[] = ['scout', 'architect', 'builder', 'designer', 'debugger', 'tester', 'reviewer', 'security', 'scribe', 'principal']
export const LEGACY_TIER: Readonly<Record<string, string>> = { fable: 'principal', heavy: 'architect', careful: 'builder', medium: 'builder', light: 'builder' }

// The gold of Fable (term/kit.js `amber`).
export const FABLE_GOLD = '#E0A458'

// Only a known role is kept (a Savvy Flow tier reads as its role): the name is later a key into the tables.
export const roleOf = (name: string): string => {
  const t = name.replace(/^savvy-/, '').trim().toLowerCase()
  const role = Object.hasOwn(LEGACY_TIER, t) ? LEGACY_TIER[t] : t
  return role !== undefined && ROLES.includes(role) ? role : ''
}

// A worker by its agent name, what follows the last `:` when the agents ship in a plugin. One
// of the plugin's roles, bare (`builder`, from ~/.claude/agents) or the plugin's own (`houseflow:builder`);
// another plugin's `builder` is not one. A `savvy-…` agent of Savvy Flow (`houseflow:savvy-careful`, a copy in
// ~/.claude/agents, `savvy-flow:savvy-careful`) still counts.
export const isSavvy = (type: string): boolean => {
  const cut = type.lastIndexOf(':')
  const bare = type.slice(cut + 1)
  if (bare.startsWith('savvy-')) return true
  const home = cut < 0 ? '' : type.slice(0, cut)
  return ROLES.includes(bare) && (home === '' || home === 'houseflow')
}

// The worker's role (`builder`), a Savvy Flow tier read as its role, or `other`.
export const tierOf = (type: string): string => (isSavvy(type) ? roleOf(type.slice(type.lastIndexOf(':') + 1)) || 'other' : 'other')

// Fable is the reserve model; the line says when a worker runs on it (Mythos is its counterpart).
export const isFableModel = (model: string | undefined): boolean => /fable|mythos/i.test(model ?? '')
