import { afterAll, expect, test } from 'bun:test'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { join } from 'node:path'

import { fake } from '../adapters/fake.ts'
import { startServer } from '../hostd/server.ts'
import { asSessionId, asWorkspaceId } from '../ids.ts'
import { ALIVE, isKind, VERSION, type WorkspaceId } from '../protocol.ts'
import { stopHostd, testHome, until, setEnv } from '../test-hostd.ts'
import { connLimits, createClient as create, unplanned, verdict } from './conn.ts'

const MAIN = join(import.meta.dir, '../main.ts')
const home = await testHome('dd-conn-')
const server = (await startServer(
  home,
  () => fake,
  undefined,
  undefined,
  undefined,
  undefined,
  () => false,
))! // bridges spawned here are this hostd's children
const was = { ssh: process.env.DUCKDOCK_SSH, home: process.env.DUCKDOCK_HOME, limits: { ...connLimits } }
connLimits.retryMs = 100 // reconnects at 0, 0.1, 0.3, 0.7 s
// Runs fn with DUCKDOCK_SSH set to a script of body.
async function withSsh(name: string, body: string, fn: () => Promise<void>) {
  const fakeSsh = join(home, name)
  writeFileSync(fakeSsh, `#!/bin/sh\n${body}\n`, { mode: 0o755 })
  process.env.DUCKDOCK_SSH = fakeSsh
  try {
    await fn()
  } finally {
    setEnv('DUCKDOCK_SSH', was.ssh)
  }
}
// Every client a test makes, removed before the hostd stops even when its test failed: one left reconnecting would
// start a real hostd in this home once the in-process one is gone.
const clients: ReturnType<typeof create>[] = []
const createClient = (names: string[]) => {
  const c = create(names)
  clients.push(c)
  return c
}
afterAll(async () => {
  for (const c of clients) for (const h of c.hosts()) await c.removeHost(h.name)
  await server.stop()
  await stopHostd(home) // one a late reconnect may have started once this server stopped
  await rm(home, { recursive: true, force: true })
  Object.assign(connLimits, was.limits)
  setEnv('DUCKDOCK_HOME', was.home)
})

test('bridge pipes stdio to hostd', async () => {
  const p = Bun.spawn(['bun', MAIN, 'hostd', '--bridge'], {
    env: { ...process.env, DUCKDOCK_HOME: home },
    stdin: 'pipe',
    stdout: 'pipe',
  })
  void p.stdin.write('{"id":7,"method":"host.info","params":{}}\n')
  void p.stdin.flush()
  const reader = p.stdout.getReader()
  const line = new TextDecoder().decode((await reader.read()).value)
  expect(JSON.parse(line)).toMatchObject({ id: 7, result: { version: expect.any(String) } })
  void p.stdin.end() // bridge exits when stdin closes
  expect(await p.exited).toBe(0)
})

test('bridge: a hostd that fails to start is reported with its hostd.log error', async () => {
  const broken = join(home, 'broken-home')
  mkdirSync(join(broken, 'state.db'), { recursive: true }) // the db can't open: hostd throws at start
  const p = Bun.spawn(['bun', MAIN, 'hostd', '--bridge'], {
    // GITHUB_ACTIONS: Bun writes hostd's error into hostd.log as a CI annotation (::error …) instead.
    env: { ...process.env, DUCKDOCK_HOME: broken, GITHUB_ACTIONS: undefined },
    stdin: 'ignore',
    stderr: 'pipe',
  })
  expect(await p.exited).toBe(1)
  expect(await new Response(p.stderr).text()).toMatch(
    /hostd did not start; see .*hostd\.log: SQLiteError: unable to open database file/,
  )
})

