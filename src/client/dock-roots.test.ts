// The client's roots that send dock.json or remove a host (serve's backend, duckdock host rm), each in a process of its
// own with its own config, against fake hostds: local's socket, and box's behind a stand-in ssh.
import { expect, test } from 'bun:test'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { VERSION } from '../protocol.ts'
import { until } from '../test-hostd.ts'
import { hostsHarness } from './hosts-harness.ts'

const { dir, inBunAsync } = hostsHarness()

// A hostd that is a hub of members, by what it is told; notes: what it says on each connection.
function fakeHostd(home: string, hub: string[]) {
  const answers: Record<string, unknown> = {},
    socks = new Set<{ end(): unknown }>()
  mkdirSync(home, { recursive: true })
  const calls: [string, any][] = []
  const server = Bun.listen<{ buf: string }>({
    unix: join(home, 'hostd.sock'),
    socket: {
      open: (s) => void ((s.data = { buf: '' }), socks.add(s)),
      close: (s) => void socks.delete(s),
      data(s, chunk) {
        const lines = (s.data.buf + chunk.toString()).split('\n')
        s.data.buf = lines.pop()!
        for (const l of lines) {
          const m = JSON.parse(l)
          calls.push([m.method, m.params])
          const result = Object.hasOwn(answers, m.method)
            ? answers[m.method]
            : m.method.endsWith('.list')
              ? []
              : m.method === 'host.info' || m.method === 'host.bootstrap'
                ? {
                    ...(m.method === 'host.bootstrap' && { projects: [], workspaces: [], sessions: [] }),
                    version: VERSION,
                    pid: 1,
                    busy: { sessions: 0, scripts: 0 },
                    home: '/h',
                    platform: 'test',
                    tools: {},
                    ...(hub.length && { hub: hub.map((name) => ({ name, connected: true })) }),
                  }
                : {}
          s.write(JSON.stringify({ id: m.id, result }) + '\n')
        }
      },
    },
  })
  return {
    calls,
    answers,
    socks,
    count: (m: string) => calls.filter(([x]) => x === m).length,
    stop: () => server.stop(true),
  }
}

function setup(hub: { local: string[]; box: string[] }) {
  const d = mkdtempSync(join(dir, 'r-')),
    cfg = join(d, 'cfg', 'duckdock')
  mkdirSync(cfg, { recursive: true })
  writeFileSync(join(cfg, 'hosts'), 'box\n')
  writeFileSync(
    join(d, 'relay.ts'),
    `const s = await Bun.connect({ unix: ${JSON.stringify(join(d, 'box', 'hostd.sock'))}, socket: { data: (_, c) => void process.stdout.write(c), close: () => process.exit(0) } })
for await (const c of Bun.stdin.stream()) s.write(c)
process.exit(0)
`,
  )
  writeFileSync(
    join(d, 'ssh'),
    `#!/bin/sh\ncase "$*" in *"hostd --bridge"*) exec ${process.execPath} ${join(d, 'relay.ts')};; esac\nexit 1\n`,
  )
  chmodSync(join(d, 'ssh'), 0o755)
  const local = fakeHostd(join(d, 'local'), hub.local),
    box = fakeHostd(join(d, 'box'), hub.box)
  const env = { XDG_CONFIG_HOME: join(d, 'cfg'), DUCKDOCK_HOME: join(d, 'local'), DUCKDOCK_SSH: join(d, 'ssh') }
  return { cfg, local, box, env, stop: () => (local.stop(), box.stop()) }
}
const backend = (ms: number) =>
  `const { backend } = await import(${JSON.stringify(join(import.meta.dir, '../serve/handlers.ts'))}); backend(); await Bun.sleep(${ms}); process.exit(0)`

test('two hubs and a prefs.json that does not parse: each hub gets the settings a bounded number of times, and prefs.json stays as it is', async () => {
  const x = setup({ local: ['m'], box: ['m'] })
  const broken = '{"theme": "dark", "loadout": [,]}'
  try {
    writeFileSync(join(x.cfg, 'prefs.json'), broken)
    writeFileSync(join(x.cfg, 'dock.json'), '{"branchPrefix":"me/"}')
    await inBunAsync(backend(4000), x.env) // past many polls of the watchers (250 ms)
    expect(readFileSync(join(x.cfg, 'prefs.json'), 'utf8')).toBe(broken)
    for (const h of [x.local, x.box]) {
      expect(h.calls).toContainEqual(['settings.dock', { dock: { branchPrefix: 'me/' } }])
      expect(h.count('settings.dock')).toBeLessThanOrEqual(2)
    }
    expect(Object.keys(JSON.parse(readFileSync(join(x.cfg, 'hub-took.json'), 'utf8'))).toSorted()).toEqual([
      'box',
      'local',
    ])
  } finally {
    x.stop()
  }
}, 30_000)

