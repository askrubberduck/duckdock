// The containers that this host runs commands in, on its own Docker, for one owner: this hostd's own chats, or another
// host (box-serve.ts). Two containers each: the one of the commands, and one beside it that holds the relay (box-net.ts).
// Docker gives neither a way out: with nobody on the other end of the relay there is no network. Each container, network
// and image has the owner's id in its name and on its label, so an owner reaches its own alone.
//
// A sandbox is for code that nobody trusts: gVisor on Linux (its own kernel, no KVM needed), Docker Desktop's VM on a Mac,
// and a network between the two containers alone. gVisor has a network of its own, so nothing can share it. Without it
// the commands' container shares the relay's network: so its localhost can be the source's. Neither has root, a
// capability, a mount, the docker socket or a variable of the host's.
import { createHash } from 'node:crypto'

import { ttlCache } from '../cache.ts'
import { SANDBOX_RUNTIME } from '../install-cmd.ts'
import type { ImageParts } from '../params-box-schema.ts'
import { ALIVE, type BoxEngineState, HostError } from '../protocol.ts'
import { NET_ADD, NET_BASE } from './box-net.ts'
import RELAY from './box-relay.py' with { type: 'text' }
import { type BoxUse, measured, readUse } from './box-use.ts'
import { imageTar } from './image-pull.ts'
import { turns } from './in-turn.ts'
import { exitOf, killGroup, pipeWrite, runFile } from './proc.ts'
import { type End, programEnd, through } from './splice.ts'

const HOME = '/home/sandbox'
const USER = '1000:1000'
// docker's own config may name a proxy, with its password, and docker puts it into each new container: these say no.
const PROXIES = ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'FTP_PROXY', 'NO_PROXY']
const MIN_DOCKER = 28 // the first with gateway_mode isolated
const NETS = 128 // of 1024 addresses each in 198.18.0.0/15, a range that is nobody's
const TAIL = 64 << 10
const CALL_MS = 60_000
const LONG_MS = 10 * 60_000

export type Box = { name: string; up: boolean }
// use: what it took, where its container tells it.
export type BoxExec = { code: number | null; output: string; timedOut: boolean; use?: BoxUse }
type ExecOpts = {
  env?: Record<string, string>
  stdin?: Blob
  ms: number
  signal?: AbortSignal
  dir: string
}
// memory: GB
type Size = { memory: number; cpus: number }
// What a create waits for: the image, the base of the network's image, or its making.
export type BoxNeed = 'image' | 'base' | 'net'
export type BoxEngine = {
  // cpus, memory (GB): Docker's own, once it answers
  state(refresh?: boolean): Promise<BoxEngineState & { cpus: number; memory: number }>
  arch(): Promise<string>
  boxes(): Promise<Box[]>
  stats(names: string[]): Promise<Map<string, { cpu: number; rss: number }>>
  disk(): Promise<Map<string, number>> // bytes that each one takes past its image
  // An image of the owner's own, by the name that it has for it: its labels, or null.
  labels(image: string): Promise<Record<string, string> | null>
  need(image: string): Promise<BoxNeed | undefined>
  load(image: string, p: ImageParts, take: (n: number) => AsyncIterable<Uint8Array>): Promise<void>
  netImage(source: End): Promise<void>
  online(name: string): boolean // its network is there
  // Its network is source's until either goes; then it stops.
  net(name: string, source: End): Promise<void>
  // dir: where the files lie in it
  create(name: string, image: string, l: Size, o: { dir: string; sandbox: boolean }): Promise<void>
  up(name: string, l: Size): Promise<void>
  down(name: string): Promise<void>
  remove(name: string): Promise<void>
  // Bytes free on the disk under it; null: no answer. It runs.
  room(name: string): Promise<number | null>
  commit(name: string, image: string, labels: Record<string, string>): Promise<void>
  // The images with this label pair go, but keep and those that a container still uses.
  prune(label: [string, string], keep: string): Promise<void>
  // All of the owner's goes: containers, networks, images.
  clear(): Promise<void>
  // argv in it, as its user. Past ms all in it is killed: it stops, its files stay. Its output: the last
  // bytes.
  exec(name: string, argv: string[], o: ExecOpts): Promise<BoxExec>
  // What argv writes goes to the source; a failure cuts the stream.
  out(name: string, argv: string[], dir: string, stdin: string, source: End): Promise<void>
}

