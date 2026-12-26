// A host's sandboxes on Docker: the port (SandboxEngine) and its one implementation, over the docker CLI, this host's or
// another host's over ssh. It owns the container, its network and the images; what goes into a sandbox and when it ends
// is sessions-sandbox.ts'. Docker's labels hold the record, no table of hostd's: `duckdock.host` (this hostd's id) is on
// all it makes, and it touches nothing without it.
//
// The isolation: gVisor on Linux (its own kernel, no KVM needed), Docker Desktop's VM on a Mac. No root, no capability,
// no mount, no docker socket, no variable of the host's. Each sandbox has a network of its own, with no address of the
// host's on it; egress.ts' proxy is the one way out.
import { createHash } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { isIP } from 'node:net'
import { networkInterfaces } from 'node:os'
import { join } from 'node:path'

import { ttlCache } from '../cache.ts'
import { asWorkspaceId } from '../ids.ts'
import { SANDBOX_RUNTIME } from '../install-cmd.ts'
import { HostError, type SandboxEngineState, type SandboxLimits, type WorkspaceId } from '../protocol.ts'
import { quote } from '../shell-words.ts'
import { EGRESS_DENY, EGRESS_PORT, EGRESS_SCRIPT } from './egress.ts'
import { exitOf, killGroup, runFile } from './proc.ts'

export const SANDBOX_DIR = '/work' // the workspace's files in a sandbox
const HOME = '/home/sandbox'
const USER = '1000:1000'
const EGRESS_IMAGE = 'node:26.13.0-alpine'
// docker's own config may name a proxy, with its password, and docker puts it into each new container: these say no.
const PROXIES = ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'FTP_PROXY', 'NO_PROXY']
const MIN_DOCKER = 28 // the first with gateway_mode isolated
const TAIL = 64 << 10
const CALL_MS = 60_000
const PULL_MS = 10 * 60_000

// workspace null: one that builds a layer.
export type SandboxBox = { name: string; workspace: WorkspaceId | null; image: string; up: boolean }
export type SandboxExec = { code: number | null; output: string; timedOut: boolean }
export type SandboxEngine = {
  url: string // HostSettings.sandbox.engine; '' this host's Docker
  state(refresh?: boolean): Promise<SandboxEngineState>
  boxes(): Promise<SandboxBox[]>
  stats(names: string[]): Promise<Map<string, { cpu: number; rss: number }>>
  // An image's labels; null: not on this engine.
  labels(image: string): Promise<Record<string, string> | null>
  // A sandbox from image (pulled where it is not there), running with no way out until up; workspace: null for one that
  // builds a layer.
  // dir: where the files lie in it, SANDBOX_DIR without it.
  create(name: string, image: string, workspace: WorkspaceId | null, l: SandboxLimits, dir?: string): Promise<void>
  // It runs, with the way out that network says. Its processes' env.
  up(name: string, l: SandboxLimits): Promise<Record<string, string>>
  down(name: string): Promise<void>
  remove(name: string): Promise<void>
  // Bytes free on the disk under it; null: no answer. It runs.
  room(name: string): Promise<number | null>
  commit(name: string, image: string, labels: Record<string, string>): Promise<void>
  // The images with this label pair go, but keep and those a sandbox still uses.
  prune(label: [string, string], keep: string): Promise<void>
  // All of this hostd's on the engine goes: containers, networks, images.
  clear(): Promise<void>
  // argv in it, as its user. Past ms all in it is killed: the sandbox stops, its files stay. keep: bytes of the output,
  // the last ones. dir: create's.
  exec(
    name: string,
    argv: string[],
    o: { env?: Record<string, string>; stdin?: Blob; ms: number; signal?: AbortSignal; keep?: number; dir?: string },
  ): Promise<SandboxExec>
}

export const sha = (...x: unknown[]) => createHash('sha256').update(JSON.stringify(x)).digest('hex').slice(0, 24)
export const words = (e: string) => e.trim().split('\n').at(-1) || 'no answer'

