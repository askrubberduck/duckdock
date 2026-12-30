// A project in the pool that names no setup of its own: its JavaScript packages, by the lock file at its root, with the
// package manager this host has. The container's image has node and npm. Anything else needs the project's own image and
// setup; without them its commands fail there once, and stay here (heavy.ts).
import { existsSync } from 'node:fs'
import { join } from 'node:path'

import { ttlCache } from '../../lib/cache.ts'
import { Duration } from '../../lib/time.ts'
import { runFile, which } from '../../node/proc.ts'

const TOOLS = '$HOME/.duckdock-tools'
export const TOOLS_PATH = `PATH="${TOOLS}/node_modules/.bin:$PATH"; export PATH`
const MANAGERS = [
  ['bun.lock', 'bun', 'install --frozen-lockfile'],
  ['bun.lockb', 'bun', 'install --frozen-lockfile'],
  ['pnpm-lock.yaml', 'pnpm', 'install --frozen-lockfile'],
  ['yarn.lock', 'yarn', 'install --frozen-lockfile'],
] as const

const versions = ttlCache<Promise<string | null>>(Duration.Hour, 20)
const versionOf = (name: string) =>
  versions.once(name, false, async () => {
    const exe = which(name)
    if (!exe) return null
    const r = await runFile([exe, '--version'], { timeoutMs: 10_000 })
    return /^\d+\.\d+\.\d+$/.test(r.stdout.trim()) ? r.stdout.trim() : null
  })

export async function autoSetup(dir: string): Promise<string | undefined> {
  if (existsSync(join(dir, 'package-lock.json'))) return 'npm ci'
  const m = MANAGERS.find(([f]) => existsSync(join(dir, f)))
  if (!m) return undefined
  const v = await versionOf(m[1])
  if (!v) return undefined
  return `npm install --no-save --no-audit --no-fund --prefix "${TOOLS}" ${m[1]}@${v} && ${TOOLS_PATH} && ${m[1]} ${m[2]}`
}
