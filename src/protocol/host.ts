// A host: its info, tools, agents' sign-in, load, processes, ports, terminals and its op queue. Free of zod and node imports: the app bundles it.
import { Duration } from '../lib/time.ts'
import type { HostGpu } from '../schema/external/external.ts'
import type { SessionId, WorkspaceId } from '../schema/params/params.ts'
import type { HostSettings, MachineId } from '../schema/settings.ts'
import { isAcpId, type AcpId, type AgentId, type AgentKind, type Tool } from './base.ts'
import type { ForgeAuth, ForgeKind } from './forge.ts'
import type { HubEpoch } from './hub.ts'
import type { ProgramSaid, ProgramStatus } from './osc-status.ts'
import type { ScreenAgents } from './screen.ts'
import type { Account, AccountPlan } from './usage.ts'

export interface HostInfo {
  version: string
  platform: string // e.g. "linux-x64"
  tools: Record<Tool, string | null> // version or null if missing
  pid: number
  busy: { sessions: number; scripts: number } // chats working, awaiting approval or with background work; running script processes
  home: string // the hostd user's home dir
  machine?: MachineId // its lasting id, as box.list gives it; absent: a hostd before 0.18.0, or its library does not read
  root?: true // hostd runs as root: claude refuses bypass there (rootBlocked)
  hub?: { name: string; connected: boolean; error?: string }[] // a hub's members (hub.set), as its connections stand
  hubSince?: number // with hub: when it last began connecting to them (a hub.set or hostd's start)
  member?: HubEpoch // the hub this host joined, and its epoch (HostSettings.hub)
  restored?: string // the archive.restore stamp this start took (hostd/archive/restore.ts takeRestore)
  trees?: true // a restore's projects or worktrees not all back yet: hostd tries again at its next start
}
export interface ToolStatus {
  path: string
  version: string | null
  // How it was installed, from where its path really lives (a Homebrew Cellar or Caskroom, a global node_modules);
  // absent: the vendor's installer, or unknown. tool.updates asks, and an update runs, the same way.
  // uv, archive: an agent over ACP alone; the catalog put the archive there.
  via?: { by: 'brew'; pkg: string; cask: boolean } | { by: 'npm' | 'uv'; pkg: string } | { by: 'archive' }
}
// An agent of the public ACP registry (agent.catalog). by: how this host installs it, null: it has no build for this
// host; version: the one an install gets; unverified: its download has no checksum, so the human hears of it first.
export interface CatalogAgent {
  id: AcpId
  name: string
  version: string
  by: 'npm' | 'uv' | 'archive' | null
  description?: string
  url?: string // https
  unverified?: true
}
export interface AgentAuth {
  auth: 'ok' | 'missing' | 'unknown'
  detail: string
  warning?: string // e.g. ANTHROPIC_API_KEY set while logged in with a subscription
  info?: [label: string, value: string][] // details table, from CLI output only (label: an i18n-free key, e.g. "email")
  lostLogin?: { at: number; info?: AgentAuth['info'] } // first observed loss of a previously confirmed login
  configFile?: string // the agent's own settings file on the host; opened in an editor, never read by hostd
  off?: true // the human turned it off on this host (HostSettings.agents.<agent>.off)
  policy?: LoginPolicy // what the agent's own config allows; absent: every way
}
// The sign-in ways an agent's own config allows on its host (codex's forced_login_method): only its sign-in (hostd's
// agent.login, its CLI's login, a device code) or only an API key; workspaces: the ones its sign-in must pick.
export interface LoginPolicy {
  only?: 'login' | 'key'
  workspaces?: string[]
}
const overAcp = (a: string) => a.startsWith('acp:')
// An agent the host lets start chats: not turned off in its settings, and one over ACP named there. hostd refuses
// session.create otherwise.
export const agentOn = (s: HostSettings | null | undefined, a: AgentId) => {
  const x = agentSettingsOf(s, a)
  return !x?.off && (!!x || !overAcp(a))
}
// An agent's own settings in a layer: the host's, or every host's (dock.json).
export const agentSettingsOf = <T>(s: { agents?: { [a in AgentId]?: T } } | null | undefined, a: AgentId) =>
  s?.agents?.[a]
