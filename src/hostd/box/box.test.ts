// The containers that commands run in (box/host.ts, box/docker.ts, box/net.ts) on this machine's Docker, else skipped;
// with SANDBOX_TESTS (CI) it fails instead. BOX_ENGINE=apple: on Apple's container (box/apple.ts), whose service runs
// already. Another host and the chat's are two ends of one socket.
import { afterAll, afterEach, expect, test } from 'bun:test'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { type AddressInfo, connect, createServer, type Socket } from 'node:net'
import { networkInterfaces } from 'node:os'
import { join } from 'node:path'
import { duplexPair } from 'node:stream'
import { connect as secure } from 'node:tls'

import { lifetime } from '../../lib/lifetime.ts'
import { limits } from '../../node/limits.ts'
import { isPublic } from '../../node/public-ip.ts'
import { isKind } from '../../protocol.ts'
import { asMachineId } from '../../protocol/ids.ts'
import type { BoxSettings } from '../../schema/settings.ts'
import { cleanup, temp, until } from '../hostd-harness.ts'
import { type End, endPair, socketEnd, taker } from '../splice.ts'
import { type BoxAt, boxPort } from './ask.ts'
import { boxDocker } from './docker.ts'
import { take } from './files.ts'
import { createBoxHost, OWN, type Owner } from './host.ts'
import { createMux } from './mux.ts'
import { buildNet, serveNet } from './net.ts'
import { createBoxServe } from './serve.ts'

const apple = process.env.BOX_ENGINE === 'apple'
const ready =
  apple || !!process.env.SANDBOX_TESTS || (await boxDocker({ id: 'none', pulls: true }).state()).state === 'ready'
const made: (() => Promise<void>)[] = []
afterEach(cleanup)
afterAll(() => Promise.all(made.map((clear) => clear())))

// How a chat's host asks for containers: far: another one's, over a socket; else its own.
async function setup(far: boolean, more: BoxSettings = {}) {
  const home = await temp(),
    machine = asMachineId(randomUUID()),
    owner: Owner = far ? machine : OWN
  const conf: BoxSettings = { memory: 1, cpus: 1, max: 1, battery: true, apple, ...more }
  mkdirSync(join(home, 'tmp'), { recursive: true })
  if (apple) mkdirSync(join(home, 'apple/kernels/its'), { recursive: true }) // as one installed whole
  const boxes = createBoxHost({
    home,
    settings: () => conf,
    alive: () => true,
    nameOf: () => 'server',
    complain: () => {},
    meter: () => 0, // the tests' own machine can be full
  })
  const engine = boxes.engineOf(owner)
  if (ready) made.push(engine.clear)
  const serve = createBoxServe({ home, redact: (x) => x, boxes, gives: () => conf.give !== false, leave: () => {} })
  const way = async () => {
    const l = createServer().listen(0, '127.0.0.1')
    await once(l, 'listening')
    const a = connect((l.address() as AddressInfo).port, '127.0.0.1')
    const [b] = (await once(l, 'connection')) as [Socket]
    l.close()
    createMux(socketEnd(b), false, (s) => void serve(owner, s))
    return createMux(socketEnd(a), true, (s) => s.kill())
  }
  let mux = await way()
  const port = boxPort(async () => {
    if (far) return mux.open()
    const [ask, answer] = endPair()
    void serve(owner, answer)
    return ask
  })
  return {
    ...{ port, boxes, engine, owner, conf, tmp: join(home, 'tmp'), files: join(home, 'boxes', owner) },
    list: async () => (await boxes.list()).boxes,
    cut: () => mux.kill(),
    again: async () => void (mux = await way()),
  }
}
const shOf =
  (b: BoxAt) =>
  (cmd: string, ms = 30_000, signal?: AbortSignal) =>
    b.exec(['sh', '-c', `exec 2>&1; ${cmd}`], { ms, signal }) // every command's stderr, in its place

