// The environments of an executor (lend-service.ts, lend-docker.ts, lend-net.ts) on this machine's Docker, else
// skipped; with SANDBOX_TESTS (CI) it fails instead. The source and the executor are two ends of one socket.
import { afterAll, afterEach, expect, test } from 'bun:test'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { type AddressInfo, connect, createServer, type Socket } from 'node:net'
import { dirname, join } from 'node:path'

import { asMachineId } from '../ids.ts'
import { git } from './git.ts'
import { cleanup, temp } from './hostd-harness.ts'
import { createLendBoxes } from './lend-boxes.ts'
import { lendEngine } from './lend-engine.ts'
import { bring, forget } from './lend-files.ts'
import { mark, sendEnv } from './lend-scan.ts'
import { createLendService } from './lend-service.ts'
import { createMux } from './mux.ts'
import { dockerEngine } from './sandbox-docker.ts'
import { send, treeOf } from './sandbox-files.ts'
import { socketEnd } from './splice.ts'

const ready =
  !!process.env.SANDBOX_TESTS
  || (await dockerEngine({ id: '', engine: '', home: await temp(), beside: (n) => n }).state()).state === 'ready'
const made: (() => Promise<void>)[] = []
afterEach(cleanup)
afterAll(() => Promise.all(made.map((clear) => clear())))

async function pair() {
  const home = await temp(),
    machine = asMachineId(randomUUID())
  mkdirSync(join(home, 'tmp'), { recursive: true })
  const lend = () => ({ on: true, from: [{ machine, name: 'server' }], memory: 1, cpus: 1, battery: true })
  const boxes = createLendBoxes({ home, lend, log: () => {} })
  made.push(boxes.engineOf(machine).clear)
  const service = createLendService({ home, redact: (x) => x, boxes })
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
  const e = lendEngine({ open: async () => mux.open(), dir: (n) => `/srv/of ${n}` })
  return { e, boxes, machine, tmp: join(home, 'tmp'), cut: () => cut(), again: async () => void (mux = await way()) }
}

test.skipIf(!ready)(
  'an environment has its source’s network alone, and nothing of it outlives the connection',
  async () => {
    const [one, two] = await Promise.all([pair(), pair()])
    const { signal } = new AbortController()
    const sh = (cmd: string, ms = 30_000, signal?: AbortSignal) =>
      one.e.exec('a', ['sh', '-c', `${cmd} 2>&1`], { ms, signal })
    const here = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      fetch: async (r) => new Response(`source ${(await r.arrayBuffer()).byteLength}\n`),
    })
    const at = `http://localhost:${here.port}`
    try {
      await one.e.place('a', 'app', signal)
      await one.e.create('a', 'alpine:3.23')
      await one.e.up('a')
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
      await one.e.up('a') // a port that listens since then
      expect((await sh(`wget -qO- http://127.0.0.1:${(half.address() as AddressInfo).port}`)).code).not.toBe(0)
      half.close()

      // another source finds neither the box nor its image
      const theirs = two.boxes.engineOf(two.machine)
      expect([await theirs.boxes(), await theirs.need('alpine:3.23'), await theirs.room('a')]).toEqual([
        [],
        'base',
        null,
      ])
      // nor does anything run without a place, and max of them have one
      await expect(two.e.up('a')).rejects.toThrow('has no place')
      const second = one.e.place('b', 'app', signal)
      expect(await Promise.race([second, Bun.sleep(300).then(() => 'waits')])).toBe('waits')

      // stopped by the source: all of the command ends, and the box works again
      const stop = new AbortController()
      const long = sh('(setsid sleep 777 &); sleep 60', 60_000, stop.signal)
      await Bun.sleep(500)
      stop.abort()
      expect(await long).toMatchObject({ code: null, timedOut: false })
      await one.e.up('a')
      expect((await sh('wc -c <f; ps -o args | grep -c "[s]leep 777"')).output).toBe('3000000\n0\n')

      // the connection lost: the command fails at once and all in its box stops; then no network until the source is back
      const lost = sh('echo started; sleep 60').catch((e: { kind?: string }) => e.kind)
      await Bun.sleep(500)
      one.cut()
      expect(await lost).toBe('disconnected')
      await one.again()
      const rows = async () => (await one.boxes.list()).map((b) => `${b.from} ${b.project} ${b.name} ${b.state}`)
      for (let i = 0; i < 50 && (await rows()).some((x) => !x.endsWith('stopped')); i++) await Bun.sleep(100)
      expect(await rows()).toEqual(['server app a stopped'])
      expect(await one.e.place('a', 'app', signal)).toMatchObject({ there: true })
      await one.e.up('a')
      expect((await sh(`wget -qO- ${at}`)).output).toBe('source 0\n')
      // the executor's human ends it: the command says so
      const ended = sh('sleep 60').catch((e: Error) => e.message)
      await Bun.sleep(500)
      await expect(one.boxes.drop(one.machine, 'a')).rejects.toThrow('stop it first')
      await one.boxes.stop(one.machine, 'a')
      expect(await ended).toContain('stopped the command')
      await one.e.remove('a')
      expect(await one.boxes.list()).toEqual([])
    } finally {
      void here.stop(true)
    }
  },
  180_000,
)

