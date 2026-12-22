// Temporary folders, shared by living docs (automatic runs skip them) and the review gate (a write there is no change
// that can ship).

import type { EngineInterface } from 'claude-code'

let temps: string[] | null = null

/** A path for comparing: forward slashes, no trailing slash, lower case. */
export const normRoot = (p: string): string => p.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()

/**
 * Whether a project root is a temporary folder: under TEMP, TMP or TMPDIR (passed normalized), under any
 * `AppData/Local/Temp`, or under /tmp, /var/tmp, /var/folders or /private/var/folders.
 */
export function isTempRoot(root: string, tempDirs: readonly string[]): boolean {
  const r = normRoot(root) + '/'
  if (r.includes('/appdata/local/temp/')) return true
  if (['/tmp/', '/var/tmp/', '/var/folders/', '/private/var/folders/'].some(p => r.startsWith(p))) return true
  // A drive or the file system's root as TEMP would make every project temporary: such a value is not used.
  return tempDirs.some(t => t !== '' && !/^[a-z]:$/.test(t) && r.startsWith(t + '/'))
}

/** TEMP, TMP and TMPDIR, normalized; read once per load. */
export async function tempsOf($: EngineInterface): Promise<string[]> {
  if (temps !== null) return temps
  // Each by its literal name: the engine lists the variables a module reads from them.
  const read = [await $.env.get('TEMP').catch(() => undefined), await $.env.get('TMP').catch(() => undefined), await $.env.get('TMPDIR').catch(() => undefined)]
  const out: string[] = []
  for (const v of read) if (typeof v === 'string' && v.trim() !== '') out.push(normRoot(v.trim()))
  return (temps = out)
}

export async function isTemp($: EngineInterface, root: string): Promise<boolean> {
  return isTempRoot(root, await tempsOf($))
}
