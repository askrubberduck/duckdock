import type { Method } from '../protocol.ts'
import { isObj } from '../settings-schema.ts'

// Where a secret goes: a provider's address and key, variables, MCP servers; and another host for a chat's
// commands: this one would call it by any alias. Per method, the params' fields (*: each
// name's) that a paired device may not write through a call that it may send.
const FIELDS: Partial<Record<Method, string[]>> = {
  'group.put': ['env', 'mcp'],
  'session.create': ['env', 'box.host', 'box.auto'],
  'session.configure': ['box.host', 'box.auto'],
  'settings.setLocal': ['patch.env'],
  'settings.setHost': [
    'patch.env',
    'patch.box.auto',
    'patch.mcp',
    'patch.agents.*.env',
    'patch.agents.*.command', // a program that gets the agent's variables
    'patch.decision.*.url',
    'patch.decision.*.key',
    'patch.typesafe.url', // a client before 0.14.0: decision.typesafe's (settings-layers.ts typesafeShim)
    'patch.typesafe.key',
  ],
}

// The field of them that the params write, or null. A null above one clears it too. hostd checks the values.
export function deniedWrite(method: Method, params: unknown): string | null {
  const hit = (v: unknown, [k, ...rest]: string[], at: string[]): string | null => {
    if (v === undefined) return null
    if (k === undefined || !isObj(v)) return at.join('.')
    for (const x of k === '*' ? Object.keys(v) : Object.hasOwn(v, k) ? [k] : []) {
      const f = hit(v[x], rest, [...at, x])
      if (f) return f
    }
    return null
  }
  for (const f of (isObj(params) && FIELDS[method]) || []) {
    const no = hit(params, f.split('.'), [])
    if (no) return no
  }
  return null
}