export const sha = (...x: unknown[]) => createHash('sha256').update(JSON.stringify(x)).digest('hex').slice(0, 24)
const words = (e: string) => e.trim().split('\n').at(-1) || 'no answer'

// pulls: this Docker gets the images itself; else the source brings them (box-ask.ts).
export function boxDocker({ id, pulls }: { id: string; pulls: boolean }): BoxEngine {
  const repo = `duckdock-${id}`
  const box = (n: string) => `${repo}-${n}`,
    mineOf = (n: string) => n.slice(repo.length + 1),
    beside = (n: string) => `${box(n)}-net`,
    tag = (image: string) => `${repo}:${sha(image)}`
  const NET = tag(['net', NET_BASE, ...NET_ADD].join(' '))
  const mine = `duckdock.host=${id}`
  const cli = (args: string[], ms = CALL_MS) => runFile(['docker', ...args], { timeoutMs: ms })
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
  const lines = async (args: string[]) => (await docker(args)).split('\n').filter(Boolean)
  const GONE = /no such|not found|is not connected|already in progress/i
  const USED = /no such|not found|conflict|is being used/i // a container took the image meanwhile

  type Facts = Awaited<ReturnType<BoxEngine['state']>> & { vm: boolean }
  const facts = ttlCache<Promise<Facts>>(60_000, 1)
  const read = async (): Promise<Facts> => {
    const none = (error: string): Facts => ({ state: 'docker', error, cpus: 0, memory: 0, vm: false })
    if (!Bun.which('docker')) return none('docker is not installed')
    const r = await cli([
      'info',
      '--format',
      '{{.ServerVersion}}\t{{.OperatingSystem}}\t{{.NCPU}}\t{{.MemTotal}}\t{{range $k, $v := .Runtimes}}{{$k}} {{end}}',
    ])
    const [version = '', os = '', cpus = '', memory = '', runtimes = ''] = r.stdout.trim().split('\t')
    if (r.code !== 0 || !version) return none(r.code === null ? 'docker does not answer' : words(r.stderr))
    if (Number.parseInt(version) < MIN_DOCKER) return none(`Docker ${version} is too old: ${MIN_DOCKER} or newer`)
    const vm = os === 'Docker Desktop' || process.platform === 'darwin' // each Docker of a Mac runs in a VM
    const state = vm || runtimes.split(' ').includes(SANDBOX_RUNTIME) ? 'ready' : 'gvisor'
    return { state, version, cpus: Number(cpus) || 1, memory: Math.floor(Number(memory) / 2 ** 30) || 1, vm }
  }
  const known = async (sandbox: boolean) => {
    const f = await facts.once('', false, read)
    if (f.state === 'ready' || (f.state === 'gvisor' && !sandbox)) return f
    facts.delete('') // asked again: the human may have repaired it
    throw new HostError(
      'refused',
      f.state === 'gvisor'
        ? 'a sandbox needs gVisor on that host: the human installs it in the host settings'
        : `Docker does not work on that host: ${f.error}`,
    )
  }
  const caps = (l: Size, f: Facts) => [
    ...['--memory', `${l.memory}g`, '--memory-swap', `${l.memory}g`],
    ...['--cpus', String(Math.min(l.cpus, f.cpus))],
  ]
  const has = async (image: string) => (await cli(['image', 'inspect', image])).code === 0

  // A network of the two containers alone. Its first three numbers: the relay is .2, Docker takes the rest of that part
  // for the other one, and the relay gives the addresses past it to names.
  async function network(name: string) {
    const first = Number.parseInt(sha(name).slice(0, 6), 16)
    for (let i = 0; i < NETS; i++) {
      const n = (first + i) % NETS,
        base = `198.${18 + (n >> 6)}.${(n & 63) * 4}`
      const r = await cli([
        ...['network', 'create', '--internal', '--label', mine],
        ...['--subnet', `${base}.0/22`, '--ip-range', `${base}.0/24`],
        ...['-o', 'com.docker.network.bridge.gateway_mode_ipv4=isolated', name],
      ])
      if (r.code === 0) return base
      if (!/overlap/i.test(r.stderr)) throw new Error(`docker network create: ${words(r.stderr)}`)
    }
    throw new Error('docker network create: no free addresses')
  }
  // Its root sets the rules of its own network, and no more. base: a sandbox's network. No search domain: Docker would
  // give this host's to the commands too, and the source adds its own as it resolves.
  const netBox = (name: string, image: string, on: { network: string; base: string } | null) =>
    docker([
      ...['run', '-d', '--name', name, '--label', mine, '--label', `duckdock.base=${on?.base ?? ''}`, '--init'],
      ...(on
        ? ['--network', on.network, '--ip', `${on.base}.2`]
        : ['--network', 'none', '--dns', '127.0.0.1', '--dns-search', '.']),
      ...['--cap-drop', 'ALL', '--cap-add', 'NET_ADMIN', '--cap-add', 'NET_BIND_SERVICE'],
      ...['--security-opt', 'no-new-privileges', '--memory', '256m', '--pids-limit', '256'],
      ...['--entrypoint', 'tail', image, '-f', '/dev/null'],
    ])
  const netOf = async (name: string) => {
    const f = '{{.State.Running}}\t{{index .Config.Labels "duckdock.base"}}'
    const [up, base = ''] = (await docker(['inspect', '--type', 'container', '-f', f, beside(name)])).split('\t')
    return { up: up === 'true', base }
  }

  const netMaker = `${repo}-net-image`
  // By container, a relay that failed, or the making of the network's image: the next ask for it says why.
  const failed = new Map<string, Error>()
  const why = (name: string) => {
    const e = failed.get(name)
    failed.delete(name)
    if (e) throw e
  }
  // The relay in a container, joined to the source, until either goes; false: a newer one took its place.
  const relays = new Map<string, End>()
  async function relay(name: string, mode: string[], source: End) {
    relays.get(name)?.kill()
    const p = Bun.spawn(
      [
        'docker',
        'exec',
        '-i',
        name,
        'python3',
        '-u',
        '-c',
        RELAY,
        mode[0]!,
        String(ALIVE.pingMs / 1000),
        ...mode.slice(1),
      ],
      { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' },
    )
    const e = programEnd(p),
      said = new Response(p.stderr).text()
    relays.set(name, e)
    void exitOf(p).then(source.kill)
    await through(source, e)
    const text = (await exitOf(p)) && (await said).trim() // killed, it says nothing
    if (text) failed.set(name, new Error(`the container's network did not start: ${words(text)}`))
    return relays.get(name) === e && relays.delete(name)
  }
  const cutNet = (name: string) => relays.get(name)?.kill()

  // A command that its source left still stops its container for a moment: what comes next for it waits.
  const running = new Map<string, Promise<unknown>>()
  const inTurn = turns<string>() // a change of a container
  const stopBox = (name: string) => quietly(['stop', '-t', '2', name], GONE)
  const removeNow = async (name: string) => {
    failed.delete(beside(name))
    cutNet(beside(name))
    await quietly(['rm', '-f', '-v', box(name), beside(name)], GONE)
    await quietly(['network', 'rm', box(name)], GONE)
  }

  const self: BoxEngine = {
    async state(refresh) {
      const { vm: _, ...f } = await facts.once('', refresh, read)
      if (f.state !== 'ready') facts.delete('')
      return f
    },
    arch: () => docker(['version', '--format', '{{.Server.Arch}}']),
    async boxes() {
      const f = '{{.Names}}\t{{.State}}'
      const all = await lines([
        'ps',
        '-a',
        '--filter',
        `label=${mine}`,
        '--filter',
        'label=duckdock.image',
        '--format',
        f,
      ])
      return all.map((l) => ({ name: mineOf(l.split('\t')[0]!), up: l.split('\t')[1] === 'running' }))
    },
    async stats(names) {
      if (!names.length) return new Map()
      const read = (l: string[]) =>
        cli(['stats', '--no-stream', '--format', '{{.Name}}\t{{.CPUPerc}}\t{{.MemUsage}}', ...l.map(box)])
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
          return [mineOf(name), { cpu: Number.parseFloat(cpu) || 0, rss: bytesOf(mem) }]
        }),
      )
    },
    async disk() {
      const all = await lines(['ps', '-as', '--filter', `label=${mine}`, '--format', '{{.Names}}\t{{.Size}}'])
      return new Map(all.map((l) => [mineOf(l.split('\t')[0]!), bytesOf(l.split('\t')[1] ?? '')]))
    },
    async labels(image) {
      const r = await cli(['image', 'inspect', '-f', '{{json .Config.Labels}}', tag(image)])
      return r.code === 0 ? ((JSON.parse(r.stdout) as Record<string, string> | null) ?? {}) : null
    },
    async need(image) {
      why(netMaker)
      if (!(await has(NET))) {
        if (await has(tag(NET_BASE))) return 'net'
        if (!pulls) return 'base'
        if (!(await has(NET_BASE))) await docker(['pull', '-q', NET_BASE], LONG_MS)
        await docker(['tag', NET_BASE, tag(NET_BASE)])
        return 'net'
      }
      if (await has(tag(image))) return undefined
      if (!pulls) return 'image'
      if (!(await has(image))) await docker(['pull', '-q', image], LONG_MS)
      return undefined
    },
    async load(image, parts, take) {
      const p = Bun.spawn(['docker', 'load', '-q'], { stdin: 'pipe', stdout: 'ignore', stderr: 'pipe' })
      const said = new Response(p.stderr).text()
      try {
        for await (const b of imageTar(tag(image), parts, take)) await pipeWrite(p, b)
        void p.stdin.end()
        const code = await exitOf(p)
        if (code !== 0) throw new Error(`docker load: ${(await said).trim().split('\n').at(-1)}`)
      } finally {
        p.kill('SIGKILL')
      }
    },
    // Alpine's own package manager checks what it installs; the source's network brings it.
    async netImage(source) {
      const name = netMaker
      failed.delete(name)
      try {
        await quietly(['rm', '-f', name], GONE)
        await netBox(name, tag(NET_BASE), null)
        const up = relay(name, ['bare'], source)
        await docker(['exec', name, ...NET_ADD], LONG_MS)
        await docker(['commit', '--change', `LABEL ${mine}`, name, NET], LONG_MS)
        cutNet(name)
        await up
      } catch (e) {
        failed.set(name, e as Error)
      } finally {
        cutNet(name)
        await quietly(['rm', '-f', name], GONE)
      }
    },
    online: (name) => relays.has(beside(name)),
    // The source gone, the container stops: nothing runs here for one that is away.
    async net(name, source) {
      const { base } = await netOf(name)
      if (await relay(beside(name), base ? ['guest', base] : ['all'], source)) await self.down(name)
    },
    create: (name, image, l, { dir, sandbox }) =>
      inTurn(name, async () => {
        const f = await known(sandbox)
        await removeNow(name)
        try {
          const on = sandbox ? { network: box(name), base: await network(box(name)) } : null
          await netBox(beside(name), NET, on)
          const from = (await has(tag(image))) ? tag(image) : image
          await docker([
            ...['create', '--name', box(name), '--label', mine, '--label', `duckdock.image=${from}`],
            ...(sandbox && !f.vm ? ['--runtime', SANDBOX_RUNTIME] : []),
            ...['--init', '--network', on ? on.network : `container:${beside(name)}`],
            // Every way in is shut: capabilities, new privileges, root.
            ...['--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--user', USER],
            ...[...caps(l, f), '--pids-limit', '4096'],
            ...PROXIES.flatMap((k) => ['-e', `${k}=`, '-e', `${k.toLowerCase()}=`]),
            ...['-w', '/', '-e', `HOME=${HOME}`, '--entrypoint', 'tail', from, '-f', '/dev/null'],
          ])
          await docker(['start', box(name)])
          // Root of the container, with no capability: it owns / there and no more.
          const mk = 'mkdir -p "$1" "$2" && chmod 777 "$1" "$2"'
          await docker(['exec', '-u', '0', box(name), 'sh', '-c', mk, 'sh', dir, HOME])
        } catch (e) {
          await removeNow(name).catch(() => {})
          throw e
        }
      }),
    // A container that joined another one's network has the one that the other had as it started: that one goes first.
    up: (name, l) =>
      inTurn(name, async () => {
        await running.get(name)
        why(beside(name))
        const net = await netOf(name),
          f = await known(!!net.base)
        if (!net.up) {
          await stopBox(box(name))
          await docker(['start', beside(name)])
        }
        await docker(['update', ...caps(l, f), box(name)])
        await docker(['start', box(name)])
        // Docker writes its own server there at each start, and that one answers nothing on such a network.
        if (net.base) {
          const dns = 'echo "nameserver $1" >/etc/resolv.conf'
          await docker(['exec', '-u', '0', box(name), 'sh', '-c', dns, 'sh', `${net.base}.2`])
        }
      }),
    down: (name) =>
      inTurn(name, async () => {
        cutNet(beside(name))
        await stopBox(box(name))
        await stopBox(beside(name))
      }),
    remove: (name) => inTurn(name, () => removeNow(name)),
    async room(name) {
      const r = await cli(['exec', box(name), 'df', '-Pk', '/'])
      const free = Number(r.stdout.trim().split('\n').at(-1)?.split(/\s+/)[3])
      return r.code === 0 && Number.isFinite(free) ? free * 1024 : null
    },
    async commit(name, image, labels) {
      const change = Object.entries({ ...labels, 'duckdock.host': id }).flatMap(([k, v]) => [
        '--change',
        `LABEL ${k}=${JSON.stringify(v)}`,
      ])
      await docker(['commit', ...change, box(name), tag(image)], LONG_MS)
    },
    async prune([k, v], keep) {
      const all = await lines([
        ...['image', 'ls', '--filter', `label=${mine}`, '--filter', `label=${k}=${v}`],
        ...['--format', '{{.Repository}}:{{.Tag}}\t{{.ID}}'],
      ])
      const used = new Set(
        await lines(['ps', '-a', '--filter', `label=${mine}`, '--format', '{{.Label "duckdock.image"}}']),
      )
      for (const l of all) {
        const [name = '', hash = ''] = l.split('\t')
        if (name === tag(keep) || used.has(name)) continue
        await quietly(['image', 'rm', name.includes('<none>') ? hash : name], USED) // no name: another took its tag
      }
    },
    async clear() {
      for (const e of relays.values()) e.kill()
      const boxes = await lines(['ps', '-aq', '--filter', `label=${mine}`])
      if (boxes.length) await quietly(['rm', '-f', '-v', ...boxes], GONE)
      for (const n of await lines(['network', 'ls', '-q', '--filter', `label=${mine}`]))
        await quietly(['network', 'rm', n], GONE)
      for (const i of await lines(['image', 'ls', '--format', '{{.Repository}}:{{.Tag}}', repo]))
        await quietly(['image', 'rm', '-f', i], USED)
      for (const i of await lines(['image', 'ls', '-q', '--filter', `label=${mine}`]))
        await quietly(['image', 'rm', '-f', i], USED)
    },
    exec(name, argv, o) {
      const r = execNow(box(name), argv, o)
      const done = r.catch(() => {}).finally(() => running.get(name) === done && running.delete(name))
      running.set(name, done)
      return r
    },
    async out(name, argv, dir, stdin, source) {
      const p = Bun.spawn(['docker', 'exec', '-i', '-w', dir, box(name), ...argv], {
        stdin: Bun.file(stdin),
        stdout: 'pipe',
        stderr: 'ignore',
      })
      const kill = () => p.kill('SIGKILL')
      void source.read[Symbol.asyncIterator]().next().then(kill, kill) // the source says no more: this is its cut
      for await (const b of p.stdout) await source.write(b)
      if ((await exitOf(p)) === 0) await source.end()
      else source.kill()
    },
  }
  async function execNow(
    name: string,
    argv: string[],
    { env = {}, stdin, ms, signal, dir }: ExecOpts,
  ): Promise<BoxExec> {
    const began = performance.now()
    const p = Bun.spawn(
      [
        ...['docker', 'exec', ...(stdin ? ['-i'] : []), '-w', dir],
        ...[...Object.entries(env).flatMap(([k, v]) => ['-e', `${k}=${v}`]), name, ...measured(argv)],
      ],
      { stdin: stdin ?? 'ignore', stdout: 'pipe', stderr: 'pipe', detached: true },
    )
    const kept: Uint8Array[] = []
    let size = 0,
      timedOut = false
    const keep = async (s: ReadableStream<Uint8Array>) => {
      for await (const c of s) {
        kept.push(c)
        size += c.length
        while (size - kept[0]!.length >= TAIL) size -= kept.shift()!.length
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
      const code = await exitOf(p),
        ms = performance.now() - began
      await ended
      await Promise.race([read, Bun.sleep(1000)]) // a child it left may hold the pipe
      const cut = timedOut || signal?.aborted,
        { output, use } = readUse(Buffer.concat(kept).toString('utf8'), ms)
      const tail = Buffer.from(output).subarray(-TAIL).toString('utf8')
      return { code: cut ? null : code, timedOut, output: tail, ...(use && { use }) }
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener('abort', end)
    }
  }
  return self
}

// `docker stats`' memory in use ("1.2GiB / 4GiB").
function bytesOf(s: string) {
  const m = /^([\d.]+)\s*([KMGT]?)i?B/i.exec(s.trim())
  return m ? Math.round(Number(m[1]) * 1024 ** ' KMGT'.indexOf(m[2]!.toUpperCase() || ' ')) : 0
}
