// A newer duckdock than this one, from the public tap's cask (scripts/brew-release.sh writes it each release; the
// formula carries the same version). serve and the TUI ask; the app reads serve's answer (the loadout message's
// update). install.ts upgradeCmd installs it.
import { existsSync } from 'node:fs'

import pkg from '../../package.json'
import { newer, viaOf } from '../hostd/updates.ts'
import type { SelfUpdate } from './types.ts'

const CASK = 'https://raw.githubusercontent.com/askrubberduck/homebrew-tap/main/Casks/duckdock.rb'
const SELF_UPDATE_MS = 6 * 3600_000

// How this duckdock was installed: the Linux formula (its binary in a Cellar), the macOS cask (its app is moved to
// /Applications, so only the Caskroom says so), else neither.
export function brewOf(exe = process.execPath, prefixes = ['/opt/homebrew', '/usr/local']): SelfUpdate['brew'] {
  if (viaOf(exe)?.by === 'brew') return 'formula'
  if (process.platform === 'darwin' && prefixes.some((p) => existsSync(`${p}/Caskroom/duckdock`))) return 'cask'
  return null
}

// The tap's version when newer than this build's, else null; a failed fetch is null too (asked again next time).
export async function selfUpdate(get: typeof fetch = fetch, have = pkg.version): Promise<SelfUpdate | null> {
  try {
    const r = await get(CASK, { signal: AbortSignal.timeout(10_000) })
    const v = r.ok ? /^\s*version "([^"]+)"/m.exec(await r.text())?.[1] : undefined
    return v && newer(v, have) ? { latest: v, brew: brewOf() } : null
  } catch {
    return null
  }
}

// Asks now and each SELF_UPDATE_MS, a compiled build only (one from source is a checkout: git pull updates it); found
// hears each answer. every: serve's lifetime, the TUI's setInterval. Returns the ask, for a check by hand (any build).
export function pollSelfUpdate(every: (ms: number, f: () => void) => unknown, found: (u: SelfUpdate | null) => void) {
  const ask = () => selfUpdate().then((u) => (found(u), u))
  if (Bun.main.includes('$bunfs')) {
    void ask()
    every(SELF_UPDATE_MS, () => void ask())
  }
  return ask
}
