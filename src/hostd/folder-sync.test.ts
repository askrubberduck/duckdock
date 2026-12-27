// The center of the folder sync (folder-sync.ts, mutagen.ts) over real hostds, bridges and agents' sandboxes: a hub, its
// member "box" and a Mac that joined. Mutagen is a stand-in in the release that the test serves. It keeps its sessions
// in files, lists them as the real 0.18.1 does, and holds a stream to each agent through the ssh that hostd gives it. It
// syncs nothing: the tests look at which pairs run, and between which folders.
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from 'bun:test'
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { fake } from '../adapters/fake.ts'
import { moveHub } from '../client/hub.ts'
import { asGroupId, asMachineId } from '../ids.ts'
import { centerRow, type FolderSync, type HostGroups, type LibraryState, type Result } from '../protocol.ts'
import { setEnv, sh } from '../test-hostd.ts'
import type { PairState } from './folder-engine.ts'
import { placeFs } from './folder-place.ts'
import { stateOf } from './folder-sync.ts'
import { cleanup, client, realTemp, servers, sha256, temp, until } from './hostd-harness.ts'
import { limits } from './limits.ts'
import { mutagenRelease, VERSION } from './mutagen-files.ts'
import { startServer } from './server.ts'

const MAIN = join(import.meta.dir, '../main.ts'),
  was = {
    HOME: process.env.HOME,
    ssh: process.env.DUCKDOCK_SSH,
    url: mutagenRelease.url,
    sha256: { ...mutagenRelease.sha256 },
  }
// sessions/<name>: its create's arguments. .paused, .halted: marks. .live: the folder that its agent said it has.
const MUTAGEN = `import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { spawn } from 'node:child_process'
const data = process.env.MUTAGEN_DATA_DIRECTORY, dir = data + '/sessions/', args = process.argv.slice(2)
const [a, b, ...rest] = args, at = (n, x = '') => dir + n + x, text = (f) => { try { return readFileSync(f, 'utf8') } catch { return '' } }
const fail = (why) => { process.stderr.write('Working...\\rError: ' + why + '\\n'); process.exit(1) }
const pid = Number(text(data + '/pid')), runs = () => { try { return pid && process.kill(pid, 0) } catch { return false } }
const names = () => readdirSync(dir).filter((n) => !n.includes('.'))
if (a === 'daemon' && b === 'run') {
  if (runs()) fail('unable to acquire daemon lock')
  mkdirSync(dir, { recursive: true })
  for (const n of readdirSync(dir)) if (/[.](live|halted)$/.test(n)) rmSync(at(n)) // a new daemon knows no halt
  const on = new Map()
  setInterval(() => {
    for (const [n, p] of on) if (!existsSync(at(n)) || existsSync(at(n, '.paused'))) p.kill('SIGKILL')
    for (const n of names()) {
      if (on.has(n) || existsSync(at(n, '.paused'))) continue
      const p = spawn(process.env.MUTAGEN_SSH_PATH + '/ssh', ['-oConnectTimeout=5', n.slice(3), '.mutagen/agents/x/mutagen-agent synchronizer --log-level=info'])
      on.set(n, p); let err = ''
      p.stdin.on('error', () => {}); p.stdin.write('i \\n')
      p.stdout.on('data', (d) => writeFileSync(at(n, '.live'), String(d).trim().replace(/^\\d+ /, '')))
      p.stderr.on('data', (d) => (err += d))
      p.on('close', () => { rmSync(at(n, '.live'), { force: true }); if (existsSync(at(n))) writeFileSync(at(n, '.error'), err.trim() || 'unexpected EOF'); setTimeout(() => on.delete(n), 100) })
    }
  }, 20)
  process.on('SIGTERM', () => { for (const p of on.values()) p.kill('SIGKILL'); process.exit(0) })
  writeFileSync(data + '/pid', String(process.pid))
} else {
  appendFileSync(data + '/calls', [a, b, ...rest.filter((x) => x.startsWith('dd-'))].join(' ') + '\\n')
  if (!runs()) fail('unable to connect to daemon: connection timed out (is the daemon running?)')
  if (a === 'daemon') { process.kill(pid); while (runs()) Bun.sleepSync(10); process.exit(0) }
  if (existsSync(data + '/fail.' + b)) fail('no ' + b + ' now')
  const n = rest.find((x) => x.startsWith('dd-'))
  while (existsSync(data + '/hold.' + b) || existsSync(data + '/hold.' + b + '.' + n)) Bun.sleepSync(10)
  const states = () => names().map((x) => x + (existsSync(at(x, '.halted')) ? ' HaltedOnRootEmptied' : ' Watching') + '\\n').join('')
  if (b === 'list' && rest[1]?.includes('.Status')) process.stdout.write(states())
  else if (b === 'monitor') { for (let last; runs(); Bun.sleepSync(20)) { const now = states(); if (now !== last) process.stdout.write((last = now)) } }
  else if (b === 'list') {
    const s = names().map((name) => {
      const live = existsSync(at(name, '.live')), paused = existsSync(at(name, '.paused')), e = { ignore: {}, symlink: {}, watch: {}, permissions: {}, compression: {} }
      return { identifier: 'sync_' + name, version: 1, creatingVersion: '0.18.1', name, mode: 'two-way-safe', paused, ...e,
        alpha: { protocol: 'local', ...e, connected: !paused }, beta: { protocol: 'ssh', path: '~', ...e, connected: live },
        status: paused ? 'disconnected' : !live ? 'connecting-beta' : existsSync(at(name, '.halted')) ? 'halted-on-root-emptied' : 'watching',
        ...JSON.parse(text(at(name, '.found')) || '{}'),
        ...(live ? { successfulCycles: 1 } : !paused && { lastError: text(at(name, '.error')) }) }
    })
    console.log(JSON.stringify(s))
  } else if (b === 'create') {
    writeFileSync(at(n), JSON.stringify(rest))
    for (let i = 0; !existsSync(at(n, '.live')); i++) {
      if (i < 500 && !existsSync(at(n, '.error'))) { Bun.sleepSync(20); continue }
      const why = text(at(n, '.error')); rmSync(at(n)); rmSync(at(n, '.error'), { force: true }); fail('unable to connect to beta: ' + why)
    }
  } else if (!existsSync(at(n))) fail('unable to locate requested sessions')
  else if (b === 'pause') writeFileSync(at(n, '.paused'), '')
  else if (b === 'resume') rmSync(at(n, '.paused'), { force: true })
  else for (const f of readdirSync(dir)) if (f.split('.')[0] === n) rmSync(at(f))
}
`
const scripts = mkdtempSync(join(tmpdir(), 'dd-')) // cleanup takes the temp dirs after each test
let release: ReturnType<typeof Bun.serve>,
  dir: string, // the aliases' .home files
  user: string // everyone's home: each machine has paths of its own there

