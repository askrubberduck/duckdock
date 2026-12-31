// Kits, the vault, marketplaces and host kits. Free of zod and node imports: the app bundles it.
import { Duration } from '../lib/time.ts'
import type { KitManifest } from '../schema/kit.ts'
import type { GroupId } from '../schema/settings.ts'
import type { AgentKind } from './base.ts'

// A kit path's part: a skill is its dir, the rest their files.
export const kitPartOf = (path: string) => (path.startsWith('skills/') ? path.split('/').slice(0, 2).join('/') : path)
export const KIT_LOG = 256 << 10
// A log's last n characters, from a line's start unless one line is longer than that (kit.log's tail; hostd, the mock).
export const logTail = (s: string, n = s.length) => {
  if (s.length <= n) return s
  const cut = s.slice(-n - 1)
  return cut.slice(Math.max(1, cut.slice(0, -1).indexOf('\n') + 1))
}
export const VAULT_FILE = 1 << 20
// A vault entry. A secret by its name, a file by its path under the host's home (~/…) and mode; sha256: its value's or
// data's, to tell a host's copy from it. groups: those whose hosts get it (protocol/groups.ts onGroup; [] none).
export type VaultEntry = {
  id: string
  kind: 'secret' | 'file'
  name: string // the secret's name, or the file's path (~/…)
  mode?: 0o600 | 0o644
  size?: number
  sha256: string
  groups: GroupId[]
  at: number
}
// sha256 '' none there; 'other' something not a file, or a path refused (a link on its way); a secret's is the
// shared layer's. own: the host's own value acts (no hash of it leaves the host). ours: the sha256 the vault put; mode: the file's now.
export type VaultHostState = {
  secrets: Record<string, { sha256: string; own?: true }>
  files: Record<string, { sha256: string; ours?: string; mode?: number; kept?: true }>
  owned: { secrets: string[]; files: string[] }
}
// What a kit version may run, as the approval shows it: its tools, its install.sh text, its MCP servers, its plugins.
export type KitExec = {
  version: string
  exec: string
  pkg: { name: string; cmd?: string }[]
  npm: { name: string; cmd?: string }[]
  bin: { name: string; url: string; path?: string; sha256: Record<string, string> }[]
  install: string | null
  mcp: Record<string, { command: string; args?: string[]; repos: string[]; env?: Record<string, string> }>
  plugins: NonNullable<KitManifest['plugins']>
  // its setup items and what they pull in, each with the human's install and its setup
  items: { name: string; install?: string; setup?: string }[]
}
// The folder's version (to) against the ready one (from; none: never approved), and its files that changed.
export type KitReview = {
  name: string
  from: KitExec | null
  to: KitExec
  files: { added: string[]; removed: string[]; changed: string[] }
}
// A kit as a host's page names it: its file's name, and the name the human gave it.
export type KitRef = { name: string; title?: string }
// A library kit's files (its kit.toml among them) and its MCP servers, for its editor. tools, install: what it runs,
// shown, changed in a shell only (duckdock kit open).
export type KitShow = {
  version: string
  files: { path: string; size: number }[]
  mcp: string[]
  tools: string[]
  manifest: Pick<KitManifest, 'tools' | 'plugins' | 'commands'> // its [tools], [[plugins]] and [commands] whole: the editor saves them back
}
// A kit's tool on a host. queued: its run waits for the tools before it; password: its install needs an admin's
// password (argv: its run in a terminal there); conflict: a file not the kit's has its place (~/.local/bin).
// at: its install's start (ms); ms: that install's time, once it ended. Both only for a tool this hostd ran.
// An item's name is its id (kits/setup-kit.ts): its install and its setup are one state. A plugin's name is
// plugin@marketplace, agent the agent whose CLI installs it. why: a failed install's cause, one line.
export type KitTool = {
  kind: 'pkg' | 'npm' | 'bin' | 'plugin' | 'item'
  name: string
  agent?: AgentKind
  state: 'ok' | 'missing' | 'queued' | 'running' | 'asks' | 'failed' | 'password' | 'conflict'
  argv?: string[]
  at?: number
  ms?: number
  ask?: KitAsk
  why?: string
}
// A skill's, agent's or command's name in a kit.
export const KIT_PART = /^[A-Za-z0-9][\w.-]{0,63}$/
// A run that waits for an answer (hostd/kits/run.ts runs installs in a pty): alive, its output still for ASK_IDLE ms
// and its last line not ended. text: its last lines, redacted; at: since when it waits. kit.answer sends the answer;
// past ASK_MS it fails.
export type KitAsk = { text: string; at: number }
export const ASK_IDLE = 3000
export const ASK_MS = 30 * Duration.Minute
// Its install.sh here: unknown: hostd stopped while it ran, and it does not run it again by itself. at: its start while
// it runs, else its end. step: the setup item it runs now (install.sh's `@@duckdock step <id>` lines); n of of: how many
// of its text's items it has begun (kits/kit.ts scriptSteps), none before the first. ms, why: an ended run's time and a
// failed one's cause, one line; a run that an earlier build kept has neither.
export type KitScript = {
  state: 'running' | 'asks' | 'ok' | 'failed' | 'unknown'
  code?: number | null
  at: number
  step?: string
  n?: number
  of?: number
  ms?: number
  why?: string
  ask?: KitAsk
}
// A kit's tool or install.sh that waits its turn, runs or asks: its run has not ended.
export const KIT_BUSY: ReadonlySet<KitTool['state'] | KitScript['state']> = new Set(['queued', 'running', 'asks'])
// A kit's parts by count (instructions: lines).
export type KitParts = { skills: number; agents: number; commands: number; bots?: number; instructions: number }
// A kit's [tools] by kind, their names (a bin's: its command; items: setup items' ids).
export type KitTools = { pkg?: string[]; npm?: string[]; bin?: string[]; items?: string[]; plugin?: string[] }
// A plugin marketplace as a host reads it for the kit editor (hostd/kits/marketplaces.ts). connected: the agent's CLI has
// it here; source: where it comes from (null: it comes with the agent). plugins: null till read (a marketplace not
// connected, kit.marketplace reads it); a plugin's skills: the skill dirs of a plugin in the marketplace's own repo
// ([] when it lives elsewhere: it goes by reference only). error: why it could not be read.
export type MarketPlugin = { name: string; description?: string; skills: string[]; installed: boolean }
export type Marketplace = {
  name: string
  source: string | null
  connected: boolean
  plugins: MarketPlugin[] | null
  error?: string
}
// A library's kit. groups: those whose hosts get it (protocol/groups.ts onGroup; [] none). missing: in kits.json, its
// file gone from the folder (hosts keep theirs, a new host gets none). exec: what its version may run (src/kits/kit.ts execOf); '' none. tools: the [tools] names of the version
// hosts get (ready) by kind, a kind only when it lists some (src/kits/kit.ts kitTools); none with no ready version.
// install.sh's own installs are not in it. script: the ready version has an install.sh.
export type LibraryKit = {
  name: string
  title?: string
  description?: string
  version: string
  exec: string
  agents: AgentKind[]
  secrets: string[]
  parts: KitParts
  tools?: KitTools
  install?: true
  groups: GroupId[]
  missing?: true
  ready?: { version: string; exec: string } // the version hosts get: approved, or one that runs nothing
  approve?: true // the folder's version runs something not approved yet, or an agent made it
}
// A path the kit would write and did not. reason: edited (its file, changed since), foreign (a file not the kit's),
// link (a link on its way), error (it could not be written or removed). disk, kit: their sha256 ('' none: the kit drops it).
// Another kit's path is no conflict: HostKit.shared counts it.
export type KitConflict = {
  path: string
  reason: 'edited' | 'foreign' | 'link' | 'error'
  disk: string
  kit: string
}
// A kit on a host. shared: its paths another kit has here, by that kit (it gives way; it takes them once that kit lets
// them go). skipped: its agents turned off here (their part not placed); redo: placed for another set of
// agents than this host's now (kit-sync applies it again); missingSecrets: those it names that this host lacks.
export type HostKit = {
  name: string
  version: string
  exec: string
  files: number
  conflicts: KitConflict[]
  shared: { kit: string; files: number }[]
  skipped: AgentKind[]
  missingSecrets: string[]
  instructions: boolean
  at: number
  redo?: true
  tools: KitTool[]
  script?: KitScript
}
