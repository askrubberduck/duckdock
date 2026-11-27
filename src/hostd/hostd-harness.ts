// What the hostd test files share: a fresh home per call, cleaned up after each test.
import { afterAll, afterEach, beforeAll } from 'bun:test'
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { fake, fakeCalls, fakeForks, fakeSends } from '../adapters/fake.ts'
import { type Call } from '../client/move.ts'
import type {
  AdapterEvent,
  AdapterFactory,
  AdapterStart,
  ApprovalDecision,
  FactoryItem,
  ListUsage,
  AgentLogin,
  Notifications,
  Project,
  ProjectId,
  Result,
  Session,
  SessionEvent,
  TicketDraft,
  TrackerArgs,
  Workspace,
} from '../protocol.ts'
import { rpcError } from '../protocol.ts'
import { more, ownHome, stopHostd, testHome, until } from '../test-hostd.ts'
import type { Ticket, TicketComment, TicketView } from '../tickets.ts'
import { accountProbe, resetAccounts } from './accounts.ts'
import { openDb } from './db.ts'
import { createFactoryStore, type Out } from './factory-store.ts'
import { pulses } from './factory.ts'
import { git } from './git.ts'
import { limits } from './limits.ts'
import { startServer } from './server.ts'
// Every built-in class's reviewers: n (0: no review, claimed goes straight to pr).
export const seats = (n: number) => ({
  classes: { light: { reviewers: n }, standard: { reviewers: n }, deep: { reviewers: n } },
})
export { until } from '../test-hostd.ts'

const temps: string[] = []
export const servers: { stop(): Promise<void> }[] = []
// Each test file: afterEach(cleanup).
export async function cleanup() {
  for (const s of servers.splice(0)) await s.stop()
  for (const d of temps.splice(0)) {
    await stopHostd(d) // a test's real hostd (oldHostd, a client's), also when the test failed
    await rm(d, { recursive: true, force: true })
  }
}

export async function temp() {
  const d = await testHome()
  temps.push(d)
  return d
}

// Dirs built once per test file, then copied into fresh temps for each call: git's objects never name their directory,
// only a remote's URL does (the caller points it at the copy). Removed after the file.
const templates: string[] = [],
  resets: (() => void)[] = []
afterAll(() => {
  for (const d of templates.splice(0)) rmSync(d, { recursive: true, force: true })
  for (const r of resets) r() // a later file in this process builds its own
})
export function template<K extends string>(build: (dir: () => string) => Promise<Record<K, string>>) {
  let built: Promise<Record<K, string>> | undefined
  resets.push(() => (built = undefined))
  const dir = () => {
    const d = mkdtempSync(join(tmpdir(), 'dd-tpl-'))
    templates.push(d)
    return d
  }
  return async (): Promise<Record<K, string>> => {
    const t = await (built ??= build(dir).catch((e) => {
      built = undefined // a failed build fails its own test only
      throw e
    }))
    const copies = {} as Record<K, string>
    for (const k of Object.keys(t) as K[]) {
      copies[k] = await temp()
      cpSync(t[k], copies[k], { recursive: true })
    }
    return copies
  }
}