beforeAll(async () => {
  const d = await realTemp()
  const run = (...argv: string[]) => expect(Bun.spawnSync(argv, { cwd: d }).exitCode).toBe(0)
  writeFileSync(
    join(d, 'agent.c'),
    `#include <stdio.h>
#include <stdlib.h>
#include <unistd.h>
int main(void) { char l[64]; while (fgets(l, sizeof l, stdin)) { printf("%d %s\\n", getpid(), getenv("HOME")); fflush(stdout); } }`,
  )
  const platform = `${process.platform}_${process.arch === 'x64' ? 'amd64' : process.arch}`
  run('cc', '-o', platform, 'agent.c')
  const script = join(scripts, 'mutagen.ts')
  writeFileSync(script, MUTAGEN)
  sh(d, 'mutagen', `exec ${process.execPath} ${script} "$@"`)
  run('tar', '-czf', 'mutagen-agents.tar.gz', platform)
  run('tar', '-czf', 'release.tar.gz', 'mutagen', 'mutagen-agents.tar.gz')
  const bytes = readFileSync(join(d, 'release.tar.gz'))
  release = Bun.serve({ port: 0, fetch: () => new Response(bytes) })
  mutagenRelease.url = release.url.href
  for (const k in mutagenRelease.sha256) mutagenRelease.sha256[k] = sha256(bytes)
})
beforeEach(async () => {
  dir = await temp()
  user = await realTemp()
  setEnv('HOME', user)
  process.env.DUCKDOCK_SSH = sh(
    dir,
    'ssh',
    `while [ $# -gt 0 ]; do case "$1" in -F|-o) shift 2;; -*) shift;; *) break;; esac; done
[ -f ${dir}/$1.home ] || { echo "ssh: no route to $1" >&2; exit 255; }
DUCKDOCK_HOME="$(cat ${dir}/$1.home)" exec ${process.execPath} ${MAIN} hostd --bridge`,
  )
})
const realFs = { ...placeFs },
  wasLimits = { ...limits }
afterEach(async () => {
  Object.assign(placeFs, realFs)
  Object.assign(limits, wasLimits)
  mutagenRelease.url = release.url.href
  for (const a of ['hub', 'box', 'mac']) rmSync(join(dir, `${a}.home`), { force: true })
  await cleanup()
})
afterAll(async () => {
  setEnv('HOME', was.HOME)
  setEnv('DUCKDOCK_SSH', was.ssh)
  Object.assign(mutagenRelease, { url: was.url, sha256: was.sha256 })
  await release.stop(true)
  rmSync(scripts, { recursive: true })
})

type Alias = 'hub' | 'box' | 'mac'
async function up(alias: Alias, home: string) {
  const u = undefined,
    s = (await startServer(
      home,
      () => fake,
      u,
      u,
      u,
      u,
      () => false,
    ))!
  servers.push(s)
  writeFileSync(join(dir, `${alias}.home`), home)
  const c = await client(s.path),
    { id } = await c.call<LibraryState>('library.state')
  return { s, c, id }
}
const down = (alias: Alias, { s }: { s: (typeof servers)[number] }) => {
  rmSync(join(dir, `${alias}.home`), { force: true })
  return servers.splice(servers.indexOf(s), 1)[0]!.stop()
}

// The hub, its member and the Mac, and the hub's main group with no folder yet.
async function three() {
  const homes = { hub: await realTemp(), box: await realTemp(), mac: await realTemp() }
  const box = await up('box', homes.box),
    mac = await up('mac', homes.mac),
    hub = await up('hub', homes.hub)
  const { main } = await hub.c.call<HostGroups>('group.list')
  await hub.c.call('hub.set', {
    members: [{ block: 'Host box\n  HostName box.example', known: 'box.example ssh-ed25519 AAAA' }],
    epoch: 1,
  })
  await mac.c.call('folders.hub', { hub: 'hub' })
  const t = { homes, hub, box, mac, group: main }
  const data = join(homes.hub, 'mutagen/data'),
    read = (f: string) => (existsSync(join(data, f)) ? readFileSync(join(data, f), 'utf8') : '')
  const self = {
    ...t,
    data,
    calls: () => read('calls').split('\n').filter(Boolean),
    // Each pair: its folder here, and the one that its agent on the other machine has, if it runs.
    pairs: () =>
      (existsSync(join(data, 'sessions')) ? readdirSync(join(data, 'sessions')) : [])
        .filter((n) => !n.includes('.'))
        .flatMap((n) => {
          const made = read(`sessions/${n}`)
          if (!made) return [] // it goes just now
          const args = JSON.parse(made) as string[]
          return [
            {
              id: n.slice(3),
              here: args.at(-2)!.replace(`${user}/`, '~/'),
              there: read(`sessions/${n}.live`).replace(`${user}/`, '~/'),
              paused: existsSync(join(data, 'sessions', `${n}.paused`)),
              ignore: args.filter((x) => x.startsWith('--ignore=')),
            },
          ]
        })
        .sort((x, y) => x.there.localeCompare(y.there)),
    // The folder src of a group: at ~/hub, ~/box and ~/mac unless one has another path.
    put: (paths: { box?: string } | null, group = t.group) =>
      hub.c.call('group.put', {
        id: group,
        folders: {
          src: paths && {
            path: '~/hub',
            ignore: ['a,"b"', 'c'],
            own: { [box.id]: { path: paths.box ?? '~/box' }, [mac.id]: {} },
          },
        },
      }),
    allow: (path: string | null) => mac.c.call('folders.allow', { group: t.group, folder: 'src', path }),
    status: async () => {
      const r = await self.hub.c.call<Result<'folders.status'>>('folders.status')
      return Object.fromEntries(r.rows.map((x) => [x.center ? 'hub' : (x.host ?? 'mac'), x])) as Partial<
        Record<Alias, FolderSync>
      >
    },
    state: async (alias: Alias) => (await self.status())[alias]?.state,
    // until the pairs that run are these, each "<here> <there>"
    run: (...want: string[]) =>
      until(
        () => {
          const live = self.pairs()
          return live.length === want.length && want.every((w) => live.some((p) => `${p.here} ${p.there}` === w))
        },
        20_000,
        `the pairs ${want.join(', ')}`,
      ).catch((e: Error) => {
        throw new Error(`${e.message}; there are ${JSON.stringify(self.pairs())}`)
      }),
    // two more passes from start to end, so that what must not come of them did not
    passes: async () => {
      const n = () => self.calls().filter((x) => x.startsWith('sync list')).length,
        at = n()
      await until(() => n() >= at + 3, 20_000, 'two passes')
    },
    // what the engine's ssh gets for a pair
    stream: async (id: string) => {
      const p = Bun.spawn([process.execPath, MAIN, 'hostd', '--folder', id], {
        env: { ...process.env, ...(await (self.hub.s as Hostd).folders.env()) },
        stdin: 'pipe',
        stdout: 'ignore',
        stderr: 'pipe',
      })
      const err = await new Response(p.stderr).text()
      return (await p.exited) && err.trim()
    },
  }
  return self
}
// The disk of a folder answers no question more till release.
function holdPlace(path: string) {
  const { stat } = placeFs
  let n = 0,
    release = () => {},
    was = () => {}
  const asked = new Promise<void>((r) => (was = r)),
    held = new Promise<void>((r) => (release = r))
  placeFs.stat = (async (p: string, o: { bigint: true }) => {
    if (p === path) (n++, was(), await held)
    return stat(p, o)
  }) as typeof stat
  return { asked, release, count: () => n }
}
type Hostd = NonNullable<Awaited<ReturnType<typeof startServer>>>

