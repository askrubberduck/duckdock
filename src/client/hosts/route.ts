// How this machine reaches a host's hostd: one route each, chosen by the host's `#duckdock via=` marker in duckdock's
// ssh_config. hosts/conn.ts and the remote panel (serve/remote/panel.ts) ask the route and never branch on its way. Another way is
// another constructor here, and a case in routeOf for its marker.
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

import { quote } from '../../lib/shell-words.ts'
import { aliasOf, DEFAULT_BIN, extra, kv } from '../../lib/sshconfig.ts'
import { duckdockHome } from '../../node/home.ts'
import { runFile } from '../../node/proc.ts'
import { ssh } from './deploy.ts'
import { blocks, readOwn } from './hosts.ts'

type Route = {
  // argv: a hostd bridge on its stdin and stdout
  bridge(alias: string, bin: string): string[]
  // A shell command run on another machine, its stdin the ssh_config to use there (config) or nothing: exit 0, the
  // hostd answers.
  probe(alias: string, bin: string, config: boolean): string
  why(alias: string): string // the probe's failure, before ssh's own words
  deploys: boolean // a client may replace the hostd there
  shell: boolean // ssh runs a command there: a terminal's tmux, else its hostd opens it (term.attach)
  mark?: string // the marker line that selects this route on the machine that reads the ssh_config
  // A connection timed out (a sleep, a network change): drop what the next bridge would reuse, so it starts afresh.
  forget?(alias: string): void
}

// A host's bridge and terminals share one ssh connection: the first opens it, it outlives that process and stays
// 10 min after the last. A reconnect, a new tab or a tmux probe skips the handshake (3.3 s to 0.6 s). The socket in
// ~/.ssh: a macOS socket path is at most 104 bytes, and a tmpdir or config dir with ssh's 40-char %C and its temp
// suffix passes that. None under DUCKDOCK_SSH: another ssh command (tests). Compressed (-C): the first one's word holds
// for all on it. Only for logins with the human's own config: the hub's restricted key must never open a shared one.
const SSH_DIR = join(homedir(), '.ssh')
// A bridge or terminal dead after a sleep ends in 30 s.
export const ALIVE_OPTS = ['-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=2']
export const mux = () =>
  process.env.DUCKDOCK_SSH || !existsSync(SSH_DIR)
    ? []
    : ['-o', 'ControlMaster=auto', '-o', `ControlPath=${join(SSH_DIR, 'dd-%C')}`, '-o', 'ControlPersist=600', '-C']

// argv that runs `argv` on host with a terminal attached (TUI interactive(), serve PTYs); tty false: without one (a
// hidden run, duckdock's own update).
export const terminalArgv = (host: string, argv: string[], tty = true) =>
  host === 'local' ? argv : [...ssh(), ...mux(), ...ALIVE_OPTS, ...(tty ? ['-t'] : []), host, argv.map(quote).join(' ')]

// ssh with the stdin's ssh_config (written to a temporary file), or the machine's own.
const sshCmd = (config: boolean, alias: string, cmd: string) =>
  config
    ? `t=$(mktemp) && cat > "$t" && ssh -F "$t" -o BatchMode=yes -o ConnectTimeout=10 ${quote(alias)} ${quote(cmd)}; r=$?; rm -f "$t"; exit $r`
    : `ssh -o BatchMode=yes -o ConnectTimeout=10 ${quote(alias)} ${quote(cmd)}`

// A master alive to look at, its TCP dead after a sleep, would hold the next bridge till ServerAlive ends it (30 s).
// -O stop, not exit: the timeout may be a stalled hostd on a live link. The master takes no new client and drops its
// socket, so the next bridge opens its own; the open terminals keep theirs.
function stopMux(alias: string) {
  const m = mux()
  if (m.length) void runFile([...ssh(), ...m, '-O', 'stop', alias], { timeoutMs: 5000 }).catch(() => {})
}

export const direct: Route = {
  bridge: (alias, bin) => [...ssh(), ...mux(), ...ALIVE_OPTS, alias, bin, 'hostd', '--bridge'],
  probe: (alias, bin, config) => sshCmd(config, alias, `${bin} --version`),
  why: (alias) => `ssh to ${alias} and its hostd`,
  deploys: true,
  shell: true,
  forget: stopMux,
}

// From the hub: its member's hostd, with the hub's ssh_config, key and known_hosts.
// ponytail: the hub's DUCKDOCK_HOME at its default (~/.duckdock); pass the hub's home if one ever differs.
const hop = (alias: string) =>
  `ssh -F .duckdock/hub/ssh_config -T -o BatchMode=yes -o ConnectTimeout=10 ${quote(alias)}`
// Through the hub's own key on the member ('local': this machine is the hub). Its authorized_keys line runs only
// `hostd --bridge` (hub.ts setHub): a hostd connection and nothing else, so no deploy. hostd opens its
// terminals (term.attach; the human, 2026-12-02: the hub may).
export const viaHub = (hub: string): Route => ({
  bridge: (alias) =>
    hub === 'local'
      ? [...ssh(join(duckdockHome(), 'hub', 'ssh_config')), ...ALIVE_OPTS, '-T', alias]
      : [...ssh(), ...mux(), ...ALIVE_OPTS, hub, hop(alias)],
  probe: (alias, _, config) =>
    hub === 'local' ? `${hop(alias)} </dev/null` : `${sshCmd(config, hub, hop(alias))}${config ? '' : ' </dev/null'}`,
  why: (alias) => `${alias} through the hub ${hub === 'local' ? 'here' : hub}`,
  deploys: false,
  shell: false,
  mark: `#duckdock via=${hub}`,
  ...(hub !== 'local' && { forget: () => stopMux(hub) }),
})

// A hub's own way to its member: config, its ssh_config, names the member and its binary.
export const memberBridge = (config: string, alias: string) => {
  const bin = extra(blocks(readFileSync(config, 'utf8')).get(alias) ?? '', 'bin') ?? DEFAULT_BIN
  return [...ssh(config), ...ALIVE_OPTS, alias, bin, 'hostd', '--bridge']
}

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
