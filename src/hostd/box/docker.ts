// The containers that this host runs commands in, on its own Docker, for one owner: this hostd's own chats, or another
// host (box/serve.ts). Two containers each: the one of the commands, and one beside it that holds the relay (box/net.ts).
// Docker gives neither a way out: with nobody on the other end of the relay there is no network. Each container, network
// and image has the owner's id in its name and on its label, so an owner reaches its own alone.
//
// A sandbox is for code that nobody trusts: gVisor on Linux (its own kernel, no KVM needed), Docker Desktop's VM on a Mac,
// and a network between the two containers alone. gVisor has a network of its own, so nothing can share it. Without it
// the commands' container shares the relay's network: so its localhost can be the source's. Neither has root, a
// capability, a mount, the docker socket or a variable of the host's.
import { SANDBOX_RUNTIME } from '../../install-cmd.ts'
import { ttlCache } from '../../lib/cache.ts'
import { Duration } from '../../lib/time.ts'
import { exitOf, pipeWrite } from '../../node/proc.ts'
import { HostError } from '../../protocol.ts'
import { available } from '../system.ts'
import {
  type BoxEngine,
  engineCli,
  folders,
  GONE,
  HOME,
  LONG_MS,
  mb,
  PROXIES,
  sha,
  type Size,
  USER,
  words,
} from './engine.ts'
import { imageTar } from './image-pull.ts'
import { turns } from './in-turn.ts'
import { NET_ADD, NET_BASE } from './net.ts'

const MIN_DOCKER = 28 // the first with gateway_mode isolated
const VM_OWN = 0.5 // GB that Docker Desktop's VM takes for itself
const NETS = 128 // of 1024 addresses each in 198.18.0.0/15, a range that is nobody's