const plainRepo = template(async (dir) => ({ d: await repo({}, dir()) }))
// A repo with README.md committed; with no files and no dir, a copy of one built once per file.
export async function repo(files: Record<string, string> = {}, d?: string): Promise<string> {
  if (!d && !Object.keys(files).length) return (await plainRepo()).d
  d ??= await temp()
  await git(d, ['init', '-q'])
  for (const [f, text] of Object.entries({ 'README.md': 'hi\n', ...files })) {
    mkdirSync(join(d, f, '..'), { recursive: true })
    writeFileSync(join(d, f), text)
  }
  await git(d, ['add', '.'])
  await git(d, ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init'])
  return d
}

// usage: every agent's agent.usage (the factory's provider probe), else the real one's. login: codex's sign-in.
export async function start(home: string, factory: AdapterFactory = fake, usage?: ListUsage, login?: AgentLogin) {
  const s = (await startServer(
    home,
    () => factory,
    undefined,
    undefined,
    usage && (() => usage),
    undefined,
    undefined,
    login && ((a) => (a === 'codex' ? login : undefined)),
  ))!
  const db = openDb(home)
  db.setSettings('labs', { board: true }) // the Labs' board: on in tests
  db.raw.close()
  servers.push(s)
  return s
}

// One hostd for a whole test file, for its tests that need none of their own (start: a restart, its own home, two
// hostds, a limit hostd reads at start). use(factory): this test's agent, fake again after it, read at each chat's
// start. client(): one of it, closed after the test. After each test every project goes (its chats, workspaces and
// line with it), then every row (fresh: a removed project's factory items stay in its tables); a test that left a
// chat or a workspace, or a project it cannot remove, fails, naming them, and the next test gets a fresh hostd. It runs cleanup itself, after that.
export function shared() {
  let s: { path: string; stop(): Promise<void> } | undefined,
    home = '',
    current: AdapterFactory = fake,
    alone = false
  const mine: Client[] = []
  // The host's rows as a fresh start leaves them: every table empty (an FTS5 table's own, not its shadow tables),
  // the labs' board on (as start's), no secret, no gate view, no vault file.
  const fresh = () => {
    const db = openDb(home)
    const names = (sql: string) => (db.raw.query(sql).all() as { name: string }[]).map((x) => x.name)
    const fts = names("SELECT name FROM sqlite_master WHERE type = 'table' AND sql LIKE 'CREATE VIRTUAL TABLE%'")
    const tables = names("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").filter(
      (t) => !fts.some((f) => t.startsWith(`${f}_`)),
    )
    db.raw.transaction(() => {
      for (const t of tables) db.raw.run(`DELETE FROM "${t}"`)
    })()
    db.setSettings('labs', { board: true })
    db.raw.close()
    rmSync(join(home, 'secrets.json'), { force: true })
    rmSync(join(home, 'views'), { recursive: true, force: true }) // gate views: only an item leaving the gate drops one
    rmSync(join(home, 'vault'), { recursive: true, force: true }) // a hub's vault: its own files (vault.json, secrets.json) outlive the wiped vault_files rows
  }
  const boot = async () => {
    home = await testHome()
    s = (await startServer(home, () => current))!
    fresh()
  }
  const down = async () => {
    await s?.stop()
    await stopHostd(home)
    await rm(home, { recursive: true, force: true })
  }
  // What the test left once every project is removed, or null.
  const emptied = async () => {
    const c = await client(s!.path)
    try {
      const ps = await c.call<Project[]>('project.list')
      const failed = (await Promise.allSettled(ps.map((p) => c.call('project.remove', { id: p.id, force: true }))))
        .filter((r) => r.status === 'rejected')
        .map((r) => `a failed project.remove: ${(r.reason as Error).message}`)
      const left = async () => {
        const [ps, ss, ws] = await Promise.all([
          c.call<Project[]>('project.list'),
          c.call<Session[]>('session.list'),
          c.call<Workspace[]>('workspace.list'),
        ])
        const all = [
          ...ps.map((x) => `project ${x.name}`),
          ...ss.map((x) => `chat ${x.id} ${x.status}`),
          ...ws.map((x) => `workspace ${x.id}`),
        ]
        return all.length ? all : null
      }
      // A stopping chat leaves the list a moment later.
      const rest = await until(async () => ((await left()) ? null : true), 5000, 'the host empty').then(
        () => null,
        left,
      )
      return failed.length || rest ? [...failed, ...(rest ?? [])] : null
    } finally {
      c.close()
    }
  }
  beforeAll(boot)
  // After each test, and in a test between its rigs: as a fresh host, or a failure naming what was left.
  const reset = async () => {
    alone = false
    for (const c of mine.splice(0)) c.close()
    current = fake
    let left: string[] | null
    try {
      left = await emptied()
      if (!left) fresh()
    } catch (e) {
      left = [`its check failed: ${(e as Error).message}`]
    } finally {
      ;(fakeCalls.splice(0), fakeSends.splice(0), fakeForks.calls.splice(0), (fakeForks.fail = false))
      resetAccounts()
      await cleanup()
    }
    if (!left) return
    await down().catch(() => {})
    await boot()
    throw new Error(`the test left on the shared hostd: ${left.join(', ')}`)
  }
  afterEach(reset)
  afterAll(down)
  const self = {
    reset,
    home: () => home,
    use: (f: AdapterFactory) => void (current = f),
    async client() {
      const c = await client(s!.path)
      mine.push(c)
      return c
    },
    // As line, on this hostd: no own home, no usage.
    // alone(): this test's lines get hostds of their own (line), for a test that stops or restarts one.
    alone: () => void (alone = true),
    async line(mode: Mode, factory: object = {}, wrap = (f: AdapterFactory) => f) {
      if (alone) return line(mode, factory, undefined, wrap)
      const a = agent(mode)
      self.use(wrap(a.factory))
      const stop = (): Promise<void> =>
        Promise.reject(new Error('the shared hostd stops after its file: a test that stops it calls line'))
      return onLine(await self.client(), home, { path: s!.path, stop }, a, factory)
    },
  }
  return self
}

// Minimal NDJSON client. It answers hostd's pings (not in notes) until mute(): then it sends nothing, a hung client.
export async function client(path: string) {
  let id = 0,
    muted = false
  let buf = ''
  const pending = new Map<number, (m: any) => void>()
  const notes: { method: string; params: any }[] = [],
    ons: ((m: { method: string; params: any }) => void)[] = []
  let out = Buffer.alloc(0) // unsent: a big line (a blob chunk) takes several writes
  // A closed connection fails what it still owes, as conn.ts does: under Bun 1.4.4 an expect().rejects on a call
  // that never settles keeps the whole test process alive, past its test's timeout (a hostd stopped by cleanup).
  let closed = false
  const gone = { error: { message: 'hostd closed the connection', kind: 'disconnected' as const } }
  const flush = () => (out = out.subarray(Math.max(sock.write(out), 0)))
  const sock = await Bun.connect({
    unix: path,
    socket: {
      drain: () => void flush(),
      close() {
        closed = true
        for (const f of pending.values()) f(gone)
        pending.clear()
      },
      data(_, chunk) {
        const lines = (buf + chunk.toString()).split('\n')
        buf = lines.pop()!
        for (const l of lines) {
          const m = JSON.parse(l)
          if ('id' in m) pending.get(m.id)?.(m)
          else if (m.method === 'ping') void (muted || self.call('pong', m.params).catch(() => {}))
          else (notes.push(m), ons.forEach((f) => f(m)))
        }
      },
    },
  })
  const self = {
    notes,
    mute: () => void (muted = true),
    closed: () => closed,
    on: (f: (m: { method: string; params: any }) => void) => void ons.push(f), // each notification as it comes
    events: (session: string) =>
      notes.filter((n) => n.method === 'event' && n.params.session === session).map((n) => n.params as SessionEvent),
    call<T = any>(method: string, params: unknown = {}): Promise<T> {
      if (closed) return Promise.reject(rpcError(gone.error))
      const n = ++id
      out = Buffer.concat([out, Buffer.from(JSON.stringify({ id: n, method, params }) + '\n')])
      flush()
      return new Promise(
        (res, rej) => pending.set(n, (m) => (m.error ? rej(rpcError(m.error)) : res(m.result))), // as conn.ts
      )
    },
    close: () => sock.end(),
  }
  return self
}
type Client = Awaited<ReturnType<typeof client>>

// By the clock, as until: a count of polls ran out early under load, each poll's call slower.
export const waitStatus = (c: Pick<Client, 'call'>, id: string, status: string, ms = 10_000) =>
  until(
    async () =>
      ((s) => (s?.status === status ? s : null))((await c.call<Session[]>('session.list')).find((x) => x.id === id)),
    ms,
    `session ${id} to become ${status}`,
  )

// The criterion ids (c1, c2…) a reviewer's prompt lists.
export const ids = (prompt: string) => [...prompt.matchAll(/^- (c\d+): /gm)].map((m) => m[1]!)

// At least ms, and n more runs started of each live line's ticks or PR polls (factory.ts pulses): the time gives the
// I/O of the runs before it, the count holds on a loaded machine. A line that stops meanwhile counts as done. No live
// line: a failure, not a wait that passes at once and so checks nothing.
const pulsed = (k: 'ticks' | 'polls', n: number, ms: number) => {
  if (!pulses.size) throw new Error(`no factory line runs: no ${k} to wait for`)
  const at = [...pulses].map((p) => [p, p[k] + n] as const)
  return Promise.all([
    Bun.sleep(ms),
    until(() => at.every(([p, end]) => p[k] >= end || !pulses.has(p)), 30_000, `${n} factory ${k}`),
  ])
}
// Two more ticks of each line: its decisions are made. I/O it started (git, gh, a judgment) may still run: wait for
// that first.
export const aTick = () => pulsed('ticks', 2, limits.factoryTickMs * 2 + 100)
// n more PR polls of each line (prPoll: intake, syncs, held windows, each PR's facts): for what must not come of them.
// Their I/O may still run, as for aTick.
export const polls = (n: number) => pulsed('polls', n, n * limits.prPollMs)

export const types = (es: SessionEvent[]) => es.map((e) => e.type)

// project.add + a fresh workspace + one chat in it.
export async function chat(
  c: Client,
  path: string,
  mode: 'worktree' | 'folder',
  extra: {
    permission?: string
    prompt?: string
    agent?: string
    model?: string
    effort?: string
    env?: Record<string, string>
  } = {},
) {
  const project = await c.call<Project>('project.add', { path })
  const ws = await c.call<Workspace>('workspace.create', { project: project.id, mode })
  return c.call<Session>('session.create', { workspace: ws.id, agent: 'claude', permission: 'bypass', ...extra })
}

// session.import reads claude's transcripts through the SDK, under hostd's claude config dir.
export async function withClaudeDir<T>(home: string, f: () => Promise<T>) {
  const saved = process.env.CLAUDE_CONFIG_DIR
  process.env.CLAUDE_CONFIG_DIR = join(home, '.claude')
  try {
    return await f()
  } finally {
    if (saved === undefined) delete process.env.CLAUDE_CONFIG_DIR
    else process.env.CLAUDE_CONFIG_DIR = saved
  }
}

// A claude transcript in home's config dir: entries chained by parentUuid in order, unless one names its parent
// (at: an earlier entry's index), a rewind. Entries without a type are written as given (metadata, bad lines).
export function claudeTranscript(home: string, id: string, cwd: string, entries: (object | string)[], folder = '-x') {
  const uuid = (i: number) => `${id.slice(-8)}-0000-4000-8000-${String(i).padStart(12, '0')}` // a fork's copies keep them
  let prev: string | null = null
  const lines = entries.map((e, i) => {
    if (typeof e === 'string' || !('type' in e) || !['user', 'assistant'].includes((e as { type: string }).type))
      return typeof e === 'string' ? e : JSON.stringify(e)
    const { at, ...o } = e as { at?: number }
    const line = JSON.stringify({
      parentUuid: at === undefined ? prev : uuid(at),
      isSidechain: false,
      cwd,
      sessionId: id,
      timestamp: new Date(1e12 + i * 1000).toISOString(),
      uuid: uuid(i),
      ...o,
    })
    prev = uuid(i)
    return line
  })
  mkdirSync(join(home, '.claude/projects', folder), { recursive: true })
  writeFileSync(join(home, '.claude/projects', folder, `${id}.jsonl`), lines.join('\n') + '\n')
}

export const CL1 = 'c1a0de00-0000-4000-8000-000000000001',
  CL2 = 'c1a0de00-0000-4000-8000-000000000002',
  M1 = '6d000000-0000-4000-8000-000000000001' // M1: manual()'s
export const said = (content: unknown) => ({ type: 'user', message: { role: 'user', content } })
export const answered = (...content: object[]) => ({
  type: 'assistant',
  message: { role: 'assistant', model: 'claude-opus-5-5', content },
})

// Moves: a bare origin with main pushed, and src, a clone of it, as the source project. .env is ignored.
export const commit = (d: string, m: string, ...extra: string[]) =>
  git(d, ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', ...extra, '-m', m])

// Built once per test file (10 git calls, ~0.5 s), then copied: git's objects never name their directory, only src's
// origin URL does. Removed after the file: bun test never fires process 'exit'.
let rig: Promise<{ src: string; origin: string }> | undefined
afterAll(async () => {
  const t = await rig?.catch(() => undefined)
  rig = undefined
  for (const d of t ? [t.src, t.origin] : []) rmSync(d, { recursive: true, force: true })
})
async function buildRig() {
  const [src, origin] = [mkdtempSync(join(tmpdir(), 'dd-rig-')), mkdtempSync(join(tmpdir(), 'dd-rig-'))]
  await repo({}, src)
  writeFileSync(join(src, '.gitignore'), '.env\n')
  writeFileSync(join(src, 'gone.txt'), 'bye\n')
  await git(src, ['add', '.'])
  await commit(src, 'base')
  await git(origin, ['init', '-q', '--bare'])
  await git(origin, ['symbolic-ref', 'HEAD', 'refs/heads/main'])
  await git(src, ['remote', 'add', 'origin', origin])
  await git(src, ['push', '-q', 'origin', 'HEAD:refs/heads/main'])
  await git(src, ['fetch', '-q', 'origin'])
  return { src, origin }
}
export async function moveRig() {
  const t = await (rig ??= buildRig().catch((e) => {
    rig = undefined // a failed build fails its own test only
    throw e
  }))
  const [src, origin] = [await temp(), await temp()]
  cpSync(t.src, src, { recursive: true })
  cpSync(t.origin, origin, { recursive: true })
  await git(src, ['remote', 'set-url', 'origin', origin])
  return { src, origin }
}

// A local-only commit, a modified file, a tracked deletion, an untracked file and an ignored one.
export async function dirtyTree(dir: string) {
  writeFileSync(join(dir, 'local.txt'), 'local\n')
  await git(dir, ['add', 'local.txt'])
  await commit(dir, 'local only')
  writeFileSync(join(dir, 'README.md'), 'changed\n')
  rmSync(join(dir, 'gone.txt'))
  writeFileSync(join(dir, 'new.txt'), 'untracked\n')
  writeFileSync(join(dir, '.env'), 'SECRET=1\n')
}

export async function readBlob(c: Client, token: string) {
  const parts: Buffer[] = []
  for (let eof = false; !eof;) {
    const r = await c.call<{ data: string; eof: boolean }>('blob.read', {
      token,
      offset: parts.reduce((n, b) => n + b.length, 0),
    })
    parts.push(Buffer.from(r.data, 'base64'))
    eof = r.eof
  }
  return Buffer.concat(parts)
}

export const sha256 = (b: Uint8Array) => new Bun.CryptoHasher('sha256').update(b).digest('hex')

// What the client does between export and import: the blobs, chunk by chunk, from one hostd to the other.
async function relay(from: Client, to: Client, b: { token: string; size: number; sha256: string }) {
  const data = await readBlob(from, b.token)
  let token: string | undefined
  for (let off = 0; off < data.length || token === undefined; off += 1 << 20) {
    ;({ token } = await to.call('blob.write', {
      token,
      offset: off,
      data: data.subarray(off, off + (1 << 20)).toString('base64'),
    }))
  }
  return { ...b, token: token! }
}

export const carry = async (a: Client, b: Client, r: any) => ({
  bundle: await relay(a, b, r.bundle),
  chats: await relay(a, b, r.chats),
  meta: r.meta,
})

export const status = async (dir: string) =>
  (await git(dir, ['status', '--porcelain'])).split('\n').filter(Boolean).sort()

export async function twoHosts() {
  const { src, origin } = await moveRig()
  const aHostd = await start(await temp())
  const a = await client(aHostd.path)
  const bPath = (await start(await temp())).path
  const b = await client(bPath)
  const dst = await temp()
  await git(dst, ['clone', '-q', origin, '.'])
  const pb = await b.call<Project>('project.add', { path: dst })
  return { src, origin, dst, a, aHostd, b, bPath, pb }
}

// moveWorkspace over two hostds; hook runs before each call and may throw in its place.
export const caller = (a: Client, b: Client, hook: (host: string, method: string) => void = () => {}): Call =>
  (async (host: string, method: string, params: unknown) => (
    hook(host, method),
    (host === 'a' ? a : b).call(method, params)
  )) as Call

export const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='

// An adapter the test drives: it emits what the test says and records what hostd asked of it.
// A real hostd process in home on fake agents (src/fixtures/fake-hostd.ts), for a test that kills it. c: a client of
// it; kill(): SIGKILL, nothing of its own cleanup runs; sent(): the texts every such hostd of home gave its agents.
// hold: its agents never answer a send.
export async function killable(home: string, o: { hold?: boolean } = {}) {
  const sends = join(home, 'sends.jsonl')
  const p = Bun.spawn([process.execPath, join(import.meta.dir, '../fixtures/fake-hostd.ts')], {
    env: { ...process.env, DUCKDOCK_HOME: home, DD_SENDS: sends, ...(o.hold && { DD_HOLD: '1' }) },
    stdout: 'ignore',
    stderr: 'ignore',
  })
  const c = await until(() => client(join(home, 'hostd.sock')).catch(() => null), 15_000, 'the hostd listening')
  return {
    c,
    async kill() {
      c.close()
      p.kill('SIGKILL')
      await p.exited
    },
    sent: () =>
      existsSync(sends)
        ? readFileSync(sends, 'utf8')
            .split('\n')
            .filter(Boolean)
            .map((l) => JSON.parse(l) as string)
        : [],
  }
}

export function manual() {
  const seen = {
    starts: [] as AdapterStart[],
    sends: [] as string[],
    approved: [] as [string, ApprovalDecision][],
    answered: [] as [string, string[][] | null][],
  }
  let emit: (e: AdapterEvent) => void = () => {}
  const factory: AdapterFactory = async (o) => {
    seen.starts.push(o)
    emit = o.emit
    return {
      agentSessionId: o.resume ?? M1,
      send: (t) => void seen.sends.push(t),
      interrupt: async () => {},
      approve: (id, d) => void seen.approved.push([id, d]),
      answer: (id, a) => void seen.answered.push([id, a]),
      stop: async () => {},
    }
  }
  return { factory, seen, emit: (e: AdapterEvent) => emit(e) }
}

// hostd started as a client starts it over ssh, `duckdock hostd --bridge` with a bare PATH, its home in dir. ask: one
// request's result. stop: shuts it down and removes dir.
export function bridge(dir: string, env: Record<string, string | undefined>) {
  const home = ownHome(join(dir, 'home'))
  const p = Bun.spawn([process.execPath, join(import.meta.dir, '../main.ts'), 'hostd', '--bridge'], {
    env: {
      HOME: process.env.HOME,
      DUCKDOCK_HOME: home,
      PATH: '/usr/bin:/bin',
      CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR,
      CODEX_HOME: process.env.CODEX_HOME,
      GIT_CONFIG_GLOBAL: process.env.GIT_CONFIG_GLOBAL,
      GIT_CONFIG_NOSYSTEM: process.env.GIT_CONFIG_NOSYSTEM,
      DUCKDOCK_TEST_PID: process.env.DUCKDOCK_TEST_PID,
      ...env,
    },
    stdin: 'pipe',
    stdout: 'pipe',
    stderr: 'ignore',
  })
  const reader = p.stdout.getReader()
  let buf = '',
    id = 0
  const send = (method: string, params: unknown) => (
    p.stdin.write(`${JSON.stringify({ id: ++id, method, params })}\n`),
    p.stdin.flush(),
    id
  )
  return {
    async ask(method: string, params: unknown = {}) {
      const n = send(method, params)
      for (;;) {
        const line = buf.split('\n').find((l) => l.includes(`"id":${n}`))
        if (line) return JSON.parse(line).result
        buf += await more(reader, 'the bridge')
      }
    },
    async stop() {
      send('host.shutdown', { force: true })
      void p.stdin.end()
      await p.exited
      await Bun.sleep(300) // without it a hostd still stopping leaves files in dir after the rm
      await stopHostd(home) // the bridge started it; the shutdown above may not have run
      rmSync(dir, { recursive: true, force: true })
    },
  }
}

// fakeGh's gh repo and gh api user(/orgs), in dir b.
const repoCmds = (b: string) =>
  [
    'if [ "$1" = repo ]; then case "$2" in',
    `view) if [ -e "${b}/view-fail" ]; then cat "${b}/view-fail" >&2; exit 1; fi; if grep -qxF "$3" "${b}/repos" 2>/dev/null; then echo '{"name":"x"}'; exit 0; fi; echo "GraphQL: Could not resolve to a Repository with the name '$3'. (repository)" >&2; exit 1;;`,
    `clone) if [ -e "${b}/clone-fail" ]; then cat "${b}/clone-fail" >&2; exit 1; fi; git init -q "$4"; exit 0;;`,
    `create) if [ -e "${b}/create-fail" ]; then cat "${b}/create-fail" >&2; exit 1; fi; echo "$3" >> "${b}/repos"; echo "https://github.com/$3"; exit 0;;`,
    `list) cat "${b}/repo-list" 2>/dev/null || echo '[]'; exit 0;;`,
    'esac; fi',
    `if [ "$1 $2" = "api user" ]; then echo '{"login":"me"}'; exit 0; fi`,
    `if [ "$1 $2" = "api user/orgs" ]; then cat "${b}/orgs" 2>/dev/null || echo '[]'; exit 0; fi`,
    '',
  ].join('\n')

// The factory line's rig (hostd-factory*.test.ts). fakeGh, at a test file's top: gh on PATH records its arguments
// and prints a PR URL; pr view prints the file view (the PR's state), else open; pr list the file list (the merged PRs
// of landedIs; given a head, for that --head alone), else none; pr close or pr list fails while ghFails; api prints the file
// api (apiIs), else a PR with no reviews and no threads. gh repo and gh api user(/orgs) read ghFile's files: repos (the
// owner/name lines repo view finds, else it answers gh's "Could not resolve"; a repo create adds its own), repo-list
// (repo list's JSON, else none), orgs (api user/orgs' JSON, else none), and view-fail, clone-fail, create-fail (the
// stderr that command fails with). api user's login is me; a repo clone makes its folder a git repo.
export function fakeGh() {
  let bin = '',
    oldPath = ''
  const ghCalls = () =>
    existsSync(join(bin, 'calls'))
      ? readFileSync(join(bin, 'calls'), 'utf8')
          .trim()
          .split('\n')
          .filter(
            (l) =>
              !l.startsWith('pr view')
              && !l.startsWith('pr list')
              && !(l.startsWith('api graphql') && l.includes('reviews(first:50)')),
          )
      : [] // the PR poll's reads (pr view, pr list, prReviews), timing-dependent; M4's prOpenReview counts
  // The PR poll's pr view calls of one URL so far (not landedOf's): a test counts them to wait out a poll in flight.
  const ghViews = (url: string) =>
    existsSync(join(bin, 'calls'))
      ? readFileSync(join(bin, 'calls'), 'utf8')
          .split('\n')
          .filter((l) => l.startsWith(`pr view ${url} --json state,mergeCommit,`)).length
      : 0
  const prIs = (v: object | null) =>
    v ? writeFileSync(join(bin, 'view'), JSON.stringify(v)) : rmSync(join(bin, 'view'), { force: true })
  const landedIs = (v: object[] | null, head?: string) => {
    for (const [f, x] of [
      ['list', v && JSON.stringify(v)],
      ['listhead', v && head],
    ] as const)
      x ? writeFileSync(join(bin, f), x) : rmSync(join(bin, f), { force: true })
  }
  const ghFails = (sub: 'close' | 'list', on: boolean) =>
    on ? writeFileSync(join(bin, `fail-${sub}`), '') : rmSync(join(bin, `fail-${sub}`), { force: true })
  const apiIs = (v: object | null) =>
    v ? writeFileSync(join(bin, 'api'), JSON.stringify(v)) : rmSync(join(bin, 'api'), { force: true })
  // stderr: pr create fails with it, as gh does when the branch has an open PR already.
  const createFails = (stderr: string | null) =>
    stderr != null ? writeFileSync(join(bin, 'exists'), stderr) : rmSync(join(bin, 'exists'), { force: true })
  const GH_FILES = ['repos', 'repo-list', 'orgs', 'view-fail', 'clone-fail', 'create-fail'] as const
  const ghFile = (f: (typeof GH_FILES)[number], text: string | null) =>
    text != null ? writeFileSync(join(bin, f), text) : rmSync(join(bin, f), { force: true })
  afterEach(() => {
    for (const f of GH_FILES) ghFile(f, null)
    ;(prIs(null), landedIs(null), ghFails('close', false), ghFails('list', false), apiIs(null), createFails(null))
  })
  beforeAll(() => {
    bin = mkdtempSync(join(tmpdir(), 'duckdock-gh-'))
    writeFileSync(
      join(bin, 'gh'),
      `#!/bin/sh\necho "$*" >> "${bin}/calls"\n${repoCmds(bin)}if [ "$1" = pr ] && [ -e "${bin}/fail-$2" ]; then echo "$2 failed" >&2; exit 1; fi\nif [ "$2" = view ]; then cat "${bin}/view" 2>/dev/null || echo '{"state":"OPEN"}'; exit 0; fi\nif [ "$2" = list ]; then if [ -e "${bin}/listhead" ] && [ "$4" != "$(cat "${bin}/listhead")" ]; then echo '[]'; else cat "${bin}/list" 2>/dev/null || echo '[]'; fi; exit 0; fi\nif [ "$1" = api ]; then cat "${bin}/api" 2>/dev/null || echo '{"data":{"repository":{"pullRequest":{"reviews":{"nodes":[]},"reviewThreads":{"nodes":[]}}}}}'; exit 0; fi\nif [ "$2" = create ] && [ -e "${bin}/exists" ]; then cat "${bin}/exists" >&2; exit 1; fi\necho https://github.com/o/r/pull/7\n`,
    )
    chmodSync(join(bin, 'gh'), 0o755)
    oldPath = process.env.PATH!
    process.env.PATH = `${bin}:${oldPath}`
  })
  afterAll(() => {
    process.env.PATH = oldPath
    rmSync(bin, { recursive: true, force: true })
  })
  return {
    ghCalls,
    ghViews,
    prIs,
    landedIs,
    ghFails,
    apiIs,
    createFails,
    ghFile,
    ghReset: () => rmSync(join(bin, 'calls'), { force: true }),
  }
}

// Each send is one turn: commit writes and commits a file, dirty only writes it, noop changes nothing, hang never ends,
// held hands the test its emit, to end the turn or ask. A reviewer chat (its MCP env says so) is always held, apart:
// revs has one entry per reviewer agent started, in order; roles likewise, per role chat's agent (DUCKDOCK_MCP_ROLE),
// products per product chat's (DUCKDOCK_MCP_PRODUCT).
// answers, interrupts: what the builder was told.
export type Mode = 'commit' | 'dirty' | 'noop' | 'hang' | 'held'
export type Reviewer = { cwd: string; token: string; sends: string[]; emits: ((e: AdapterEvent) => void)[] }
export function agent(mode: Mode) {
  const sends: string[] = [],
    tokens: string[] = [],
    emits: ((e: AdapterEvent) => void)[] = [],
    answers: [string, string[][] | null][] = []
  let interrupts = 0
  const revs: Reviewer[] = [],
    roles: Reviewer[] = [],
    products: Reviewer[] = []
  const factory: AdapterFactory = async ({ cwd, emit, mcp, resume }) =>
    mcp?.env.DUCKDOCK_MCP_REVIEWER || mcp?.env.DUCKDOCK_MCP_ROLE || mcp?.env.DUCKDOCK_MCP_PRODUCT
      ? ((me: Reviewer) => (
          (mcp.env.DUCKDOCK_MCP_PRODUCT ? products : mcp.env.DUCKDOCK_MCP_ROLE ? roles : revs).push(me),
          {
            agentSessionId: resume ?? 'i1',
            send: (text: string) => void (me.sends.push(text), me.emits.push(emit)),
            interrupt: async () => {},
            approve: () => {},
            stop: async () => {},
          }
        ))({ cwd, token: mcp.env.DUCKDOCK_MCP_TOKEN!, sends: [], emits: [] })
      : (mcp && tokens.push(mcp.env.DUCKDOCK_MCP_TOKEN!),
        {
          agentSessionId: 'a1',
          send(text) {
            sends.push(text)
            if (mode === 'hang') return
            if (mode === 'held') return void emits.push(emit)
            void (async () => {
              if (mode !== 'noop') writeFileSync(join(cwd, `f${sends.length}.txt`), 'x\n')
              if (mode === 'commit') {
                await git(cwd, ['add', '.'])
                await commit(cwd, `work ${sends.length}`)
              }
              emit({ type: 'turn_complete', costUsd: 0.5 })
            })().catch((e) => {
              // A turn still running when its test ended: the worktree is gone, and bun would charge the next test.
              if (existsSync(cwd)) throw e
            })
          },
          interrupt: async () => void interrupts++,
          approve: () => {},
          answer: (id, a) => void answers.push([id, a]),
          stop: async () => {},
        })
  return { factory, sends, tokens, emits, revs, roles, products, answers, interrupts: () => interrupts }
}

// The line's tracker as a duckdock client relays it (tracker.offer on c), its tickets the test's. put: a ticket (its
// body gets a "Kind: <kind>" line, code by default, unless it has one or kind is null, and a criterion "ok"
// unless it has an Acceptance criteria heading or criteria is null; blockedBy, children: keys of open tickets, or
// tickets), its updatedAt moved on each put. get answers with it (a key never put: as put with no more, or with
// strict null, no ticket here), or fails with fail while set; create answers by create, else null; search lists every
// ticket put and those of listed (a listing's alone, no ticket get reads), or fails with listFail; edit, link, comment
// and move by write while set (the line's own moves and status comments too; a throw: its error); any other op null.
// asks: every ask, in order.
type TicketOpts = {
  title?: string
  parent?: string
  parentTitle?: string
  kind?: string | null
  criteria?: null
  category?: Ticket['category']
  state?: string
  blockedBy?: (string | Partial<Ticket>)[]
  children?: (string | Partial<Ticket>)[]
  comments?: TicketComment[]
}
const ticketOf = (key: string, t: Partial<Ticket> = {}): Ticket => ({
  key,
  title: 'do it',
  url: `https://tracker.test/${key}`,
  tracker: 'linear',
  state: 'Todo',
  category: 'todo',
  updatedAt: '2026-01-01T00:00:00.000Z',
  ...t,
})
export const ticketAt = ticketOf
export async function tracker(c: Client) {
  let n = 0
  const views = new Map<string, TicketView>()
  const tk = {
    views,
    asks: [] as Notifications['tracker.ask'][],
    fail: null as string | null,
    listFail: null as string | null,
    listed: [] as Ticket[],
    strict: false,
    create: null as null | ((items: TicketDraft[]) => unknown),
    write: null as null | ((op: string, args: TrackerArgs) => unknown),
    // a ticket read held till it resolves: the test's hand between hostd's ask and the tracker's answer
    onGet: null as null | ((key: string) => Promise<unknown>),
    put(key: string, body = 'x', o: TicketOpts = {}) {
      const rel = (xs?: (string | Partial<Ticket>)[]) =>
        xs?.map((x) => (typeof x === 'string' ? ticketOf(x) : ticketOf(x.key!, x)))
      const at = new Date(Date.UTC(2026, 0, 1, 0, 0, ++n)).toISOString()
      views.set(key, {
        ticket: ticketOf(key, {
          ...(o.title && { title: o.title }),
          ...(o.category && { category: o.category, state: o.state ?? o.category }),
          updatedAt: at,
        }),
        body: `${/^Kind:/m.test(body) || o.kind === null ? '' : `Kind: ${o.kind ?? 'code'}\n\n`}${body}${/acceptance criteria/i.test(body) || o.criteria === null ? '' : '\n\n## Acceptance criteria\n- ok'}`,
        comments: o.comments ?? [],
        ...(o.parent && { parent: o.parent }),
        ...(o.parentTitle && { parentTitle: o.parentTitle }),
        ...(o.blockedBy && { blockedBy: rel(o.blockedBy) }),
        ...(o.children && { children: rel(o.children) }),
        fetchedAt: Date.now(),
      })
    },
  }
  c.on((m) => {
    if (m.method !== 'tracker.ask') return
    const a = m.params as Notifications['tracker.ask']
    tk.asks.push(a)
    let wrote: unknown = null,
      failed: string | null = null
    if (tk.write && ['edit', 'link', 'comment', 'move'].includes(a.op)) {
      try {
        wrote = tk.write(a.op, a.args)
      } catch (e) {
        failed = (e as Error).message
      }
    }
    const error = failed ?? (a.op === 'get' ? tk.fail : a.op === 'search' ? tk.listFail : null),
      result =
        wrote
        ?? (a.op === 'get'
          ? (views.get(a.args.key!) ?? (tk.strict ? null : (tk.put(a.args.key!), views.get(a.args.key!))))
          : a.op === 'search'
            ? { tickets: [...[...views.values()].map((v) => v.ticket), ...tk.listed], fetchedAt: Date.now() }
            : a.op === 'create' && tk.create
              ? tk.create(a.args.items!)
              : null)
    const answer = () =>
      void c.call('tracker.answer', { id: a.id, ...(error ? { error } : { result }) }).catch(() => {}) // a hostd stopped meanwhile
    if (a.op === 'get' && tk.onGet) void tk.onGet(a.args.key!).then(answer, answer)
    else answer()
  })
  await c.call('tracker.offer', { on: true })
  return tk
}

// wrap: the test's hand on the agent (a slow stop, a failing start); usage: as start's. tk: its tracker (tracker); enqueue puts key's
// ticket (as tk.put) and enqueues it, its item the result; enqueueText likewise, the ticket written as one text: its
// first paragraph "KEY: title", the rest its description.
export async function line(
  mode: Mode,
  factory: object = {},
  home?: string,
  wrap = (f: AdapterFactory) => f,
  usage?: ListUsage,
) {
  home ??= await temp()
  const a = agent(mode)
  const s = await start(home, wrap(a.factory), usage)
  return onLine(await client(s.path), home, s, a, factory)
}

// A line's project on hostd s (in home) through c, a its agent: as line's.
export async function onLine<S extends { path: string }>(
  c: Client,
  home: string,
  s: S,
  a: ReturnType<typeof agent>,
  factory: object = {},
) {
  const { src } = await moveRig()
  const p = await c.call<Project>('project.add', { path: src })
  await c.call('settings.setLocal', {
    project: p.id,
    patch: { factory: { stallTurns: 10, ...seats(0), ...factory } },
  }) // review: the test's to turn on (seats)
  const list = () => c.call<Result<'factory.list'>>('factory.list', { project: p.id })
  const item = async (key: string) => (await list()).items.find((x) => x.key === key)!
  const reach = (key: string, state: string) =>
    until(async () => ((await item(key))?.state === state ? item(key) : null), 10_000, `${key} ${state}`)
  const tk = await tracker(c)
  const enqueue = async (key: string, body?: string, o?: TicketOpts, extra: object = {}) => (
    tk.put(key, body, o),
    (await c.call<Result<'factory.enqueue'>>('factory.enqueue', { project: p.id, key, ...extra }))
      .items[0] as FactoryItem
  )
  const enqueueText = (key: string, text: string, o: TicketOpts = {}, extra?: object) => {
    const [head = '', ...rest] = text.split('\n\n')
    return enqueue(key, rest.join('\n\n') || 'x', { title: head.replace(`${key}: `, ''), ...o }, extra)
  }
  return { home, c, p, s, a, list, item, reach, src, tk, enqueue, enqueueText }
}

// A provider out on the host (factory_providers) as an outage leaves it, claude's of an unknown account by default, for
// an hour; allBack: every one gone, as if a probe brought it back.
export const putOut = (home: string, project: ProjectId, e: Partial<Out> = {}) =>
  createFactoryStore(openDb(home).raw).putOut({
    key: 'claude:unknown',
    agent: 'claude',
    account: 'unknown',
    until: Date.now() + 3_600_000,
    reason: 'x',
    waits: 1,
    project,
    ...e,
  })
export const allBack = (home: string) => openDb(home).raw.run('DELETE FROM factory_providers')

// claude logged in on this host (accounts.ts resolves it at the next adapter start), o: more of its status.
export function claudeAs(email: string, o: object = {}) {
  accountProbe.claudeStatus = async () => ({ loggedIn: true, authMethod: 'claude.ai', email, ...o })
  resetAccounts()
}

// A fake HTTP service for one test file: a request whose URL matches goes to answer (a Response, else its JSON), every
// other to the real fetch. ended: settles when the test ends, for an answer the test holds (a held answer that
// outlived a failed test would hold its call on the shared hostd for good). The result: each matching request,
// emptied after each test.
export type Req = { url: string; method: string; auth?: string; body: any }
export function fakeFetch(match: RegExp, answer: (r: Req, ended: Promise<void>) => unknown) {
  const calls: Req[] = [],
    real = globalThis.fetch
  let end = Promise.withResolvers<void>()
  beforeAll(() => {
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      if (!match.test(String(url))) return real(url, init)
      const r: Req = {
        url: String(url),
        method: init?.method ?? 'GET',
        auth: (init?.headers as Record<string, string> | undefined)?.authorization,
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
      }
      calls.push(r)
      const a = await answer(r, end.promise)
      return a instanceof Response ? a : Response.json(a)
    }) as typeof fetch
  })
  afterAll(() => void (globalThis.fetch = real))
  afterEach(() => void (calls.splice(0), end.resolve(), (end = Promise.withResolvers<void>())))
  return calls
}

