// The variables that a chat's shell has before its command line (hostd/heavy-shim.ts writes them, mcp-heavy.ts reads): each
// name with a digest of its value, never the value.
import { createHash } from 'node:crypto'

const digest = (v: string) => createHash('sha256').update(v).digest('hex').slice(0, 16)
export const hadLine = ([k, v]: [string, string | undefined]) => (v === undefined ? '' : `${k} ${digest(v)}\n`)
// What the command line set: a new name, or a value that the shell did not have. names: those of the shell itself.
export function setNow(env: Record<string, string | undefined>, had: string, names: string) {
  const values = new Set(had.split('\n')),
    valued = new Set([...values].map((l) => l.split(' ')[0]!)),
    known = new Set(names.split('\n'))
  return Object.fromEntries(
    Object.entries(env).filter(
      (x): x is [string, string] =>
        x[1] !== undefined && (valued.has(x[0]) ? !values.has(hadLine(x).trim()) : !known.has(x[0])),
    ),
  )
}