test('a client gives a host that has a hub no tracker tokens, and takes off what it left there', async () => {
  // A stand-in member hostd (host.info's member), recording each method it is sent.
  const script = join(home, 'member-hostd.ts'),
    calls = join(home, 'member-calls')
  writeFileSync(
    script,
    `import { appendFileSync } from "node:fs";
import { VERSION } from ${JSON.stringify(join(import.meta.dir, '../protocol.ts'))};
for await (const line of console) {
  const m = JSON.parse(line), out = (o: unknown) => console.log(JSON.stringify(o));
  appendFileSync(${JSON.stringify(calls)}, m.method + " " + JSON.stringify(m.params ?? {}) + "\\n");
  if (m.method === "host.info") out({ id: m.id, result: { version: VERSION, pid: process.pid, tools: {}, member: { name: "hub-1", epoch: 1 } } });
  else if (m.method.endsWith(".list")) out({ id: m.id, result: [] });
  else out({ id: m.id, result: {} });
}
`,
  )
  await withSsh('member-ssh', `exec bun ${script}`, async () => {
    const c = create(['member'], {
      read: () => ({ agents: 'sync', jira: { site: 'https://a.net', email: 'e', token: 't' } }),
    })
    clients.push(c)
    const sent = () => readFileSync(calls, 'utf8').trim().split('\n')
    await until(() => c.hosts()[0]!.connected && sent().some((l) => l.startsWith('tracker.offer')))
    expect(sent().filter((l) => /^(tracker|secret)\./.test(l))).toEqual([
      'secret.list {}',
      'tracker.sync {"trackers":null}',
      'tracker.offer {"on":false}',
    ])
    await c.removeHost('member')
  })
})

test('a bad line from hostd drops that connection, not the process; the host comes back', async () => {
  const once = join(home, 'garbled')
  await withSsh(
    'garble-ssh',
    `[ -e ${once} ] || { touch ${once}; echo 'Welcome to the host!'; }\nexec env DUCKDOCK_HOME=${home} bun ${MAIN} hostd --bridge`,
    async () => {
      const c = createClient(['g'])
      try {
        const notices: string[] = []
        c.on((u) => void (u.type === 'notice' && notices.push(u.text)))
        await until(() => c.hosts()[0]!.connected)
        expect(notices).toEqual([expect.stringContaining('unreadable reply from hostd (Welcome to the host!)')])
      } finally {
        await c.removeHost('g')
      }
    },
  )
})

test('a shell banner on every connect: the host row says so, one notice across retries', async () => {
  const count = join(home, 'banner-spawns')
  await withSsh('banner-ssh', `echo x >> ${count}\necho 'Last login: Mon from 10.0.0.1'\nexec sleep 30`, async () => {
    const c = createClient(['banner'])
    const notices: string[] = []
    c.on((u) => void (u.type === 'notice' && notices.push(u.text)))
    const spawns = () => {
      try {
        return (readFileSync(count, 'utf8').match(/x/g) ?? []).length
      } catch {
        return 0
      }
    }
    try {
      await until(() => spawns() >= 3)
      expect(c.hosts()[0]!.error).toBe('unreadable reply from hostd (Last login: Mon from 10.0.0.1)')
      expect(notices).toEqual(['✕ banner: unreadable reply from hostd (Last login: Mon from 10.0.0.1)'])
    } finally {
      await c.removeHost('banner')
    }
  })
})

test('connect: a notification read after a list reply is newer, and the list does not overwrite it', async () => {
  // A stand-in hostd that announces a project right after answering project.list, before the other lists.
  const script = join(home, 'fake-hostd.ts')
  writeFileSync(
    script,
    `import { VERSION } from ${JSON.stringify(join(import.meta.dir, '../protocol.ts'))};
for await (const line of console) {
  const m = JSON.parse(line), out = (o: unknown) => console.log(JSON.stringify(o));
  if (m.method === "host.info") out({ id: m.id, result: { version: VERSION, pid: process.pid, tools: {} } });
  else if (m.method === "project.list") (out({ id: m.id, result: [] }), out({ method: "project", params: { id: "p1", name: "fresh" } }));
  else out({ id: m.id, result: [] });
}
`,
  )
  await withSsh('list-ssh', `exec bun ${script}`, async () => {
    const c = createClient(['lists'])
    await until(() => c.hosts()[0]!.connected)
    expect(c.hosts()[0]!.projects.map((p) => p.name)).toEqual(['fresh'])
    await c.removeHost('lists')
  })
})