export const agentOffText = (a: string) => `${a} is ${overAcp(a) ? 'not set up' : 'turned off'} on this host`
// One plan limit window. label: "5h", "week", "5h:<scope>", "week:<scope>", else "<n>h" / "<n>d" / the provider's name.
export interface UsageWindow {
  label: string
  usedPercent: number | null
  resetsAt: number | null // ms
  status?: 'ok' | 'warning' | 'rejected'
}
// What an agent's account reports about plan limits and balance (agent.usage). No model call makes it.
export interface AgentUsage {
  // id: the account's (Account.id), so a client tells one account seen from two hosts; plan: its name ("Ultra");
  // hidden: the human hid it on the accounts page (HostSettings.accounts).
  account?: {
    id?: string
    plan?: string
    email?: string
    name?: string
    kind: Account['kind']
    hidden?: true
  } & AccountPlan
  windows: UsageWindow[]
  credits?: {
    balance?: string
    used?: number
    limit?: number | null
    currency?: string
    unlimited?: boolean
    source: 'codex' | 'claude extra usage' | 'openrouter' | 'antigravity'
  }
  // An API key's USD on this host from hostd's usage rows, over the last 24 h and 30 days (rolling: hostd does not
  // know the client's tz); unpriced: a row of the 30 days has no cost.
  spent?: { day: number; month: number; unpriced: boolean }
  fetchedAt: number
  live?: boolean // the last update came from a running chat's event
  error?: string // secrets redacted
}
export interface HostStatus {
  tools: Record<Tool, ToolStatus | null>
  agents: Record<AgentKind, AgentAuth>
  // The agents over ACP that the host's settings name; null: the command is not there. version null: unknown, as where
  // the command only launches the agent (npx).
  acp: Partial<Record<AcpId, ToolStatus | null>>
  forges: Partial<Record<ForgeKind, ForgeAuth>> // each forge whose port has a CLI
}
// A tool's or an agent's state there; undefined: an agent over ACP that its settings do not name.
export const toolOn = (st: HostStatus, x: Tool | AcpId) => (isAcpId(x) ? st.acp[x] : st.tools[x])
// Live host CPU, memory and GPU load alongside duckdock's own tree share.
export interface HostLoad {
  cpus: number
  cpuModel: string
  cpuSpeed: number // MHz (0 if unknown)
  cpuUsage: number // 0..1 overall host CPU utilization since the previous sample
  ownCpu: number // 0..1 duckdock process tree CPU share
  memTotal: number // bytes
  memAvailable: number // bytes the system can give without swapping (Linux MemAvailable; macOS free + inactive + speculative)
  ownMem: number // bytes (duckdock process tree RSS)
  gpu: HostGpu | null // Linux with nvidia-smi only; its GPUs as one: model "2 × A100", util their mean, memory summed
  // Each absent when hostd cannot read it.
  disks?: HostDisk[] // local file systems, / first
  io?: { read: number; write: number } // bytes/s since the previous sample, over the physical disks
  net?: { rx: number; tx: number } // bytes/s since the previous sample, over the physical interfaces
}
export interface HostDisk {
  mount: string
  total: number // bytes, without those kept for root
  free: number // bytes a process without root can write
}
export const LOAD_HISTORY = 30 // load samples hostd keeps: a spark's points
export const LOAD_EVERY_MS = 2000 // while a client shows them
export const LOAD_IDLE_MS = 10_000 // while one is connected and shows none
// The machine hostd runs on; hist: hostd's last LOAD_HISTORY loads, oldest first, sampled while a client asks for them
// (host.load). The load notification carries each next one.
export interface HostSystem extends HostLoad {
  hist: HostLoad[]
  hostname: string
  os: string // "Ubuntu 24.04.1 LTS", "macOS 26.1"
  kernel: string
  arch: string
  uptimeS: number
  ips: { iface: string; address: string }[] // non-loopback, IPv4 first
  hostd: { version: string; pid: number; startedAt: number }
}
export type { HostGpu } from '../schema/external/external.ts'
// One process of hostd's tree. cpu: % of the whole host (0..100, normalized by cores): Linux since the previous
// sample, macOS ps's recent average; session, script: what started a root.
export interface HostProc {
  pid: number
  ppid: number
  name: string // the command's basename
  cpu: number
  rss: number // bytes
  session?: SessionId // the chat whose agent this process is (an agent's root process only)
  script?: { workspace: WorkspaceId; name: string } // a workspace script
}
// hostd and its descendants by ppid, hostd first, alongside the host's live load.
export interface HostProcs {
  procs: HostProc[]
  load: HostLoad
  hist: HostLoad[] // as HostSystem's
}
// A TCP port a process of a workspace listens on (host.ports): the process's cwd is in the workspace's dir. script: a
// workspace script started it, session: a chat's agent; neither: the human's own (a terminal). v6: it listens on ::1
// alone, so its link is http://[::1]:port.
export interface WorkspacePort {
  workspace: WorkspaceId
  port: number
  name: string // the process's command
  pid: number
  v6?: true
  script?: string
  session?: SessionId
}
// A terminal (host.terms) of a workspace, or of the host itself, in the home folder (no workspace): it runs in duckdock's
// tmux server on the host, whichever client shows it. n: its number there. name: the program that runs in it, with its
// first argument if that is a plain word; busy: not a shell at its prompt. at: its last output, a redraw after a resize
// too, by hostd's clock in whole minutes (a printing program's list stays equal). id: its own for as long as it runs, in
// whichever place (term.move); a number is another terminal's once it is free. label: the human's name for it. dir: the
// folder its program is in. id and dir: none from a hostd before 0.18.0.
// box: it runs in a container, of that host if not of this one; none from a hostd before 0.18.0.
// agent: the chat whose agent types in it (term.give), till the human types there; none from a hostd before 0.18.0.
export interface HostTerm {
  workspace?: WorkspaceId
  n: number
  id?: string
  label?: string
  dir?: string
  name: string
  busy: boolean
  at: number
  status?: ProgramStatus // its program's own word on its state (OSC 7501); working and blocked only while it runs
  call?: ProgramSaid['call'] // by status, or by a notification; none from a hostd before 0.18.0
  agent?: SessionId
  box?: { sandbox: boolean; host?: string }
}
// A terminal as an agent's tools name it (rpc/host.ts term.agent_*). name: the human's for it, else its program's.
export type AgentTerm = Pick<HostTerm, 'name' | 'busy' | 'status' | 'dir'> & { id: string; mine: boolean }
// What this host's chats may do in the terminals of their workspace (HostSettings.terms). act: start one, and type in
// those and in the ones the human gave them.
export const termAgents = (s: HostSettings['terms']): ScreenAgents => s?.agents ?? 'off'
export const TERM_READ_MAX = 2000 // lines a term_read gives at most
export const TERM_WAIT_MAX = 50 // seconds a term_wait takes at most: an agent's MCP client gives up at 60
// Commit signing as the host's git config sets it outside any repo: commit.gpgsign, gpg.format (default openpgp),
// user.signingkey (null: git picks the key itself).
export interface GitSigning {
  on: boolean
  format: string
  key: string | null
}

export const TERMINAL_MS = 30 * Duration.Minute // a terminal run's hold on its host's queue at most (tool.terminal)
// One op of a host's queue. password: a hidden run stopped at sudo's password (SUDO_EXIT); the human's terminal run
// is a new op (tool.terminal). terminal: that run, holding the queue till the human's terminal ends it. missing: it
// exited 0, and the tool is still not found. code: its exit, -1 when it could not start or was killed. at: its last
// state change, hostd's clock.
export type HostOp = {
  key: string
  kind: 'install' | 'update' | 'kit'
  tool?: Tool | 'gvisor' | 'apple-container' | AcpId // the containers' (install-cmd.ts)
  kit?: string
  state: 'queued' | 'running' | 'terminal' | 'ok' | 'failed' | 'missing' | 'password'
  code?: number
  at: number
}
// An op past its run: hostd drops it on host.opDrop, a client toasts it once.
export const OP_DONE: ReadonlySet<HostOp['state']> = new Set(['ok', 'failed', 'missing', 'password'])
