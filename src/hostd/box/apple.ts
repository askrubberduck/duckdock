// The containers on Apple's `container`: a Mac's own, with a small VM for each. So it holds no memory while none is up,
// and a sandbox shares its kernel with nobody. It has no network: the relay (box/net.ts) runs in the same VM as its
// root, and its user there has no right over it. The project's image need not have the relay's Python, ip and iptables:
// they are the network image's, in a folder in memory that is root's alone, and the relay runs with it as its root (/).
//
// What tells it from Docker: a container's name takes 64 letters, so ours is a hash and the name is on the label; an
// image takes no label, so a file here keeps them; the size of one that is there never changes; a VM gives no memory
// back until it stops, so an idle one stops soon.
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { statfs } from 'node:fs/promises'
import { cpus, homedir, release, totalmem } from 'node:os'
import { join } from 'node:path'

import { MIN_APPLE } from '../../install-cmd.ts'
import { ttlCache } from '../../lib/cache.ts'
import { Duration } from '../../lib/time.ts'
import { limits } from '../../node/limits.ts'
import { newer } from '../../node/versions.ts'
import { HostError } from '../../protocol.ts'
import { toFile } from '../splice.ts'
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

const CAPS = ['NET_ADMIN', 'NET_BIND_SERVICE', 'SYS_CHROOT', 'DAC_READ_SEARCH', 'FOWNER']
const MAC_26 = 25 // Darwin's number of the first macOS that it works on whole
const ROOT = '/.duckdock' // in memory: a commit has none of it, and it is empty after each start
// The network image less what the relay never reads.
const TOOLS = `cd / && rm -rf usr/local/include usr/share usr/local/share usr/local/lib/python3*/site-packages &&
rm -rf usr/local/lib/python3*/ensurepip usr/local/lib/python3*/idlelib usr/local/lib/python3*/pydoc_data &&
find usr/local/lib -name __pycache__ -prune -exec rm -rf {} + && exec tar cf - bin etc lib sbin usr`
const TOOLS_PATH = 'PATH=/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin'
const NET = sha(NET_BASE, NET_ADD, TOOLS)

export const appleFits = () =>
  process.platform === 'darwin' && process.arch === 'arm64' && Number.parseInt(release()) >= MAC_26
const kernelIn = (root: string) => existsSync(join(root, 'kernels')) && readdirSync(join(root, 'kernels')).length > 0
// Its storage: duckdock's own once it is made, else the one that this Mac's human has already (install-cmd.ts does the same).
const ownRoot = (home: string) => join(home, 'apple')
const rootOf = (home: string) => {
  const own = ownRoot(home),
    theirs = join(homedir(), 'Library/Application Support/com.apple.container')
  return !kernelIn(own) && existsSync(theirs) ? theirs : own
}
const versions = ttlCache<boolean>(Duration.Minute, 1)
const fresh = (bin: string) =>
  versions.once(bin, false, () => {
    const said = Bun.spawnSync([bin, '--version'], { timeout: 5000 }).stdout.toString()
    const v = /version (\S+)/.exec(said)?.[1]
    return !!v && !newer(MIN_APPLE, v)
  })
// Installed whole: the program and the Linux kernel of its VMs.
export function appleThere(home: string) {
  const bin = appleFits() && Bun.which('container')
  return !!bin && kernelIn(rootOf(home)) && fresh(bin)
}

type Listed = { id: string; configuration: { labels: Record<string, string> }; status: { state: string } }
// The engine's own notes, a file for each owner. images: the labels, by tag. base: what a new container's disk took.
type Notes = { images: Record<string, Record<string, string>>; base: Record<string, number> }

