// The network of a container that commands run in: it is the source's, the host of the chat, wherever the container is. The
// container has no way out of Docker's at all. A relay (box-relay.py) in one next to it takes each connection and each
// name. It passes them down its stdin and stdout, as streams of a mux (mux.ts), to the source, which connects and
// resolves by itself (serveNet), and for a sandbox goes to public addresses alone. The connection gone, there is no
// network.
import { type LookupAddress } from 'node:dns'
import { lookup } from 'node:dns/promises'
import { BlockList, connect, isIPv6, type Socket } from 'node:net'
import { networkInterfaces } from 'node:os'

import { HostError } from '../protocol.ts'
import { createMux } from './mux.ts'
import { type End, endPair, socketEnd, taker, through } from './splice.ts'

// What the relay's image is made of (box-docker.ts): Python's, and iptables from Alpine by the source's network, which
// may come up a moment later.
export const NET_BASE = 'python:3.14-alpine'
export const NET_ADD = [
  ...['sh', '-c', 'for i in 1 2 3 4 5 6 7 8; do apk add --no-cache iptables && exit; sleep 1; done; exit 1'],
]

const closed = new BlockList()
for (const [a, bits] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10], // carrier NAT, and Tailscale's
  ['127.0.0.0', 8],
  ['169.254.0.0', 16], // link-local, and the clouds' metadata
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['224.0.0.0', 3], // multicast, reserved, broadcast
] as const)
  closed.addSubnet(a, bits, 'ipv4')
// IPv6: global unicast (2000::/3) alone, less what carries an IPv4 address inside.
const global6 = new BlockList()
global6.addSubnet('2000::', 3, 'ipv6')
closed.addSubnet('2001::', 32, 'ipv6') // Teredo
closed.addSubnet('2002::', 16, 'ipv6') // 6to4

// This host's own addresses. In IPv6 its whole network: a neighbour at home has a global address too.
const ownNets = () =>
  Object.values(networkInterfaces()).flatMap((l = []) => l.map((x) => (isIPv6(x.address) && x.cidr) || x.address))
// Nobody's own network, nor this host's (own: tests).
export function isPublic(a: string, own = ownNets()) {
  const kind = (x: string) => (isIPv6(x) ? 'ipv6' : 'ipv4')
  const mine = new BlockList()
  for (const x of own) {
    const [net = '', bits] = x.split('/')
    if (bits) mine.addSubnet(net, Number(bits), kind(net))
    else mine.addAddress(net, kind(net))
  }
  const v = kind(a)
  return !closed.check(a, v) && !mine.check(a, v) && (v === 'ipv4' || global6.check(a, v))
}

// reach: a sandbox goes to public addresses alone.
export type Reach = 'all' | 'public'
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
// machine's localhost now.
export async function serveNet(c: End, reach: Reach) {
  const { line, rest } = taker(c.read)
  await line().catch((e: unknown) => {
    throw e instanceof HostError ? e : new Error("the container's network did not start")
  })
  const mux = createMux({ ...c, read: rest() }, true, (s) => void one(s, reach).catch(s.kill))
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
// Where an image's build gets its packages: these serve files that anybody may read, and take nothing without a login.
const PACKAGES = new Set([
  ...['registry.npmjs.org', 'registry.yarnpkg.com', 'npm.jsr.io', 'nodejs.org'],
  ...['pypi.org', 'files.pythonhosted.org', 'rubygems.org', 'index.rubygems.org', 'repo.packagist.org'],
  ...['index.crates.io', 'static.crates.io', 'crates.io', 'static.rust-lang.org', 'proxy.golang.org', 'sum.golang.org'],
  ...['repo.maven.apache.org', 'repo1.maven.org', 'plugins.gradle.org', 'services.gradle.org', 'api.nuget.org'],
  ...['deb.debian.org', 'security.debian.org', 'archive.ubuntu.com', 'security.ubuntu.com', 'ports.ubuntu.com'],
  ...['dl-cdn.alpinelinux.org'],
])
// The source of a build's network, as the relay sees it: this host goes to PACKAGES by itself, for its way there may be
// a hundred times faster than through the source. All else goes to the source, as every command's does, and so does what
// this host does not reach: a firewall may hold it.
export function buildNet(source: End, mine: ReadonlySet<string> = PACKAGES): End {
  const [given, at] = endPair(),
    shut = new Set<string>()
  // To one of PACKAGES from here, a name (port 0) or a connection; false: not from here.
  async function direct(s: End, host: string, port: number) {
    if (!mine.has(host) || shut.has(host) || ![0, 80, 443].includes(port)) return false
    const x = port ? await dial(host, port, 'public', 5000) : (await allowed(host, 'public')).length > 0
    if (!x) return (shut.add(host), false)
    await s.write(new Uint8Array([0]))
    if (x === true) await s.end()
    else await through(socketEnd(x), s)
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
  const { port, host, rest } = await asked(s)
  const say = (ok: boolean) => s.write(new Uint8Array([ok ? 0 : 1]))
  if (!port) {
    await say((await allowed(host, reach)).length > 0)
    return void s.end()
  }
  const x = await dial(host, port, reach)
  await say(!!x)
  if (!x) return void s.end()
  await through(socketEnd(x), { ...s, read: rest() })
}
