// How a tool was installed, and the name that a version check gives to the registries.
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
