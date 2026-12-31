// The pool (Session.box pool): each heavy program (heavy/class.ts) that the chat's agent starts is timed, and runs on this
// host or on another one of the pool, whichever ends first by the journal (heavy/log.ts). The wrapper on
// the agent's PATH asks (heavy/shim.ts, mcp/heavy.ts). One that is not ready now gets ready for the next time
// (sessions/box.ts boxQuick). With no place here, the command waits for the first one, here and at each host that it fits.
// A host that would end it later than this one gets it only after the time that it would lose there.
import { existsSync, realpathSync, rmSync } from 'node:fs'
import { cpus, loadavg } from 'node:os'
import { relative } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

import { ttlCache } from '../../lib/cache.ts'
import { errorHead } from '../../lib/redact.ts'
import { Duration } from '../../lib/time.ts'
import { tryGit } from '../../node/git.ts'
import { limits } from '../../node/limits.ts'
import {
  choosePlace,
  envTaken,
  HostError,
  heavyHead,
  isKind,
  type Params,
  type PeerHost,
  type PoolNeed,
  type PoolSpot,
  type PoolWait,
  type ProjectId,
  type Result,
  secretArgs,
  type Session,
  type SessionId,
} from '../../protocol.ts'
import { type HeavyClass, heavyClass, scriptsAt } from '../heavy/class.ts'
import { changesOf, failsHere, heavyLog, type HeavyRun, needOf, spotsOf } from '../heavy/log.ts'
import { treePath } from '../path.ts'
import type { QuickEnd, QuickRun } from './box.ts'
import type { Ctx, Deps } from './sessions.ts'

// What the command line set for the program (CI=1; mcp/heavy.ts leaves out what its shell had before): neither this
// host's own, nor a path, nor a secret or what looks like one.
const OWN_ENV =
  /^(_|PATH|HOME|USER|LOGNAME|SHELL|SHLVL|PWD|OLDPWD|TMPDIR|TEMP|TMP|TERM.*|LANG|LC_.*|DISPLAY|EDITOR|VISUAL|PAGER|BROWSER|HOSTNAME|MAIL|SSH_.*|XDG_.*|XPC_.*|__CF.*|DOCKER_.*|DUCKDOCK_.*|CLAUDE.*|CODEX_.*|NVM_.*|BUN_.*|NODE_OPTIONS|NODE_PATH|LD_.*|DYLD_.*|GIT_.*)$/
const envThere = (env: Record<string, string>, clean: (x: string) => string) =>
  Object.fromEntries(
    Object.entries(env).filter(
      ([k, v]) =>
        /^[A-Za-z_]\w*$/.test(k)
        && !OWN_ENV.test(k)
        && process.env[k] !== v
        && !v.startsWith('/')
        && envTaken(k, v) === v
        && clean(v) === v,
    ),
  )
// The project's word on a command: by all of it, else by the most of its first words.
const commandRule = <R>(rules: Record<string, R> | undefined, cmd: string): R | undefined =>
  Object.entries(rules ?? {})
    .filter(([k]) => cmd === k || cmd.startsWith(`${k} `))
    .sort(([a], [b]) => b.length - a.length)[0]?.[1]
// The top of the folder outside the workspace that a command runs in: a worktree of the same repository counts as the
// workspace, so its commands share their times. Any other folder is known by its whole path.
async function rootOf(ws: string, cwd: string) {
  const [its, own] = await Promise.all(
    [cwd, ws].map((d) => tryGit(d, ['rev-parse', '--path-format=absolute', '--git-common-dir', '--show-toplevel'])),
  )
  const [common, top] = its?.split('\n') ?? []
  return top && common === own?.split('\n')[0] ? realpathSync(top) : '/'
}
const WARM_FROM_MS = 20_000 // a shorter command gains nothing on another host
const crowdNow = () => Math.max(1, loadavg()[0]! / cpus().length)

