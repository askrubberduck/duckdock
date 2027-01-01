// What the hostd test files share: a fresh home per call, cleaned up after each test.
import type { Database } from 'bun:sqlite'
import { afterAll, afterEach, beforeAll, onTestFinished } from 'bun:test'
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { fake, listModels } from '../adapters/fake.ts'
import { AGENT_TRAITS } from '../agents.ts'
import { type Call } from '../client/move.ts'
import { Duration } from '../lib/time.ts'
import { git } from '../node/git.ts'
import { limits } from '../node/limits.ts'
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
import {
  type ActId,
  type Place,
  placeOf,
  standingAt,
  waitIdOf,
  builderOf,
  reviewerOf,
  FACTORY_CLASSES,
  FACTORY_LOOP,
  FACTORY_WATCH,
  rpcError,
  whyText,
  loggedAs,
  type FactoryLogWhy,
} from '../protocol.ts'
import { atEnd, more, ownHome, setEnv, stopHostd, testHome, until } from '../test-hostd.ts'
import type { Ticket, TicketComment, TicketView } from '../trackers/tickets.ts'
import { accountProbe, resetAccounts } from './agents/accounts.ts'
import { openDb } from './db.ts'
import { pulses } from './factory/factory.ts'
import { createFactoryStore, type Out } from './factory/store/store.ts'
import { startServer } from './server/server.ts'
import { WAKE_RULES } from './sessions/agent.ts'
import { BOARD_RULES } from './sessions/board.ts'
// Every built-in class's reviewers: n (0: no review, a built commit goes straight to pr).
export const seats = (n: number) => ({
  classes: { light: { reviewers: n }, standard: { reviewers: n }, deep: { reviewers: n } },
})
// The line's constants as a test sets them (no setting has them): hostd runs in this process and reads
// FACTORY_LOOP, FACTORY_CLASSES and FACTORY_WATCH at each use. A class's values merge over the built-in one's. The test
// that tunes puts them back as it ends (cleanup too, for a tune outside a test).
type Tune = {
  retries?: number
  swaps?: number // builders after the first: 0, a stop goes to the ladder's end
  stallTurns?: number
  classes?: typeof FACTORY_CLASSES
  watch?: Partial<typeof FACTORY_WATCH>
}
const LOOP = { ...FACTORY_LOOP },
  WATCH = { ...FACTORY_WATCH },
  CLASSES = structuredClone(FACTORY_CLASSES)
const untune = () => {
  Object.assign(FACTORY_LOOP, LOOP)
  Object.assign(FACTORY_WATCH, WATCH)
  for (const k of Object.keys(FACTORY_CLASSES)) delete FACTORY_CLASSES[k]
  Object.assign(FACTORY_CLASSES, structuredClone(CLASSES))
}
export const tune = ({ retries, swaps, stallTurns, classes, watch }: Tune) => {
  try {
    onTestFinished(untune)
  } catch {} // outside a test: cleanup's
  if (retries !== undefined) FACTORY_LOOP.retries = retries
  if (swaps !== undefined) FACTORY_LOOP.swaps = swaps
  if (stallTurns !== undefined) FACTORY_LOOP.stallTurns = stallTurns
  Object.assign(FACTORY_WATCH, watch)
  for (const [k, x] of Object.entries(classes ?? {})) FACTORY_CLASSES[k] = { ...FACTORY_CLASSES[k], ...x }
}
export { until } from '../test-hostd.ts'