// The break: a change made here while the command ran is lost, or a command there writes past the project.
test.skipIf(!ready).each(['alpine:3.23', 'debian:stable-slim'])(
  'what a command changed comes back, and nothing changed here is lost (%s)',
  async (image) => {
    const { e, tmp, boxes, machine } = await pair()
    const dir = await temp(),
      aside = join(await temp(), 'aside')
    const w = (f: string, x: string) => (
      mkdirSync(dirname(join(dir, f)), { recursive: true }),
      writeFileSync(join(dir, f), x)
    )
    const r = (f: string, at = dir) => (existsSync(join(at, f)) ? readFileSync(join(at, f), 'utf8') : null)
    const { signal } = new AbortController()
    const sh = async (cmd: string) => {
      const x = await e.exec('a', ['sh', '-c', `${cmd} 2>&1`], { ms: 30_000 })
      expect(x, x.output).toMatchObject({ code: 0 })
      return x.output
    }
    const same = [
      'fix',
      'both',
      'agreed',
      'mine-gone',
      'gone',
      'gone-mine',
      'touched',
      'run',
      'mine',
      'deep/er/a',
      'sp ace é',
    ]
    for (const f of [...same, 'readme.md', 'old', 'real', 'pack/a', 'pack/b', 'Case', 'dir/a', 'turn', 'Kept/a'])
      w(f, `was ${f}\n`)
    w('.gitignore', 'dist\n*.log\n.env\n')
    w('.env.shared', 'shared\n')
    await git(dir, ['init', '-q'])
    await git(dir, ['add', '-A'])
    await git(dir, ['commit', '-qm', 'x'])
    w('dirty', 'not committed\n')
    w('.env.shared', 'edited here\n')
    w('.env', 'ignored\n')
    w('Kept/x.log', 'ignored\n')
    w('pkg/.env.local', 'untracked\n')
    const o = { also: ['dist'], but: [], aside, tmp, signal }
    let had: string | null = null,
      env = true
    const go = async () => {
      const p = { dir, at: '', tree: (await treeOf(dir, tmp))!.tree }
      await sendEnv(e, 'a', [p], { on: env, tmp, signal })
      await send(e, 'a', p, had, tmp, signal)
      await mark(e, 'a', signal)
      return p
    }
    await e.place('a', 'app', signal)
    await e.create('a', image)
    await e.up('a')
    try {
      const p = await go()
      expect(await sh('cat .env .env.shared pkg/.env.local')).toBe('ignored\nshared\nuntracked\n')
      await sh(`echo there >.env.shared; echo fixed >fix; echo there >both; echo same >agreed; echo there >mine-gone; rm gone gone-mine; touch touched
        chmod +x run; echo new >new; mkdir -p gen dist; head -c 3000000 /dev/zero >gen/big; echo made >dist/a.js; echo l >x.log
        echo case >README.md; ln -s fix link; ln -s /etc/passwd out; ln -s ../../up out2; mkdir -p sub/.git; echo h >sub/.git/config
        echo z >'sp ace é'; rm -r deep; echo f >deep; echo there >dirty; echo past >old; touch -d '2001-01-01 00:00:00' old
        rm real; ln -s /etc real; mv pack lib; mv Case case; rm turn; mkdir turn; echo in >turn/x; mv Kept kept
        mkdir -p d/e; ln -s ../.. d/e/x; ln -s x/../home d/e/y; ln -s .git/config cfg`)
      // meanwhile, here
      w('both', 'here\n')
      w('agreed', 'same\n')
      unlinkSync(join(dir, 'mine-gone'))
      w('gone-mine', 'here\n')
      w('mine', 'here\n')
      w('dist/a.js', 'older\n')
      const got = await bring(e, 'a', p, o)
      expect(got.back.sort()).toEqual(
        [
          ...['pack/a', 'pack/b', 'lib/a', 'lib/b', 'Case', 'case', 'deep', 'd/e/x', 'turn', 'turn/x'],
          ...['deep/er/a', 'dirty', 'dist/a.js', 'fix', 'gen/big', 'gone', 'link', 'new', 'old', 'run', 'sp ace é'],
        ].sort(),
      )
      expect(got.conflicts.sort()).toEqual([
        ...['.env.shared', 'Kept/a', 'README.md', 'both', 'gone-mine', 'kept/a', 'mine-gone'],
      ])
      expect([r('Kept/a'), r('turn/x')]).toEqual(['was Kept/a\n', 'in\n'])
      expect(got.refused.sort()).toEqual(['cfg', 'd/e/y', 'out', 'out2', 'real'])
      expect([r('fix'), r('new'), r('old'), r('dirty'), r('dist/a.js'), r('gone')]).toEqual([
        ...['fixed\n', 'new\n', 'past\n', 'there\n', 'made\n', null],
      ])
      expect([r('both'), r('mine'), r('gone-mine'), r('mine-gone'), r('readme.md'), r('real')]).toEqual([
        ...['here\n', 'here\n', 'here\n', null, 'was readme.md\n', 'was real\n'],
      ])
      expect([r('both', aside), r('mine-gone', aside), r('x.log'), r('sub')]).toEqual([
        'there\n',
        'there\n',
        null,
        null,
      ])
      expect(statSync(join(dir, 'gen/big')).size).toBe(3_000_000)
      expect(statSync(join(dir, 'run')).mode & 0o111).toBeGreaterThan(0)

      // the next command finds the files as they are here, whatever the last one left there
      expect(r('.env.shared')).toBe('edited here\n')
      had = got.tree
      env = false
      const q = await go()
      expect(
        await sh(
          'cat both gone-mine mine real fix turn/x Kept/a; ls mine-gone .env pkg/.env.local 2>/dev/null || true',
        ),
      ).toBe('here\nhere\nhere\nwas real\nfixed\nin\nwas Kept/a\n')
      // one that was cut brings nothing, and what it changed is put right
      await sh('echo cut >fix; rm mine; echo cut >unknown; rm -r dir; echo f >dir; mv lib moved')
      had = await forget(e, 'a', q, o)
      expect(r('fix')).toBe('fixed\n')
      await go()
      expect(await sh('cat fix mine dir/a lib/a; ls unknown moved/* 2>/dev/null || true')).toBe(
        'fixed\nhere\nwas dir/a\nwas pack/a\n',
      )
      // a link here that leads out: nothing is written through it
      const far = await temp()
      const z = await go()
      await sh('mkdir -p way; echo in >way/file')
      symlinkSync(far, join(dir, 'way'))
      expect((await bring(e, 'a', z, o)).conflicts).toEqual(['way/file'])
      expect(existsSync(join(far, 'file'))).toBe(false)
      expect(readdirSync(tmp)).toEqual([])
    } finally {
      await boxes.engineOf(machine).clear()
    }
  },
  120_000,
)