test('a hostd that sends nothing for deadMs is dropped and reconnected; pending calls reject disconnected', async () => {
  // A stand-in hostd that answers the connect's calls, then nothing: no reply, no ping (a hung one).
  const script = join(home, 'hung-hostd.ts'),
    count = join(home, 'hung-spawns')
  writeFileSync(
    script,
    `import { appendFileSync } from 'node:fs';
import { VERSION } from ${JSON.stringify(join(import.meta.dir, '../protocol.ts'))};
appendFileSync(${JSON.stringify(count)}, 'x');
for await (const line of console) {
  const m = JSON.parse(line), out = (o: unknown) => console.log(JSON.stringify(o));
  if (m.method === "host.info") out({ id: m.id, result: { version: VERSION, pid: process.pid, tools: {} } });
  else if (m.method.endsWith(".list")) out({ id: m.id, result: [] });
}
`,
  )
  const spawns = () => {
    try {
      return readFileSync(count, 'utf8').length
    } catch {
      return 0
    }
  }
  const dead = ALIVE.deadMs
  ALIVE.deadMs = 1500
  try {
    await withSsh('hung-ssh', `exec bun ${script}`, async () => {
      const c = createClient(['hung'])
      try {
        await until(() => c.hosts()[0]!.connected, 5000)
        const at = Date.now()
        const e = await c.call('hung', 'settings.get', {}).catch((e) => e)
        expect(isKind(e, 'disconnected')).toBe(true)
        expect(Date.now() - at).toBeGreaterThan(ALIVE.deadMs / 2) // the silence's, not a refusal
        await until(() => spawns() >= 2 && c.hosts()[0]!.connected, 5000, 'reconnected')
      } finally {
        await c.removeHost('hung')
      }
    })
  } finally {
    ALIVE.deadMs = dead
  }
}, 20_000)

test('removeHost cancels a pending reconnect', async () => {
  const count = join(home, 'spawns')
  await withSsh('down-ssh', `echo x >> ${count}\nexit 255`, async () => {
    const c = createClient(['down'])
    const spawns = () => (readFileSync(count, 'utf8').match(/x/g) ?? []).length
    await until(() => {
      try {
        return spawns() > 0
      } catch {
        return false
      }
    })
    await Bun.sleep(150) // the second spawn at 0.1 s has failed: retry armed for 0.3 s
    await c.removeHost('down')
    const n = spawns()
    await Bun.sleep(400)
    expect(spawns()).toBe(n)
    await expect(c.call('down', 'session.list', {})).rejects.toThrow('unknown host down') // a rejection, not a throw
  })
})

test("a workspace's update keeps its place in the host's list (creation order: the sidebar's, ⌘1…9)", async () => {
  process.env.DUCKDOCK_HOME = home
  const c = createClient(['local'])
  try {
    await until(() => c.hosts()[0]!.connected)
    const ids: WorkspaceId[] = []
    for (const d of ['order-a', 'order-b']) {
      mkdirSync(join(home, d), { recursive: true })
      const p = await c.call('local', 'project.add', { path: join(home, d) })
      ids.push((await c.call('local', 'workspace.create', { project: p.id, mode: 'folder' })).id)
    }
    const order = () =>
      c
        .hosts()[0]!
        .workspaces.map((w) => w.id)
        .filter((id) => ids.includes(id))
    await until(() => order().length === 2)
    expect(order()).toEqual(ids)
    await c.call('local', 'workspace.rename', { id: ids[0]!, label: 'renamed' })
    await until(() => c.hosts()[0]!.workspaces.some((w) => w.label === 'renamed'))
    expect(order()).toEqual(ids)
  } finally {
    await c.removeHost('local')
  }
})

test("a factory call that changes a project's line comes back as a factory update for that host and project", async () => {
  process.env.DUCKDOCK_HOME = home
  const c = createClient(['local'])
  try {
    await until(() => c.hosts()[0]!.connected)
    mkdirSync(join(home, 'fac'), { recursive: true })
    const p = await c.call('local', 'project.add', { path: join(home, 'fac') })
    const got: unknown[] = []
    c.on((u) => void (u.type === 'factory' && got.push(u)))
    await c.call('local', 'factory.halt', { project: p.id, on: true })
    await until(() => got.some((u) => (u as { project: string }).project === p.id))
    expect(got).toContainEqual({ type: 'factory', host: 'local', project: p.id })
  } finally {
    await c.removeHost('local')
  }
})

