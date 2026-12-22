/** A length of time in words: `2d 14h`, `3h 20m` or `12m`. */
export function span(ms: number): string {
  if (!(ms > 0)) return '0m'
  const m = Math.round(ms / 60000)
  if (m >= 1440) return `${Math.floor(m / 1440)}d ${Math.floor((m % 1440) / 60)}h`
  if (m >= 60) return `${Math.floor(m / 60)}h ${m % 60}m`
  return `${Math.max(1, m)}m`
}