// The break: code in a sandbox reaches the host, its private network or a cloud's metadata.
test('a sandbox goes to public addresses alone', () => {
  const own = ['8.8.4.4', '2a02:1:2:3::5/64'] // public addresses of the host's own, and the network at home
  for (const a of [
    ...['127.0.0.1', '0.0.0.0', '10.0.0.1', '172.17.0.1', '192.168.1.1', '100.100.100.100', '169.254.169.254'],
    ...['198.18.0.2', '224.0.0.1', '::1', '::', '::ffff:127.0.0.1', '::ffff:7f00:1', 'fd00::1', 'fe80::1'],
    ...['2002:7f00:1::', '2001::1', '64:ff9b::7f00:1', '8.8.4.4', '2a02:1:2:3::9'],
  ])
    expect([a, isPublic(a, own)]).toEqual([a, false])
  for (const a of ['1.1.1.1', '2606:4700:4700::1111']) expect([a, isPublic(a, own)]).toEqual([a, true])
})

// The break: an image's build for another host's chats reaches this host's own network, or goes out here past the registries.
test('a build goes out from its own host to the package registries alone', async () => {
  const [source, chat] = endPair()
  const relay = buildNet(source, new Set(['registry.npmjs.org', 'localhost']))
  void relay.write(new TextEncoder().encode('ok\n'))
  const { line, rest } = taker(chat.read)
  expect(await line()).toBe('ok')
  const seen: string[] = []
  const say = async (s: End) => {
    for await (const b of s.read)
      (seen.push(new TextDecoder().decode(b.subarray(3))), void s.write(new Uint8Array([7])))
  }
  const far = createMux({ ...chat, read: rest() }, true, (s) => void say(s).catch(() => {}))
  const net = createMux(relay, false, () => {})
  const ask = async (host: string, port = 0) => {
    const s = net.open()
    void s.write(Buffer.concat([Buffer.from([port >> 8, port & 255, host.length]), Buffer.from(host)]))
    for await (const b of s.read) return b[0]
  }
  try {
    // 0: this host's word; 7: the source's, for what this host may not reach or does not
    expect([await ask('registry.npmjs.org'), await ask('localhost', 80), await ask('registry.npmjs.org', 22)]).toEqual([
      ...[0, 7, 7],
    ])
    expect([await ask('db.internal', 5432), await ask('evil.registry.npmjs.org', 443)]).toEqual([7, 7])
    expect(seen).toEqual(['localhost', 'registry.npmjs.org', 'db.internal', 'evil.registry.npmjs.org'])
  } finally {
    far.kill()
  }
})

// The break: code in a sandbox sends the project to another site behind an address that is open.
test('a site that is open is reached under its own TLS name alone', async () => {
  const hello = async (servername: string) => {
    const [socket, b] = duplexPair()
    secure({ socket, servername }).on('error', () => {})
    return (await once(b, 'data'))[0] as Buffer
  }
  const [source, box] = endPair(),
    shut: string[] = [],
    npm = 'registry.npmjs.org'
  void box.write(Buffer.from('ok\n'))
  await serveNet(source, () => ({ sites: new Set([npm]), shut: (x) => shut.push(x) }))
  const mux = createMux(box, false, () => {})
  // The word on the connection, then the kind of the first TLS record that comes back.
  const ask = async (host: string, port = 443, first: Uint8Array = Buffer.from('GET / HTTP/1.0\r\n\r\n'), got = '') => {
    const s = mux.open()
    void s.write(Buffer.concat([Buffer.from([port >> 8, port & 255, host.length]), Buffer.from(host), first]))
    const read = async () => {
      for await (const b of taker(s.read).take(2)) got += Buffer.from(b).toString('hex')
    }
    await read().catch(() => {}) // cut
    return got
  }
  expect(await ask(npm, 443, await hello(npm))).toBe('0016')
  expect((await ask(npm, 443, await hello('github.com'))) + (await ask(npm))).toBe('0000')
  expect((await ask('github.com')) + (await ask('1.1.1.1')) + (await ask(npm, 80))).toBe('010101')
  expect(shut).toEqual(['github.com', '1.1.1.1', `${npm}:80`])
  mux.kill()
})

