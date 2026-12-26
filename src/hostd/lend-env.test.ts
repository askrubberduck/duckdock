// The environments of an executor (lend-service.ts, lend-docker.ts, lend-net.ts) on this machine's Docker, else
// skipped; with SANDBOX_TESTS (CI) it fails instead. The source and the executor are two ends of one socket.
import { afterAll, afterEach, expect, test } from 'bun:test'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdirSync } from 'node:fs'
import { type AddressInfo, connect, createServer, type Socket } from 'node:net'
import { join } from 'node:path'

import { asMachineId, asWorkspaceId } from '../ids.ts'
import { cleanup, temp } from './hostd-harness.ts'
import { lendDocker } from './lend-docker.ts'
import { createLendService, lendEngine } from './lend-service.ts'
import { createMux } from './mux.ts'
import { dockerEngine } from './sandbox-docker.ts'
import { socketEnd } from './splice.ts'

const ready =
  !!process.env.SANDBOX_TESTS
  || (await dockerEngine({ id: '', engine: '', home: await temp(), beside: (n) => n }).state()).state === 'ready'
const made: ReturnType<typeof lendDocker>[] = []
afterEach(cleanup)
afterAll(() => Promise.all(made.map((e) => e.clear())))

async function pair() {
  const home = await temp(),
    machine = asMachineId(randomUUID())
  mkdirSync(join(home, 'tmp'), { recursive: true })
  made.push(lendDocker({ source: machine, home }))
  const allow = () => ({ memory: 1, cpus: 1, max: 1, network: true })
  const service = createLendService({ home, redact: (x) => x, allow })
  let cut = () => {}
  const way = async () => {
    const l = createServer().listen(0, '127.0.0.1')
    await once(l, 'listening')
    const a = connect((l.address() as AddressInfo).port, '127.0.0.1')
    const [b] = (await once(l, 'connection')) as [Socket]
    l.close()
    createMux(socketEnd(b), false, (s) => void service(machine, s))
    const m = createMux(socketEnd(a), true, (s) => s.kill())
    cut = m.kill
    return m
  }
  let mux = await way()
  const e = lendEngine({ url: '', open: async () => mux.open(), dir: (n) => `/srv/of ${n}` })
  return { e, cut: () => cut(), again: async () => void (mux = await way()) }
}

test.skipIf(!ready)(
  'an environment has its source’s network alone, and nothing of it outlives the connection',
  async () => {
    const [one, two] = await Promise.all([pair(), pair()])
    const l = { memory: 1, cpus: 1, max: 1, network: true }
    const sh = (cmd: string, ms = 30_000, signal?: AbortSignal) =>
      one.e.exec('a', ['sh', '-c', `${cmd} 2>&1`], { ms, signal })
    const here = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      fetch: async (r) => new Response(`source ${(await r.arrayBuffer()).byteLength}\n`),
    })
    const at = `http://localhost:${here.port}`
    try {
      await one.e.create('a', 'alpine:3.23', asWorkspaceId('w1'), l)
      await one.e.up('a', l)
      // its folder, its user, no right over the network
      const inside = await sh('pwd; id -u; grep CapEff /proc/self/status; ip route del local default dev lo')
      expect(inside.output).toMatch(/^\/srv\/of a\n1000\nCapEff:\s+0+\n.*not permitted/s)
      // files in
      const put = await one.e.exec('a', ['sh', '-c', 'cat >f; wc -c <f'], {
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
      await one.e.up('a', l) // a port that listens since then
      expect((await sh(`wget -qO- http://127.0.0.1:${(half.address() as AddressInfo).port}`)).code).not.toBe(0)
      half.close()

      // another source finds neither the box nor its image
      expect(await two.e.boxes()).toEqual([])
      expect(await two.e.labels('alpine:3.23')).toBeNull()
      expect(await two.e.room('a')).toBeNull()

      // stopped by the source: all of the command ends, and the box works again
      const stop = new AbortController()
      const long = sh('(setsid sleep 777 &); sleep 60', 60_000, stop.signal)
      await Bun.sleep(500)
      stop.abort()
      expect(await long).toMatchObject({ code: null, timedOut: false })
      await one.e.up('a', l)
      expect((await sh('wc -c <f; ps -o args | grep -c "[s]leep 777"')).output).toBe('3000000\n0\n')

      // the connection lost: the command fails at once and all in its box stops; then no network until the source is back
      const lost = sh('echo started; sleep 60').catch((e: { kind?: string }) => e.kind)
      await Bun.sleep(500)
      one.cut()
      expect(await lost).toBe('disconnected')
      await one.again()
      const up = async () => (await one.e.boxes()).map((b) => b.up)
      for (let i = 0; i < 50 && (await up())[0]; i++) await Bun.sleep(100)
      expect(await up()).toEqual([false])
      await one.e.up('a', l)
      expect((await sh(`wget -qO- ${at}`)).output).toBe('source 0\n')
    } finally {
      void here.stop(true)
      await one.e.clear()
    }
    expect(await one.e.boxes()).toEqual([])
    expect(await one.e.labels('alpine:3.23')).toBeNull()
  },
  180_000,
)
