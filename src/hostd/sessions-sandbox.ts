// A workspace's sandbox: one for all its chats, made at the first sandbox_run. This module owns what goes into it (the
// workspace's files as git sees them, never a login, a key or .git), what comes out (take), and its life: one command
// at a time, so many at once, stopped when idle, gone with its workspace. The containers are sandbox-docker.ts'.
//
// Files go in as the difference of two git trees: the one it has (its state file) and a snapshot of now. What a command
// changes in there stays in there until fresh.
import { createHash, randomBytes } from 'node:crypto'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'

import { ttlCache } from '../cache.ts'
import type { Lifetime } from '../lifetime.ts'
import {
  HostError,
  type Params,
  type Result,
  SANDBOX_IMAGE,
  type SandboxLimits,
  sandboxLimits,
  type Session,
  type SessionId,
  type Workspace,
  type WorkspaceId,
} from '../protocol.ts'
import { quote } from '../shell-words.ts'
import { readsOnly } from './db.ts'
import { git, gitDirs, gitLimits, hasRef, snapshot, symRef, tryGit } from './git.ts'
import { limits } from './limits.ts'
import { treePath } from './path.ts'
import { runFile } from './proc.ts'
import { errorHead } from './redact.ts'
import { dockerEngine, type SandboxEngine } from './sandbox-docker.ts'
import type { Ctx, Deps } from './sessions.ts'

const CALL_MS = 630_000 // one call in all: inside what an agent's MCP client waits (MCP_CALL_SEC)
const PREP_MS = 45_000 // a call waits this long at least for the sandbox, whatever its command's timeout
const TIMEOUT_SEC = 120
const SETUP_MS = 20 * 60_000
const SEND_MS = 10 * 60_000
const MAX_TAKE = 5 << 20 // bytes of one file taken out

// Files that hold a secret by their name. One that HEAD has goes in as HEAD has it: the repository shows that already.
const SECRET =
  /^(\.env(\..*)?|.*\.env|\.envrc|\.npmrc|\.pypirc|\.netrc|\.git-credentials|credentials.*\.json|.*\.tfvars|.*\.tfstate.*|.*\.(pem|key|p8|p12|pfx|jks|keystore)|id_(rsa|ed25519).*)$/i
const secret = (path: string) =>
  SECRET.test(basename(path)) || /(^|\/)(\.(aws|ssh)\/|\.docker\/config\.json$|\.kube\/config$)/i.test(path)
// What the project's setup installs from: another one of them runs setup again.
const LOCKS =
  /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|deno\.lock|Cargo\.lock|go\.sum|poetry\.lock|uv\.lock|Pipfile\.lock|requirements[^/]*\.txt|Gemfile\.lock|composer\.lock|mix\.lock|gradle\.lockfile|packages\.lock\.json|pubspec\.lock|Package\.resolved)$/

// One stream, so the output keeps its order.
const shell = (cmd: string) => ['sh', '-c', 'exec sh -c "$1" 2>&1', 'sh', cmd]

const sha = (...x: unknown[]) => createHash('sha256').update(JSON.stringify(x)).digest('hex').slice(0, 24)

// A sandbox's state, a file on this host: the git tree each repository in it has, by its folder ('' the workspace's
// own), and the lock files its setup ran for. key: the image and setups it was made with. No trees: a send was cut.
type State = { key: string; trees?: Record<string, string>; locks: Record<string, string> }
type Part = { dir: string; at: string; tree: string; setup?: string }