// id: this hostd's own; engine: '' this host's Docker, else HostSettings.sandbox.engine. home: its ssh socket's place.
// beside: a sandbox of a host's own code (lend-docker.ts): Docker's own runtime with no gVisor, images that are there
// already, and for its network the one of the container that beside names.
type EngineOf = { id: string; engine: string; home: string; beside?: (name: string) => string }
export function dockerEngine({ id, engine, home, beside }: EngineOf): SandboxEngine {
  const url = engine ? new URL(engine) : null
  const dir = join(home, 'sandbox')
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  // One connection for all calls: `docker -H ssh://` opens some for each, seconds long.
  const ssh = url && [
    'ssh',
    ...['BatchMode=yes', 'ConnectTimeout=10', 'ControlMaster=auto', `ControlPath=${join(dir, '%C')}`].flatMap((o) => [
      '-o',
      o,
    ]),
    ...['ControlPersist=600', 'ServerAliveInterval=15', 'ServerAliveCountMax=4'].flatMap((o) => ['-o', o]),
    '-C',
    ...(url.port ? ['-p', url.port] : []),
    `${url.username && `${decodeURIComponent(url.username)}@`}${url.hostname}`,
  ]
  const on = (argv: string[]) => (ssh ? [...ssh, argv.map(quote).join(' ')] : argv)
  const cli = (args: string[], ms = CALL_MS) => runFile(on(['docker', ...args]), { timeoutMs: ms })
  const docker = async (args: string[], ms?: number) => {
    const r = await cli(args, ms)
    if (r.code !== 0) throw new Error(`docker ${args[0]}: ${r.code === null ? 'no answer in time' : words(r.stderr)}`)
    return r.stdout.trim()
  }
  // What is there already, or gone already, is what was asked for.
  const quietly = async (args: string[], fine: RegExp) => {
    const r = await cli(args)
    if (r.code !== 0 && !fine.test(r.stderr)) throw new Error(`docker ${args[0]} ${args[1]}: ${words(r.stderr)}`)
  }
  const mine = `duckdock.host=${id}`
  const EGRESS = `duckdock-egress-${id}`
  const GONE = /no such|not found|is not connected|already in progress/i
  const USED = /no such|not found|conflict|is being used/i // a sandbox took the image meanwhile

  type Facts = SandboxEngineState & { cpus: number; vm: boolean }
  const facts = ttlCache<Promise<Facts>>(60_000, 1)
  const read = async (): Promise<Facts> => {
    const none = (error: string): Facts => ({ state: 'docker', error, cpus: 1, vm: false })
    if (!ssh && !Bun.which('docker')) return none('docker is not installed')
    const r = await cli([
      'info',
      '--format',
      '{{.ServerVersion}}\t{{.OperatingSystem}}\t{{.NCPU}}\t{{range $k, $v := .Runtimes}}{{$k}} {{end}}',
    ])
    const [version = '', os = '', cpus = '', runtimes = ''] = r.stdout.trim().split('\t')
    if (r.code !== 0 || !version) return none(r.code === null ? 'docker does not answer' : words(r.stderr))
    if (Number.parseInt(version) < MIN_DOCKER) return none(`Docker ${version} is too old: ${MIN_DOCKER} or newer`)
    const vm = os === 'Docker Desktop' || (!ssh && process.platform === 'darwin') // each Docker of a Mac runs in a VM
    const ready = !!beside || vm || runtimes.split(' ').includes(SANDBOX_RUNTIME)
    return { state: ready ? 'ready' : 'gvisor', version, cpus: Number(cpus) || 1, vm }
  }
  const known = async () => {
    const f = await facts.once('', false, read)
    if (f.state === 'ready') return f
    facts.delete('') // asked again: the human may have repaired it
    throw new HostError(
      'refused',
      f.state === 'gvisor'
        ? 'sandboxes need gVisor on this host: the human installs it in the host settings'
        : `no sandbox engine: ${f.error}`,
    )
  }
  const runtime = (f: Facts) => (beside || f.vm ? [] : ['--runtime', SANDBOX_RUNTIME])
  const caps = (l: SandboxLimits, f: Facts) => [
    ...['--memory', `${l.memory}g`, '--memory-swap', `${l.memory}g`],
    ...['--cpus', String(Math.min(l.cpus, f.cpus))],
  ]
  // Every way in is shut: capabilities, new privileges, root.
  const shut = (user: string) => ['--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--user', user]

  async function net(name: string) {
    await quietly(
      [
        ...['network', 'create', '--internal', '--label', mine],
        ...['-o', 'com.docker.network.bridge.gateway_mode_ipv4=isolated', name],
      ],
      /already exists/,
    )
  }
  const pull = async (image: string) => {
    if ((await cli(['image', 'inspect', image])).code !== 0) await docker(['pull', '-q', image], PULL_MS)
  }

  // The proxy, one for this hostd's sandboxes. Another script: a new one. The addresses of the engine's host go into
  // the one that runs: a new one would cut the commands under way from the network.
  const WANT = createHash('sha256').update(EGRESS_IMAGE).update(EGRESS_SCRIPT).digest('hex').slice(0, 16)
  // A sandbox and the proxy as they are now, and the host's addresses: all in one call, for over ssh each is most of a
  // second. A container that is not there is undefined.
  type Seen = { up: boolean; script: string; nets: Map<string, string> } // nets: its address on each
  const look = async (name: string) => {
    const f =
      '{{.Name}}\t{{.State.Running}}\t{{index .Config.Labels "duckdock.egress"}}\t{{range $k, $v := .NetworkSettings.Networks}}{{$k}}={{$v.IPAddress}} {{end}}'
    const read = 'docker inspect --type container -f "$1" "$2" "$3"; echo; '
    const r = await runFile(
      on(['sh', '-c', `${read}${ssh ? 'ip -o addr 2>/dev/null || ifconfig -a' : ':'}`, 'sh', f, name, EGRESS]),
      { timeoutMs: CALL_MS },
    )
    const seen = new Map<string, Seen>()
    const rest: string[] = []
    for (const l of r.stdout.split('\n')) {
      const [n = '', up, script = '', nets] = l.split('\t')
      if (nets === undefined) rest.push(l)
      else
        seen.set(n.replace(/^\//, ''), {
          up: up === 'true',
          script,
          nets: new Map(nets.split(' ').flatMap((x) => (x ? [x.split('=') as [string, string]] : []))),
        })
    }
    const all = ssh
      ? rest.flatMap((l) => l.split(/[\s/%]+/)).filter((x) => isIP(x))
      : Object.values(networkInterfaces()).flatMap((l) => l?.map((x) => x.address) ?? [])
    if (r.code !== 0 || !all.length) throw new Error(`docker inspect: ${words(r.stderr)}`)
    return { box: seen.get(name), egress: seen.get(EGRESS), deny: [...new Set(all)].sort().join('\n') }
  }
  let starting: Promise<void> | undefined
  let denied = '' // what the running proxy was told
  type Look = Awaited<ReturnType<typeof look>>
  const serves = (x: Look) => !!x.egress?.up && x.egress.script === WANT
  const egressUp = (name: string) =>
    (starting ??= (async () => {
      const now = await look(name), // again: another sandbox may have started it meanwhile
        { deny } = now
      if (!serves(now)) {
        denied = ''
        await pull(EGRESS_IMAGE)
        await quietly(['rm', '-f', EGRESS], GONE)
        // Docker's own runtime: gVisor sees no network that comes after its start, and this code is duckdock's.
        await docker([
          ...['run', '-d', '--name', EGRESS, '--label', mine, '--label', `duckdock.egress=${WANT}`],
          ...[...shut(USER), '--read-only', '--tmpfs', '/tmp:size=1m', '--memory', '256m', '--pids-limit', '256'],
          ...['--entrypoint', 'node', EGRESS_IMAGE, '-e', EGRESS_SCRIPT],
        ])
      }
      if (deny === denied) return
      const write = 'printf "%s\\n" "$1" >"$2.new" && mv "$2.new" "$2"'
      await docker(['exec', EGRESS, 'sh', '-c', write, 'sh', deny, EGRESS_DENY])
      denied = deny
    })().finally(() => (starting = undefined)))

  const self: SandboxEngine = {
    url: engine,
    async state(refresh) {
      const { state, version, error } = await facts.once('', refresh, read)
      if (state !== 'ready') facts.delete('')
      return { state, ...(version && { version }), ...(error && { error }) }
    },
    async boxes() {
      const out = await docker([
        ...['ps', '-a', '--filter', `label=${mine}`, '--filter', 'label=duckdock.image', '--format'],
        '{{.Names}}\t{{.Label "duckdock.workspace"}}\t{{.State}}\t{{.Label "duckdock.image"}}',
      ])
      return out
        .split('\n')
        .filter(Boolean)
        .map((l) => {
          const [name = '', workspace = '', state, image = ''] = l.split('\t')
          return { name, workspace: workspace ? asWorkspaceId(workspace) : null, image, up: state === 'running' }
        })
    },
    async stats(names) {
      if (!names.length) return new Map()
      const read = (l: string[]) =>
        cli(['stats', '--no-stream', '--format', '{{.Name}}\t{{.CPUPerc}}\t{{.MemUsage}}', ...l])
      let r = await read(names)
      if (r.code !== 0) {
        // One that went meanwhile fails it for all: again, with those that are there.
        const there = new Set((await self.boxes()).map((b) => b.name))
        const left = names.filter((n) => there.has(n))
        if (!left.length) return new Map()
        r = await read(left)
      }
      return new Map(
        r.stdout.split('\n').map((l) => {
          const [name = '', cpu = '', mem = ''] = l.split('\t')
          return [name, { cpu: Number.parseFloat(cpu) || 0, rss: bytesOf(mem) }]
        }),
      )
    },
    async labels(image) {
      const r = await cli([
        'image',
        'inspect',
        '-f',
        '{{range $k, $v := .Config.Labels}}{{$k}}\t{{$v}}\n{{end}}',
        image,
      ])
      if (r.code !== 0) return null
      return Object.fromEntries(
        r.stdout
          .split('\n')
          .filter((l) => l.includes('\t'))
          .map((l) => [l.slice(0, l.indexOf('\t')), l.slice(l.indexOf('\t') + 1)]),
      )
    },
    async create(name, image, workspace, l, dir = SANDBOX_DIR) {
      const f = await known()
      if (!beside) await pull(image)
      await self.remove(name)
      if (!beside) await net(name)
      try {
        await docker([
          ...['create', '--name', name, '--label', mine, '--label', `duckdock.image=${image}`],
          ...(workspace ? ['--label', `duckdock.workspace=${workspace}`] : []),
          ...[
            ...runtime(f),
            '--init',
            '--network',
            beside ? `container:${beside(name)}` : name,
            ...shut(USER),
            ...caps(l, f),
            '--pids-limit',
            '4096',
          ],
          ...PROXIES.flatMap((k) => ['-e', `${k}=`, '-e', `${k.toLowerCase()}=`]),
          ...['-w', '/', '-e', `HOME=${HOME}`, '--entrypoint', 'tail', image, '-f', '/dev/null'],
        ])
        await docker(['start', name])
        // Root of the sandbox, with no capability: it owns / there and no more.
        const mk = `mkdir -p ${quote(dir)} ${HOME} && chmod 777 ${quote(dir)} ${HOME}`
        await docker(['exec', '-u', '0', name, 'sh', '-c', mk])
      } catch (e) {
        await self.remove(name).catch(() => {})
        throw e
      }
    },
    async up(name, l) {
      const f = await known()
      if (beside) {
        await docker(['update', ...caps(l, f), name])
        await docker(['start', name])
        return {}
      }
      let now = await look(name)
      if (!now.box) throw new Error(`the sandbox ${name} is gone`)
      if (!now.box.up) {
        await net(name)
        // Docker may keep a network's name on a stopped container after the network went: the new one has another id.
        if (now.box.nets.size) await quietly(['network', 'disconnect', '-f', name, name], GONE)
        await quietly(['network', 'connect', name, name], /already exists/)
        await docker(['update', ...caps(l, f), name])
        await docker(['start', name])
      }
      if (!l.network) {
        if (now.egress?.nets.has(name)) await quietly(['network', 'disconnect', '-f', name, EGRESS], GONE)
        return {}
      }
      if (!serves(now) || now.deny !== denied || !now.egress?.nets.get(name)) {
        await egressUp(name)
        await quietly(['network', 'connect', name, EGRESS], /already exists/)
        now = await look(name)
      }
      // By address: a name of Docker's own DNS does not resolve under gVisor.
      const ip = now.egress?.nets.get(name)
      if (!ip) throw new Error('the way out of the sandbox did not start')
      const proxy = `http://${ip}:${EGRESS_PORT}`,
        local = 'localhost,127.0.0.1,::1'
      return {
        ...{ HTTP_PROXY: proxy, HTTPS_PROXY: proxy, NO_PROXY: local },
        ...{ http_proxy: proxy, https_proxy: proxy, no_proxy: local },
        NODE_USE_ENV_PROXY: '1', // Node's own fetch reads the proxy with it
      }
    },
    // Its network goes too: Docker has some thirty addresses' ranges for all of them.
    async down(name) {
      await quietly(['stop', '-t', '2', name], GONE)
      await quietly(['network', 'disconnect', '-f', name, EGRESS], GONE)
      await quietly(['network', 'disconnect', '-f', name, name], GONE)
      await quietly(['network', 'rm', name], GONE)
    },
    async remove(name) {
      await quietly(['rm', '-f', '-v', name], GONE)
      await quietly(['network', 'disconnect', '-f', name, EGRESS], GONE)
      await quietly(['network', 'rm', name], GONE)
    },
    async room(name) {
      const r = await cli(['exec', name, 'df', '-Pk', '/'])
      const free = Number(r.stdout.trim().split('\n').at(-1)?.split(/\s+/)[3])
      return r.code === 0 && Number.isFinite(free) ? free * 1024 : null
    },
    async commit(name, image, labels) {
      const change = Object.entries({ ...labels, 'duckdock.host': id }).flatMap(([k, v]) => [
        '--change',
        `LABEL ${k}=${JSON.stringify(v)}`,
      ])
      await docker(['commit', ...change, name, image], PULL_MS)
    },
    async prune([k, v], keep) {
      const out = await docker([
        ...['image', 'ls', '--filter', `label=${mine}`, '--filter', `label=${k}=${v}`],
        ...['--format', '{{.Repository}}:{{.Tag}}\t{{.ID}}'],
      ])
      const used = new Set((await self.boxes()).map((b) => b.image))
      for (const l of out.split('\n').filter(Boolean)) {
        const [name = '', hash = ''] = l.split('\t')
        if (name === keep || used.has(name)) continue
        await quietly(['image', 'rm', name.includes('<none>') ? hash : name], USED) // no name: another took its tag
      }
    },
    async clear() {
      const all = async (args: string[]) =>
        (await docker([...args, '--filter', `label=${mine}`])).split('\n').filter(Boolean)
      const boxes = await all(['ps', '-aq'])
      if (boxes.length) await quietly(['rm', '-f', '-v', ...boxes], GONE)
      for (const n of await all(['network', 'ls', '-q'])) await quietly(['network', 'rm', n], GONE)
      for (const i of await all(['image', 'ls', '-q'])) await quietly(['image', 'rm', '-f', i], USED)
    },
    async exec(name, argv, { env = {}, stdin, ms, signal, keep: most = TAIL, dir = SANDBOX_DIR }) {
      const p = Bun.spawn(
        on([
          ...['docker', 'exec', ...(stdin ? ['-i'] : []), '-w', dir],
          ...[...Object.entries(env).flatMap(([k, v]) => ['-e', `${k}=${v}`]), name, ...argv],
        ]),
        { stdin: stdin ?? 'ignore', stdout: 'pipe', stderr: 'pipe', detached: true },
      )
      const kept: Uint8Array[] = []
      let size = 0,
        timedOut = false
      const keep = async (s: ReadableStream<Uint8Array>) => {
        for await (const c of s) {
          kept.push(c)
          size += c.length
          while (size - kept[0]!.length >= most) size -= kept.shift()!.length
        }
      }
      // The client's end does not end what it started in there: the sandbox stops, and all in it. Awaited, so the next
      // up finds it stopped.
      let ended: Promise<unknown> | undefined
      const end = () =>
        void (ended ??= cli(['stop', '-t', '0', name])
          .catch(() => {})
          .finally(() => killGroup(p.pid, 'SIGKILL')))
      const timer = setTimeout(() => ((timedOut = true), end()), ms)
      signal?.addEventListener('abort', end, { once: true })
      if (signal?.aborted) end()
      try {
        const read = Promise.all([keep(p.stdout), keep(p.stderr)]).catch(() => {})
        const code = await exitOf(p)
        await ended
        await Promise.race([read, Bun.sleep(1000)]) // a child it left may hold the pipe
        const output = Buffer.concat(kept).subarray(-most).toString('utf8')
        return { code: timedOut || signal?.aborted ? null : code, output, timedOut }
      } finally {
        clearTimeout(timer)
        signal?.removeEventListener('abort', end)
      }
    },
  }
  return self
}

// `docker stats`' memory in use ("1.2GiB / 4GiB").
export function bytesOf(s: string) {
  const m = /^([\d.]+)\s*([KMGT]?)i?B/i.exec(s.trim())
  return m ? Math.round(Number(m[1]) * 1024 ** ' KMGT'.indexOf(m[2]!.toUpperCase() || ' ')) : 0
}