test("hostd's refusal reaches the caller with its kind (busy, unknown_method), the transport's own as disconnected", async () => {
  process.env.DUCKDOCK_HOME = home
  const c = createClient(['local'])
  try {
    const early = await c.call('local', 'workspace.list', {}).catch((e: unknown) => e)
    expect([isKind(early, 'disconnected'), (early as Error).message]).toEqual([true, 'local is disconnected'])
    await until(() => c.hosts()[0]!.connected)
    mkdirSync(join(home, 'kinds'), { recursive: true })
    const p = await c.call('local', 'project.add', { path: join(home, 'kinds') })
    const w = await c.call('local', 'workspace.create', { project: p.id, mode: 'folder' })
    const s = await c.call('local', 'session.create', {
      workspace: w.id,
      agent: 'claude',
      permission: 'ask',
      prompt: 'x',
    })
    await until(() => c.hosts()[0]!.sessions.find((x) => x.id === s.id)?.status === 'needs-approval')
    const busy = await c.call('local', 'workspace.remove', { id: w.id }).catch((e: unknown) => e)
    expect([isKind(busy, 'busy'), (busy as Error).message]).toEqual([
      true,
      'workspace busy: 1 chat(s) working; pass force to remove anyway',
    ])
    expect(isKind(new Error((busy as Error).message), 'busy')).toBe(false) // the text alone is not the kind
    await c.call('local', 'workspace.remove', { id: w.id, force: true })
    const none = await c.call('local', 'no.such' as never, {} as never).catch((e: unknown) => e)
    expect([isKind(none, 'unknown_method'), isKind(none, 'busy')]).toEqual([true, false])
  } finally {
    await c.removeHost('local')
  }
})

// A bridge that, the first time a request carries rid-cut, passes it on and closes before hostd's answer comes back.
const CUT = `import { existsSync, writeFileSync } from 'node:fs'
const [mark, main, home] = process.argv.slice(2)
const p = Bun.spawn(['bun', main, 'hostd', '--bridge'], { env: { ...process.env, DUCKDOCK_HOME: home }, stdin: 'pipe', stdout: 'pipe' })
let cut = false
void (async () => { for await (const c of p.stdout) if (!cut) process.stdout.write(c) })()
for await (const c of Bun.stdin.stream()) {
  const first = !existsSync(mark) && new TextDecoder().decode(c).includes('"rid-cut"')
  if (first) (cut = true), writeFileSync(mark, '')
  p.stdin.write(c)
  p.stdin.flush()
  if (first) await Bun.sleep(500), p.kill(), process.exit(255)
}`

test('a ONCE call cut by a disconnect is sent again with its rid after the reconnect, and resolves once', async () => {
  const proxy = join(home, 'cut.ts')
  writeFileSync(proxy, CUT)
  await withSsh('cut-ssh', `exec bun ${proxy} ${join(home, 'cut-mark')} ${MAIN} ${home}`, async () => {
    const c = createClient(['cut'])
    try {
      await until(() => c.hosts()[0]!.connected)
      mkdirSync(join(home, 'cut'), { recursive: true })
      const p = await c.call('cut', 'project.add', { path: join(home, 'cut') })
      const w = await c.call('cut', 'workspace.create', { project: p.id, mode: 'folder' })
      const s = await c.call('cut', 'session.create', { workspace: w.id, agent: 'claude', permission: 'bypass' })
      const ups: boolean[] = []
      c.on((u) => void (u.type === 'hosts' && ups.push(!!c.hosts()[0]?.connected)))
      expect(await c.call('cut', 'session.send', { session: s.id, text: 'once', rid: 'rid-cut' })).toBeDefined()
      expect(ups).toContain(false) // it was cut, and answered over the next connection
      const es = await c.call('cut', 'session.events', { session: s.id, since: 0 })
      expect(es.filter((e) => e.type === 'user' && e.text === 'once')).toHaveLength(1)
    } finally {
      await c.removeHost('cut')
    }
  })
})

