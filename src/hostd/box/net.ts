// The network of a container that commands run in: it is the source's, the host of the chat, wherever the container is. The
// container has no way out of Docker's at all. A relay (box/relay.py) in one next to it takes each connection and each
// name. It passes them down its stdin and stdout, as streams of a mux (box/mux.ts), to the source, which connects and
// resolves by itself (serveNet), and for a sandbox goes to public addresses alone. The connection gone, there is no
// network.
import { type LookupAddress } from 'node:dns'
import { lookup } from 'node:dns/promises'
import { connect, type Socket } from 'node:net'

import { isPublic } from '../../node/public-ip.ts'
import { HostError, PACKAGES } from '../../protocol.ts'
import { type End, endPair, socketEnd, taker, through } from '../splice.ts'
import { createMux } from './mux.ts'

// What the relay's image is made of (box/docker.ts): Python's, and iptables from Alpine by the source's network, which
// may come up a moment later.
export const NET_BASE = 'python:3.14-alpine'
export const NET_ADD = [
  ...['sh', '-c', 'for i in 1 2 3 4 5 6 7 8; do apk add --no-cache iptables && exit; sleep 1; done; exit 1'],
]

// What it may go to. public: public addresses alone; sites: of these those of the names in it. shut: told of each other
// one that was asked for.
type Sites = { sites: ReadonlySet<string>; shut: (what: string) => void }
export type Reach = 'all' | 'public' | Sites
const REGISTRIES: ReadonlySet<string> = new Set(PACKAGES)
// They serve their signed files without TLS.
const PLAIN = new Set(PACKAGES.filter((x) => x.endsWith('.debian.org') || x.endsWith('.ubuntu.com')))
// port: 0 for a name.
const opens = (sites: ReadonlySet<string>, host: string, port: number) =>
  sites.has(host) && (!port || port === 443 || (port === 80 && (PLAIN.has(host) || !REGISTRIES.has(host))))
// The addresses of a name that it may go to. It connects to one of these, never to the name: a name whose answer changes
// in between gets nowhere else.
async function allowed(host: string, reach: Reach): Promise<LookupAddress[]> {
  const all = await lookup(host, { all: true }).catch(() => [])
  return reach === 'all' ? all : all.filter((x) => isPublic(x.address))
}
const DIAL_MS = 15_000
async function dial(host: string, port: number, reach: Reach, ms = DIAL_MS): Promise<Socket | null> {
  for (const { address } of await allowed(host, reach)) {
    const x = connect({ host: address, port, allowHalfOpen: true, noDelay: true })
    const up = await new Promise<boolean>((r) => {
      const late = setTimeout(() => r(false), ms)
      x.once('connect', () => (clearTimeout(late), r(true))).on('error', () => (clearTimeout(late), r(false)))
    })
    if (up) return x
    x.destroy()
  }
  return null
}