test.skipIf(!ready).each([
  ['this host', false],
  ['another host', true],
])(
  'a sandbox on %s reaches neither host nor another container, and holds its code',
  async (_, far) => {
    const { port, engine, conf, owner, boxes } = await setup(far, { max: 2 })
    const { signal } = new AbortController()
    const b = port.at('a', { dir: '/work', sandbox: true }),
      sh = shOf(b)
    const here = Bun.serve({ port: 0, hostname: '0.0.0.0', fetch: () => new Response('secret') })
    const lan = Object.values(networkInterfaces()).flatMap((l) => l?.filter((x) => x.family === 'IPv4') ?? [])
    try {
      await port.place({ name: 'a', project: 'app', sandbox: true }, signal)
      await b.create('alpine:3.23')
      await b.up()
      const inside = await sh(
        'pwd; id -u; grep CapEff /proc/self/status; touch /etc/x || echo shut; ls /var/run/docker.sock; env',
      )
      expect(inside.output).toMatch(/^\/work\n1000\nCapEff:\s+0+\n(?=.*shut\n).*No such file/s)
      expect(inside.output).not.toMatch(/proxy=./i)
      // the internet by name; a name of the private side is not there
      expect((await sh('wget -T9 -qO- https://registry.npmjs.org/is-odd/latest')).output).toContain('"is-odd"')
      for (const n of ['localhost', 'host.docker.internal', 'nope.invalid'])
        expect((await sh(`nslookup ${n}`)).output).toContain('NXDOMAIN')
      // no address reaches the host's servers
      const hosts = ['127.0.0.1', '172.17.0.1', '169.254.169.254', ...lan.map((x) => x.address)]
      const asks = hosts.map((h) => `wget -T3 -qO- http://${h}:${here.port} && echo reached`).join('; ')
      expect((await sh(asks, 60_000)).output).not.toMatch(/secret|reached/)
      // nor another sandbox's
      const c = port.at('b', { dir: '/work', sandbox: true })
      await port.place({ name: 'b', project: 'app', sandbox: true }, signal)
      await c.create('alpine:3.23')
      await c.up()
      const at = (await shOf(c)("ip -4 -o addr show | grep -o '198[0-9.]*' | head -1")).output.trim()
      expect(at).toMatch(apple ? /^$/ : /^198\./) // Apple's has no network at all
      await shOf(c)('(while :; do echo own | nc -l -p 8099; done) >/dev/null 2>&1 &')
      if (at) expect((await shOf(c)(`nc -w 3 ${at} 8099 </dev/null`)).output).toBe('own\n')
      expect((await sh(`nc -w 3 ${at} 8099 </dev/null`)).output).not.toContain('own')

      // a timeout ends all of it, and its files stay
      const late = await sh('echo kept >f; (setsid sleep 777 &); sleep 60', 2000)
      expect(late).toMatchObject({ code: null, timedOut: true })
      await b.up()
      expect((await sh('cat f; ps -o args | grep -c "[s]leep 777"')).output).toBe('kept\n0\n')
      // the human of the host that runs it shuts the internet
      conf.network = false
      await b.up()
      expect((await sh('wget -T3 -qO- https://registry.npmjs.org/is-odd/latest')).code).not.toBe(0)
      expect((await sh('cat f')).output).toBe('kept\n')
      await boxes.remove(owner, 'a')
      expect((await engine.boxes()).map((x) => x.name)).toEqual(['b'])
    } finally {
      void here.stop(true)
    }
  },
  180_000,
)