export function createSandbox(cx: Deps, mods: () => Ctx) {
  const { db, home, must, settings, redact } = cx
  const dir = join(home, 'sandbox')
  const tmp = join(home, 'tmp')
  const conf = () => settings.host().sandbox

  // This hostd's id on its containers: another hostd on the same engine has another.
  let own: string | undefined
  const ownId = () => {
    if (own) return own
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    const f = join(dir, 'id')
    if (!existsSync(f)) writeFileSync(f, randomBytes(6).toString('hex'), { mode: 0o600 })
    return (own = readFileSync(f, 'utf8').trim())
  }
  const engines = new Map<string, SandboxEngine>()
  const engineOf = (url: string) =>
    engines.get(url) ?? engines.set(url, dockerEngine({ id: ownId(), engine: url, home })).get(url)!
  const engine = () => engineOf(conf()?.engine ?? '')
  const nameOf = (w: WorkspaceId) => `duckdock-${ownId()}-${w.replace(/[^\w.-]/g, '-')}`

  // The engines that may hold something of this hostd's, one a line: without the file no docker runs here.
  const usedFile = join(dir, 'used')
  const used = () => (existsSync(usedFile) ? readFileSync(usedFile, 'utf8').split('\n').slice(0, -1) : [])
  const setUsed = (l: string[]) =>
    l.length ? writeFileSync(usedFile, l.map((x) => `${x}\n`).join('')) : rmSync(usedFile, { force: true })

  const stateFile = (name: string) => join(dir, `${name}.json`)
  const readState = (name: string): State | null => {
    try {
      return JSON.parse(readFileSync(stateFile(name), 'utf8')) as State
    } catch {
      return null
    }
  }
  const saveState = (name: string, s: State) => writeFileSync(stateFile(name), JSON.stringify(s))

  const complain = (err: unknown) => console.error(`duckdock hostd: sandboxes: ${errorHead(err, (x) => redact(x))}`)

  // One thing at a time in each workspace's sandbox.
  const tails = new Map<WorkspaceId, Promise<unknown>>()
  function inTurn<T>(id: WorkspaceId, f: () => Promise<T>): Promise<T> {
    const next = (tails.get(id) ?? Promise.resolve()).then(f)
    const tail: Promise<unknown> = next.catch(() => {}).finally(() => void (tails.get(id) === tail && tails.delete(id)))
    tails.set(id, tail)
    return next
  }

  // A call under way in a workspace: whose, and what ends it. busy: those past their turn, one a workspace.
  // url: the engine it is on.
  type Run = { by: SessionId; ws: WorkspaceId; url: string; ctl: AbortController; on: boolean; late: boolean }
  const runs = new Set<Run>()
  const busy = new Set<WorkspaceId>()
  const commands = new Set<WorkspaceId>() // a command runs in there now (SandboxRow run)
  const freed = new Set<() => void>()
  const lastUse = new Map<WorkspaceId, number>()
  const boot = Date.now()
  const usedAt = (id: WorkspaceId) => lastUse.get(id) ?? boot

  // A place among the max that run: an idle sandbox stops for it, else it waits for a busy one's end.
  // p, or signal's abort before it: what p does goes on.
  const orAbort = <T>(p: Promise<T>, signal: AbortSignal) =>
    new Promise<T>((done, fail) => {
      const end = () => fail(signal.reason as Error)
      if (signal.aborted) end()
      signal.addEventListener('abort', end, { once: true })
      p.then(done, fail).finally(() => signal.removeEventListener('abort', end))
    })
  // One at a time: a sandbox that place stops is not one that another call has just taken.
  let placing: Promise<unknown> = Promise.resolve()
  function place(id: WorkspaceId, max: number, e: SandboxEngine, signal: AbortSignal) {
    const next = placing.then(() => placeNow(id, max, e, signal))
    placing = next.catch(() => {})
    return orAbort(next, signal)
  }
  async function placeNow(id: WorkspaceId, max: number, e: SandboxEngine, signal: AbortSignal) {
    while (busy.size >= max) await orAbort(new Promise<void>((done) => freed.add(done)), signal)
    signal.throwIfAborted()
    busy.add(id)
    const idle = (await e.boxes())
      .flatMap((b) =>
        b.up && b.workspace && !busy.has(b.workspace) ? [{ name: b.name, at: usedAt(b.workspace) }] : [],
      )
      .sort((a, b) => a.at - b.at)
    for (const b of idle.slice(0, Math.max(0, idle.length + busy.size - max))) await e.down(b.name)
  }
  const leave = (id: WorkspaceId) => {
    busy.delete(id)
    lastUse.set(id, Date.now())
    for (const f of freed) f()
    freed.clear()
  }

  // The lock files of a tree, as one word.
  async function locksOf(repo: string, tree: string) {
    const all = await git(repo, ['ls-tree', '-r', '-z', tree], {}, gitLimits.callMs)
    return sha(all.split('\0').filter((l) => LOCKS.test(l.slice(l.indexOf('\t') + 1))))
  }
  // What the repository keeps encrypted (git-crypt) stays so: of its filters only LFS's runs.
  async function noFilters(repo: string) {
    const all =
      (await tryGit(repo, ['config', '--name-only', '--get-regexp', '^filter\\..*\\.(smudge|process)$'])) ?? ''
    const names = new Set(all.split('\n').flatMap((l) => /^filter\.(.+)\.\w+$/.exec(l)?.[1] ?? []))
    names.delete('lfs')
    return [...names].flatMap((n) =>
      ['smudge=', 'process=', 'required=false'].flatMap((x) => ['-c', `filter.${n}.${x}`]),
    )
  }
  const hasTree = async (repo: string, tree: string) => (await tryGit(repo, ['cat-file', '-t', tree])) === 'tree'

  // A repository's files in the sandbox go from one tree to another; from null: it has none.
  async function send(
    e: SandboxEngine,
    name: string,
    p: Omit<Part, 'setup'>,
    from: string | null,
    signal: AbortSignal,
  ) {
    const base = from ?? (await git(p.dir, ['hash-object', '-t', 'tree', '/dev/null'])).trim()
    if (base === p.tree) return
    const raw = await git(p.dir, ['diff-tree', '-r', '-z', '--raw', '--no-renames', base, p.tree], {}, gitLimits.callMs)
    const f = raw.split('\0')
    const all: string[] = [],
      put: string[] = []
    for (let i = 0; i + 1 < f.length; i += 2) {
      const mode = f[i]!.split(' ')[1],
        path = f[i + 1]!
      all.push(path)
      if (mode !== '000000' && mode !== '160000') put.push(path) // gone, or a submodule: it has a repository of its own
    }
    const into = async (what: string, argv: string[], stdin: Blob) => {
      const r = await e.exec(name, argv, { stdin, ms: SEND_MS, signal })
      if (r.code !== 0) throw new Error(`the workspace's files did not get into the sandbox (${what}): ${r.output}`)
    }
    if (from !== null)
      await into('rm', ['sh', '-c', 'xargs -0 rm -rf --'], new Blob([all.map((x) => `${p.at}${x}\0`).join('')]))
    if (!put.length) return
    const t = await mkdtemp(join(tmp, 'sandbox-'))
    try {
      const files = join(t, 'files'),
        env = { GIT_INDEX_FILE: join(t, 'index') }
      mkdirSync(join(files, p.at), { recursive: true })
      await git(p.dir, ['read-tree', p.tree], env, gitLimits.callMs)
      const only = await noFilters(p.dir)
      const argv = ['git', ...only, 'checkout-index', '-f', '-q', '-z', '--stdin', `--prefix=${join(files, p.at)}/`]
      const stdin = new Blob([put.map((x) => `${x}\0`).join('')])
      const out = await runFile(argv, { cwd: p.dir, env, stdin, timeoutMs: gitLimits.longMs })
      if (out.code !== 0) throw new Error(`git checkout-index: ${out.stderr}`)
      // Each top name, not ".": the sandbox's user may not change its own root folder.
      const tar = await runFile(
        ['tar', '--no-xattrs', '-cf', join(t, 'files.tar'), '-C', files, ...readdirSync(files).map((n) => `./${n}`)],
        { env: { COPYFILE_DISABLE: '1' }, timeoutMs: gitLimits.longMs },
      )
      if (tar.code !== 0) throw new Error(`tar: ${tar.stderr}`)
      await into('tar', ['tar', '-xf', '-'], Bun.file(join(t, 'files.tar')))
    } finally {
      await rm(t, { recursive: true, force: true })
    }
  }
  const setupIn = (
    e: SandboxEngine,
    name: string,
    at: string,
    cmd: string,
    env: Record<string, string>,
    signal: AbortSignal,
  ) => e.exec(name, shell(at ? `cd ${quote(at)} && ${cmd}` : cmd), { env, ms: SETUP_MS, signal })

  // The project's shared layer: its image with the default branch's files and setup run. From the default branch alone:
  // what a chat writes on its branch gets into no other workspace's sandbox. No call waits for it: docker takes minutes
  // to store one. The sandbox that finds none runs setup itself, and then has it built for the next ones (build).
  type Layer = { image: string; tree: string; locks: string }
  const building = new Map<string, { url: string; ctl: AbortController }>() // by engine and tag, as failed
  let builds: Promise<unknown> = Promise.resolve() // one at a time: they come on top of max
  const failed = ttlCache<true>(60 * 60_000, Infinity) // a setup that fails there is not tried for each sandbox
  async function layerOf(
    e: SandboxEngine,
    url: string,
    w: Workspace,
    image: string,
    setup: string,
    l: SandboxLimits,
  ): Promise<{ layer?: Layer; build?: () => void }> {
    const o = settings.remote(w.projectId)
    const refs = [await symRef(w.dir, `refs/remotes/${o}/HEAD`), 'refs/heads/main', 'refs/heads/master']
    let at: string | null = null
    for (const r of refs)
      if (!at && r && (await hasRef(w.dir, r))) at = await tryGit(w.dir, ['rev-parse', `${r}^{tree}`])
    if (!at) return {}
    const tree = at,
      locks = await locksOf(w.dir, tree)
    const tag = `duckdock-sandbox:${sha(ownId(), w.projectId, image, setup, locks)}`
    const there = async () => {
      const had = (await e.labels(tag))?.['duckdock.tree']
      return had && (await hasTree(w.dir, had)) ? had : null
    }
    const had = await there()
    if (had) return { layer: { image: tag, tree: had, locks } }
    const key = `${url} ${tag}`
    const make = async (signal: AbortSignal) => {
      if (signal.aborted || (await there())) return // another sandbox's build ended meanwhile
      const name = nameOf(w.id).replace(/[^-]+$/, `layer-${tag.slice(-12)}`)
      try {
        await e.create(name, image, null, l)
        signal.throwIfAborted()
        const env = await e.up(name, l)
        await send(e, name, { dir: w.dir, at: '', tree }, null, signal)
        const r = await setupIn(e, name, '', setup, env, signal)
        signal.throwIfAborted()
        if (r.code !== 0) return void failed.set(key, true)
        await e.commit(name, tag, { 'duckdock.project': w.projectId, 'duckdock.tree': tree })
        await e.prune(['duckdock.project', w.projectId], tag)
      } finally {
        await e.remove(name)
      }
    }
    const build = () => {
      if (cx.down || failed.get(key) || building.has(key)) return
      const ctl = new AbortController()
      building.set(key, { url, ctl })
      builds = builds
        .then(() => make(ctl.signal))
        .catch((err) => ctl.signal.aborted || complain(err))
        .finally(() => building.delete(key))
    }
    return { build }
  }

  // The workspace's sandbox, up and with the workspace's files as they are now. Its processes' env.
  async function prepare(
    e: SandboxEngine,
    url: string,
    w: Workspace,
    l: SandboxLimits,
    fresh: boolean,
    signal: AbortSignal,
  ) {
    if (!used().includes(url)) setUsed([...used(), url])
    const name = nameOf(w.id)
    const image = settings.effective(w.projectId).sandbox?.image ?? SANDBOX_IMAGE
    const parts: Part[] = []
    for (const x of mods().partsOf(w)) {
      const s = await snapshot(x.w.dir, tmp, gitLimits.longMs, secret)
      if (!s) throw new HostError('busy', `a merge or a rebase is under way${x.at && ` in ${x.at}`}: finish it first`)
      const setup = settings.effective(x.w.projectId).sandbox?.setup
      parts.push({ dir: x.w.dir, at: x.at, tree: s.tree, ...(setup && { setup }) })
    }
    const key = sha(url, image, ...parts.map((p) => [p.at, p.setup]))
    let st = fresh ? null : readState(name)
    if (st && (st.key !== key || !st.trees || !(await e.boxes()).some((b) => b.name === name))) st = null
    for (const p of parts) if (st?.trees?.[p.at] && !(await hasTree(p.dir, st.trees[p.at]!))) st = null // git's gc took it
    signal.throwIfAborted()
    let build: (() => void) | undefined
    if (!st) {
      const one = w.mode !== 'task' && parts[0]?.setup
      const x = one ? await layerOf(e, url, w, image, one, l) : {},
        { layer } = x
      build = x.build
      signal.throwIfAborted()
      rmSync(stateFile(name), { force: true })
      await e.create(name, layer?.image ?? image, w.id, l)
      st = { key, trees: layer ? { '': layer.tree } : {}, locks: layer ? { '': layer.locks } : {} }
      saveState(name, st)
    }
    const env = await e.up(name, l)
    const { trees = {}, ...rest } = st
    if (parts.some((p) => trees[p.at] !== p.tree)) {
      saveState(name, rest) // cut from here on: the next call makes a new one
      for (const p of parts) await send(e, name, p, trees[p.at] ?? null, signal)
      st = { ...rest, trees: Object.fromEntries(parts.map((p) => [p.at, p.tree])) }
      saveState(name, st)
    }
    for (const p of parts) {
      if (!p.setup) continue
      const locks = await locksOf(p.dir, p.tree)
      if (st.locks[p.at] === locks) continue
      const r = await setupIn(e, name, p.at, p.setup, env, signal)
      if (r.code !== 0)
        throw new Error(
          `the project's sandbox setup failed (${r.timedOut ? 'timed out' : `exit ${r.code}`}): ${p.setup}\n${r.output}`,
        )
      st.locks[p.at] = locks
      saveState(name, st)
    }
    build?.()
    return { name, env }
  }

  // A file that the command made, into the workspace. The sandbox's word is not trusted: its bytes alone are used.
  async function take(e: SandboxEngine, name: string, w: Workspace, path: string) {
    const root = realpathSync(mods().dirOf(w)),
      to = join(root, path)
    const lst = (f: string) => {
      try {
        return lstatSync(f)
      } catch {
        return null
      }
    }
    const was = lst(to)
    if (was && !was.isFile()) throw new Error(`${path} is a link or a folder here`)
    // No link on the way: it may lead out of the workspace, or into .git.
    for (let up = dirname(to); up !== root; up = dirname(up))
      if (lst(up)?.isDirectory() === false) throw new Error(`${path} is behind a link or a file here`)
    const script =
      '[ ! -L "$1" ] && [ -f "$1" ] || { echo "no such file"; exit 1; }; [ "$(wc -c <"$1")" -le "$2" ] || { echo "too large"; exit 1; }; echo ok; base64 "$1"'
    const r = await e.exec(name, ['sh', '-c', script, 'sh', path, String(MAX_TAKE)], { ms: 60_000, keep: MAX_TAKE * 2 })
    if (r.code !== 0 || !r.output.startsWith('ok\n')) throw new Error(`${path}: ${r.output.trim() || 'not read'}`)
    await mkdir(dirname(to), { recursive: true })
    const half = `${to}.${randomBytes(4).toString('hex')}.tmp`
    try {
      await writeFile(half, Buffer.from(r.output.slice(3), 'base64'), {
        flag: 'wx',
        mode: (was?.mode ?? 0o644) & 0o777,
      })
      await rename(half, to)
    } finally {
      await rm(half, { force: true })
    }
  }
  // take writes to the workspace with no ask: only for a chat whose own edits need none.
  const noTake = (s: Session) => {
    const o = db.sessionOpts(s.id)
    if (readsOnly(o) || s.plan) return 'this chat only reads: it takes no file out of the sandbox'
    if (s.permission !== 'bypass')
      return "this chat's edits are asked for: print the file with the command and write it with your own edit tool"
    return null
  }

  // The sandbox goes, and what runs in it.
  async function drop(id: WorkspaceId, e = engine()) {
    for (const r of runs) if (r.ws === id) r.ctl.abort()
    await inTurn(id, async () => {
      await e.remove(nameOf(id))
      rmSync(stateFile(nameOf(id)), { force: true })
      lastUse.delete(id)
    })
  }

  const why = new Map<WorkspaceId, string>() // a preparation that failed after its call was answered: the next one says it

  const api = {
    async sandboxRun(p: Params<'sandbox.run'>): Promise<Result<'sandbox.run'>> {
      const s = must(mods().caller(p.token))
      const c = conf()
      if (!c?.on) throw new HostError('refused', 'sandboxes are off on this host: the human turns them on')
      const w = mods().liveWs(s.workspace.id)
      mods().holdsHome(w)
      for (const x of mods().partsOf(w))
        if (!gitDirs(x.w.dir)) throw new HostError('refused', 'a sandbox needs a workspace that is a git repository')
      const names = p.take ?? []
      const no = names.length ? noTake(s) : null
      if (no) throw new HostError('refused', no)
      const bad = names.find((x) => !treePath(x))
      if (bad) throw new HostError('refused', `take: ${bad} is no path inside the workspace, outside .git`)
      const told = why.get(w.id)
      if (told) {
        why.delete(w.id)
        throw new Error(told)
      }

      const url = c.engine ?? '',
        e = engineOf(url),
        l = sandboxLimits(c)
      const began = Date.now(),
        ms = (p.timeoutSec ?? TIMEOUT_SEC) * 1000
      const run: Run = { by: s.id, ws: w.id, url, ctl: new AbortController(), on: false, late: false }
      runs.add(run)
      const { signal } = run.ctl
      const clean = (x: string) => redact(x, mods().liveSecrets(s.id))
      const work = inTurn(w.id, async (): Promise<Result<'sandbox.run'> | null> => {
        if (run.late || signal.aborted) return null
        try {
          await place(w.id, l.max, e, signal)
          const { name, env } = await prepare(e, url, w, l, !!p.fresh, signal)
          if (run.late || signal.aborted) return null
          run.on = true
          commands.add(w.id)
          const left = Math.min(ms, began + CALL_MS - Date.now())
          const r = await e.exec(name, shell(p.command), { env, ms: left, signal })
          const taken: string[] = [],
            refused: string[] = []
          if (r.code !== null)
            for (const x of names)
              await take(e, name, w, x).then(
                () => taken.push(x),
                (err: Error) => refused.push(err.message),
              )
          return {
            state: signal.aborted ? 'stopped' : r.timedOut ? 'timeout' : 'done',
            code: r.code,
            output: clean(r.output),
            ...(taken.length && { taken }),
            ...(refused.length && { refused: refused.map(clean) }),
          }
        } finally {
          commands.delete(w.id)
          leave(w.id)
        }
      }).finally(() => runs.delete(run))
      const none = (state: 'preparing' | 'stopped') => ({ state, code: null, output: '' })
      const stopped = () => none(signal.aborted ? 'stopped' : 'preparing')
      let timer: ReturnType<typeof setTimeout> | undefined
      const late = new Promise<null>((done) => {
        const end = () => {
          if (run.on) return
          run.late = true
          done(null)
        }
        timer = setTimeout(end, Math.max(PREP_MS, CALL_MS - ms))
        signal.addEventListener('abort', end, { once: true })
      })
      try {
        const r = await Promise.race([work, late])
        if (r) return r
        work.catch((err: Error) => void (signal.aborted || why.set(w.id, clean(err.message))))
        return stopped()
      } catch (err) {
        if (signal.aborted) return stopped()
        throw err instanceof HostError ? err : new Error(clean((err as Error).message))
      } finally {
        clearTimeout(timer)
      }
    },

    async sandboxList(p: Params<'sandbox.list'>): Promise<Result<'sandbox.list'>> {
      const c = conf(),
        e = engine(),
        { max } = sandboxLimits(c)
      if (!c?.on) return { max, boxes: [] }
      const state = await e.state(p.refresh)
      if (state.state !== 'ready' || !used().includes(c.engine ?? '')) return { engine: state, max, boxes: [] }
      const boxes = (await e.boxes()).filter((b) => b.workspace && db.workspace(b.workspace))
      const stats = await e.stats(boxes.filter((b) => b.up).map((b) => b.name))
      return {
        engine: state,
        max,
        boxes: boxes.map((b) => ({
          workspace: b.workspace!,
          state: !b.up ? ('stopped' as const) : commands.has(b.workspace!) ? ('run' as const) : ('idle' as const),
          ...(stats.get(b.name) ?? { cpu: 0, rss: 0 }),
        })),
      }
    },

    async sandboxDrop(p: Params<'sandbox.drop'>): Promise<{}> {
      await drop(mods().mustWs(p.workspace).id)
      return {}
    },
  }

  // Each minute: what is idle stops, what lost its workspace goes, and so does all once the human turned it off or
  // moved the engine.
  async function sweepOne(url: string) {
    const e = engineOf(url),
      c = conf()
    if (!c?.on || url !== (c.engine ?? '')) {
      const left = [...runs, ...building.values()].filter((x) => x.url === url)
      for (const x of left) x.ctl.abort()
      if (left.length) return // the next sweep finds them ended
      await e.clear()
      const now = conf() // the human may have turned it on again meanwhile
      if (!now?.on || url !== (now.engine ?? '')) setUsed(used().filter((x) => x !== url))
      return
    }
    for (const b of await e.boxes()) {
      const w = b.workspace && db.workspace(b.workspace)
      if (!b.workspace) {
        if (!building.size) await e.remove(b.name) // a layer that a stop of hostd cut
      } else if (!w || w.archivedAt) await drop(b.workspace, e)
      else if (b.up && !busy.has(w.id) && Date.now() - usedAt(w.id) > limits.sandboxIdleMs)
        await inTurn(w.id, () => e.down(b.name))
    }
  }
  // Each engine on its own: one that does not answer holds no other up.
  const sweeping = new Set<string>()
  function sweep() {
    if (cx.down) return
    for (const url of used()) {
      if (sweeping.has(url)) continue
      sweeping.add(url)
      void sweepOne(url)
        .catch(complain)
        .finally(() => sweeping.delete(url))
    }
  }

  return {
    api,
    sandboxSweep: (life: Lifetime) => {
      life.every(limits.sandboxTickMs, sweep, { name: 'sandboxes' })
      life.add(() => {
        for (const x of [...runs, ...building.values()]) x.ctl.abort()
      })
    },
    sandboxOn: () => !!conf()?.on,
    // The human stopped the chat's turn: its command ends too.
    sandboxStop: (id: SessionId) => {
      for (const r of runs) if (r.by === id) r.ctl.abort()
    },
  }
}