// Its Mac syncs: a Linux computer that joins a hub syncs none yet (folder-host.ts).
const onMac = test.skipIf(process.platform !== 'darwin')
onMac(
  'a new folder reaches each machine, the Mac once its human opens it; one that is off waits with its pair kept',
  async () => {
    const t = await three()
    await t.put({})
    await t.run('~/hub ~/box')
    expect(t.pairs()[0]!.ignore).toEqual(['--ignore="a,""b"""', '--ignore="c"'])
    await until(async () => (await t.state('mac')) === 'waiting', 10_000, 'the Mac to wait')
    expect((await t.mac.c.call<Result<'folders.allowed'>>('folders.allowed')).folders).toEqual([]) // the hub opens none there
    await t.allow('~/mac')
    await t.run('~/hub ~/box', '~/hub ~/mac')
    await until(async () => Object.values(await t.status()).every((r) => r.state === 'synced'), 10_000, 'all synced')
    const rows = await t.status()
    expect(rows).toMatchObject({
      hub: { center: true, machine: t.hub.id },
      box: { host: 'box' },
      mac: { machine: t.mac.id },
    })
    expect(rows.mac!.name).toBeTruthy()
    expect(JSON.stringify(await t.hub.c.call('settings.get'))).not.toContain('~/mac')

    const kept = t.pairs().map((p) => p.id)
    await t.hub.c.call('folders.hosts', { hosts: [{ host: 'box', off: true }] })
    await until(() => t.pairs().some((p) => p.paused && !p.there), 10_000, 'the pause')
    expect(await t.state('box')).toBe('paused')
    const off = t.pairs().find((p) => p.paused)!
    expect(await t.stream(off.id)).toContain('syncs no such folder now')
    await t.hub.c.call('folders.hosts', { hosts: [] })
    await t.run('~/hub ~/box', '~/hub ~/mac')
    expect(t.pairs().map((p) => p.id)).toEqual(kept)
  },
  60_000,
)

onMac(
  'a folder opened anew, at another path or over a moved link is another pair, and the old one gets no stream',
  async () => {
    const t = await three()
    await t.put({})
    mkdirSync(join(user, 'one'))
    mkdirSync(join(user, 'two'))
    symlinkSync('one', join(user, 'link'))
    await t.allow('~/link')
    await t.run('~/hub ~/box', '~/hub ~/one')
    const idOf = (there: string) => t.pairs().find((p) => p.there === there)!.id
    const first = idOf('~/one')
    await t.allow(null)
    await t.run('~/hub ~/box')
    await t.allow('~/link')
    await t.run('~/hub ~/box', '~/hub ~/one')
    const second = idOf('~/one')
    expect(second).not.toBe(first)
    expect(await t.stream(first)).toContain('syncs no such folder now')

    // the link moves: its pair has no stream from the next start on, and waits for the human
    rmSync(join(user, 'link'))
    symlinkSync('two', join(user, 'link'))
    await t.allow('~/link').catch(() => {})
    await t.run('~/hub ~/box', '~/hub ~/two')
    const third = idOf('~/two')
    expect(new Set([first, second, third]).size).toBe(3)
    expect(await t.stream(second)).toContain('syncs no such folder now')

    const box = idOf('~/box')
    await t.put({ box: '~/other' })
    await t.run('~/hub ~/other', '~/hub ~/two')
    expect(await t.stream(box)).toContain('syncs no such folder now')
    // the hub's own folder too: closed by hand there, the hub opens it anew
    const all = t.pairs().map((p) => p.id)
    await t.hub.c.call('folders.allow', { group: t.group, folder: 'src', path: null })
    await until(
      () => t.pairs().length === 2 && t.pairs().every((p) => p.there && !all.includes(p.id)),
      20_000,
      'new pairs',
    )
  },
  60_000,
)