// Linear's answer to a move: the issue's team states (by default In Progress alone), then the update's success.
const PROGRESS = { id: 'st-progress', name: 'In Progress', type: 'started', position: 1 }
export const linearMove = ({ body }: Req, states: object[] = [PROGRESS], id = `uuid-${body.variables?.id}`) => ({
  data: String(body.query).includes('issueUpdate')
    ? { issueUpdate: { success: true } }
    : { issue: { id, team: { states: { nodes: states } } } },
})

// The watch's answer (TypeSafe, one choice question) to its request: the user message, then its choice and how sure;
// "500" fails the call. 3 credits: $0.003 a call.
export const watchUser = (body: any) =>
  `${body.state}\n\n${(Object.values(body.questions)[0] as { instructions: string }).instructions}`
export function watchReply(body: any, a: { answer: string; p?: number }) {
  if (a.answer === '500') return new Response('down', { status: 500 })
  const id = Object.keys(body.questions)[0]!
  return Response.json(
    {
      model: 'gpt-6-sol',
      answers: { [id]: { type: 'choice', choice: a.answer, probabilities: { [a.answer]: a.p ?? 0.97 } } },
      usage: { input_tokens: 1000, output_tokens: 100 },
    },
    { headers: { 'X-System-One-Credits': '3' } },
  )
}
