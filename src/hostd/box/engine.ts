// The port of what runs containers on a host, and what its two implementations share: box/docker.ts (Docker) and
// box/apple.ts (Apple's container, a VM for each). Both are a program whose exec reaches into a container.
import { createHash, randomBytes } from 'node:crypto'

import { Duration } from '../../lib/time.ts'
import { exitOf, killGroup, runFile } from '../../node/proc.ts'
import { ALIVE, type BoxEngineState } from '../../protocol.ts'
import type { ImageParts } from '../../schema/params/box.ts'
import { type End, programEnd, through } from '../splice.ts'
import RELAY from './relay.py' with { type: 'text' }
import { type BoxUse, measured, readUse } from './use.ts'

export const HOME = '/home/sandbox'
export const USER = '1000:1000'
// The program's own config may name a proxy, with its password, and give it to each new container: these say no.
export const PROXIES = ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'FTP_PROXY', 'NO_PROXY'].flatMap((k) => [
  ...['-e', `${k}=`, '-e', `${k.toLowerCase()}=`],
])
// dir: where the files lie. The image may have them in another folder already (work): then dir is a link to that. Root of
// the container makes them: it owns / there.
export const folders = (dir: string, work?: string) => [
  ...['sh', '-c'],
  work && work !== dir
    ? 'mkdir -p "$(dirname "$1")" "$2" && chmod 777 "$2" && ln -s "$3" "$1"'
    : 'mkdir -p "$1" "$2" && chmod 777 "$1" "$2"',
  ...['sh', dir, HOME, work ?? ''],
]
const TAIL = 64 << 10
const SHOWN_MAX = 1 << 20 // bytes of a terminal that wait for their reader
// The client's end leaves its program there: its id, in a file, ends it with all of its terminal.
const LEAD = 'echo $$ >"$0" && exec "$@"'
const LED = `p=$(cat "$0") || exit; rm -f "$0"; kill -HUP "$p" 2>/dev/null && sleep 1
for f in /proc/[0-9]*/stat; do read -r l <"$f" || continue; set -- \${l##*) }
[ "$4" = "$p" ] && f=\${f#/proc/} && kill -9 "\${f%/stat}"; done`
const CALL_MS = Duration.Minute
export const mb = (gb: number) => Math.ceil(gb * 1024)
export const LONG_MS = 10 * Duration.Minute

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
type TtyOpts = { dir: string; cols: number; rows: number }
export type BoxTty = {
  shows: AsyncIterable<Uint8Array>
  type(b: Uint8Array): void
  size(cols: number, rows: number): void
  kill(): void
}
// memory: GB
export type Size = { memory: number; cpus: number }
// What a create waits for: the image, the base of the network's image, or its making.
export type BoxNeed = 'image' | 'base' | 'net'
export type BoxEngine = {
  // An idle one stops this soon; none: the host's own limit (limits.boxIdleMs).
  idleMs?: number
  // cpus, memory (GB): the engine's own, once it answers
  state(refresh?: boolean): Promise<BoxEngineState & { cpus: number; memory: number }>
  // Bytes that a new command could take now, on the machine that the containers run on. vm: a VM of theirs alone, with
  // its memory taken from this machine whatever they do.
  free(): Promise<number>
  vm(): Promise<boolean>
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
  create(name: string, image: string, l: Size, o: { dir: string; sandbox: boolean; work?: string }): Promise<void>
  up(name: string, l: Size): Promise<void>
  down(name: string): Promise<void>
  remove(name: string): Promise<void>
  // GB, of one whose size never changes once it is made; null: it is not there. None: up gives each its size.
  sizeIs?(name: string): Promise<number | null>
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
  // argv in it, in a terminal. kill, after its end too: what it left there in that terminal ends.
  tty(name: string, argv: string[], o: TtyOpts): BoxTty
  // What argv writes goes to the source; a failure cuts the stream.
  out(name: string, argv: string[], dir: string, stdin: string, source: End): Promise<void>
}

export const sha = (...x: unknown[]) => createHash('sha256').update(JSON.stringify(x)).digest('hex').slice(0, 24)
// docker ends some of its errors with a line of its plugin's exit, which says nothing
export const words = (e: string) =>
  e
    .trim()
    .replace(/\n+exit status \d+$/, '')
    .split('\n')
    .at(-1) || 'no answer'

// What is there already, or gone already, is what was asked for.
export const GONE = /no such|not ?found|is not connected|already in progress/i