onMac(
  'a machine off line or not read ends no pair, over a restart of the hub too',
  async () => {
    const t = await three()
    await t.put({})
    await t.allow('~/mac')
    await t.run('~/hub ~/box', '~/hub ~/mac')
    const ids = t.pairs().map((p) => p.id)
    await down('box', t.box)
    await down('mac', t.mac)
    await down('hub', t.hub)
    t.hub = await up('hub', t.homes.hub)
    await t.passes()
    expect(
      t
        .pairs()
        .map((p) => p.id)
        .sort(),
    ).toEqual([...ids].sort())
    expect(await t.status()).toMatchObject({ hub: {}, box: { state: 'offline' }, mac: { state: 'offline' } })
    await up('box', t.homes.box)
    await up('mac', t.homes.mac)
    await t.run('~/hub ~/box', '~/hub ~/mac')
    expect(t.pairs().map((p) => p.id)).toEqual(ids)
    expect(t.calls().filter((x) => x.startsWith('sync terminate'))).toEqual([])
  },
  60_000,
)

test('what the engine does not do, and a library that moves, change nothing', async () => {
  const t = await three()
  await t.put({})
  await t.run('~/hub ~/box')
  const fails = (what: string, on: boolean) =>
    on ? writeFileSync(join(t.data, `fail.${what}`), '') : rmSync(join(t.data, `fail.${what}`))
  const since = () => {
    const n = t.calls().length
    return () =>
      t
        .calls()
        .slice(n)
        .filter((x) => /terminate|create|pause|resume/.test(x))
  }
  // a list that fails
  fails('list', true)
  let did = since()
  await t.put({ box: '~/b' })
  await t.passes()
  expect(did()).toEqual([])
  const r = await t.hub.c.call<Result<'folders.status'>>('folders.status')
  expect(r.engine).toEqual({ version: VERSION, error: 'no list now' })
  expect(r.rows.map((x) => [x.host ?? x.name ?? 'hub', x.state, x.error])).toEqual([
    ['hub', 'error', 'the center: no list now'],
    ['box', 'error', 'the center: no list now'],
    [expect.any(String), 'waiting', undefined],
  ])
  // one pair that does not end: no new one, for the folder here is its
  fails('terminate', true)
  fails('list', false)
  await until(() => did().some((x) => x.includes('terminate')), 10_000, 'the try to end it')
  await t.passes()
  expect(did().filter((x) => x.includes('create'))).toEqual([])
  fails('terminate', false)
  await t.run('~/hub ~/b')
  await until(async () => (await t.state('box')) === 'synced', 10_000, 'the create to end') // a cut during it ends the pair

  // a library that moves
  const move = { from: 'other', id: t.mac.id, move: '33333333-3333-4333-8333-333333333333' }
  await t.hub.c.call('kit.pending', { ...move, op: 'freeze', self: t.hub.id, format: 2 })
  did = since()
  await t.hub.c.call('folders.hosts', { hosts: [{ host: 'box', off: true }] })
  await Bun.sleep(limits.folderPassMs * 4) // a pass that does nothing leaves no trace
  expect(did()).toEqual([])
  expect(t.pairs()).toMatchObject([{ there: '', paused: false }]) // no stream
  await t.hub.c.call('kit.pending', { ...move, op: 'unfreeze' })
  await until(() => t.pairs()[0]!.paused, 10_000, 'the pause')
}, 60_000)

test('the hub keeps a copy of its own while it is out of the group, and drops it with the folder', async () => {
  const t = await three(),
    copies = join(t.homes.hub, 'folder-copies')
  const { id } = await t.hub.c.call<{ id: string }>('group.put', { name: 'Out' })
  await t.box.c.call('settings.setHost', { patch: { group: id } })
  await t.hub.c.call('group.put', { id, folders: { src: { path: '~/src' } } })
  const open = () => until(() => t.pairs().find((p) => p.there === '~/src'), 20_000, 'the pair')
  const out = await open()
  expect(out.here).toStartWith(copies)
  expect((await t.status()).hub).toBeUndefined()
  // a conflict, as 0.18.1 tells it: the human keeps one version, and the other leaves its folder whole, never another file
  const sha = (s: string) => new Bun.CryptoHasher('sha1').update(s).digest('hex'),
    put = (root: string, s: string) => (
      mkdirSync(join(root, 'd'), { recursive: true }),
      writeFileSync(join(root, 'd/a'), s)
    ),
    there = join(user, 'src'),
    change = (s: string) => [{ path: 'd/a', old: null, new: { kind: 'file', digest: sha(s) } }],
    file = { group: id, folder: 'src', file: 'd/a' }
  put(out.here, 'hub')
  put(there, 'box')
  symlinkSync('d', join(there, 'link'))
  writeFileSync(
    join(t.data, 'sessions', `dd-${out.id}.found`),
    JSON.stringify({ conflicts: [{ root: 'd/a', alphaChanges: change('hub'), betaChanges: change('box') }] }),
  )
  const named = { conflicts: 1, conflictFiles: [{ path: 'd/a', center: sha('hub'), there: sha('box') }] }
  await until(async () => (await t.state('box')) === 'conflicts', 10_000, 'the conflict')
  expect((await t.status()).box).toMatchObject(named)
  expect(await t.box.c.call('folders.file', { ...file, sha: sha('box') })).toMatchObject({ size: 3, text: 'box' })
  for (const [p, why] of [
    [{ sha: sha('hub') }, 'changed on this machine'],
    [{ sha: sha('box'), file: 'link/a' }, 'is not in the folder'],
    [{ sha: sha('box'), file: '../src/d/a' }, 'a path in the folder'],
  ] as const)
    expect(await t.box.c.call('folders.aside', { ...file, ...p }).catch((e: Error) => e.message)).toContain(why)
  expect(readFileSync(join(there, 'd/a'), 'utf8')).toBe('box')
  for (const [m, root, s] of [
    [t.box, there, 'box'],
    [t.hub, out.here, 'hub'], // its own copy
  ] as const) {
    const { path } = await m.c.call<{ path: string }>('folders.aside', { ...file, sha: sha(s) })
    expect([existsSync(join(root, 'd/a')), readFileSync(path, 'utf8')]).toEqual([false, s])
  }
  // the copy is lost: an error, and no empty one in its place; its pair ends, and a new one begins once it is back
  const inner = out.here
  renameSync(copies, `${copies}.away`)
  await until(
    async () => (await t.status()).box?.error === 'the center: its copy of the folder is gone',
    10_000,
    'the error',
  )
  await t.run()
  expect(existsSync(copies)).toBe(false)
  renameSync(`${copies}.away`, copies)
  const back = await open()
  expect(back.here).toBe(inner)
  expect(back.id).not.toBe(out.id)
  rmSync(inner, { recursive: true })
  mkdirSync(inner) // another directory, at the same path
  await t.run()
  await t.passes()
  expect((await t.status()).box!.error).toBe('the center: its copy of the folder is gone')
  expect(t.pairs()).toEqual([])
  await t.hub.c.call('group.put', { id, folders: { src: null } })
  await until(() => readdirSync(copies).length === 0, 10_000, 'the lost copy to go')
  await t.hub.c.call('group.put', { id, folders: { src: { path: '~/src' } } })
  await open()
  // in, by the folder's own list, and out again
  const own = (own: object) => t.hub.c.call('group.put', { id, folders: { src: { path: '~/src', own } } })
  await own({ [t.hub.id]: { path: '~/hub' } })
  await t.run('~/hub ~/src')
  expect((await t.status()).hub).toMatchObject({ center: true })
  await own({})
  await until(() => t.pairs()[0]?.here.startsWith(copies) && t.pairs()[0]!.there, 20_000, 'the copy')
  await until(
    async () => !(await t.hub.c.call<Result<'folders.allowed'>>('folders.allowed')).folders.length,
    10_000,
    'the hub to close its own',
  )
  expect(existsSync(join(user, 'hub'))).toBe(true)

  await t.hub.c.call('group.put', { id, folders: { src: null } })
  await t.run()
  await until(() => readdirSync(copies).length === 0, 10_000, 'the copy to go')
  await until(
    async () => !(await t.box.c.call<Result<'folders.allowed'>>('folders.allowed')).folders.length,
    10_000,
    'the box to close it',
  )
  expect(existsSync(join(user, 'src'))).toBe(true) // the files stay
}, 60_000)