export function boxApple({ id, pulls, home }: { id: string; pulls: boolean; home: string }): BoxEngine {
  const { cli, must, quietly, net, over, exec, tty, out } = engineCli('container')
  const own = ownRoot(home)
  mkdirSync(own, { recursive: true, mode: 0o700 })
  const box = (name: string) => `duckdock-${sha(id, name)}`,
    tag = (image: string) => `duckdock-${id}:${sha(image)}`,
    full = (t: string) => `docker.io/library/${t}`
  const user = (name: string) => ['-u', USER, box(name)],
    root = (name: string) => ['-u', '0', box(name)]
  const tools = join(own, `net-${id}-${NET}.tar`)
  const allTools = () =>
    (existsSync(own) ? readdirSync(own) : []).flatMap((f) =>
      f.startsWith(`net-${id}-`) && f.endsWith('.tar') ? [join(own, f)] : [],
    )

  const file = join(own, `${id}.json`)
  const notes = (): Notes =>
    existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as Notes) : { images: {}, base: {} }
  const note = (f: (n: Notes) => void) => {
    const n = notes()
    f(n)
    writeFileSync(`${file}.new`, JSON.stringify(n), { mode: 0o600 })
    renameSync(`${file}.new`, file)
  }

  type Facts = Awaited<ReturnType<BoxEngine['state']>> & { root: string }
  const facts = ttlCache<Promise<Facts>>(Duration.Minute, 1)
  async function read(): Promise<Facts> {
    const none = (error: string): Facts => ({ state: 'docker', kind: 'apple', error, cpus: 0, memory: 0, root: '' })
    if (!appleThere(home)) return none(`Apple's container ${MIN_APPLE} or newer is not installed`)
    const status = async () => {
      const r = await cli(['system', 'status', '--format', 'json'])
      if (r.code !== 0) return null
      const s = JSON.parse(r.stdout) as { status: string; server?: { version: string }; paths?: { appRoot: string } }
      return s.status === 'running' ? s : null
    }
    let s = await status()
    if (!s) {
      const r = await cli(['system', 'start', '--app-root', rootOf(home), '--disable-kernel-install'])
      s = await status()
      if (!s) return none(words(r.stderr))
    }
    return {
      state: 'ready',
      kind: 'apple',
      version: s.server?.version,
      cpus: cpus().length,
      memory: Math.floor(totalmem() / 2 ** 31), // half: the rest is the Mac's own
      root: s.paths?.appRoot ?? own,
    }
  }
  const known = async () => {
    const f = await facts.once('', false, read)
    if (f.state === 'ready') return f
    facts.delete('') // asked again: the human may have repaired it
    throw new HostError('refused', `Containers do not work on that host: ${f.error}`)
  }
  const has = async (image: string) => (await cli(['image', 'inspect', image])).code === 0
  const listed = async () => {
    const all = JSON.parse(await must(['ls', '-a', '--format', 'json'])) as Listed[]
    return all.filter((x) => x.configuration.labels['duckdock.host'] === id)
  }
  const boxes = async () => {
    const l = await listed()
    return l.flatMap(({ configuration: { labels }, status }) =>
      labels['duckdock.image'] ? [{ name: labels['duckdock.box']!, up: status.state === 'running' }] : [],
    )
  }
  const isUp = async (name: string) => (await boxes()).some((b) => b.name === name && b.up)
  const blocks = async (name: string) =>
    (statSync(join((await known()).root, 'containers', box(name), 'rootfs.ext4'), { throwIfNoEntry: false })?.blocks
      ?? 0) * 512

  const inTurn = turns<string>() // a change of a container
  // Its starts. The relay ends with a container that a command's end stops: that is no reason to stop its next run.
  const runs = new Map<string, number>(),
    run = (name: string) => runs.get(name) ?? 0
  const downNow = async (name: string) => {
    net.cut(name)
    await quietly(['stop', '-t', '2', box(name)], GONE)
  }
  const removeNow = async (name: string) => {
    net.failed.delete(name)
    net.cut(name)
    await quietly(['rm', '-f', box(name)], GONE)
    note((n) => delete n.base[name])
    runs.set(name, run(name) + 1)
  }
  // It resolves names from the relay alone, and has no way out but it. The rights are for its root's exec: the relay's,
  // and those to strip an image's files of theirs.
  const make = (name: string, image: string, l: Size, labels: Record<string, string>) =>
    must(
      [
        ...['create', '--name', box(name), '--init', '--user', USER],
        ...Object.entries({ ...labels, 'duckdock.host': id, 'duckdock.box': name }).flatMap(([k, v]) => [
          ...['--label', `${k}=${v}`],
        ]),
        ...['--network', 'none', '--dns', '127.0.0.1', '--tmpfs', ROOT],
        ...['--cap-drop', 'ALL', ...CAPS.flatMap((x) => ['--cap-add', x])],
        ...['--cpus', String(Math.min(l.cpus, cpus().length)), '--memory', `${mb(l.memory)}M`],
        ...PROXIES,
        ...['-w', '/', '-e', `HOME=${HOME}`, '--entrypoint', 'tail', image, '-f', '/dev/null'],
      ],
      LONG_MS, // the first one of an image writes its disk
    )
  const asRoot = async (name: string, argv: string[], what: string, stdin?: Blob) => {
    const r = await exec(root(name), argv, { ms: Duration.Minute, dir: '/', ...(stdin && { stdin }) })
    if (r.code !== 0) throw new Error(`the container's ${what}: ${words(r.output)}`)
  }

  const maker = 'net-image'
  const self: BoxEngine = {
    idleMs: limits.boxIdleVmMs,
    async state(refresh) {
      const { root: _, ...f } = await facts.once('', refresh, read)
      if (f.state !== 'ready') facts.delete('')
      return f
    },
    free: available,
    vm: () => Promise.resolve(false), // each takes this machine's as it runs
    arch: () => Promise.resolve('arm64'),
    boxes: async () => ((await self.state()).state === 'ready' ? boxes() : []),
    async stats(names) {
      if (!names.length) return new Map()
      const read = (l: string[]) => cli(['stats', '--no-stream', '--format', 'json', ...l.map(box)])
      let r = await read(names)
      if (r.code !== 0) {
        // One that went meanwhile fails it for all: again, with those that are up.
        const up = new Set((await boxes()).flatMap((b) => (b.up ? [b.name] : [])))
        const left = names.filter((n) => up.has(n))
        if (!left.length) return new Map()
        r = await read(left)
      }
      if (r.code !== 0) return new Map()
      const by = new Map(names.map((n) => [box(n), n]))
      const l = JSON.parse(r.stdout) as { id: string; cpuUtilization?: number; memoryUsageBytes?: number }[]
      return new Map(
        l.map((x) => [by.get(x.id)!, { cpu: (x.cpuUtilization ?? 0) * 100, rss: x.memoryUsageBytes ?? 0 }]),
      )
    },
    async disk() {
      const { base } = notes()
      return new Map(
        await Promise.all(
          (await boxes()).map(async ({ name }) => {
            return [name, Math.max(0, (await blocks(name)) - (base[name] ?? 0))] as const
          }),
        ),
      )
    },
    async labels(image) {
      const l = notes().images[tag(image)]
      return l && (await has(tag(image))) ? l : null
    },
    async need(image) {
      net.why(maker)
      await known()
      if (!existsSync(tools)) {
        if (await has(tag(NET_BASE))) return 'net'
        if (!pulls) return 'base'
        await must(['image', 'pull', '--progress', 'none', '--arch', 'arm64', NET_BASE], LONG_MS)
        await must(['image', 'tag', NET_BASE, tag(NET_BASE)])
        return 'net'
      }
      if (await has(tag(image))) return undefined
      if (!pulls) return 'image'
      if (!(await has(image))) await must(['image', 'pull', '--progress', 'none', '--arch', 'arm64', image], LONG_MS)
      return undefined
    },
    async load(image, parts, take) {
      const tar = join(home, 'tmp', `load-${crypto.randomUUID()}.tar`) // it reads no pipe
      try {
        await toFile(tar, imageTar(tag(image), parts, take))
        await must(['image', 'load', '-i', tar], LONG_MS)
      } finally {
        rmSync(tar, { force: true })
      }
    },
    // Alpine's own package manager checks what it installs; the source's network brings it.
    async netImage(source) {
      net.failed.delete(maker)
      const tar = `${tools}.new`,
        drop = () => quietly(['rm', '-f', box(maker)], GONE)
      try {
        await drop()
        await make(maker, tag(NET_BASE), { memory: 1, cpus: 1 }, {})
        await must(['start', box(maker)])
        const up = net.relay(maker, [...root(maker), 'python3'], ['bare'], source)
        const add = await exec(root(maker), NET_ADD, { ms: LONG_MS, dir: '/' })
        if (add.code !== 0) throw new Error(words(add.output))
        const p = Bun.spawn(['container', 'exec', ...root(maker), 'sh', '-c', TOOLS], {
          ...{ stdin: 'ignore', stdout: Bun.file(tar), stderr: 'ignore' },
        })
        if ((await p.exited) !== 0) throw new Error("the network's tools did not come out of their container")
        for (const f of allTools()) rmSync(f, { force: true })
        renameSync(tar, tools)
        net.cut(maker)
        await up
      } catch (e) {
        net.failed.set(maker, e as Error)
      } finally {
        rmSync(tar, { force: true })
        await drop().finally(source.kill) // it waits for a network that will not come
      }
    },
    online: net.online,
    // The source gone, the container stops: nothing runs here for one that is away.
    async net(name, source) {
      const its = run(name)
      if (await net.relay(name, ['-e', TOOLS_PATH, ...root(name), 'chroot', ROOT, 'python3'], ['all'], source))
        await inTurn(name, async () => run(name) === its && (await downNow(name)))
    },
    create: (name, image, l, { dir, work }) =>
      inTurn(name, async () => {
        await known()
        await removeNow(name)
        try {
          const from = (await has(tag(image))) ? tag(image) : image
          await make(name, from, l, { 'duckdock.image': from, 'duckdock.mb': String(mb(l.memory)) })
          const took = await blocks(name)
          note((n) => (n.base[name] = took))
          await must(['start', box(name)])
          await asRoot(name, folders(dir, work), 'folders')
          // It has no switch against new privileges: a program that gives root does not here.
          const plain = 'find / -xdev -type f -perm /6000 -exec chmod a-s {} +'
          await asRoot(name, ['sh', '-c', plain], 'rights')
        } catch (e) {
          await removeNow(name).catch(() => {})
          throw e
        }
      }),
    up: (name) =>
      inTurn(name, async () => {
        await over(box(name))
        net.why(name)
        await known()
        if (!(await isUp(name))) {
          net.cut(name)
          runs.set(name, run(name) + 1)
          await must(['start', box(name)])
        }
        // After each start the folder is empty.
        const put = `[ -e ${ROOT}/bin ] || { chmod 700 ${ROOT} && tar xof - -C ${ROOT} && cat /etc/hosts >${ROOT}/etc/hosts; }`
        // One made before an update goes on with the tools that it had.
        await asRoot(name, ['sh', '-c', put], 'network', Bun.file(existsSync(tools) ? tools : (allTools()[0] ?? tools)))
      }),
    async sizeIs(name) {
      const l = (await listed()).find((x) => x.configuration.labels['duckdock.box'] === name)?.configuration.labels
      return l ? Number(l['duckdock.mb'] ?? Infinity) / 1024 : null
    },
    down: (name) => inTurn(name, () => downNow(name)),
    remove: (name) => inTurn(name, () => removeNow(name)),
    // Its disk is a file that grows on the Mac's.
    async room(name) {
      if (!(await isUp(name))) return null
      const s = await statfs((await known()).root).catch(() => null)
      return s && s.bavail * s.bsize
    },
    async commit(name, image, labels) {
      await must(['commit', box(name), tag(image)], LONG_MS)
      note((n) => (n.images[tag(image)] = labels))
    },
    async prune([k, v], keep) {
      const used = new Set((await listed()).map((x) => x.configuration.labels['duckdock.image']))
      for (const [t, l] of Object.entries(notes().images)) {
        if (l[k] !== v || t === tag(keep) || used.has(t)) continue
        await quietly(['image', 'rm', t], GONE)
        note((n) => delete n.images[t])
      }
    },
    async clear() {
      net.stop()
      if ((await self.state()).state === 'ready') {
        const all = (await listed()).map((x) => x.id)
        if (all.length) await quietly(['rm', '-f', ...all], GONE)
        const images = JSON.parse(await must(['image', 'ls', '--format', 'json'])) as {
          configuration: { name: string }
        }[]
        for (const { configuration: c } of images)
          if (c.name.startsWith(full(`duckdock-${id}:`))) await quietly(['image', 'rm', c.name], GONE)
      }
      for (const f of [file, ...allTools()]) rmSync(f, { force: true })
    },
    exec: (name, argv, o) => exec(user(name), argv, o),
    tty: (name, argv, o) => tty(user(name), argv, o),
    out: (name, argv, dir, stdin, source) => out(user(name), argv, dir, stdin, source),
  }
  return self
}