test.skipIf(!ready)(
  'a container on another host has the network of the chat’s host alone, and nothing in it outlives the connection',
  async () => {
    const [one, two] = await Promise.all([setup(true), setup(true)])
    const { signal } = new AbortController()
    const b = one.port.at('a', { dir: '/srv/of a', sandbox: false }),
      sh = shOf(b),
      place = (name = 'a') => one.port.place({ name, project: 'app', sandbox: false }, signal)
    const here = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      fetch: async (r) => new Response(`source ${(await r.arrayBuffer()).byteLength}\n`),
    })
    const at = `http://localhost:${here.port}`
    try {
      await place()
      await b.create('alpine:3.23')
      await b.up()
      // its folder, its user, no right over the network
      const inside = await sh('pwd; id -u; grep CapEff /proc/self/status; ip route del local default dev lo')
      expect(inside.output).toMatch(/^\/srv\/of a\n1000\nCapEff:\s+0+\n.*not permitted/s)
      // no domain of this host's: a short name would lead to its private servers, not the source's
      expect((await sh('grep ^search /etc/resolv.conf')).output).toBe('')
      // files in
      const put = await b.exec(['sh', '-c', 'cat >f; wc -c <f'], {
        ms: 9000,
        stdin: new Blob(['x'.repeat(3e6)]),
      })
      expect(put.output.trim()).toBe('3000000')
      // the source's own localhost, a server of its own first, a name that is not, a port that is shut
      expect((await sh(`wget -qO- --post-file f ${at}`)).output).toBe('source 3000000\n')
      expect((await sh('(echo own | nc -l -p 8099 &) ; sleep 1; nc 127.0.0.1 8099')).output).toBe('own\n')
      expect((await sh('wget -T5 -qO- http://nope.invalid')).output).toContain('bad address')
      expect((await sh('wget -T5 -qO- http://127.0.0.1:9')).output).toContain('refused')
      // the internet too, by name and by address, through the source alone
      expect((await sh('wget -T9 -qO- https://registry.npmjs.org/is-odd/latest')).output).toContain('"is-odd"')

      // two names at once keep their own addresses, and many names cost nothing that stays
      const both =
        'for i in 1 2 3; do for h in registry.npmjs.org github.com; do nslookup $h & done; wait; done >/dev/null'
      const names =
        'for h in registry.npmjs.org github.com; do nslookup $h | grep -o "198.18.*"; done | sort -u | wc -l'
      expect((await sh(`${both}; ${names}`)).output.trim()).toBe('2')
      // a download that its server cuts is no whole one
      const half = createServer(
        (x) => (x.write('HTTP/1.0 200 OK\r\n\r\npart'), setTimeout(() => x.resetAndDestroy(), 300)),
      )
      await once(half.listen(0, '127.0.0.1'), 'listening')
      await b.up() // a port that listens since then
      expect((await sh(`wget -qO- http://127.0.0.1:${(half.address() as AddressInfo).port}`)).code).not.toBe(0)
      half.close()

      // another source finds neither the box nor its image
      const theirs = two.engine
      expect([await theirs.boxes(), await theirs.need('alpine:3.23'), await theirs.room('a')]).toEqual([
        [],
        'base',
        null,
      ])
      // nor does anything run without a place, and max of them have one
      await expect(two.port.at('a', b).up()).rejects.toThrow('has no place')
      const second = place('b')
      expect(await Promise.race([second, Bun.sleep(300).then(() => 'waits')])).toBe('waits')

      // stopped by the source: all of the command ends, and the box works again
      const stop = new AbortController()
      const long = sh('(setsid sleep 777 &); sleep 60', 60_000, stop.signal)
      await Bun.sleep(500)
      stop.abort()
      expect(await long).toMatchObject({ code: null, timedOut: false })
      await b.up()
      expect((await sh('wc -c <f; ps -o args | grep -c "[s]leep 777"')).output).toBe('3000000\n0\n')

      // the connection lost: the command fails at once and all in its box stops; then no network until the source is back
      const lost = sh('echo started; sleep 60').catch((e: { kind?: string }) => e.kind)
      await Bun.sleep(500)
      one.cut()
      expect(await lost).toBe('disconnected')
      await one.again()
      const rows = async () => (await one.list()).map((x) => `${x.from} ${x.project} ${x.name} ${x.state}`)
      for (let i = 0; i < 50 && (await rows()).some((x) => !x.endsWith('stopped')); i++) await Bun.sleep(100)
      expect(await rows()).toEqual(['server app a stopped'])
      expect(await place()).toMatchObject({ there: true })
      await b.up()
      expect((await sh(`wget -qO- ${at}`)).output).toBe('source 0\n')
      // the executor's human ends it: the command says so
      const ended = sh('sleep 60').catch((e: Error) => e.message)
      await Bun.sleep(500)
      await expect(one.boxes.drop(one.owner, 'a')).rejects.toThrow('stop it first')
      await one.boxes.stop(one.owner, 'a')
      expect(await ended).toContain('stopped the command')
      await b.remove()
      expect(await one.list()).toEqual([])
    } finally {
      void here.stop(true)
    }
  },
  180_000,
)

