// The containers that chats run commands in (hostd/sessions-box.ts), on the chat's own host or on another one. The agent
// itself stays on the chat's host. A command on another host has its processor, memory and disk alone: the network,
// names and logins stay the chat's host's. A sandbox is for code that nobody trusts: the project's files and the public
// internet, nothing else. Free of zod and node imports.
import type { WorkspaceId } from '../params-schema.ts'
import type { BoxChoice, BoxSettings, MachineId, PeerHost } from '../settings-schema.ts'
import type { PoolRoom, PoolRun } from './pool.ts'

// What a project that names no image gets: git, a compiler, Python, Node and npm.
export const BOX_IMAGE = 'node:26.13.0-trixie'

// What a host's Docker can do. gvisor: it runs commands, but no sandbox: the runtime that isolates is not there; docker:
// no Docker, or it does not answer (error says why). kind: Apple's container in Docker's place. apple: whether it is
// installed; absent: this host cannot run it, or a hostd before 0.16.0.
export type BoxEngineState = {
  state: 'ready' | 'gvisor' | 'docker'
  version?: string
  error?: string
  kind?: 'apple'
  apple?: boolean
}

// HostSettings.box's values where the human set none: three quarters of Docker's memory (GB), all its cores but one.
type BoxLimits = Required<Omit<BoxSettings, 'auto' | 'apple' | 'give'>>
export const boxLimits = (s: BoxSettings | undefined, docker: { memory: number; cpus: number }): BoxLimits => ({
  memory: s?.memory ?? Math.max(1, Math.floor(docker.memory * 0.75)),
  cpus: s?.cpus ?? Math.max(1, docker.cpus - 1),
  max: s?.max ?? 2,
  battery: s?.battery ?? false,
  keepDays: s?.keepDays ?? 1,
  network: s?.network ?? true,
})

// Whether a chat's own shell gives its heavy commands to the pool. auto: a chat of before 0.16.0. A sandbox in the pool
// runs only what box_run brings.
export const onPool = (b: BoxChoice | undefined) => !b?.sandbox && !!(b?.pool || b?.auto)

// A container on this host. machine: the host whose chat it is for, none: this one's own. name: that host's word for it.
// from: the host's name. project: the project and the workspace, as the human sees them there. at: its last use. disk:
// bytes. build: it makes an image that the project's next sandboxes start with; idle: it is up with no command; stopped:
// its files stay, it takes no processor or memory.
export type BoxRow = {
  machine?: MachineId
  name: string
  from: string
  project: string
  workspace?: WorkspaceId // this host's own
  sandbox: boolean
  state: 'run' | 'build' | 'idle' | 'stopped'
  at: number
  disk: number
  cpu: number
  rss: number
}
// Who gave this host a list of the pool's others, and when it last did. by: its id (box.pool). hosts: how many are in it.
export type PoolGiver = { by: string; name: string; at: number; hosts: number }
// A host as the others name it, its Docker and its containers. from: the hosts whose chats may run commands here.
export type BoxList = {
  machine: MachineId
  hostname: string
  engine: BoxEngineState
  limits: BoxLimits
  from: PeerHost[]
  boxes: BoxRow[]
  auto?: true // its chats can be on «Auto»; absent: a hostd before 0.15.0
  // The other hosts of the pool, none while it is off. give: this one takes the pool's commands. Absent: before 0.16.0.
  // by: who let them in. room, runs: while it is on: what this host has for one more command, and the pool's that run here. more: how many
  // usual ones fit beside them; absent: none ran since hostd's start.
  pool?: { hosts: PeerHost[]; by?: PoolGiver[]; give: boolean; room?: PoolRoom; runs?: PoolRun[]; more?: number }
}

// What a command in a container did. preparing, waiting: it did not run; waiting: others hold every place, or this
// container. host: where it ran. ms: files: what went before the command. taken: the files that take brought; refused:
// why others did not; held: files that are not there as they are here, for their names say a secret. anew: the sandbox took
// the place of one that is lost, with what its commands had changed but for missed.
export type BoxRun =
  | { state: 'preparing' | 'waiting' | 'running' | 'stopped'; code: null; output: '' }
  | {
      state: 'done' | 'timeout' | 'stopped'
      host: string
      sandbox: boolean
      code: number | null
      output: string
      ms: { command: number; files: number }
      taken?: string[]
      refused?: string[]
      held?: string[]
      anew?: { missed?: string[] }
      ago?: number // ms since it began: an answer kept from an earlier call
    }
// BoxRun.host where that is the chat's own.
export const THIS_HOST = 'this host'
// The first line of box_run's answer, which the agent reads and the chat's row shows (client/steps.ts).
const secs = (ms: number) => Math.round(ms / 1000)
export const boxHead = (r: Extract<BoxRun, { host: string }>) =>
  `${r.state === 'done' ? `Exit code ${r.code}` : r.state === 'timeout' ? 'Stopped at its timeout, with all that ran there,' : 'Stopped'} ${r.sandbox ? 'in a sandbox ' : ''}on ${r.host}. Command ${secs(r.ms.command)} s, files ${secs(r.ms.files)} s. Files taken: ${r.taken?.length ?? 0}.`
export function readBoxHead(text: string) {
  const m =
    /^(?:Exit code \d+|Stopped[^.]*?) (in a sandbox )?on (.+)\. Command (\d+) s, files (\d+) s\. Files taken: (\d+)\.$/m.exec(
      text,
    )
  return (
    m && {
      sandbox: !!m[1],
      host: m[2] === THIS_HOST ? undefined : m[2],
      command: Number(m[3]),
      files: Number(m[4]),
      taken: Number(m[5]),
    }
  )
}
