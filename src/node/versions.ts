// A tool's version against another, how the tool was installed, and the name that a version check gives to the
// registries.
import { realpathSync } from 'node:fs'

import { type ToolStatus, VERSION } from '../protocol.ts'

// Each update check's own name to the registries, the site and GitHub, in place of the runtime's.
export const UA = { 'user-agent': `duckdock/${VERSION}` }

export const BREW = /^(.*)\/(Cellar|Caskroom)\/([^/]+)\//
// From where the path really lives: <prefix>/Cellar/<formula>/… or <prefix>/Caskroom/<cask>/… is Homebrew's, the
// first …/node_modules/<pkg>/… a global npm package's. Anything else (the vendors' installers): none.
export function viaOf(path: string): ToolStatus['via'] {
  let real: string
  try {
    real = realpathSync(path)
  } catch {
    return undefined
  }
  const b = BREW.exec(real)
  const n = /\/node_modules\/((?:@[^/]+\/)?[^/]+)\//.exec(real)
  // An npm global inside Homebrew's node keg is npm's: `brew upgrade node` would not update it.
  if (b && !(n && /^node(@\d+)?$/.test(b[3]!))) return { by: 'brew', pkg: b[3]!, cask: b[2] === 'Caskroom' }
  return n ? { by: 'npm', pkg: n[1]! } : undefined
}

// Versions compare by their first dotted number ("gh version 2.103.2 (2026-…)" is 2.103.2); either without one: no.
// A version's first dotted number, as a version line names it.
export const versionNumber = (v?: string | null) => /\d+(?:\.\d+)+/.exec(v ?? '')?.[0]
const nums = (v?: string | null) => versionNumber(v)?.split('.').map(Number)
export function newer(latest: string, installed?: string | null) {
  const a = nums(latest),
    b = nums(installed)
  if (!a || !b) return false
  for (let i = 0; i < Math.max(a.length, b.length); i++)
    if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0)
  return false
}