// pulls: this Docker gets the images itself; else the source brings them (box/ask.ts).
export function boxDocker({ id, pulls }: { id: string; pulls: boolean }): BoxEngine {
  const repo = `duckdock-${id}`
  const box = (n: string) => `${repo}-${n}`,
    mineOf = (n: string) => n.slice(repo.length + 1),
    beside = (n: string) => `${box(n)}-net`,
    tag = (image: string) => `${repo}:${sha(image)}`
  const NET = tag(['net', NET_BASE, ...NET_ADD].join(' '))
  const mine = `duckdock.host=${id}`
  // A test's (test-setup.ts sets the pid): when it was made, so that scripts/test.sh finds what a killed run left.
  const labels = () => [
    ...['--label', mine],
    ...(process.env.DUCKDOCK_TEST_PID ? ['--label', `duckdock.test=${Math.floor(Date.now() / 1000)}`] : []),
  ]
  const { cli, must: docker, quietly, lines, net, over, exec, tty, out } = engineCli('docker')
  const USED = /no such|not found|conflict|is being used/i // a container took the image meanwhile

  type Facts = Awaited<ReturnType<BoxEngine['state']>> & { vm: boolean }
  const facts = ttlCache<Promise<Facts>>(Duration.Minute, 1)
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
    ...['--memory', `${mb(l.memory)}m`, '--memory-swap', `${mb(l.memory)}m`],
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
        ...['network', 'create', '--internal', ...labels()],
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
      ...['run', '-d', '--name', name, ...labels(), '--label', `duckdock.base=${on?.base ?? ''}`, '--init'],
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
  const inTurn = turns<string>() // a change of a container
  const stopBox = (name: string) => quietly(['stop', '-t', '2', name], GONE)
  // A container that someone else removes at this moment is GONE for rm, but holds its network till its removal ends.
  const removeNet = async (n: string) => {
    for (const end = Date.now() + 5000; ; await Bun.sleep(100))
      try {
        return await quietly(['network', 'rm', n], GONE)
      } catch (e) {
        if (Date.now() > end || !/active endpoints/i.test(String(e))) throw e
      }
  }
  const removeNow = async (name: string) => {
    net.failed.delete(beside(name))
    net.cut(beside(name))
    await quietly(['rm', '-f', '-v', box(name), beside(name)], GONE)
    await removeNet(box(name))
  }

  const self: BoxEngine = {
    async state(refresh) {
      const { vm: _, ...f } = await facts.once('', refresh, read)
      if (f.state !== 'ready') facts.delete('')
      return f
    },
    // Docker Desktop's VM tells nobody what is free in it: all less what its containers hold, whoever's they are.
    async free() {
      const f = await facts.once('', false, read)
      if (!f.vm) return available()
      const all = await lines(['stats', '--no-stream', '--format', '{{.MemUsage}}'])
      return (f.memory - VM_OWN) * 2 ** 30 - all.reduce((n, l) => n + bytesOf(l), 0)
    },
    vm: async () => !!(await facts.once('', false, read)).vm,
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
      // docker gives none if a file goes while it counts: the rest of the list does not wait for the sizes
      const all = await lines(['ps', '-as', '--filter', `label=${mine}`, '--format', '{{.Names}}\t{{.Size}}']).catch(
        () => [],
      )
      return new Map(all.map((l) => [mineOf(l.split('\t')[0]!), bytesOf(l.split('\t')[1] ?? '')]))
    },
    async labels(image) {
      const r = await cli(['image', 'inspect', '-f', '{{json .Config.Labels}}', tag(image)])
      return r.code === 0 ? ((JSON.parse(r.stdout) as Record<string, string> | null) ?? {}) : null
    },
    async need(image) {
      net.why(netMaker)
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
      net.failed.delete(name)
      try {
        await quietly(['rm', '-f', name], GONE)
        await netBox(name, tag(NET_BASE), null)
        const up = net.relay(name, [name, 'python3'], ['bare'], source)
        await docker(['exec', name, ...NET_ADD], LONG_MS)
        await docker(['commit', '--change', `LABEL ${mine}`, name, NET], LONG_MS)
        net.cut(name)
        await up
      } catch (e) {
        net.failed.set(name, e as Error)
      } finally {
        net.cut(name)
        await quietly(['rm', '-f', name], GONE).finally(source.kill) // it waits for a network that will not come
      }
    },
    online: (name) => net.online(beside(name)),
    // The source gone, the container stops: nothing runs here for one that is away.
    async net(name, source) {
      const { base } = await netOf(name)
      const at = beside(name)
      if (await net.relay(at, [at, 'python3'], base ? ['guest', base] : ['all'], source)) await self.down(name)
    },
    create: (name, image, l, { dir, sandbox, work }) =>
      inTurn(name, async () => {
        const f = await known(sandbox)
        await removeNow(name)
        try {
          const on = sandbox ? { network: box(name), base: await network(box(name)) } : null
          await netBox(beside(name), NET, on)
          const from = (await has(tag(image))) ? tag(image) : image
          await docker([
            ...['create', '--name', box(name), ...labels(), '--label', `duckdock.image=${from}`],
            ...(sandbox && !f.vm ? ['--runtime', SANDBOX_RUNTIME] : []),
            ...['--init', '--network', on ? on.network : `container:${beside(name)}`],
            // Every way in is shut: capabilities, new privileges, root.
            ...['--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--user', USER],
            ...[...caps(l, f), '--pids-limit', '4096'],
            ...PROXIES,
            ...['-w', '/', '-e', `HOME=${HOME}`, '--entrypoint', 'tail', from, '-f', '/dev/null'],
          ])
          await docker(['start', box(name)])
          await docker(['exec', '-u', '0', box(name), ...folders(dir, work)]) // with no capability
        } catch (e) {
          await removeNow(name).catch(() => {})
          throw e
        }
      }),
    // A container that joined another one's network has the one that the other had as it started: that one goes first.
    up: (name, l) =>
      inTurn(name, async () => {
        await over(box(name))
        net.why(beside(name))
        const near = await netOf(name),
          f = await known(!!near.base)
        if (!near.up) {
          await stopBox(box(name))
          await docker(['start', beside(name)])
        }
        await docker(['update', ...caps(l, f), box(name)])
        await docker(['start', box(name)])
        // Docker writes its own server there at each start, and that one answers nothing on such a network.
        if (near.base) {
          const dns = 'echo "nameserver $1" >/etc/resolv.conf'
          await docker(['exec', '-u', '0', box(name), 'sh', '-c', dns, 'sh', `${near.base}.2`])
        }
      }),
    down: (name) =>
      inTurn(name, async () => {
        net.cut(beside(name))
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
      net.stop()
      const boxes = await lines(['ps', '-aq', '--filter', `label=${mine}`])
      if (boxes.length) await quietly(['rm', '-f', '-v', ...boxes], GONE)
      for (const n of await lines(['network', 'ls', '-q', '--filter', `label=${mine}`])) await removeNet(n)
      for (const i of await lines(['image', 'ls', '--format', '{{.Repository}}:{{.Tag}}', repo]))
        await quietly(['image', 'rm', '-f', i], USED)
      for (const i of await lines(['image', 'ls', '-q', '--filter', `label=${mine}`]))
        await quietly(['image', 'rm', '-f', i], USED)
    },
    exec: (name, argv, o) => exec([box(name)], argv, o),
    tty: (name, argv, o) => tty([box(name)], argv, o),
    out: (name, argv, dir, stdin, source) => out([box(name)], argv, dir, stdin, source),
  }
  return self
}

// `docker stats`' memory in use ("1.2GiB / 4GiB").
function bytesOf(s: string) {
  const m = /^([\d.]+)\s*([KMGT]?)i?B/i.exec(s.trim())
  return m ? Math.round(Number(m[1]) * 1024 ** ' KMGT'.indexOf(m[2]!.toUpperCase() || ' ')) : 0
}
