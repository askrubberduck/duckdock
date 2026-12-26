// The environments that an executor keeps for one source, on its own Docker. Two containers each: the one that the
// commands run in, and one beside it that owns their network and holds the relay (lend-net.ts). Docker gives neither a
// network: with no source on the other end of the relay there is none. This host downloads nothing: an image that it
// lacks comes from the source. Every container and image has the source's id in its name, so a source reaches its own
// alone and never another image of this host.
import { ALIVE, type MachineId } from '../protocol.ts'
import { type ImageParts, imageTar } from './image-pull.ts'
import { NET_ADD, NET_BASE, NET_SCRIPT } from './lend-net.ts'
import { exitOf, pipeWrite, runFile } from './proc.ts'
import { bytesOf, dockerEngine, type SandboxEngine, sha, words } from './sandbox-docker.ts'
import { type End, programEnd, through } from './splice.ts'

// What a create waits for from the source: the image, or the base of the network's image, or its making.
export type LendNeed = 'image' | 'base' | 'net'
const LONG_MS = 10 * 60_000

export function lendDocker({ source, home }: { source: MachineId; home: string }) {
  const id = `lend-${source}`,
    repo = `duckdock-${id}`
  const box = (n: string) => `${repo}-${n}`,
    mine = (n: string) => n.slice(repo.length + 1),
    beside = (n: string) => `${n}-net`,
    tag = (image: string) => `${repo}:${sha(image)}`
  const NET = tag(['net', NET_BASE, ...NET_ADD].join(' '))
  const engine = dockerEngine({ id, engine: '', home, beside })
  const docker = async (args: string[], ms = 60_000) => {
    const r = await runFile(['docker', ...args], { timeoutMs: ms })
    if (r.code !== 0) throw new Error(`docker ${args[0]}: ${r.code === null ? 'no answer in time' : words(r.stderr)}`)
    return r.stdout.trim()
  }
  const has = async (image: string) => (await engine.labels(image)) !== null
  // Its root sets the rules of its own network, and no more.
  const netBox = (name: string, image: string) =>
    docker([
      ...['run', '-d', '--name', name, '--label', `duckdock.host=${id}`, '--init', '--network', 'none'],
      ...['--dns', '127.0.0.1', '--cap-drop', 'ALL', '--cap-add', 'NET_ADMIN', '--cap-add', 'NET_BIND_SERVICE'],
      ...['--security-opt', 'no-new-privileges', '--memory', '256m', '--pids-limit', '256'],
      ...['--entrypoint', 'tail', image, '-f', '/dev/null'],
    ])
  let failed: Error | undefined // a relay, or the making of the network's image: the next ask for either says why
  // The relay in a container, joined to the source, until either goes; false: a newer one took its place.
  const relays = new Map<string, End>()
  async function relay(name: string, mode: 'all' | 'bare', source: End) {
    relays.get(name)?.kill()
    const p = Bun.spawn(
      ['docker', 'exec', '-i', name, 'python3', '-u', '-c', NET_SCRIPT, mode, String(ALIVE.pingMs / 1000)],
      { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' },
    )
    const e = programEnd(p),
      said = new Response(p.stderr).text()
    relays.set(name, e)
    void exitOf(p).then(source.kill)
    await through(source, e)
    const text = (await exitOf(p)) && (await said).trim() // killed, it says nothing
    if (text) failed = new Error(`the environment's network did not start: ${words(text)}`)
    return relays.get(name) === e && relays.delete(name)
  }
  const cutNet = (name: string) => relays.get(name)?.kill()

  // A command that its source left still stops its box for a moment: what comes next for the box waits.
  const running = new Map<string, Promise<unknown>>()
  const why = () => {
    const e = failed
    failed = undefined
    if (e) throw e
  }
  // One change of a box at a time.
  const tails = new Map<string, Promise<unknown>>()
  function inTurn<T>(name: string, f: () => Promise<T>): Promise<T> {
    const next = (tails.get(name) ?? Promise.resolve()).then(f)
    const tail: Promise<unknown> = next.catch(() => {}).finally(() => tails.get(name) === tail && tails.delete(name))
    tails.set(name, tail)
    return next
  }

  const own: Pick<SandboxEngine, 'state' | 'clear'> & {
    arch(): Promise<string>
    load(image: string, p: ImageParts, take: (n: number) => AsyncIterable<Uint8Array>): Promise<void>
    netImage(source: End): Promise<void>
    net(name: string, source: End): Promise<void>
    // What argv writes goes to the source; a failure cuts the stream.
    out(name: string, argv: string[], dir: string, stdin: string, source: End): Promise<void>
    need(image: string): Promise<LendNeed | undefined>
    disk(): Promise<Map<string, number>> // bytes that each box takes past its image
  } = {
    state: engine.state,
    arch: () => docker(['version', '--format', '{{.Server.Arch}}']),
    async need(image) {
      why()
      if (!(await has(NET))) return (await has(tag(NET_BASE))) ? 'net' : 'base'
      return (await has(tag(image))) ? undefined : 'image'
    },
    async disk() {
      const args = ['ps', '-as', '--filter', `label=duckdock.host=${id}`, '--format', '{{.Names}}\t{{.Size}}']
      const all = (await docker(args)).split('\n').filter(Boolean)
      return new Map(all.map((l) => [mine(l.split('\t')[0]!), bytesOf(l.split('\t')[1] ?? '')]))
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
      const name = box('net-image')
      failed = undefined
      try {
        await engine.remove(name)
        await netBox(name, tag(NET_BASE))
        const up = relay(name, 'bare', source)
        await docker(['exec', name, ...NET_ADD], LONG_MS)
        await docker(['commit', '--change', `LABEL duckdock.host=${id}`, name, NET], LONG_MS)
        cutNet(name)
        await up
      } catch (e) {
        failed = e as Error
      } finally {
        cutNet(name)
        await engine.remove(name)
      }
    },
    // The source gone, the box stops: nothing runs here for one that is away.
    async net(name, source) {
      if (await relay(beside(box(name)), 'all', source)) await boxes.down(name)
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
    async clear() {
      for (const e of relays.values()) e.kill()
      await engine.clear()
      const all = await docker(['image', 'ls', '--format', '{{.Repository}}:{{.Tag}}', repo]) // the ones that came
      for (const x of all.split('\n').filter(Boolean)) await docker(['image', 'rm', '-f', x])
    },
  }
  const boxes: Pick<SandboxEngine, 'boxes' | 'create' | 'up' | 'down' | 'remove' | 'room' | 'exec'> = {
    boxes: async () => (await engine.boxes()).map((b) => ({ ...b, name: mine(b.name) })),
    async create(name, image, workspace, l, dir) {
      await boxes.remove(name)
      try {
        await inTurn(name, async () => {
          await netBox(beside(box(name)), NET)
          await engine.create(box(name), tag(image), workspace, l, dir)
        })
      } catch (e) {
        await boxes.remove(name)
        throw e
      }
    },
    // The commands' container joined the network that the other one had as it started: that one goes first.
    up: (name, l) =>
      inTurn(name, async () => {
        await running.get(name)
        why()
        const net = beside(box(name))
        if ((await docker(['inspect', '-f', '{{.State.Running}}', net])) !== 'true') {
          await engine.down(box(name))
          await docker(['start', net])
        }
        return engine.up(box(name), l)
      }),
    down: (name) =>
      inTurn(name, async () => {
        cutNet(beside(box(name)))
        await engine.down(box(name))
        await engine.down(beside(box(name)))
      }),
    remove: (name) =>
      inTurn(name, async () => {
        cutNet(beside(box(name)))
        await engine.remove(box(name))
        await engine.remove(beside(box(name)))
      }),
    room: (name) => engine.room(box(name)),
    exec(name, argv, x) {
      const r = engine.exec(box(name), argv, x)
      const done = r.catch(() => {}).finally(() => running.get(name) === done && running.delete(name))
      running.set(name, done)
      return r
    },
  }
  return { ...boxes, ...own }
}