// Real Mutagen 0.18.1 sees late or never that a disk went, and each new APFS disk gives its first folder one inode. A
// disk that comes back may lack its last writes: with the old history those files would be deleted elsewhere.
onMac(
  'a folder that was away comes back as a new pair by itself, and another disk in its place does not',
  async () => {
    const ms = limits.folderPassMs
    limits.folderPassMs = 60_000 // no pass is in time to stop it
    const t = await three()
    limits.folderPassMs = ms
    await t.put({})
    await t.allow('~/mac')
    const live = () => t.pairs().find((p) => p.there === '~/mac' && p.here === '~/hub'),
      open = async (side: 'mac' | 'hub') =>
        (await t[side].c.call<Result<'folders.allowed'>>('folders.allowed')).folders[0]!,
      ids = new Set<string>(),
      // each time a pair that was never there before
      anew = async (what: string) => {
        const { id } = await until(() => [live()].find((p) => p && !ids.has(p.id)), 20_000, what)
        expect(t.pairs().filter((p) => ids.has(p.id))).toEqual([])
        ids.add(id)
      },
      wrong = (side: string) => `another folder is in the place of ~/${side} now: allow it again`
    await anew("the Mac's pair")
    for (const side of ['mac', 'hub'] as const) {
      const at = join(user, side),
        was = (await open(side)).id
      renameSync(at, `${at}.away`)
      await until(() => !live(), 10_000, `the stream to end without ${side}`)
      const { id, error } = await open(side)
      expect(id).not.toBe(was) // before it is back
      expect(error).toBe(`the folder ~/${side} is not on this machine`)
      mkdirSync(at)
      expect((await open(side)).error).toBe(wrong(side))
      await Bun.sleep(limits.folderCheckMs * 5) // the engine tries again each 100 ms
      expect(live()).toBeUndefined()
      rmSync(at, { recursive: true })
      renameSync(`${at}.away`, at)
      await anew(`a new pair with ${side}`)
      expect((await open(side)).id).toBe(id)
    }
    // hostd starts again without the disk, with another one, and then with it
    const at = join(user, 'hub')
    await down('hub', t.hub)
    renameSync(at, `${at}.away`)
    mkdirSync(at)
    t.hub = await up('hub', t.homes.hub)
    await until(async () => (await t.status()).hub?.error === `the center: ${wrong('hub')}`, 20_000, 'the error')
    await t.passes()
    expect(live()).toBeUndefined()
    rmSync(at, { recursive: true })
    renameSync(`${at}.away`, at)
    await anew('a new pair after the restart')
    // away unseen: the device has another number
    for (const f of ['stat', 'statSync'] as const) {
      const real = placeFs[f] as (p: string, o: object) => unknown
      const on = (p: string, st: object) => (p === join(user, 'mac') ? Object.assign(st, { dev: 99n }) : st)
      placeFs[f] = ((p: string, o: object) => {
        const st = real(p, o)
        return st instanceof Promise ? st.then((x: object) => on(p, x)) : on(p, st as object)
      }) as never
    }
    await anew('a new pair on another device number')
    const { id } = await open('mac')
    await t.passes()
    expect((await open('mac')).id).toBe(id)
    Object.assign(placeFs, realFs)
    // a human takes another folder for it
    await anew('a new pair on the first device')
    renameSync(join(user, 'mac'), join(user, 'mac.away'))
    mkdirSync(join(user, 'mac'))
    await t.allow('~/mac')
    await anew('a pair with the other folder')
  },
  120_000,
)