const temps: string[] = []
export const servers: { stop(): Promise<void> }[] = []
// Each test file: afterEach(cleanup).
export async function cleanup() {
  untune()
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

// Dirs built once per test file (per worker under --no-isolate), then copied into fresh temps for each call: git's
// objects never name their directory, only a remote's URL does (the caller points it at the copy). Removed at the end
// (atEnd).
const templates: string[] = [],
  resets: (() => void)[] = []
atEnd(() => {
  for (const d of templates.splice(0)) rmSync(d, { recursive: true, force: true })
  for (const r of resets) r() // a later run in this process builds its own
})
function template<K extends string>(build: (dir: () => string) => Promise<Record<K, string>>) {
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
  mkdirSync(d, { recursive: true })
  await git(d, ['init', '-q'])
  for (const [f, text] of Object.entries({ 'README.md': 'hi\n', ...files })) {
    mkdirSync(join(d, f, '..'), { recursive: true })
    writeFileSync(join(d, f), text)
  }
  await git(d, ['add', '.'])
  await git(d, ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init'])
  return d
}

// A chat's instructions: the settings' part, then the board's and the wait's rules (sessions/agent.ts).
export const ins = (x: string) => `${x}\n\n${BOARD_RULES}\n\n${WAKE_RULES}`

// usage: every agent's agent.usage (the factory's provider probe), else the real one's. login: codex's sign-in.
export async function start(home: string, factory: AdapterFactory = fake, usage?: ListUsage, login?: AgentLogin) {
  const s = (await startServer(
    home,
    () => factory,
    undefined,
    () => listModels,
    usage && (() => usage),
    undefined,
    undefined,
    login && ((a) => (AGENT_TRAITS[a].hostLogin ? login : undefined)),
  ))!
  const db = openDb(home)
  db.setSettings('labs', { board: true, artifacts: true, bots: true }) // the Labs' board, artifacts and bots: on in tests
  db.raw.close()
  servers.push(s)
  return s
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
  // A closed connection fails what it still owes, as client/hosts/conn.ts does: under Bun 1.4.4 an expect().rejects on a call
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
        (res, rej) => pending.set(n, (m) => (m.error ? rej(rpcError(m.error)) : res(m.result))), // as client/hosts/conn.ts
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

// At least ms, and n more runs started of each live line's ticks or PR polls (factory/factory.ts pulses): the time gives the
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
// An agent start's env as the settings made it: without the BROWSER hostd adds to each chat's (sessions/agent.ts).
export const settingsEnv = (o: AdapterStart) => {
  const { BROWSER: _, ...env } = o.env ?? {}
  return env
}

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

// Built once per test file (per worker under --no-isolate; 10 git calls, ~0.5 s), then copied: git's objects never name
// their directory, only src's origin URL does. Removed at the end (atEnd): bun test never fires process 'exit'.
let rig: Promise<{ src: string; origin: string }> | undefined
atEnd(async () => {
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
// hold: its agents never answer a send. tick: its watchdog's, in ms. exited: its signal, once it ended by itself.
export async function killable(home: string, o: { hold?: boolean; tick?: number } = {}) {
  const sends = join(home, 'sends.jsonl')
  // A killed hostd's: on Linux it may take a client for a moment more, then close it.
  rmSync(join(home, 'hostd.sock'), { force: true })
  const p = Bun.spawn([process.execPath, join(import.meta.dir, '../fixtures/fake-hostd.ts')], {
    env: {
      ...process.env,
      DUCKDOCK_HOME: home,
      DD_SENDS: sends,
      ...(o.hold && { DD_HOLD: '1' }),
      ...(o.tick && { DD_TICK: String(o.tick) }),
    },
    stdout: 'ignore',
    stderr: openSync(join(home, 'hostd.log'), 'a'),
  })
  const c = await until(() => client(join(home, 'hostd.sock')).catch(() => null), 15_000, 'the hostd listening')
  return {
    c,
    exited: p.exited.then(() => p.signalCode),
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
    told: [] as (string | undefined)[], // each approval's message to the agent
    answered: [] as [string, string[][] | null][],
    stops: [] as string[], // the approvals answered with stop (a hand-off, "Deny and stop")
    interrupts: 0,
    remote: [] as (string | undefined)[], // Remote Control switched: the earlier link's id, 'new' or 'off'
    stopped: 0,
  }
  // what a link gives: a test puts a failure here
  const remote = { link: async (session: string | undefined, _name: string) => session ?? 'cse_fake1' }
  let emit: (e: AdapterEvent) => void = () => {}
  const factory: AdapterFactory = async (o) => {
    seen.starts.push(o)
    emit = o.emit
    return {
      agentSessionId: o.resume ?? M1,
      send: (t) => void seen.sends.push(t),
      interrupt: async () => void seen.interrupts++,
      approve: (id, d, m, stop) => (seen.approved.push([id, d]), seen.told.push(m), void (stop && seen.stops.push(id))),
      answer: (id, a) => void seen.answered.push([id, a]),
      remoteOn: async ({ session, name }) => {
        seen.remote.push(session ?? 'new')
        const id = await remote.link(session, name)
        return { id, url: `https://claude.ai/code/${id}` }
      },
      remoteOff: async () => void seen.remote.push('off'),
      stop: async () => void seen.stopped++,
    }
  }
  return { factory, seen, remote, emit: (e: AdapterEvent) => emit(e) }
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
      try {
        send('host.shutdown', { force: true })
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EPIPE') throw e // the bridge ended with its hostd: none to shut down
      }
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

// The factory line's rig (factory/*.test.ts). fakeGh, at a test file's top: gh on PATH records its arguments
// and prints a PR URL; pr view prints the file view (the PR's state), else open; pr list the file list (the merged PRs
// of landedIs; given a head, for that --head alone), else none; pr close or pr list fails while ghFails, a list under way too; api prints the file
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
  // n: of the PR with this number alone
  const prIs = (v: object | null, n?: number) => {
    const f = join(bin, n ? `view-${n}` : 'view')
    if (v) writeFileSync(f, JSON.stringify(v))
    else rmSync(f, { force: true })
  }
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
    ;(prIs(null),
      prIs(null, 7),
      prIs(null, 8),
      landedIs(null),
      ghFails('close', false),
      ghFails('list', false),
      apiIs(null),
      createFails(null))
  })
  beforeAll(() => {
    bin = mkdtempSync(join(tmpdir(), 'duckdock-gh-'))
    writeFileSync(
      join(bin, 'gh'),
      `#!/bin/sh\necho "$*" >> "${bin}/calls"\n${repoCmds(bin)}if [ "$1" = pr ] && [ -e "${bin}/fail-$2" ]; then echo "$2 failed" >&2; exit 1; fi\nif [ "$2" = view ]; then cat "${bin}/view-${'$'}{3##*/}" 2>/dev/null || cat "${bin}/view" 2>/dev/null || echo '{"state":"OPEN"}'; exit 0; fi\nif [ "$2" = list ]; then if [ -e "${bin}/listhead" ] && [ "$4" != "$(cat "${bin}/listhead")" ]; then echo '[]'; else v=$(cat "${bin}/list" 2>/dev/null || echo '[]'); [ ! -e "${bin}/fail-list" ] || exit 1; printf '%s\\n' "$v"; fi; exit 0; fi\nif [ "$1" = api ]; then cat "${bin}/api" 2>/dev/null || echo '{"data":{"repository":{"pullRequest":{"reviews":{"nodes":[]},"reviewThreads":{"nodes":[]}}}}}'; exit 0; fi\nif [ "$2" = create ] && [ -e "${bin}/exists" ]; then cat "${bin}/exists" >&2; exit 1; fi\necho https://github.com/o/r/pull/7\n`,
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
// revs has one entry per reviewer agent started, in order.
// answers, interrupts: what the builder was told. does: its later turns' mode.
export type Mode = 'commit' | 'dirty' | 'noop' | 'hang' | 'held'
export type Reviewer = {
  cwd: string
  token: string
  sends: string[]
  emits: ((e: AdapterEvent) => void)[]
  readOnly: boolean
}
export function agent(mode: Mode) {
  const sends: string[] = [],
    tokens: string[] = [],
    shells: boolean[] = [], // whether each start left the agent its own shell
    emits: ((e: AdapterEvent) => void)[] = [],
    answers: [string, string[][] | null][] = []
  let interrupts = 0
  const revs: Reviewer[] = []
  const factory: AdapterFactory = async ({ cwd, emit, mcp, resume, readOnly, noShell, denied }) =>
    mcp?.env.DUCKDOCK_MCP_REVIEWER
      ? ((me: Reviewer) => (
          revs.push(me),
          {
            agentSessionId: resume ?? 'i1',
            send: (text: string) => void (me.sends.push(text), me.emits.push(emit)),
            interrupt: async () => {},
            approve: () => {},
            stop: async () => {},
          }
        ))({ cwd, token: mcp.env.DUCKDOCK_MCP_TOKEN!, sends: [], emits: [], readOnly: !!readOnly })
      : (mcp && tokens.push(mcp.env.DUCKDOCK_MCP_TOKEN!),
        shells.push(!(noShell && denied?.hook)),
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
  const does = (m: Mode) => void (mode = m)
  return { factory, sends, tokens, shells, emits, revs, answers, does, interrupts: () => interrupts }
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
  assignee?: undefined // nobody's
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
  assignee: 'Ann',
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
          ...('assignee' in o && { assignee: o.assignee }),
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

// An item with its why as hostd's English text (reason), which the journal has too.
// An item as the tests read it: its place (state) and its why in words, its builder's and its reviewer's chats.
export const worded = (i: FactoryItem) => ({
  ...i,
  state: placeOf(i),
  reason: i.why && whyText(i.why),
  session: builderOf(i)?.session ?? null,
  reviewer: reviewerOf(i)?.session ?? null,
})

// The human's act on an item, as a client sends it: on the wait the item shows now.
export async function act(
  c: Awaited<ReturnType<typeof client>>,
  project: ProjectId,
  key: string,
  a: { do: ActId; [field: string]: unknown },
) {
  const { items } = await c.call<Result<'factory.list'>>('factory.list', { project }),
    i = items.find((x) => x.key === key.toUpperCase()),
    wait = i && waitIdOf(i, a.do)
  return worded(await c.call<FactoryItem>('factory.act', { project, key, ...(wait !== undefined && { wait }), act: a }))
}

// A journal row of a test's own run, at ts, as the store writes one.
export const putLog = (
  raw: Database,
  project: ProjectId,
  key: string,
  ts: number,
  from: string | null,
  to: string,
  why: FactoryLogWhy = null,
) => {
  const { code, reason } = loggedAs(why)
  raw
    .query(
      'INSERT INTO factory_log (project, key, ts, from_state, to_state, reason, code, run) VALUES (?, ?, ?, ?, ?, ?, ?, 1)',
    )
    .run(project, key, ts, from, to, reason, code)
}

// A place as the columns phase, step, end of a test's own row.
export const stood = (p: Exclude<Place, 'hold'>) => {
  const s = standingAt(p)
  return [s.phase, s.step, s.end] as const
}
// Puts the items at a place past the machine.
export const putAt = (raw: Database, p: Exclude<Place, 'hold'>, where = 'TRUE') =>
  raw.query(`UPDATE factory_items SET phase = ?, step = ?, end = ?, hold = 0 WHERE ${where}`).run(...stood(p))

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
  const c = await client(s.path)
  const { src } = await moveRig()
  const p = await c.call<Project>('project.add', { path: src })
  const {
    retries,
    swaps,
    stallTurns,
    classes,
    watch: { model, ...watch } = {},
    ...own
  } = factory as Tune & {
    watch?: { model?: unknown }
  }
  tune({ stallTurns: 10, ...seats(0) }) // review: the test's to turn on (seats); a second line keeps the first's retries
  tune({ retries, swaps, stallTurns, classes, watch })
  await c.call('settings.setLocal', {
    project: p.id,
    // the foreman off: its model is a real claude's, a test of it fakes that
    patch: {
      factory: { on: true, foreman: { model: false }, ...own, ...(model !== undefined && { watch: { model } }) },
    },
  })
  const list = async () => {
    const r = await c.call<Result<'factory.list'>>('factory.list', { project: p.id })
    return { ...r, items: r.items.map(worded) }
  }
  const item = async (key: string) => (await list()).items.find((x) => x.key === key)!
  const reach = (key: string, state: Place) =>
    until(async () => ((await item(key))?.state === state ? item(key) : null), 10_000, `${key} ${state}`)
  // A stop of key's, the nth: the line goes on from most of them by itself, so the item may not stand there any more.
  const stopped = (key: string, n = 1) =>
    until(
      async () => (await list()).log.filter((l) => l.key === key && l.to === 'hold')[n - 1] ?? null,
      10_000,
      `${key} stopped`,
    )
  const tk = await tracker(c)
  const enqueue = async (key: string, body?: string, o?: TicketOpts, extra: object = {}) => (
    tk.put(key, body, o),
    worded((await c.call<Result<'factory.enqueue'>>('factory.enqueue', { project: p.id, key, ...extra })).items[0]!)
  )
  const enqueueText = (key: string, text: string, o: TicketOpts = {}, extra?: object) => {
    const [head = '', ...rest] = text.split('\n\n')
    return enqueue(key, rest.join('\n\n') || 'x', { title: head.replace(`${key}: `, ''), ...o }, extra)
  }
  return { home, c, p, s, a, list, item, reach, stopped, src, tk, enqueue, enqueueText }
}

// A provider out on the host (factory_providers) as an outage leaves it, claude's of an unknown account by default, for
// an hour; allBack: every one gone, as if a probe brought it back.
export const putOut = (home: string, project: ProjectId, e: Partial<Out> = {}) =>
  createFactoryStore(openDb(home).raw).putOut({
    key: 'claude:unknown',
    agent: 'claude',
    account: 'unknown',
    until: Date.now() + Duration.Hour,
    reason: 'x',
    waits: 1,
    project,
    reset_at: null,
    ...e,
  })
export const allBack = (home: string) => openDb(home).raw.run('DELETE FROM factory_providers')

// claude logged in on this host (agents/accounts.ts resolves it at the next adapter start), o: more of its status.
export function claudeAs(email: string, o: object = {}) {
  accountProbe.claudeStatus = async () => ({ loggedIn: true, authMethod: 'claude.ai', email, ...o })
  resetAccounts()
}

// A fake HTTP service for one test file: a request whose URL matches goes to answer (a Response, else its JSON), every
// other to the real fetch. The result: each matching request, emptied after each test.
export type Req = { url: string; method: string; auth?: string; body: any }
export function fakeFetch(match: RegExp, answer: (r: Req) => unknown) {
  const calls: Req[] = [],
    real = globalThis.fetch
  beforeAll(() => {
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      if (!match.test(String(url))) return real(url, init)
      const r: Req = {
        url: String(url),
        method: init?.method ?? 'GET',
        auth: new Headers(init?.headers).get('authorization') ?? undefined,
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
      }
      calls.push(r)
      const a = await answer(r)
      return a instanceof Response ? a : Response.json(a)
    }) as typeof fetch
  })
  afterAll(() => void (globalThis.fetch = real))
  afterEach(() => void calls.splice(0))
  return calls
}

// Linear's answer to a move: the issue's team states (by default In Progress alone), then the update's success.
const PROGRESS = { id: 'st-progress', name: 'In Progress', type: 'started', position: 1 }
export const linearMove = ({ body }: Req, states: object[] = [PROGRESS], id = `uuid-${body.variables?.id}`) => ({
  data: String(body.query).includes('issueUpdate')
    ? { issueUpdate: { success: true } }
    : { issue: { id, team: { states: { nodes: states } } } },
})

// The PR rig (prs/prs.test.ts, sessions/workspace-revert.test.ts). realTemp, mainRepo: temp and repo by their real path, the repo's
// branch main. ghFixture, called at a test file's top level (it registers an afterEach; inside a test it would not): gh on PATH runs fixtures/fake-gh.ts; its result writes the data a
// test gives and returns gh's argv log. PATH and the FAKE_GH_* vars come back after each test.
export const realTemp = async () => realpathSync(await temp())
export async function mainRepo() {
  const d = realpathSync(await repo())
  await git(d, ['branch', '-M', 'main'])
  return d
}
export function ghFixture() {
  const keys = ['PATH', 'FAKE_GH_PRS', 'FAKE_GH_LOG', 'FAKE_GH_AUTH'],
    was = Object.fromEntries(keys.map((k) => [k, process.env[k]]))
  afterEach(() => keys.forEach((k) => setEnv(k, was[k])))
  return async (data: object) => {
    const bin = await realTemp()
    writeFileSync(
      join(bin, 'gh'),
      `#!/bin/sh\nexec "${process.execPath}" "${join(import.meta.dir, 'fixtures/fake-gh.ts')}" "$@"\n`,
    )
    chmodSync(join(bin, 'gh'), 0o755)
    process.env.PATH = `${bin}:${was.PATH}`
    process.env.FAKE_GH_PRS = join(bin, 'prs.json')
    process.env.FAKE_GH_LOG = join(bin, 'log')
    writeFileSync(process.env.FAKE_GH_PRS, JSON.stringify(data))
    writeFileSync(process.env.FAKE_GH_LOG, '')
    return () =>
      readFileSync(join(bin, 'log'), 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l) as string[])
  }
}
// A file named and holding file's name, committed.
export const addCommit = async (d: string, file: string) => {
  writeFileSync(join(d, file), `${file}\n`)
  await git(d, ['add', file])
  await commit(d, file)
}
// A bare origin with main, feat-a, feat-b (on feat-a), feat-r, and PR refs pull/7/head (feat-b) and
// pull/8/head (a fork's commit); src is a clone of it with only main local.
// Built once (~23 git calls), then copied; the copies' remotes point at the copied origin.
const originRig = template(async (dir) => {
  const seed = dir()
  await repo({}, seed)
  await git(seed, ['branch', '-M', 'main'])
  const origin = dir()
  await git(origin, ['init', '-q', '--bare', '-b', 'main'])
  await git(seed, ['remote', 'add', 'origin', origin])
  await git(seed, ['push', '-q', 'origin', 'main'])
  await git(seed, ['checkout', '-qb', 'feat-a'])
  await addCommit(seed, 'a.txt')
  await git(seed, ['checkout', '-qb', 'feat-b'])
  await addCommit(seed, 'b.txt')
  await git(seed, ['checkout', '-qb', 'feat-r', 'main'])
  await addCommit(seed, 'r.txt')
  await git(seed, ['checkout', '-qb', 'fork', 'main'])
  await addCommit(seed, 'f.txt')
  await git(seed, [
    'push',
    '-q',
    'origin',
    'feat-a',
    'feat-b',
    'feat-r',
    'feat-b:refs/pull/7/head',
    'fork:refs/pull/8/head',
  ])
  const src = dir()
  await git(origin, ['clone', '-q', origin, join(src, 'src')])
  return { origin, src, seed }
})
export async function prOrigin() {
  const t = await originRig()
  const [origin, seed, src] = [realpathSync(t.origin), realpathSync(t.seed), join(realpathSync(t.src), 'src')]
  await git(seed, ['remote', 'set-url', 'origin', origin])
  await git(src, ['remote', 'set-url', 'origin', origin])
  return { origin, src, seed }
}
// gh's pr view of a PR, open by default.
export const prView = (head: string, base: string, o: object = {}) => ({
  headRefName: head,
  baseRefName: base,
  isCrossRepository: false,
  state: 'OPEN',
  ...o,
})
// fake-gh's pr view of prOrigin's PRs.
export const PR_VIEWS = {
  view: {
    7: prView('feat-b', 'feat-a'),
    8: prView('main', 'main', { isCrossRepository: true }),
    9: prView('-x', 'main'),
    10: prView('feat-a', 'main', { state: 'MERGED' }),
    11: prView('main', 'main'),
  },
}
