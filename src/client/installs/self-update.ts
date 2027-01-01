// A newer duckdock than this one: duckdock.dev's /latest.json first, else the public tap's cask on GitHub
// (scripts/brew-release.sh writes the cask each release, then rebuilds the site, so the site never runs ahead of it).
// serve and the TUI ask; the app reads serve's answer (the loadout message's update). installs/install.ts upgradeCmd installs it.
import { existsSync } from 'node:fs'

import pkg from '../../../package.json'
import { RELEASES, SITE } from '../../lib/product.ts'
import { Duration } from '../../lib/time.ts'
import { newer } from '../../lib/versions.ts'
import { UA, viaOf } from '../../node/versions.ts'
import { siteLatest } from '../../schema/external/external.ts'
import type { SelfUpdate } from '../types.ts'

const LATEST = `${SITE}/latest.json`
const CASK = 'https://raw.githubusercontent.com/askrubberduck/homebrew-tap/main/Casks/duckdock.rb'
const SELF_UPDATE_MS = Duration.Hour

// How this duckdock was installed: the Linux formula (its binary in a Cellar), the macOS cask (its app is moved to
// /Applications, so only the Caskroom says so), else neither.
export function brewOf(exe = process.execPath, prefixes = ['/opt/homebrew', '/usr/local']): SelfUpdate['brew'] {
  if (viaOf(exe)?.by === 'brew') return 'formula'
  if (process.platform === 'darwin' && prefixes.some((p) => existsSync(`${p}/Caskroom/duckdock`))) return 'cask'
  return null
}

// The dmg of version v, when this binary is inside the macOS app.
export const dmgOf = (v: string, exe = process.execPath) =>
  exe.includes('.app/Contents/MacOS/') ? `${RELEASES}/download/duckdock-${v}/duckdock-macos-arm64.dmg` : undefined

// Each source's latest version; undefined: it failed or said nothing readable (a captive portal's page, say).
async function read(get: typeof fetch, url: string, version: (body: string) => string | undefined) {
  try {
    const r = await get(url, { headers: UA, signal: AbortSignal.timeout(10_000) })
    return r.ok ? version(await r.text()) : undefined
  } catch {
    return undefined
  }
}
const fromSite = (body: string) => siteLatest.safeParse(JSON.parse(body)).data?.version
const fromCask = (body: string) => /^\s*version "([^"]+)"/m.exec(body)?.[1]

// The latest version when newer than this build's, else null; both sources failed is null too (asked again next time).
export async function selfUpdate(get: typeof fetch = fetch, have = pkg.version): Promise<SelfUpdate | null> {
  const v = (await read(get, LATEST, fromSite)) ?? (await read(get, CASK, fromCask))
  if (!v || !newer(v, have)) return null
  const brew = brewOf()
  return { latest: v, brew, dmg: brew ? undefined : dmgOf(v) }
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
