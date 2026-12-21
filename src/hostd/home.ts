import { chmodSync, mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

export const duckdockHome = () => process.env.DUCKDOCK_HOME ?? join(homedir(), '.duckdock')
// Holds the DB, secrets and the socket: owner only, also when it already existed wider.
export function ensureHome(home: string) {
  mkdirSync(home, { recursive: true, mode: 0o700 })
  chmodSync(home, 0o700)
}