// The breaks: commands take more memory than the host gives, by their places or past them, or one that waits no more
// holds the others back.
test.skipIf(!ready)(
  'a host gives no place above its memory, and one that stops to wait leaves the line',
  async () => {
    const { port, boxes } = await setup(true, { cpus: 4 }),
      { signal } = new AbortController()
    const { memory: free } = await boxes.room() // others' containers may hold some
    const part = (n: number) => Math.floor(free * n)
    const place = (name: string, memory?: number, stop = signal) =>
      port.place(
        { name, project: 'app', sandbox: false, cmd: name, need: { cores: 0.1, ...(memory && { memory }) } },
        stop,
      )
    const now = async () => (await boxes.now()).runs.map((r) => r.cmd).sort()
    const a = await place('a', part(0.5))
    const gone = new AbortController(),
      b = place('b', part(0.6), gone.signal).catch(() => 'gone')
    await until(async () => (await boxes.room()).waiting === 1, 10_000, 'b in the line')
    const c = place('c', part(0.1))
    expect(await now()).toEqual(['a'])
    gone.abort()
    expect(await b).toBe('gone')
    const last = await c
    expect(await now()).toEqual(['a', 'c'])
    // one that nobody measured has the host to itself
    const d = place('d')
    a.release()
    await until(async () => (await now()).join() === 'c', 10_000, 'a is over')
    last.release()
    expect([(await d).there, (await boxes.room()).alone]).toEqual([false, true])
    await expect(place('e', 2 ** 31)).rejects.toThrow('more memory')

    ;(await d).release()
    const e = await place('e', part(0.3)),
      at = port.at('e', { dir: '/work', sandbox: false })
    await at.create('alpine:3.23')
    await at.up()
    const has = "awk '/MemTotal/ {print $2 * 1024}' /proc/meminfo; cat /sys/fs/cgroup/memory.max"
    const most = (await shOf(at)(has)).output.trim().split('\n').map(Number).filter(Boolean)
    expect(Math.min(...most)).toBeLessThan(part(0.35))
    e.release()
    expect((await place('e', part(0.2))).there).toBe(true)
  },
  60_000,
)

// The break: a host that is let in for its own chats brings the pool's commands too, though the human closed that.
test('a host that gives nothing to the pool refuses its asks, and takes a chat’s own', async () => {
  const { port } = await setup(true, { give: false }),
    { signal } = new AbortController()
  const shut = async (p: Promise<unknown>) => isKind(await p.catch((e: unknown) => e), 'refused')
  const place = (more: object) => port.place({ name: 'e', project: 'app', sandbox: false, ...more }, signal)
  const asks = [port.room(), place({ need: { cores: 1 } }), place({ cmd: 'x' }), place({ build: true }), place({})]
  expect(await Promise.all(asks.map(shut))).toEqual([true, true, true, true, false])
})

