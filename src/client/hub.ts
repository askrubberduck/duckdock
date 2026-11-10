// Makes a host the dock's hub (hostd/hub.ts): each member's Host block as this client's ssh resolves it, with the host
// keys this client already trusts for it, then the hub's key in each member's authorized_keys, restricted to the bridge.
import { runFile } from '../hostd/proc.ts'
import type { Method, Params, Result } from '../protocol.ts'
import { ssh } from './deploy.ts'
import { remoteBin } from './hosts.ts'
import { resolved } from './sshconfig.ts'

type Call = <M extends Method>(host: string, method: M, params: Params<M>) => Promise<Result<M>>

// Appends the line read from stdin unless the file has it, on a line of its own (a last line without its newline
// would swallow it, or break the key before it). No key text in the remote shell command.
export const ADD_KEY =
  'umask 077; mkdir -p ~/.ssh; f=~/.ssh/authorized_keys; touch "$f"; read -r k; grep -qxF "$k" "$f" && exit 0; [ -s "$f" ] && [ -n "$(tail -c1 "$f")" ] && echo >> "$f"; printf "%s\\n" "$k" >> "$f"'
const KEY = /^ssh-ed25519 [A-Za-z0-9+/]+=* duckdock-hub$/

async function memberOf(m: string) {
  const g = await runFile([...ssh(), '-G', m], { timeoutMs: 10_000 })
  if (g.code !== 0) throw new Error(`${m}: ssh cannot resolve it`)
  const r = resolved(g.stdout)
  if (r.jump || /^proxycommand (?!none$)/m.test(g.stdout))
    throw new Error(`${m}: a host behind ProxyJump or ProxyCommand cannot be a hub member`)
  if (!r.hostname) throw new Error(`${m}: ssh gives no HostName`)
  const name = r.port === 22 ? r.hostname : `[${r.hostname}]:${r.port}`
  const k = await runFile(['ssh-keygen', '-F', name], { timeoutMs: 10_000 })
  const known = k.stdout
    .split('\n')
    .filter((l) => l.trim() && !l.startsWith('#'))
    .join('\n')
  if (!known) throw new Error(`${m}: no known host key for ${name}; connect to it with ssh from here once`)
  const block = [
    `Host ${m}`,
    `  HostName ${r.hostname}`,
    ...(r.user ? [`  User ${r.user}`] : []),
    ...(r.port === 22 ? [] : [`  Port ${r.port}`]),
    `  #duckdock bin=${remoteBin(m)}`,
  ].join('\n')
  return { block, known }
}

// members: the hosts the hub connects to (not the hub, not "local"); none: hub stops being one. A member that cannot
// be one, or whose key could not be added, is named in the error; the others are set up.
export async function setHub(call: Call, hub: string, members: string[]) {
  const got = await Promise.allSettled(members.map(memberOf))
  const failed = got.flatMap((g) => (g.status === 'rejected' ? [String((g.reason as Error)?.message ?? g.reason)] : []))
  const ok = members.filter((_, i) => got[i]!.status === 'fulfilled')
  const ms = got.flatMap((g) => (g.status === 'fulfilled' ? [g.value] : []))
  const { key } = await call(hub, 'hub.set', { members: ms })
  if (ok.length && !KEY.test(key)) throw new Error(`${hub} gave no usable hub key`)
  for (const m of ok) {
    const line = `restrict,command="${remoteBin(m)} hostd --bridge" ${key}\n`
    const r = await runFile([...ssh(), m, ADD_KEY], { stdin: line, timeoutMs: 15_000 })
    if (r.code !== 0) failed.push(`${m}: ${r.stderr.trim() || `exit ${r.code}`}`)
  }
  if (failed.length) throw new Error(`hub members not set up: ${failed.join('; ')}`)
}