// Real Mutagen 0.18.1: one file in an emptied folder, then a reconnect, and it deletes all the others elsewhere.
onMac(
  'a pair that halted as a folder lost its files stays stopped until the folder is opened anew',
  async () => {
    const ms = limits.folderPassMs
    limits.folderPassMs = 60_000 // no pass is in time
    const t = await three()
    limits.folderPassMs = ms
    await t.put({})
    await t.allow('~/mac')
    const { id } = await until(() => t.pairs().find((p) => p.there === '~/mac'), 20_000, "the Mac's pair")
    writeFileSync(join(t.data, 'sessions', `dd-${id}.halted`), '')
    await until(() => t.pairs().some((p) => p.id === id && p.paused), 10_000, 'the pause')
    await down('hub', t.hub)
    t.hub = await up('hub', t.homes.hub)
    await t.run('~/hub ~/box', '~/hub ')
    await until(async () => (await t.state('mac')) === 'error', 10_000, 'the Mac to be back')
    await t.passes()
    expect((await t.status()).mac!.error).toContain('are gone on one side')
    expect(t.pairs().find((p) => p.id === id)!.paused).toBe(true)
    expect(await t.stream(id)).toContain('syncs no such folder now')
    await t.allow(null)
    await t.allow('~/mac')
    await t.run('~/hub ~/box', '~/hub ~/mac')
    expect(t.pairs().some((p) => p.id === id)).toBe(false)
  },
  60_000,
)

// A view that an await made old: each step is held at that await.
onMac(
  'what changes while a pass waits: no gate opens again, no copy of a pair that runs goes, no halted pair goes on',
  async () => {
    const t = await three(),
      hold = (what: string) => writeFileSync(join(t.data, `hold.${what}`), ''),
      release = (what: string) => rmSync(join(t.data, `hold.${what}`)),
      called = (what: string, from = 0) =>
        until(
          () =>
            t
              .calls()
              .slice(from)
              .some((x) => x.startsWith(what)),
          20_000,
          `a call of ${what}`,
        )
    await t.put({})
    await t.allow('~/mac')
    await t.run('~/hub ~/box', '~/hub ~/mac')
    const mac = t.pairs().find((p) => p.there === '~/mac')!

    // the folder goes while box has not answered yet, and then the list does not
    const ms = limits.folderProbeMs
    limits.folderProbeMs = 15_000
    const box = holdPlace(join(user, 'box'))
    await box.asked
    await Bun.sleep(limits.folderPassMs * 3) // a pass asks it too, by its timer
    await t.put(null)
    hold('list')
    const at = t.calls().length
    box.release()
    limits.folderProbeMs = ms
    await called('sync list', at)
    expect(await t.stream(mac.id)).toContain('syncs no such folder now')
    release('list')
    await t.run()

    // the center's copies: b goes while the pair of a ends, and comes back while its own does
    const { id } = await t.hub.c.call<{ id: string }>('group.put', { name: 'Out' }),
      folder = (n: string) => ({ path: `~/${n}` }),
      out = (folders: object) => t.hub.c.call('group.put', { id, folders }),
      copyOf = (n: string) => t.pairs().find((p) => p.there === `~/${n}`)!
    await t.box.c.call('settings.setHost', { patch: { group: id } })
    await out({ a: folder('a'), b: folder('b') })
    await until(() => copyOf('a') && copyOf('b'), 20_000, 'both pairs')
    await t.passes() // the create has ended: one that loses its stream takes its pair back
    const a = copyOf('a'),
      b = copyOf('b')
    writeFileSync(join(b.here, 'only'), 'here')
    for (const x of [a, b]) hold(`terminate.dd-${x.id}`)
    await out({ a: null })
    await called(`sync terminate dd-${a.id}`)
    await out({ b: null })
    release(`terminate.dd-${a.id}`)
    await until(() => !existsSync(a.here), 10_000, 'the copy of a to go')
    await called(`sync terminate dd-${b.id}`)
    expect(existsSync(join(b.here, 'only'))).toBe(true)
    await out({ b: folder('b') })
    release(`terminate.dd-${b.id}`)
    // box closed its folder, so this is a new pair
    await until(() => t.pairs().every((p) => p.id !== b.id) && copyOf('b'), 20_000, 'b again')
    await t.passes()
    expect(readFileSync(join(copyOf('b').here, 'only'), 'utf8')).toBe('here')

    // a halted pair that does not end, and is wanted again
    const ignore = (...ignore: string[]) => out({ b: { ...folder('b'), ignore } }),
      halted = copyOf('b').id
    writeFileSync(join(t.data, 'sessions', `dd-${halted}.halted`), '')
    await until(() => t.pairs()[0]!.paused, 10_000, 'the pause')
    rmSync(join(t.data, 'sessions', `dd-${halted}.halted`)) // as after a new start of the engine
    writeFileSync(join(t.data, 'fail.terminate'), '')
    const then = t.calls().length
    await ignore('x')
    await called(`sync terminate dd-${halted}`, then)
    await t.passes()
    await ignore()
    await t.passes()
    expect(t.pairs()).toMatchObject([{ id: halted, paused: true, there: '' }])
    expect((await t.status()).box!.error).toContain('are gone on one side')
  },
  120_000,
)

onMac(
  'a disk that does not answer ends its own stream alone, and hostd goes on',
  async () => {
    const t = await three()
    await t.put({})
    await t.allow('~/mac')
    await t.run('~/hub ~/box', '~/hub ~/mac')
    const ids = t.pairs().map((p) => p.id)
    const mac = holdPlace(join(user, 'mac'))
    await t.run('~/hub ~/box', '~/hub ')
    expect((await t.mac.c.call<Result<'folders.allowed'>>('folders.allowed')).folders[0]!.error).toBe(
      'the folder ~/mac does not answer on this machine',
    )
    await expect(t.allow('~/mac')).rejects.toThrow('does not answer')
    expect(mac.count()).toBe(1) // one question, however often it is asked
    const hub = holdPlace(join(user, 'hub'))
    await t.run('~/hub ', '~/hub ')
    expect((await t.status()).hub!.error).toBe('the center: the folder ~/hub does not answer on this machine')
    expect(hub.count()).toBe(1)
    mac.release()
    hub.release()
    await t.run('~/hub ~/box', '~/hub ~/mac')
    expect(t.pairs().map((p) => p.id)).toEqual(ids)
  },
  60_000,
)