// The source's half, over the relay's stdin and stdout: until the relay goes. ports: those that listen on this
// machine's localhost now. reach: asked for each connection, so a change of the human's holds at once.
export async function serveNet(c: End, reach: () => Reach) {
  const { line, rest } = taker(c.read)
  await line().catch((e: unknown) => {
    throw e instanceof HostError ? e : new Error("the container's network did not start")
  })
  const mux = createMux({ ...c, read: rest() }, true, (s) => void one(s, reach()).catch(s.kill))
  return {
    closed: mux.closed,
    kill: mux.kill,
    // Once the relay has them.
    ports: async (l: number[]) => {
      const s = mux.open()
      void s.write(new TextEncoder().encode(JSON.stringify(l)))
      void s.end()
      for await (const _ of s.read);
    },
  }
}
// What a connection or a name asks for: the port, 0 for a name, and the host.
async function asked(s: End) {
  const { take, rest } = taker(s.read)
  const bytes = async (n: number) => Buffer.concat(await Array.fromAsync(take(n)))
  const head = await bytes(3),
    name = await bytes(head[2]!)
  return { head: Buffer.concat([head, name]), port: head.readUInt16BE(0), host: name.toString(), rest }
}
// The name that a TLS client's first record asks for; null: none, or it hides it (ECH) from all but the server.
function helloName(b: Buffer, hidden = false): string | null {
  try {
    let at = 0
    const num = (n: number) => ((at += n), b.readUIntBE(at - n, n))
    if (num(1) !== 1 || num(3) !== b.length - 4) return null // one whole ClientHello
    at += 34
    for (const n of [1, 2, 1]) at = num(n) + at
    let name: string | null = null
    for (const end = num(2) + at; at < end;) {
      const kind = num(2),
        next = num(2) + at
      if (kind === 0xfe0d && !hidden) return null
      if (kind === 0) {
        // one name, of the kind that is a host's
        if (name !== null || num(2) !== next - at || num(1) !== 0 || num(2) !== next - at) return null
        name = b.toString('latin1', at, next).toLowerCase()
      }
      at = next
    }
    return name
  } catch {
    return null
  }
}
// What a client sends, if its TLS asks for host. The address alone does not say where it goes: many sites share one, and
// the name in the TLS picks among them. A browser may seem to hide the name: a site that the human opened takes that.
async function onlyTo(read: AsyncIterable<Uint8Array>, host: string): Promise<AsyncIterable<Uint8Array>> {
  const { take, rest } = taker(read)
  const bytes = async (n: number) => Buffer.concat(await Array.fromAsync(take(n)))
  const head = await bytes(5),
    size = head.readUInt16BE(3)
  if (head[0] !== 22 || size > 1 << 14) throw new Error('no TLS')
  const hello = await bytes(size)
  if (helloName(hello, !REGISTRIES.has(host)) !== host) throw new Error('another site')
  return (async function* () {
    yield Buffer.concat([head, hello])
    yield* rest()
  })()
}
// A connection to a site that is open, joined with the one that asked: s. read: what s sends.
async function join(x: Socket, s: End, read: AsyncIterable<Uint8Array>, host: string, port: number) {
  const far = socketEnd(x)
  try {
    await through(far, { ...s, read: port === 443 ? await onlyTo(read, host) : read })
  } catch (e) {
    far.kill()
    throw e // the caller cuts s
  }
}
// The source of a build's network, as the relay sees it: this host goes to PACKAGES by itself, for its way there may be
// a hundred times faster than through the source. All else goes to the source, as every command's does, and so does what
// this host does not reach: a firewall may hold it.
export function buildNet(source: End, mine: ReadonlySet<string> = REGISTRIES): End {
  const [given, at] = endPair(),
    shut = new Set<string>()
  // To one of PACKAGES from here, a name (port 0) or a connection; false: not from here.
  async function direct(s: End, host: string, port: number) {
    if (!opens(mine, host, port) || shut.has(host)) return false
    const x = port ? await dial(host, port, 'public', 5000) : (await allowed(host, 'public')).length > 0
    if (!x) return (shut.add(host), false)
    await s.write(new Uint8Array([0]))
    if (x === true) await s.end()
    else await join(x, s, s.read, host, port)
    return true
  }
  void (async () => {
    const { line, rest } = taker(at.read)
    await source.write(new TextEncoder().encode(`${await line()}\n`))
    const near = createMux({ ...at, read: rest() }, true, (s) => void route(s).catch(s.kill))
    const far = createMux(source, false, (s) => void through(s, near.open()))
    async function route(s: End) {
      const { head, port, host, rest } = await asked(s)
      const on = { ...s, read: rest() }
      if (await direct(on, host.toLowerCase(), port)) return
      const to = far.open()
      void to.write(head)
      await through(on, to)
    }
    void near.closed.then(far.kill)
    void far.closed.then(near.kill)
  })().catch(() => (source.kill(), at.kill()))
  return given
}
// One connection or one name (port 0) that a command asked for. The first byte back: 0, it is there.
async function one(s: End, reach: Reach) {
  const { port, host: as, rest } = await asked(s)
  const host = as.toLowerCase()
  const say = (ok: boolean) => s.write(new Uint8Array([ok ? 0 : 1]))
  const held = typeof reach === 'object'
  if (held && !opens(reach.sites, host, port)) {
    // Apple's sandbox asks here for a port of its own that nothing listens on
    if (host !== 'localhost') reach.shut(reach.sites.has(host) ? `${host}:${port}` : host)
    await say(false)
    return void s.end()
  }
  if (!port) {
    await say((await allowed(host, reach)).length > 0)
    return void s.end()
  }
  const x = await dial(host, port, reach)
  await say(!!x)
  if (!x) return void s.end()
  if (held) await join(x, s, rest(), host, port)
  else await through(socketEnd(x), { ...s, read: rest() })
}