test('serve sends no copied dock.json, nor the Labs with it, not on a change of it either', async () => {
  const x = setup({ local: [], box: [] })
  try {
    writeFileSync(join(x.cfg, 'dock.json'), '{"branchPrefix":"copy/"}')
    writeFileSync(join(x.cfg, 'dock.json.copy'), '')
    const run = inBunAsync(backend(4000), x.env)
    await until(() => x.local.count('host.bootstrap') && x.box.count('host.bootstrap'), 10_000)
    writeFileSync(join(x.cfg, 'dock.json'), '{"branchPrefix":"copy2/"}')
    await run
    for (const h of [x.local, x.box]) expect([h.count('settings.dock'), h.count('settings.labs')]).toEqual([0, 0])
  } finally {
    x.stop()
  }
}, 30_000)

test('a copied dock.json: no write to the vault or a group leaves this machine, the shared list is read-only there (the human, 2026-12-04)', async () => {
  const x = setup({ local: [], box: [] })
  try {
    writeFileSync(join(x.cfg, 'dock.json'), '{}')
    writeFileSync(join(x.cfg, 'dock.json.copy'), '')
    await inBunAsync(
      `const c = (await import(${JSON.stringify(join(import.meta.dir, 'conn.ts'))})).createClient(['local'])
const e = await c.call('local', 'vault.set', { kind: 'secret', name: 'S', value: 'v' }).then(() => null, (e) => e)
if (e?.kind !== 'copy') throw new Error('vault.set went through: ' + e)
const g = await c.call('local', 'group.put', { env: { A: '1' } }).then(() => null, (e) => e)
if (g?.kind !== 'copy') throw new Error('group.put went through: ' + g)
process.exit(0)`,
      x.env,
    )
    expect([x.local.count('vault.set'), x.local.count('group.put')]).toEqual([0, 0])
  } finally {
    x.stop()
  }
}, 30_000)

// before 0.11.0: hostd's params drop folders without a word.
test('group folders never go to a 0.10 hostd: the put is refused, and one without folders goes through', async () => {
  const x = setup({ local: [], box: [] })
  x.local.answers['library.state'] = { id: 'lib' }
  try {
    await inBunAsync(
      `const c = (await import(${JSON.stringify(join(import.meta.dir, 'conn.ts'))})).createClient(['local'])
while (!c.hosts()[0].connected) await Bun.sleep(20)
const e = await c.call('local', 'group.put', { folders: { notes: { path: '~/notes' } } }).then(() => null, (e) => e)
if (e?.kind !== 'refused') throw new Error('folders went through: ' + e)
await c.call('local', 'group.put', { name: 'gpu' })
process.exit(0)`,
      x.env,
    )
    expect(x.local.calls.filter(([m]) => m === 'group.put')).toEqual([['group.put', { name: 'gpu' }]])
  } finally {
    x.stop()
  }
}, 30_000)

test('duckdock host rm: its hub lets the host go, it erases, and it is off the list; a hub that answers stays', async () => {
  const x = setup({ local: ['box'], box: [] })
  try {
    await inBunAsync(`await h.main(['rm', 'box'])`, x.env)
    expect(x.local.calls).toContainEqual(['hub.drop', { host: 'box' }])
    expect(x.box.count('host.forget')).toBe(1)
    expect(readFileSync(join(x.cfg, 'hosts'), 'utf8').trim()).toBe('')
  } finally {
    x.stop()
  }
  const y = setup({ local: [], box: ['a'] })
  try {
    await expect(inBunAsync(`await h.main(['rm', 'box'])`, y.env)).rejects.toThrow('Move or stop the hub first')
    expect([y.box.count('host.forget'), readFileSync(join(y.cfg, 'hosts'), 'utf8').trim()]).toEqual([0, 'box'])
  } finally {
    y.stop()
  }
}, 40_000)