// The break: the files came in part, and the agent reads that none did.
test('a take that is cut names what it put in the workspace', async () => {
  const dir = await temp(),
    bytes = (x: string) => new TextEncoder().encode(x)
  const out = async (argv: string[]) =>
    (async function* () {
      if (argv[2]!.includes('find')) return void (yield bytes('./dist/a\0./dist/b\0\0'))
      yield bytes('f 2\na\nf 5\nb')
    })()
  const got = await take({ out }, dir, ['dist'], await temp(), new AbortController().signal)
  expect(got.taken).toEqual(['dist/a'])
  expect(got.refused).toHaveLength(1)
  expect(readdirSync(join(dir, 'dist'))).toEqual(['a'])
})

// The break: a command writes past the workspace, or into .git, through what its container says of its files.
test.skipIf(!ready).each(['alpine:3.23', 'debian:stable-slim'])(
  'take brings what it names, and nothing leads it out of the workspace (%s)',
  async (image) => {
    const { port, tmp } = await setup(false)
    const dir = await temp(),
      far = await temp()
    const { signal } = new AbortController()
    const b = port.at('a', { dir: '/work', sandbox: true })
    await port.place({ name: 'a', project: 'app', sandbox: true }, signal)
    await b.create(image)
    await b.up()
    const put = await shOf(
      b,
    )(`mkdir -p dist/deep dist/.git way sub; echo a >dist/a; head -c 9000000 /dev/zero >dist/deep/big
      echo x >dist/.git/config; echo x >'dist/sp ace é'; printf 'x' >"dist/$(printf 'li\nne')"; echo x >run; chmod +x run
      ln -s /etc/passwd dist/link; echo in >way/file; echo in >docs; echo x >top; echo no >other; ln -s dist/a lone`)
    expect(put).toMatchObject({ code: 0 })
    symlinkSync(far, join(dir, 'way'))
    mkdirSync(join(dir, 'docs'))
    writeFileSync(join(dir, 'top'), 'was\n')
    const paths = ['dist', 'run', 'way', 'docs', 'top', 'lone', 'none']
    const got = await take(b, dir, paths, tmp, signal)
    expect(got.taken.sort()).toEqual(['dist/a', 'dist/deep/big', 'dist/li\nne', 'dist/sp ace é', 'run', 'top'])
    expect(got.refused.map((x) => x.split(' ')[0]!.replace(':', '')).sort()).toEqual(
      ['dist/link', 'docs', 'lone', 'none', 'way/file'].sort(),
    )
    expect(lstatSync(join(dir, 'dist/deep/big')).size).toBe(9_000_000)
    expect(lstatSync(join(dir, 'run')).mode & 0o111).toBeGreaterThan(0)
    expect(readFileSync(join(dir, 'top'), 'utf8')).toBe('x\n')
    expect([readdirSync(far), existsSync(join(dir, 'dist/.git')), existsSync(join(dir, 'other'))]).toEqual([
      ...[[], false, false],
    ])
    await until(() => !readdirSync(tmp).length, 5000, 'nothing left')
  },
  120_000,
)

// The break: a host of the pool with no container lately deletes its images each day, and makes them again.
test('the images stay while a chat’s host asks for them, and go after that', async () => {
  const { port, boxes, engine, files } = await setup(true)
  made.pop() // nothing of it is Docker's
  let cleared = 0
  Object.assign(engine, {
    ...{ labels: async () => ({ 'duckdock.tree': 't' }), boxes: async () => [], clear: async () => void cleared++ },
  })
  const old = () => utimesSync(files, 0, 0),
    life = lifetime()
  mkdirSync(files, { recursive: true })
  old()
  expect(await port.image('layer-x')).toEqual({ tree: 't' })
  boxes.start(life)
  await Bun.sleep(limits.boxTickMs * 3)
  expect(cleared).toBe(0)
  old()
  await until(() => cleared, 10_000, 'the images gone')
  life.stop()
  expect(existsSync(files)).toBe(false)
})