test('addHost of a known host that is down retries now, not after its backoff (Reconnect now)', async () => {
  const count = join(home, 'retry-spawns')
  await withSsh('retry-ssh', `echo x >> ${count}\nexit 255`, async () => {
    const c = createClient(['retry'])
    const spawns = () => {
      try {
        return (readFileSync(count, 'utf8').match(/x/g) ?? []).length
      } catch {
        return 0
      }
    }
    await until(() => spawns() >= 3) // at 0, 0.1 s and 0.3 s: the next one is 0.4 s away
    await Bun.sleep(30)
    const n = spawns()
    await c.addHost('retry')
    await until(() => spawns() > n, 150)
    await c.removeHost('retry')
  })
})

test('restartHost (ssh config saved): a new bridge at once, the host in its place with its state, no failure noticed', async () => {
  const count = join(home, 'restart-spawns')
  await withSsh(
    'restart-ssh',
    `echo x >> ${count}\nexec env DUCKDOCK_HOME=${home} bun ${MAIN} hostd --bridge`,
    async () => {
      const c = createClient(['r1', 'r2'])
      const spawns = () => {
        try {
          return (readFileSync(count, 'utf8').match(/x/g) ?? []).length
        } catch {
          return 0
        }
      }
      try {
        await until(() => c.hosts().every((h) => h.connected))
        const [r1, r2] = c.hosts(),
          n = spawns(),
          notices: string[] = []
        c.on((u) => void (u.type === 'notice' && notices.push(u.text)))
        await c.restartHost!('r1')
        await until(() => spawns() > n)
        await until(() => c.hosts()[0]!.connected)
        // in its place, its state kept: a new HostState of the same rows (a change replaces it, never mutates it)
        expect(c.hosts().map((h) => h.name)).toEqual(['r1', 'r2'])
        expect(c.hosts()[0]!.sessions).toEqual(r1!.sessions)
        expect(c.hosts()[1]!.sessions).toEqual(r2!.sessions)
        expect(notices).toEqual([])
      } finally {
        await c.removeHost('r1')
        await c.removeHost('r2')
      }
    },
  )
})

test('a hostd that fails to start: the host row says why, one notice per reason; a connect clears it', async () => {
  const count = join(home, 'fail-spawns'),
    ok = join(home, 'fail-ok')
  await withSsh(
    'fail-ssh',
    `[ -e ${ok} ] && exec env DUCKDOCK_HOME=${home} bun ${MAIN} hostd --bridge\necho x >> ${count}\necho 'Warning: added host key' >&2\necho 'duckdock hostd --bridge: hostd did not start; see ~/.duckdock/hostd.log: error: no such column' >&2\nexit 1`,
    async () => {
      const c = createClient(['broken'])
      const notices: string[] = []
      c.on((u) => void (u.type === 'notice' && notices.push(u.text)))
      const spawns = () => {
        try {
          return (readFileSync(count, 'utf8').match(/x/g) ?? []).length
        } catch {
          return 0
        }
      }
      await until(() => spawns() >= 3 && !!c.hosts()[0]!.error)
      expect(c.hosts()[0]!.error).toBe(
        'duckdock hostd --bridge: hostd did not start; see ~/.duckdock/hostd.log: error: no such column',
      )
      expect(notices).toEqual([expect.stringContaining('no such column')])
      writeFileSync(ok, '')
      await until(() => c.hosts()[0]!.connected)
      expect(c.hosts()[0]!.error).toBeUndefined()
      await c.removeHost('broken')
    },
  )
})