test('an open serve lets go of a host that another process removes: no shared secrets there again', async () => {
  const x = setup({ local: [], box: [] })
  const g = '00000000-0000-4000-8000-000000000000'
  const e = { id: 'e1', kind: 'secret', name: 'TOK', sha256: 'x', groups: [g], at: 1 }
  Object.assign(x.local.answers, {
    'kit.list': { kits: [] },
    'group.list': { main: g, groups: { [g]: { name: 'Main', env: {}, mcp: {}, at: 1 } } },
    'vault.list': { entries: [e] },
    'vault.get': { value: 'v' },
    'library.state': { id: 'lib', holds: true },
    'host.load': {},
  })
  for (const h of [x.local, x.box])
    Object.assign(h.answers, {
      'kit.status': { kits: [] },
      'vault.state': { secrets: {}, files: {}, owned: { secrets: [], files: [] } },
    })
  x.box.answers['library.state'] = { id: 'other' }
  const { DUCKDOCK_MOCK: _, ...base } = process.env
  const p = Bun.spawn(['bun', join(import.meta.dir, '../main.ts'), 'serve'], {
    env: { ...base, ...x.env, HOME: x.cfg },
    stdin: 'pipe',
    stdout: 'ignore',
    stderr: 'ignore',
  })
  try {
    await until(() => x.box.count('vault.secrets') > 0, 15_000)
    await inBunAsync(`await h.main(['rm', 'box'])`, x.env)
    // the link drops; a reconnect would send them again
    for (const s of x.box.socks) s.end()
    const before = x.box.count('vault.secrets')
    await Bun.sleep(5000)
    expect([x.box.count('vault.secrets') - before, x.box.socks.size]).toEqual([0, 0])
    expect(x.local.socks.size).toBeGreaterThan(0)
  } finally {
    p.kill('SIGKILL')
    await p.exited
    x.stop()
  }
}, 40_000)

test('the hosts file followed: a removal, a host off and on; a file half written, unreadable or missing, or a broken prefs.json drops none by mistake and turns none on', async () => {
  const cfg = join(mkdtempSync(join(dir, 'f-')), 'cfg')
  mkdirSync(join(cfg, 'duckdock'), { recursive: true })
  await inBunAsync(
    `const fs = await import('node:fs'), P = await import(${JSON.stringify(join(import.meta.dir, 'prefs.ts'))})
const f = ${JSON.stringify(join(cfg, 'duckdock', 'hosts'))}, prefs = ${JSON.stringify(join(cfg, 'duckdock', 'prefs.json'))}
const names = new Set(['local', 'a', 'b']), dropped = []
fs.writeFileSync(f, 'a\\nb\\n')
P.followHosts({ hosts: () => [...names].map((name) => ({ name })), addHost: async (n) => names.add(n), removeHost: async (n) => (dropped.push(n), names.delete(n)) })
const is = async (what, want) => { await Bun.sleep(1000); const got = [...names].sort().join(); if (got !== want) throw new Error(what + ': ' + got) }
await Bun.sleep(300)
fs.writeFileSync(f, 'a'); await Bun.sleep(270); fs.writeFileSync(f, 'a\\nb\\n'); await is('half written', 'a,b,local'); if (dropped.length) throw new Error('half written: dropped ' + dropped) // longer than a poll, shorter than the wait
fs.chmodSync(f, 0); await is('unreadable', 'a,b,local'); fs.chmodSync(f, 0o600)
fs.rmSync(f); await is('missing', 'a,b,local'); fs.writeFileSync(f, 'a\\nb\\n'); await is('back', 'a,b,local')
fs.writeFileSync(prefs, '{"off":["b"]}'); await is('off', 'a,local')
fs.writeFileSync(prefs, '{"off":["b",]'); await is('broken prefs', 'a,local')
fs.writeFileSync(f, 'b\\n'); await is('removed under broken prefs', 'local')
fs.writeFileSync(prefs, '{"off":["local"]}'); await is('local off, b on', 'b')
fs.writeFileSync(prefs, '{}'); await is('local on', 'b,local')
fs.writeFileSync(f, ''); await is('the last removed', 'local')
process.exit(0)`,
    { XDG_CONFIG_HOME: cfg },
  )
}, 40_000)