test('a disk that dies while another one is slow holds no start and no opening', async () => {
  const t = await three(),
    slow = join(user, 'slow'),
    own = join(user, 'mac')
  const group = t.group,
    open = (folder: string, path: string | null) => t.mac.c.call('folders.allow', { group, folder, path })
  await open('src', '~/mac')
  await open('other', '~/slow')
  const { folders } = await t.mac.c.call<Result<'folders.allowed'>>('folders.allowed'),
    opening = folders.find((x) => x.folder === 'src')!.id
  const both = async (what: () => Promise<unknown>) => {
    const b = holdPlace(slow),
      said = what().then(
        () => 'it went on',
        (e: Error) => e.message,
      )
    await b.asked
    for (const f of [placeFs.realpath, placeFs.stat] as ((p: string) => Promise<unknown>)[]) await f(own) // its answer is there too
    const a = holdPlace(own)
    b.release()
    expect((await t.mac.c.call<LibraryState>('library.state')).id).toBe(t.mac.id)
    expect(await said).toBe('the folder ~/mac does not answer on this machine')
    a.release()
    await t.mac.c.call('folders.allowed')
  }
  await both(() => open('src', '~/mac'))
  const center = await client(t.mac.s.path)
  await both(() => center.call('folders.pipe', { machine: t.mac.id, group, folder: 'src', opening }))
}, 60_000)

test('a folder that comes while a pass still closes the last one syncs at once, with no engine before', async () => {
  mutagenRelease.url = 'http://127.0.0.1:1/'
  limits.mutagenRetryMs = 0
  const t = await three()
  await t.put({})
  const mine = () => t.box.c.call<Result<'folders.allowed'>>('folders.allowed').then((r) => r.folders.length)
  await until(mine, 10_000, 'box to open it')
  await down('box', t.box) // it keeps the folder: the hub has it still to close
  await t.put(null)
  mutagenRelease.url = release.url.href
  await until(
    async () => {
      await t.hub.c.call('folders.allow', { group: t.group, folder: 'x', path: '~/x' })
      return existsSync(join(t.homes.hub, 'mutagen', VERSION))
    },
    20_000,
    'the install',
  )
  expect(existsSync(t.data)).toBe(false)
  cpSync(join(t.homes.hub, 'mutagen'), join(t.homes.box, 'mutagen'), { recursive: true }) // box has it too
  limits.folderProbeMs = 15_000
  const box = holdPlace(join(user, 'box'))
  t.box = await up('box', t.homes.box)
  await box.asked
  await Bun.sleep(limits.folderPassMs * 3) // a pass of the hub asks it too, by its timer
  await t.put({})
  box.release()
  await t.run('~/hub ~/box')
}, 60_000)

test('a machine that joins with the id of a host gets none of its streams, and a host let go loses its own at once', async () => {
  const ms = limits.folderPassMs
  const t = await three()
  const other = await client(t.hub.s.path),
    claim = { machine: t.box.id, name: 'x', folders: [] }
  await other.call('folders.join', claim) // the hub has not asked box yet
  await t.put({})
  await t.run('~/hub ~/box')
  expect(other.notes.filter((n) => n.method === 'folders.open')).toEqual([])
  await expect(other.call('folders.join', claim)).rejects.toThrow('has the id of the host box')
  limits.folderPassMs = 60_000 // no pass is in time
  await down('hub', t.hub)
  t.hub = await up('hub', t.homes.hub)
  limits.folderPassMs = ms
  await until(async () => (await t.state('box')) === 'synced', 20_000, 'the first pass')
  const pair = t.pairs()[0]!.id
  await t.hub.c.call('hub.set', {
    members: [{ block: 'Host other\n  HostName other.example', known: 'other.example ssh-ed25519 AAAA' }],
    epoch: 1,
  })
  expect(await t.stream(pair)).toContain('syncs no such folder now')
}, 60_000)

test('without a hub a hostd is the center of the hosts that it is told', async () => {
  const box = await up('box', await realTemp()),
    home = await realTemp(),
    mac = await up('mac', home),
    { main } = await mac.c.call<HostGroups>('group.list'),
    status = () => mac.c.call<Result<'folders.status'>>('folders.status'),
    states = async () => (await status()).rows.map((r) => `${r.host ?? 'center'} ${r.state}`).sort()
  await mac.c.call('folders.hosts', { hosts: [{ host: 'box' }, { host: 'away' }] })
  await mac.c.call('group.put', { id: main, folders: { src: { path: '~/mac', own: { [box.id]: { path: '~/box' } } } } })
  const both = ['box synced', 'center synced']
  await until(async () => (await states()).join() === both.join(), 20_000, 'both equal')
  rmSync(join(dir, 'box.home')) // no route: a bridge under way would start another hostd for one that stops
  await until(async () => (await states()).join() === 'box offline,center offline', 20_000, 'box to be off line')
  await mac.c.call('folders.hosts', { hosts: [] })
  await until(async () => (await states()).join() === 'center synced', 10_000, 'box to go')
  expect(existsSync(join(user, 'box'))).toBe(true)
}, 60_000)

// The hub of three() and the human's client on the Mac: the hub goes off, its library and folders move to the Mac. Its
// pairs are to box and to the Mac, from a copy of its own, as it is in another group.
async function moving() {
  const t = await three(),
    { id } = await t.hub.c.call<{ id: string }>('group.put', { name: 'Out' })
  await t.hub.c.call('settings.setHost', { patch: { group: id } })
  await t.mac.c.call('folders.hosts', { hosts: [{ host: 'box' }] })
  await t.put({})
  await t.allow('~/mac')
  const there = () =>
    t
      .pairs()
      .map((p) => p.there)
      .join()
  await until(() => there() === '~/box,~/mac', 20_000, 'both pairs')
  await until(async () => Object.values(await t.status()).every((r) => r.state === 'synced'), 10_000, 'all synced')
  const marks = async () => [
    await t.hub.c.call<LibraryState>('library.state'),
    await t.mac.c.call<LibraryState>('library.state'),
  ]
  // frozen: once the hub's library is
  const move = async (behind = false, frozen = async () => {}) => {
    const call = async (h: string, m: string, p: object) => {
      const r = await t[h === 'local' ? 'mac' : (h as Alias)].c.call(m, p as never)
      if (m === 'kit.pending' && 'op' in p && p.op === 'freeze') await frozen()
      return r
    }
    const hosts = [{ name: 'local' }, { name: 'hub', hub: ['box'] }, { name: 'box', member: { name: 'hub', epoch: 1 } }]
    await moveHub(call as never, hosts, null, false, undefined, behind)
    await t.mac.c.call('folders.hub', { hub: null })
  }
  // the Mac's pairs, as the center
  const macs = async () => (await t.mac.c.call<Result<'folders.status'>>('folders.status')).rows
  return { t, there, marks, move, macs, copy: t.pairs()[0]!.here }
}

