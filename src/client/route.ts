// How this machine reaches a host's hostd: one route each, chosen by the host's `#duckdock via=` marker in duckdock's
// ssh_config. conn.ts and the remote panel (serve/panel.ts) ask the route and never branch on its way. Another way is
// another constructor here, and a case in routeOf for its marker.
import { join } from 'node:path'

import { duckdockHome } from '../hostd/db.ts'
import { quote } from '../shell-words.ts'
import { ssh } from './deploy.ts'
import { readOwn } from './hosts.ts'
import { aliasOf, extra, kv } from './sshconfig.ts'

export type Route = {
  // argv: a hostd bridge on its stdin and stdout; opts: ssh options for the connection.
  bridge(alias: string, bin: string, opts: string[]): string[]
  // A shell command run on another machine, its stdin the ssh_config to use there (config) or nothing: exit 0, the
  // hostd answers.
  probe(alias: string, bin: string, config: boolean): string
  why(alias: string): string // the probe's failure, before ssh's own words
  deploys: boolean // a client may replace the hostd there
  shell: boolean // ssh runs a command there: a terminal's tmux, else its hostd opens it (term.attach)
  mark?: string // the marker line that selects this route on the machine that reads the ssh_config
}

// ssh with the stdin's ssh_config (written to a temporary file), or the machine's own.
const sshCmd = (config: boolean, alias: string, cmd: string) =>
  config
    ? `t=$(mktemp) && cat > "$t" && ssh -F "$t" -o BatchMode=yes -o ConnectTimeout=10 ${quote(alias)} ${quote(cmd)}; r=$?; rm -f "$t"; exit $r`
    : `ssh -o BatchMode=yes -o ConnectTimeout=10 ${quote(alias)} ${quote(cmd)}`

export const direct: Route = {
  bridge: (alias, bin, opts) => [...ssh(), ...opts, alias, bin, 'hostd', '--bridge'],
  probe: (alias, bin, config) => sshCmd(config, alias, `${bin} --version`),
  why: (alias) => `ssh to ${alias} and its hostd`,
  deploys: true,
  shell: true,
}

// From the hub: its member's hostd, with the hub's ssh_config, key and known_hosts.
// ponytail: the hub's DUCKDOCK_HOME at its default (~/.duckdock); pass the hub's home if one ever differs.
const hop = (alias: string) =>
  `ssh -F .duckdock/hub/ssh_config -T -o BatchMode=yes -o ConnectTimeout=10 ${quote(alias)}`
// Through the hub's own key on the member ('local': this machine is the hub). Its authorized_keys line runs only
// `hostd --bridge` (hub.ts setHub): a hostd connection and nothing else, so no deploy. hostd opens its
// terminals (term.attach; the human, 2026-12-02: the hub may).
export const viaHub = (hub: string): Route => ({
  bridge: (alias, _, opts) =>
    hub === 'local'
      ? [...ssh(join(duckdockHome(), 'hub', 'ssh_config')), ...opts, '-T', alias]
      : [...ssh(), ...opts, hub, hop(alias)],
  probe: (alias, _, config) =>
    hub === 'local' ? `${hop(alias)} </dev/null` : `${sshCmd(config, hub, hop(alias))}${config ? '' : ' </dev/null'}`,
  why: (alias) => `${alias} through the hub ${hub === 'local' ? 'here' : hub}`,
  deploys: false,
  shell: false,
  mark: `#duckdock via=${hub}`,
})

export const routeOf = (alias: string): Route => {
  const hub = extra(readOwn().get(alias) ?? '', 'via')
  return hub ? viaHub(hub) : direct
}

// The ssh_config text with each route's marker in its host's block. A host with no block gets one before the first
// Match: hosts.ts blocks() reads none after it.
export function marked(text: string, routes: Map<string, Route>) {
  const lines = text.split('\n')
  for (const [alias, r] of routes) {
    if (!r.mark) continue
    const at = lines.findIndex((l) => kv(l)?.key === 'host' && aliasOf(l) === alias)
    if (at >= 0) {
      lines.splice(at + 1, 0, `  ${r.mark}`)
      continue
    }
    const match = lines.findIndex((l) => kv(l)?.key === 'match')
    lines.splice(match < 0 ? lines.length : match, 0, `Host ${alias}`, `  ${r.mark}`, '')
  }
  return lines.join('\n')
}