test('a hostd that answers, then dies before the connect is up, is a failure with its stderr; local too', async () => {
  // Stops reading before it answers, and dies a moment later: the client's next requests always meet a closed pipe first.
  await withSsh(
    'dies-ssh',
    `read line
id=$(echo "$line" | sed 's/.*"id":\\([0-9]*\\).*/\\1/')
exec 0<&-
echo '{"id":'$id',"result":{"version":"x","pid":1,"tools":{}}}'
sleep 0.3
echo "fatal: died loading projects" >&2
exit 1`,
    async () => {
      const prevHome = process.env.DUCKDOCK_HOME
      const lhome = join(home, 'closing')
      mkdirSync(lhome, { recursive: true })
      const sock = Bun.listen({ unix: join(lhome, 'hostd.sock'), socket: { open: (s) => void s.end(), data() {} } }) // accepts, then hangs up
      process.env.DUCKDOCK_HOME = lhome
      const c = createClient(['dies', 'local'])
      const notices: string[] = []
      c.on((u) => void (u.type === 'notice' && notices.push(u.text)))
      try {
        await until(() => c.hosts().every((h) => !!h.error))
        expect(c.hosts().map((h) => h.error)).toEqual(['fatal: died loading projects', 'hostd closed the connection'])
        expect(notices.sort()).toEqual(['✕ dies: fatal: died loading projects', '✕ local: hostd closed the connection'])
      } finally {
        await c.removeHost('dies')
        await c.removeHost('local')
        sock.stop(true)
        setEnv('DUCKDOCK_HOME', prevHome)
      }
    },
  )
})

test('a connect with no reply ends after connLimits.initMs with that reason; local too', async () => {
  await withSsh('silent-ssh', 'exec sleep 30', async () => {
    const prevHome = process.env.DUCKDOCK_HOME,
      saved = { ...connLimits }
    connLimits.initMs = 300
    const lhome = join(home, 'silent')
    mkdirSync(lhome, { recursive: true })
    const sock = Bun.listen({ unix: join(lhome, 'hostd.sock'), socket: { data() {} } }) // accepts, never answers
    process.env.DUCKDOCK_HOME = lhome
    const c = createClient(['silent', 'local'])
    try {
      await until(() => c.hosts().every((h) => !!h.error))
      expect(c.hosts().map((h) => h.error)).toEqual(['no reply from hostd in 0.3 s', 'no reply from hostd in 0.3 s'])
    } finally {
      await c.removeHost('silent')
      await c.removeHost('local')
      sock.stop(true)
      Object.assign(connLimits, saved)
      setEnv('DUCKDOCK_HOME', prevHome)
    }
  })
})

test('a slow but steady reply longer than connLimits.initMs still connects: the deadline is for silence', async () => {
  const script = join(home, 'slow-hostd.ts')
  writeFileSync(
    script,
    `import { VERSION } from ${JSON.stringify(join(import.meta.dir, '../protocol.ts'))};
for await (const line of console) {
  const m = JSON.parse(line), out = (o: unknown) => console.log(JSON.stringify(o));
  if (m.method === "host.info") out({ id: m.id, result: { version: VERSION, pid: process.pid, tools: {} } });
  else if (m.method === "workspace.list") {
    process.stdout.write(\`{"id":\${m.id},"result":[\`);
    for (let i = 0; i < 10; i++) (await Bun.sleep(100), process.stdout.write(" ")); // 1 s, never 300 ms quiet
    process.stdout.write("]}\\n");
  } else out({ id: m.id, result: [] });
}
`,
  )
  await withSsh('slow-ssh', `exec bun ${script}`, async () => {
    const saved = { ...connLimits }
    connLimits.initMs = 300
    const c = createClient(['slow'])
    try {
      await until(() => c.hosts()[0]!.connected)
      expect(c.hosts()[0]!.error).toBeUndefined()
    } finally {
      await c.removeHost('slow')
      Object.assign(connLimits, saved)
    }
  })
})

