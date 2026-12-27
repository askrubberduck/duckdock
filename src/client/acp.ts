// The agents over ACP of the hosts, as both frontends show them: an entry of a host's settings (`agents."acp:<id>"`),
// the human's own or put there by the catalog (agent.catalog). Its sign-in is known only by a listing of its models.
import { t } from '../i18n/index.ts'
import { isAcpId, type AcpId, type AgentAuth, agentOn, AGENTS, type AgentId } from '../protocol.ts'
import type { AgentSettings } from '../settings-schema.ts'
import { words } from '../shell-words.ts'
import { askSettings, labOn, loadStatus, peekModels, readModels, readSettings, scope } from './scope.ts'
import { type Client, msg } from './types.ts'

type Call = Client['call']

export const acpOf = (host: string): [AcpId, AgentSettings][] =>
  Object.entries(scope.read('hosts').by[host]?.reads.settings?.v?.host.agents ?? {}).flatMap(([a, x]) =>
    isAcpId(a) && x ? [[a, x]] : [],
  )
export const acpSettings = (host: string, a: AcpId) => acpOf(host).find(([x]) => x === a)?.[1]
const everywhere = () => Object.keys(scope.read('hosts').by).flatMap(acpOf)
// A host's agents, and those that the catalog puts there now, or failed to.
export const acpHere = (host: string): AcpId[] => [
  ...new Set([
    ...acpOf(host).map(([a]) => a),
    ...Object.values(scope.read('installs').ops).flatMap((x) =>
      x.host === host && isAcpId(x.op.tool) && x.op.state !== 'ok' ? [x.op.tool] : [],
    ),
  ]),
]
// Every host's, in the order of their names.
export const acpAll = (): AcpId[] =>
  [...new Set(Object.keys(scope.read('hosts').by).flatMap(acpHere))].sort((a, b) =>
    acpName(a).localeCompare(acpName(b)),
  )
// Its name by any host's entry, else the catalog's (its first install runs), else its id.
export const acpName = (a: AcpId): string =>
  everywhere().find(([x]) => x === a)?.[1].name
  ?? Object.values(scope.read('hosts').by)
    .flatMap((e) => e.reads.catalog?.v?.agents ?? [])
    .find((x) => x.id === a)?.name
  ?? a.slice('acp:'.length)

// The catalog's word on it for a host; undefined: not read there, or not in the catalog.
export const catalogOf = (host: string, a: AcpId) =>
  scope.read('hosts').by[host]?.reads.catalog?.v?.agents.find((x) => x.id === a)

// A host's agents as a model menu lists them: the built-in ones, then its own over ACP, with their lab on.
export const agentsOf = (host: string): AgentId[] => [...AGENTS, ...(labOn('acp') ? acpOf(host).map(([a]) => a) : [])]
// Those that a new chat there may take, as its settings say (agentOn). A setting, not host.status: that one probes every
// agent's login.
export function agentsOn(call: Call, host: string): AgentId[] {
  askSettings(call, host)
  const s = scope.read('hosts').by[host]?.reads.settings?.v?.host
  return agentsOf(host).filter((a) => agentOn(s, a))
}

// Its sign-in on a host, as AgentAuth says a built-in one's.
export function acpAuth(host: string, a: AcpId): AgentAuth {
  const l = peekModels(host, a)
  return {
    auth: l?.login ? 'missing' : !l || l.asking || l.error ? 'unknown' : 'ok',
    detail: l?.error ?? '',
    ...(acpSettings(host, a)?.off && { off: true }),
  }
}

// A command as the human types it, to argv; throws why it is none.
export function argvOf(line: string): string[] {
  const argv = words(line)
  if (!argv?.length) throw new Error(t(argv ? 'acp.commandEmpty' : 'acp.commandQuote'))
  return argv
}

// An agent of the human's own command. Its id: the one that a host already has under this name, else a new one made of
// the name (of the program, where the name has no latin letter).
export function ownId(name: string, command: string[]): AcpId {
  const all = everywhere(),
    was = all.find(([, x]) => x.name === name)?.[0]
  if (was) return was
  const slug = (s: string) =>
    s
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, '-')
      .replace(/^[^a-z0-9]+|-+$/g, '')
      .slice(0, 60)
  const base = slug(name) || slug(command[0]!.split('/').at(-1)!) || 'agent'
  let id: AcpId = `acp:${base}`
  for (let n = 2; all.some(([a]) => a === id); n++) id = `acp:${base}-${n}`
  return id
}
// Puts it into a host's settings and starts it once there. Its reason not to answer, its entry then as it was; '': it
// answered, or keep. One that only waits for a sign-in did answer.
export async function addOwn(
  call: Call,
  host: string,
  id: AcpId,
  own: { name: string; command: string[] },
  keep = false,
) {
  await readSettings(call, host) // the entry to go back to
  const was = acpSettings(host, id)
  const put = (x: { name?: string; command?: string[] } | null) =>
    call(host, 'settings.setHost', { patch: { agents: { [id]: x } } })
  await put(own)
  const probe = () => readModels(call, host, id).catch((e: unknown) => ({ error: msg(e), login: undefined }))
  const r = keep ? null : await probe()
  const why = r?.error && !r.login ? r.error : ''
  if (why) await put(was ? { name: was.name, command: was.command } : null)
  if (why && was) await probe() // its listing again, not the refused command's
  // its program is in the host's status
  await Promise.all([readSettings(call, host), loadStatus(call, host, true)])
  return why
}