export function engineCli(bin: 'docker' | 'container') {
  const cli = (args: string[], ms: number = CALL_MS) => runFile([bin, ...args], { timeoutMs: ms })
  const must = async (args: string[], ms?: number) => {
    const r = await cli(args, ms)
    if (r.code !== 0) throw new Error(`${bin} ${args[0]}: ${r.code === null ? 'no answer in time' : words(r.stderr)}`)
    return r.stdout.trim()
  }
  const quietly = async (args: string[], fine: RegExp) => {
    const r = await cli(args)
    if (r.code !== 0 && !fine.test(r.stderr)) throw new Error(`${bin} ${args[0]} ${args[1]}: ${words(r.stderr)}`)
  }
  const lines = async (args: string[]) => (await must(args)).split('\n').filter(Boolean)

  // By container, a relay that failed, or the making of the network's image: the next ask for it says why.
  const failed = new Map<string, Error>()
  // The relay in a container, joined to the source, until either goes; false: a newer one took its place.
  const relays = new Map<string, End>()
  const net = {
    failed,
    why(name: string) {
      const e = failed.get(name)
      failed.delete(name)
      if (e) throw e
    },
    online: (name: string) => relays.has(name),
    cut: (name: string) => relays.get(name)?.kill(),
    stop() {
      for (const e of relays.values()) e.kill()
    },
    // into: exec's arguments, up to the relay's python.
    async relay(name: string, into: string[], mode: string[], source: End) {
      relays.get(name)?.kill()
      const p = Bun.spawn(
        [bin, 'exec', '-i', ...into, '-u', '-c', RELAY, mode[0]!, String(ALIVE.pingMs / 1000), ...mode.slice(1)],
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
    },
  }

  // A command that its source left still stops its container for a moment: what comes next for it waits (over).
  const running = new Map<string, Promise<unknown>>()
  // at: exec's arguments that name the container.
  async function execNow(at: string[], argv: string[], { env = {}, stdin, ms, signal, dir }: ExecOpts, name: string) {
    const began = performance.now()
    const p = Bun.spawn(
      [
        ...[bin, 'exec', ...(stdin ? ['-i'] : []), '-w', dir],
        ...[...Object.entries(env).flatMap(([k, v]) => ['-e', `${k}=${v}`]), ...at, ...measured(argv)],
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
        took = performance.now() - began
      await ended
      await Promise.race([read, Bun.sleep(1000)]) // a child it left may hold the pipe
      const { output, use } = readUse(Buffer.concat(kept).toString('utf8'), took)
      const tail = Buffer.from(output).subarray(-TAIL).toString('utf8')
      return {
        ...{ code: timedOut || signal?.aborted ? null : code, timedOut, output: tail },
        ...(use && { use }),
      }
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener('abort', end)
    }
  }
  return {
    ...{ cli, must, quietly, lines, net },
    over: (name: string) => running.get(name),
    exec(at: string[], argv: string[], o: ExecOpts): Promise<BoxExec> {
      const name = at.at(-1)!,
        r = execNow(at, argv, o, name)
      const done = r.catch(() => {}).finally(() => running.get(name) === done && running.delete(name))
      running.set(name, done)
      return r
    },
    tty(at: string[], argv: string[], { dir, cols, rows }: TtyOpts): BoxTty {
      const lead = `${HOME}/.duckdock-tty-${randomBytes(6).toString('hex')}`,
        q: Uint8Array[] = []
      let size = 0,
        held = false,
        over = false,
        killed = false,
        wake = () => {}
      const p = Bun.spawn(
        [bin, 'exec', '-it', '-w', dir, '-e', 'TERM=xterm-256color', ...at, 'sh', '-c', LEAD, lead, ...argv],
        {
          terminal: {
            ...{ cols, rows },
            data(_, b) {
              q.push(new Uint8Array(b))
              // the client waits with its reader: nothing else holds back a program that never stops writing
              if ((size += b.length) > SHOWN_MAX && !held) ((held = true), p.kill('SIGSTOP'))
              wake()
            },
          },
        },
      )
      void exitOf(p).then(async () => {
        await Bun.sleep(100) // its last bytes
        over = true
        wake()
      })
      return {
        shows: (async function* () {
          for (;;) {
            const b = q.shift()
            if (b) {
              size -= b.length
              if (held && size < SHOWN_MAX / 2) ((held = false), p.kill('SIGCONT'))
              yield b
            } else if (over) return
            else await new Promise<void>((r) => (wake = r))
          }
        })(),
        type: (b) => void (over || p.terminal!.write(b)),
        size: (c, r) => void (over || p.terminal!.resize(c, r)),
        kill() {
          if (killed) return
          killed = true
          p.kill('SIGKILL')
          void cli(['exec', ...at, 'sh', '-c', LED, lead]) // with no container it has ended
        },
      }
    },
    async out(at: string[], argv: string[], dir: string, stdin: string, source: End) {
      const p = Bun.spawn([bin, 'exec', '-i', '-w', dir, ...at, ...argv], {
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
}