test('compiled client, hostd fails to start: an older remote binary is redeployed once; an equal one is left', async () => {
  const main = Bun.main
  ;(Bun as { main: string }).main = '/$bunfs/root/duckdock' // the replace gate's compiled check
  try {
    for (const [remote, deploys] of [
      ['0.2.9+0.old', 1],
      [VERSION, 0],
    ] as const) {
      const log = join(home, `fwd-${deploys}`)
      // Each failure's reason differs (a counter), so only the once-per-version rule stops a redeploy loop.
      // deploy starts with `uname -sm`: failing it counts the attempt and ends that deploy.
      await withSsh(
        `fwd-ssh-${deploys}`,
        `case "$*" in\n*--version*) echo '${remote}' ;;\n*uname*) echo d >> ${log}; exit 1 ;;\n*) echo x >> ${log}; echo "hostd did not start ($(wc -l < ${log}))" >&2; exit 1 ;;\nesac`,
        async () => {
          const c = createClient(['old'])
          const notices: string[] = []
          c.on((u) => void (u.type === 'notice' && notices.push(u.text)))
          const n = (ch: string) => {
            try {
              return readFileSync(log, 'utf8')
                .split('\n')
                .filter((l) => l === ch).length
            } catch {
              return 0
            }
          }
          await until(() => n('x') >= 3 && notices.length >= 3)
          await c.removeHost('old')
          expect(n('d')).toBe(deploys)
          if (deploys) expect(notices.filter((s) => s.includes(`deploying ${VERSION} over ${remote}`)).length).toBe(1)
          else expect(notices.every((s) => s.endsWith(`; the remote is already ${VERSION}`))).toBe(true) // this build itself fails
        },
      )
    }
  } finally {
    ;(Bun as { main: string }).main = main
  }
})

test('verdict: replace only an older build; leave a newer one; from source too', () => {
  const A = '0.1.0+1700000000.aaa',
    B = '0.1.0+1800000000.bbb'
  expect(verdict(A, A)).toBe('ok')
  expect(verdict(A, B)).toBe('restart') // hostd older
  expect(verdict(B, A)).toBe('newer') // hostd newer: the older client must not replace it back
  expect(verdict('0.1.0+1700000000.ccc-dirty.1', A)).toBe('newer') // same time: neither replaces
  expect(verdict('0.1.0', A)).toBe('restart') // predates build ids
  expect(verdict('0.1.0+dev', A)).toBe('restart') // unstamped: oldest
  expect(verdict(A, '0.1.0+dev')).toBe('newer')
  const S = '0.1.0+1750000000.abc-dirty' // from source, edited after the app's build A
  expect(verdict(A, S)).toBe('restart')
  expect(verdict(S, A)).toBe('newer')
})

test('a plan chat on a hostd without plan mode fails rather than runs in bypass', () => {
  const old = '0.2.67+1793341944.3944c3c',
    now = '0.2.68+dev'
  expect(unplanned(old, 'session.create', { workspace: asWorkspaceId('w'), agent: 'claude' })).toBe(true) // plan by default
  expect(unplanned(old, 'session.create', { workspace: asWorkspaceId('w'), agent: 'codex', plan: true })).toBe(true)
  expect(unplanned(old, 'session.create', { workspace: asWorkspaceId('w'), agent: 'claude', plan: false })).toBe(false)
  expect(unplanned(old, 'session.create', { workspace: asWorkspaceId('w'), agent: 'opencode' })).toBe(false)
  expect(unplanned(old, 'session.configure', { session: asSessionId('s'), plan: true })).toBe(true)
  expect(unplanned(old, 'session.configure', { session: asSessionId('s'), plan: false })).toBe(false)
  expect(unplanned(now, 'session.create', { workspace: asWorkspaceId('w'), agent: 'claude' })).toBe(false)
  expect(unplanned('0.3.0+1', 'session.configure', { session: asSessionId('s'), plan: true })).toBe(false)
})

// A hidden install (client/installs.ts) ends with its process: a background child that keeps the pipes open does not
// hold it, and the run has no terminal to wait on.
test('hidden: resolves at the exit though a child holds the pipes; no terminal', async () => {
  const c = createClient([])
  let out = ''
  const t0 = Date.now()
  const code = await c.hidden('local', ['sh', '-c', 'sleep 30 & tty || echo no-tty; exit 3'], (s) => (out += s))
  expect([code, out.includes('no-tty'), Date.now() - t0 < 5000]).toEqual([3, true, true])
})
