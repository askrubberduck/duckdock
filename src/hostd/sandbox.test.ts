// A host's sandboxes. The Docker part runs where its engine is ready (gVisor, or Docker Desktop), else it is skipped.
import { afterAll, expect, test } from 'bun:test'
import { once } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, request } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { asWorkspaceId } from '../ids.ts'
import { egress } from './egress.ts'
import { dockerEngine } from './sandbox-docker.ts'

const home = mkdtempSync(join(tmpdir(), 'duckdock-sandbox-'))
afterAll(() => rmSync(home, { recursive: true, force: true }))

// The break: code in a sandbox reaches the host, its private network or a cloud's metadata.
test('a sandbox’s way out refuses every address that is not public', async () => {
  const target = createServer((_, res) => res.end('secret')).listen(0, '127.0.0.1')
  await once(target, 'listening')
  const own = '8.8.4.4' // a public address of the engine's own host
  const denyFile = join(home, 'deny')
  writeFileSync(denyFile, `${own}\n`)
  const proxy = egress(denyFile, 0)
  await once(proxy, 'listening')
  const { port } = proxy.address() as AddressInfo
  const to = (target.address() as AddressInfo).port
  const ask = async (method: string, path: string) => {
    const req = request({ host: '127.0.0.1', port, method, path }).end()
    const status = await new Promise((done, fail) => {
      req.on('response', (r) => (r.resume(), done(r.statusCode)))
      req.on('connect', (r, s) => (s.destroy(), done(r.statusCode)))
      req.on('error', fail)
    })
    return `${method} ${path} ${String(status)}`
  }
  const hosts = [
    ...['127.0.0.1', 'localhost', '0.0.0.0', '10.0.0.1', '172.17.0.1', '192.168.1.1', '100.100.100.100'],
    ...['169.254.169.254', '[::1]', '[::ffff:127.0.0.1]', '[fd00::1]', '[fe80::1]', '[2002:7f00:1::]', own],
    ...['2130706433', '0x7f.1'], // 127.0.0.1 in other clothes
  ]
  try {
    for (const h of hosts) {
      expect(await ask('CONNECT', `${h}:${to}`)).toBe(`CONNECT ${h}:${to} 403`)
      expect(await ask('GET', `http://${h}:${to}/`)).toBe(`GET http://${h}:${to}/ 403`)
    }
  } finally {
    proxy.close()
    target.close()
  }
})

const id = `test-${process.pid}`
const engine = dockerEngine({ id, engine: '', home })
const ready = (await engine.state()).state === 'ready'

test.skipIf(!ready)(
  'a sandbox holds its code, and a timeout ends all of it',
  async () => {
    const other = dockerEngine({ id: `${id}-other`, engine: '', home })
    const limits = { memory: 1, cpus: 1, max: 3, network: true }
    const [name, theirs] = [`duckdock-${id}-a`, `duckdock-${id}-b`]
    const sh = (cmd: string, env = {}, ms = 30_000) => engine.exec(name, ['sh', '-c', cmd], { env, ms })
    try {
      await Promise.all([
        engine.create(name, 'alpine:3.23', asWorkspaceId('w1'), limits),
        other.create(theirs, 'alpine:3.23', asWorkspaceId('w1'), limits),
      ])
      const env = await engine.up(name, limits)
      const inside = await sh(
        'id -u; grep CapEff /proc/self/status; touch /etc/x || echo shut; ls /var/run/docker.sock',
        env,
      )
      expect(inside.output).toMatch(/^1000\nCapEff:\s+0+\n/)
      expect(inside.output).toContain('shut')
      expect(inside.output).toContain('No such file')
      // Past the proxy there is no network at all: neither the internet nor the other sandbox.
      expect((await sh('wget -T3 -O- http://1.1.1.1')).code).not.toBe(0)
      expect((await sh('wget -T9 -O- http://host.docker.internal', env)).output).toContain('403')

      const late = await sh('echo kept >f; (setsid sleep 777 &); sleep 60', env, 2000)
      expect(late).toMatchObject({ code: null, timedOut: true })
      await engine.up(name, limits)
      expect((await sh('cat f; ps -o args | grep -c "[s]leep 777"')).output).toBe('kept\n0\n')

      expect((await engine.boxes()).map((b) => b.name)).toEqual([name])
      await engine.remove(name)
      expect(await engine.boxes()).toEqual([])
      expect((await other.boxes()).map((b) => b.name)).toEqual([theirs])
    } finally {
      await engine.remove(name)
      await engine.remove(`duckdock-egress-${id}`)
      await other.remove(theirs)
    }
  },
  120_000,
)