onMac(
  'a move of the center ends all pairs of the old one with its copy, and the new one syncs the same openings',
  async () => {
    const { t, there, move, macs, copy } = await moving(),
      opened = async () => (await t.mac.c.call<Result<'folders.allowed'>>('folders.allowed')).folders.map((f) => f.id),
      was = await opened()
    await move(false, async () => {
      await until(() => there() === ',', 10_000, 'the streams to end')
      expect(await macs()).toEqual([])
    })
    await until(() => !existsSync(t.data) && !existsSync(copy), 10_000, "the hub's pairs and copy to go")
    await until(
      async () => {
        const rows = await macs()
        return rows.length === 2 && rows.every((r) => r.state === 'synced')
      },
      20_000,
      "the Mac's pair",
    )
    expect(await opened()).toEqual(was)
  },
  60_000,
)

onMac(
  'a move of the center that is undone ends no pair: the same ones go on',
  async () => {
    const { t, there, move, marks, copy } = await moving(),
      made = () => t.calls().filter((x) => /^sync (create|terminate)/.test(x)), // a pair made again has the same id
      was = made()
    const [, mac] = await marks()
    // the client goes just then, and the human stops the move
    await expect(
      move(false, async () => {
        await until(() => there() === ',', 10_000, 'the streams to end')
        await Bun.sleep(limits.folderPassMs * 4) // a pass that does nothing leaves no trace
        throw new Error('gone')
      }),
    ).rejects.toThrow('gone')
    const [hub] = await marks()
    expect(hub).toMatchObject({ frozen: true })
    await t.hub.c.call('kit.pending', { from: hub!.pending, move: hub!.move, op: 'unfreeze' })
    await until(() => there() === '~/box,~/mac', 20_000, 'the streams to be back')
    expect(t.pairs()).toHaveLength(2)
    expect(made()).toEqual(was)
    expect(existsSync(copy)).toBe(true)
    expect((await marks())[1]!.id).toBe(mac!.id)
  },
  60_000,
)

onMac(
  'a move of the center asks while a machine is behind, changes nothing then, and goes on once confirmed',
  async () => {
    const { t, marks, move, macs } = await moving()
    await down('box', t.box)
    await until(async () => (await t.state('box')) === 'offline', 10_000, 'box to be off line')
    const was = await marks()
    await expect(move()).rejects.toMatchObject({
      kind: 'behind',
      message: expect.stringContaining('src (box)'),
    })
    expect(await marks()).toEqual(was)
    await move(true)
    await up('box', t.homes.box)
    await until(
      async () => (await macs()).find((r) => r.host === 'box')?.state === 'synced',
      20_000,
      'box with the Mac',
    )
  },
  60_000,
)

test('a row shows the first state that holds', () => {
  const pair: PairState = {
    id: 'a',
    paused: false,
    connected: true,
    status: 'ok',
    problems: 0,
    conflicts: 0,
    conflictFiles: [],
    problemFiles: [],
  }
  // from the last one up: each adds what beats those before it
  const steps: [object, object, string, string?][] = [
    [{}, {}, 'syncing'],
    [{}, { pair: { ...pair, status: 'busy' } }, 'syncing'],
    [{}, { pair }, 'synced'],
    [{}, { pair: { ...pair, conflicts: 2 } }, 'conflicts'],
    [{}, { pair: { ...pair, conflicts: 2, problems: 1 } }, 'error', '1 file could not sync'],
    [{}, { pair, failed: 'no start' }, 'error', 'no start'],
    [{}, { pair: { ...pair, error: 'cut' }, failed: 'no start' }, 'error', 'cut'],
    [{}, { pair: { ...pair, error: 'cut' }, installing: true }, 'installing'],
    [{}, { pair: { ...pair, error: 'cut' }, engine: 'no engine' }, 'error', 'no engine'],
    [{ installing: true }, { pair: { ...pair, error: 'cut' }, failed: 'no start' }, 'installing'],
    [{ installing: true }, { installing: true, engine: 'no engine' }, 'error', 'no engine'],
    [{}, { engine: 'no engine', halted: 'emptied' }, 'error', 'emptied'],
    [{ old: true }, { halted: 'emptied' }, 'error', 'update duckdock there: its version cannot sync folders'],
    [{ old: true, up: false }, { halted: 'emptied' }, 'offline'],
    [{ up: false, waiting: true }, {}, 'waiting'],
    [{ up: false, waiting: true, off: true }, {}, 'paused'],
    [{ up: false, waiting: true, off: true, error: 'no folder' }, {}, 'error', 'no folder'],
  ]
  for (const [row, s, state, error] of steps)
    expect(stateOf({ up: true, ...row }, s)).toEqual({ state, ...(error && { error }) } as ReturnType<typeof stateOf>)
  // the center's own row: by the machines that sync now, else by the others
  type Own = ReturnType<typeof centerRow>
  const own: [Own[], Own][] = [
    [[], { state: 'synced', conflicts: 0 }],
    ...(['offline', 'waiting', 'paused', 'installing', 'error', 'synced', 'syncing', 'conflicts'] as const).map(
      (state, i, all): [Own[], Own] => [
        all.slice(0, i + 1).map((s) => ({ state: s, conflicts: 0, ...(s === 'error' && { error: 'box: cut' }) })),
        { state, conflicts: 0, ...(state === 'error' && { error: 'box: cut' }) },
      ],
    ),
    [[2, 5, 3].map((conflicts) => ({ state: 'conflicts', conflicts })), { state: 'conflicts', conflicts: 5 }],
    [
      [
        { state: 'offline', conflicts: 4 },
        { state: 'synced', conflicts: 0 },
      ],
      { state: 'synced', conflicts: 0 },
    ],
  ]
  const at = { group: asGroupId('g'), folder: 'src', machine: asMachineId('m') }
  for (const [others, row] of own) expect(centerRow(others.map((x) => ({ ...at, ...x })))).toEqual(row)
})