export function createSessionHeavy(cx: Deps, mods: () => Ctx) {
  const log = heavyLog(cx.db.raw)
  const away = ttlCache<true>(Duration.Minute, Infinity) // a host that did not answer
  type Run = Pick<HeavyRun, 'project' | 'session' | 'cmd' | 'cls' | 'crowd' | 'beside' | 'waited'> & {
    files?: string | null
    release: () => void
  }
  type Conn = { runs: Map<string, Run>; ctl: AbortController }
  const conns = new WeakMap<object, Conn>() // the wrappers', one a program
  const connOf = (c: object) => conns.get(c) ?? conns.set(c, { runs: new Map(), ctl: new AbortController() }).get(c)!
  const here = new Map<string, ProjectId>() // those that run on this host, by id
  const beside = (p: ProjectId) => [...here.values()].filter((x) => x === p).length
  const files = (s: Session) =>
    mods()
      .filesNow(s)
      .catch(() => null)

  // null: it did not start there.
  const there = (s: Session, h: PeerHost, x: QuickRun, clean: (x: string) => string) =>
    mods()
      .boxQuick(s, h, x)
      .catch((e: Error) => {
        x.signal.throwIfAborted()
        if (isKind(e, 'unknown')) throw e
        if (!isKind(e, 'refused')) away.set(h.machine, true) // its word on this command alone
        console.error(`duckdock hostd: a heavy command on ${h.name}: ${errorHead(e, clean)}`)
        return null
      })

  // The commands that wait for a place, by chat.
  const waits = new Map<SessionId, Map<string, PoolWait>>()
  const waitOf = (id: SessionId) => [...(waits.get(id)?.values() ?? [])][0]
  function setWait(id: SessionId, run: string, w: PoolWait | null) {
    const its = waits.get(id) ?? new Map<string, PoolWait>()
    if (w) its.set(run, w)
    else if (!its.delete(run)) return
    if (its.size) waits.set(id, its)
    else waits.delete(id)
    if (cx.db.has(id)) cx.broadcast('session', cx.must(id))
  }

  // What the choice says for cmd now. asks: the others' rooms too, if the answer can depend on them.
  async function chosen(
    p: {
      project: ProjectId
      cmd: string
      line: string // cmd without its folder
      cls: HeavyClass
      outs?: string[] | undefined // of a build that may leave
      hosts: PeerHost[]
      off?: ReadonlySet<string>
      taken?: boolean // the place here has just gone to another one
    },
    all = false,
  ) {
    const rows = log.rows(p.project, p.cmd),
      rule = commandRule(cx.settings.effective(p.project).sandbox?.commands, p.line),
      need = needOf(rows, rule)
    const { ms, others, fresh } = spotsOf(rows, p.hosts, crowdNow(), beside(p.project), Date.now())
    const spots = others.map((x): PoolSpot => {
      const { name } = p.hosts.find((h) => h.machine === x.id)!
      const k =
        p.cls === 'build' && !p.outs
          ? 'build'
          : rule?.where && (rule.where === 'here' || !rule.where.includes(name))
            ? 'rule'
            : p.off?.has(x.id)
              ? 'unready'
              : away.get(x.id)
                ? 'away'
                : undefined
      return k ? { ...x, off: { k } } : x
    })
    const room = await cx.places.room(),
      home = { id: '', ms, room: p.taken ? { ...room, waiting: Math.max(1, room.waiting) } : room }
    let got = choosePlace(need, home, spots, limits.poolHomeMs, fresh)
    if (all || got.now[0] !== '') {
      const rooms = await Promise.all(
        spots.map(async (x): Promise<PoolSpot> => {
          if (x.off) return x
          const room = await mods().boxRoom(p.hosts.find((h) => h.machine === x.id)!)
          if (room === null) away.set(x.id, true)
          return { ...x, room }
        }),
      )
      got = choosePlace(need, home, rooms, limits.poolHomeMs, fresh)
    }
    // How long the command waits for m to get ready, though it could begin here: half of what m saves it.
    const waitFor = (m: string) => {
      const far = spots.find((x) => x.id === m)?.ms ?? null
      return ms === null || far === null ? 0 : Math.max(0, (ms - far) / 2)
    }
    return { ...got, rows, need, waitFor }
  }

  // What a build leaves, by the project's word (sandbox.commands' out), as paths of the workspace. Only what git ignores
  // whole: another host changes no file of the repository. None: the build stays here.
  async function outsOf(project: ProjectId, line: string, cwd: string, at: string) {
    const out = commandRule(cx.settings.effective(project).sandbox?.commands, line)?.out
    if (!out) return undefined
    for (const x of out) {
      const all = treePath(x) && (await tryGit(cwd, ['check-ignore', '--', x, `${x}/any`]))
      if (!all || (await tryGit(cwd, ['ls-files', '--', x])) !== '') return undefined
    }
    return out.map((x) => (at ? `${at}/${x}` : x))
  }

  // The first place among hosts and here; r null: h had the place first, and could not begin.
  async function firstOf(
    s: Session,
    hosts: PeerHost[],
    x: QuickRun,
    need: PoolNeed | undefined,
    label: { project: string; cmd: string },
    clean: (x: string) => string,
    again: boolean, // with none of hosts ready there are others to try
    ms: number, // no longer for the place here
    after: (m: string) => number, // ms for the place here alone, before m gets the command too
    begun: () => void,
  ): Promise<{ release: () => void } | { h: PeerHost; r: QuickEnd | null }> {
    const ctls = new Map(['', ...hosts.map((h) => h.machine)].map((m) => [m, new AbortController()]))
    let winner: string | undefined
    const claim = (m: string) => {
      if (winner !== undefined) return winner === m
      winner = m
      begun()
      for (const [k, ctl] of ctls) if (k !== m) ctl.abort(new HostError('stale', 'another host took the command'))
      return true
    }
    const signalOf = (m: string) => AbortSignal.any([x.signal, ctls.get(m)!.signal])
    return new Promise((done, no) => {
      const fail = (e: unknown) => {
        claim('failed') // nothing begins after this
        no(e as Error)
      }
      cx.places.reserve(need, label, signalOf(''), ms).then(
        (release) => (claim('') ? done({ release }) : release()),
        (e: unknown) => (winner === undefined || x.signal.aborted) && fail(e),
      )
      for (const h of hosts) {
        const m = h.machine,
          signal = signalOf(m),
          alone = after(m)
        const start = () => there(s, h, { ...x, signal, claim: () => claim(m), stay: !again }, clean)
        ;(alone ? sleep(alone, undefined, { signal }).then(start) : start()).then(
          (r) => (winner === m || (!r && again && claim(m))) && done({ h, r }),
          (e: unknown) => (winner === m || x.signal.aborted) && fail(e),
        )
      }
    })
  }

  return {
    api: {
      async heavyStart(p: Params<'heavy.start'>, c: object): Promise<Result<'heavy.start'>> {
        const asked = Date.now()
        const s = cx.must(mods().caller(p.token)),
          pool = mods().boxPool(s)
        if (!pool) return {}
        const ws = realpathSync(mods().dirOf(mods().liveWs(s.workspace.id))),
          cwd = realpathSync(p.cwd),
          outside = relative(ws, cwd).startsWith('..'),
          root = outside ? await rootOf(ws, cwd) : ws,
          at = relative(root, cwd)
        const cls = heavyClass(p.name, p.args, scriptsAt(cwd, root))
        if (!cls || secretArgs(p.args)) return {}
        const hosts = outside ? [] : pool, // another host gets the workspace's files alone
          clean = (x: string) => cx.redact(x, mods().liveSecrets(s.id))
        const line = clean([p.name, ...p.args].join(' ')),
          cmd = `${at && `${at}: `}${line}`.slice(0, 2000)
        const { runs, ctl } = connOf(c),
          id = crypto.randomUUID(),
          project = s.workspace.projectId,
          label = { project: s.workspace.name, cmd: line.slice(0, 200) },
          outs = cls === 'build' && !outside ? await outsOf(project, line, cwd, at) : undefined
        const off = new Set<string>()
        let until = 0, // the end of its wait for a place here, over all its tries: from the first one elsewhere
          taken = false
        const left = () => Math.max(0, (until ||= Date.now() + limits.poolHomeMs) - Date.now())
        const waited = () => limits.poolHomeMs - left()
        // One wait for all the hosts that are not ready, and a part of the time above.
        const patience = (ms: number) => Math.min(ms, Math.max(0, limits.poolPatienceMs - waited()))
        let release: (() => void) | undefined
        while (!release) {
          const { now, queue, after, why, rows, need, waitFor } = await chosen({
            project,
            cmd,
            line,
            cls,
            outs,
            hosts,
            off,
            taken,
          })
          ctl.signal.throwIfAborted()
          const x: QuickRun = {
            argv: [p.name, ...p.args],
            at,
            env: envThere(p.env, clean),
            merged: !!p.merged,
            signal: ctl.signal,
            cmd: label.cmd,
            ...(need && { need }),
            ...(outs && { outs }),
          }
          const host = (m: string) => hosts.find((h) => h.machine === m)!
          let h: PeerHost | undefined, r: QuickEnd | null
          if (now[0] === '') {
            const got = await cx.places.reserveNow(need, label, ctl.signal)
            if (got) {
              release = got
              // The workspace's next one may go: the host that would end this one first gets ready while it runs.
              const at = why[''],
                slower = hosts.flatMap((h) => {
                  const x = why[h.machine]
                  return x?.k === 'slower' ? [{ h, sec: x.sec }] : []
                }),
                next = slower.sort((a, b) => a.sec - b.sec)[0]?.h
              if (next && at?.k === 'first' && at.sec * 1000 >= WARM_FROM_MS)
                void there(s, next, { ...x, warm: true }, clean).catch(() => {})
              break
            }
            taken = true // others came first: it waits in the line
            continue
          }
          if (now.includes('')) {
            h = host(now[0]!)
            r = await there(s, h, { ...x, patience: patience(waitFor(now[0]!)) }, clean)
          } else {
            setWait(s.id, id, { cmd: label.cmd, why: why['']! })
            try {
              const alone = (m: string) => Math.max(0, (after[m] ?? 0) - waited()),
                rest = [...now.slice(1), ...queue.filter(Boolean)],
                again = !!now.length && rest.some((m) => !alone(m)), // another host than at can take it now
                at = again ? now.slice(0, 1) : [...now, ...queue].filter(Boolean),
                over = () => setWait(s.id, id, null)
              const got = await firstOf(s, at.map(host), x, need, label, clean, again, left(), alone, over)
              if ('release' in got) {
                release = got.release
                break
              }
              ;({ h, r } = got)
            } finally {
              setWait(s.id, id, null)
            }
          }
          if (!r) {
            off.add(h.machine)
            continue
          }
          const { out, err, code, ms, use, lost } = r,
            took = { cores: use?.cores ?? null, memory: use?.memory ?? null },
            gone = ctl.signal.aborted
          const run = { project, session: s.id, cmd, cls, crowd: 1, beside: 0, waited: Date.now() - ms - asked }
          if (!gone) log.put({ ...run, ...took, code: lost ? 1 : code, ms, host: h.machine, changed: null })
          if (lost) console.error(`duckdock hostd: a build on ${h.name}, again here: ${clean(lost)}`)
          // A failure may be that host's own: the program runs here too, unless it fails here as it is.
          if (!gone && !lost && (code === 0 || failsHere(rows, s.id))) {
            const head = heavyHead({ name: line.slice(0, 80), host: h.name, ms: r.ms })
            return { id, there: { head, code: r.code, out, ...(err && { err }) } }
          }
          for (const f of [out, err]) if (f) rmSync(f, { force: true })
          ctl.signal.throwIfAborted()
          release = await cx.places.reserve(need, label, ctl.signal, left())
        }
        const free = release,
          run: Run = {
            ...{ project, session: s.id, cmd, cls, crowd: crowdNow(), beside: beside(project) },
            waited: 0,
            release: () => (here.delete(id), free()),
          }
        here.set(id, project)
        // The wrapper may have gone meanwhile: nobody else gives the place back.
        try {
          ctl.signal.throwIfAborted()
          if (!outside && (cls !== 'build' || outs) && changesOf(log.rows(project, cmd)) !== 0)
            run.files = await files(s)
          ctl.signal.throwIfAborted()
        } catch (e) {
          run.release()
          throw e
        }
        run.waited = Date.now() - asked
        runs.set(id, run)
        return { id }
      },
      async heavyEnd(p: Params<'heavy.end'>, c: object): Promise<Result<'heavy.end'>> {
        const { runs } = connOf(c),
          run = runs.get(p.id)
        if (!run) throw new HostError('absent', 'no such run')
        runs.delete(p.id)
        run.release()
        const { files: was, release: _, ...r } = run,
          now = was ? await files(cx.must(r.session)) : null
        const took = { cores: p.cpu === undefined ? null : p.cpu / Math.max(1, p.ms), memory: null }
        log.put({ ...r, ...took, host: '', ms: p.ms, code: p.code, changed: was && now ? was !== now : null })
        return {}
      },
      async poolExplain(p: Params<'pool.explain'>): Promise<Result<'pool.explain'>> {
        const cwd = realpathSync(p.cwd)
        const under = (dir: string) => existsSync(dir) && !relative(realpathSync(dir), cwd).startsWith('..')
        const w = cx.db.workspaces().find((x) => !x.archivedAt && under(x.dir)),
          own = w ? undefined : cx.db.projects().find((x) => under(x.path)),
          project = w?.projectId ?? own?.id
        if (!project) throw new HostError('absent', 'this folder is in no project of this host')
        const root = realpathSync(w?.dir ?? own!.path),
          sub = relative(root, cwd)
        const [name = '', ...args] = p.command.trim().split(/\s+/),
          cls = heavyClass(name, args, scriptsAt(cwd, root)),
          line = [name, ...args].join(' '),
          cmd = `${sub && `${sub}: `}${line}`
        const open = cx.settings.effective(project).pool !== false
        if (!cls || secretArgs(args) || !open) return { cmd: line, heavy: false, hosts: [] }
        const hosts = cx.pool() ?? [],
          outs = cls === 'build' ? await outsOf(project, line, cwd, sub) : undefined,
          { now, why, need } = await chosen({ project, cmd, line, cls, outs, hosts }, true)
        return {
          cmd: line,
          heavy: true,
          ...(need && { need }),
          hosts: ['', ...hosts.map((h) => h.machine)].map((m) => ({
            host: hosts.find((h) => h.machine === m)?.name ?? '',
            chosen: now[0] === m,
            why: why[m]!,
          })),
        }
      },
      // The wrapper went: the agent's shell was stopped, and what runs elsewhere for it ends.
      heavyClosed(c: object) {
        const its = conns.get(c)
        its?.ctl.abort(new HostError('unknown', 'the command was stopped'))
        for (const r of its?.runs.values() ?? []) r.release()
      },
    },
    poolWait: waitOf,
    heavyProjects: log.projects,
  }
}
