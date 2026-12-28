// «Auto» (Session.box auto): each heavy program (heavy-class.ts) that the chat's agent starts is timed, and runs on this
// host or on one of those the human let the chat use, whichever ends first by the journal (heavy-log.ts). The wrapper on
// the agent's PATH asks (heavy-shim.ts, mcp-heavy.ts). Nothing waits for another host: one that is not ready now gets
// ready for the next time (sessions-box.ts boxQuick).
import { realpathSync, rmSync } from 'node:fs'
import { cpus, loadavg } from 'node:os'
import { relative } from 'node:path'

import { ttlCache } from '../cache.ts'
import {
  envTaken,
  HostError,
  heavyHead,
  isKind,
  type Params,
  type PeerHost,
  type Result,
  secretArgs,
  type Session,
} from '../protocol.ts'
import { heavyClass, scriptsAt } from './heavy-class.ts'
import { better, changesOf, failsHere, heavyLog, type HeavyRun } from './heavy-log.ts'
import { errorHead } from './redact.ts'
import type { QuickRun } from './sessions-box.ts'
import type { Ctx, Deps } from './sessions.ts'

// What the command line set for the program (CI=1; mcp-heavy.ts leaves out what its shell had before): neither this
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
const crowdNow = () => Math.max(1, loadavg()[0]! / cpus().length)

export function createSessionHeavy(cx: Deps, mods: () => Ctx) {
  const log = heavyLog(cx.db.raw)
  const away = ttlCache<true>(60_000, Infinity) // a host that did not answer
  type Run = Pick<HeavyRun, 'project' | 'session' | 'cmd' | 'cls' | 'crowd'> & { files?: string | null }
  type Conn = { runs: Map<string, Run>; ctl: AbortController }
  const conns = new WeakMap<object, Conn>() // the wrappers', one a program
  const connOf = (c: object) => conns.get(c) ?? conns.set(c, { runs: new Map(), ctl: new AbortController() }).get(c)!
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
        away.set(h.machine, true)
        console.error(`duckdock hostd: a heavy command on ${h.name}: ${errorHead(e, clean)}`)
        return null
      })

  return {
    api: {
      async heavyStart(p: Params<'heavy.start'>, c: object): Promise<Result<'heavy.start'>> {
        const s = cx.must(mods().caller(p.token)),
          hosts = mods().boxAuto(s)
        if (!hosts) return {}
        const root = realpathSync(mods().dirOf(mods().liveWs(s.workspace.id))),
          cwd = realpathSync(p.cwd),
          at = relative(root, cwd)
        if (at.startsWith('..')) return {}
        const cls = heavyClass(p.name, p.args, scriptsAt(cwd, root))
        if (!cls || secretArgs(p.args)) return {}
        const clean = (x: string) => cx.redact(x, mods().liveSecrets(s.id))
        const line = clean([p.name, ...p.args].join(' ')),
          cmd = `${at && `${at}: `}${line}`.slice(0, 2000)
        const run: Run = { project: s.workspace.projectId, session: s.id, cmd, cls, crowd: crowdNow() }
        const { runs, ctl } = connOf(c),
          id = crypto.randomUUID(),
          rows = log.rows(run.project, cmd)
        const near = cls === 'build' ? [] : hosts.filter((h) => !away.get(h.machine))
        for (const h of better(rows, near, run.crowd, Date.now())) {
          const x = {
            argv: [p.name, ...p.args],
            at,
            env: envThere(p.env, clean),
            merged: !!p.merged,
            signal: ctl.signal,
          }
          const r = await there(s, h, x, clean)
          if (!r) continue
          const { out, err, code, ms, use } = r,
            took = { cores: use?.cores ?? null, memory: use?.memory ?? null },
            gone = ctl.signal.aborted
          if (!gone) log.put({ ...run, ...took, code, ms, host: h.machine, changed: null })
          // A failure may be that host's own: the program runs here too, unless it fails here as it is.
          if (!gone && (r.code === 0 || failsHere(rows, s.id))) {
            const head = heavyHead({ name: line.slice(0, 80), host: h.name, ms: r.ms })
            return { id, there: { head, code: r.code, out, ...(err && { err }) } }
          }
          for (const f of [out, err]) if (f) rmSync(f, { force: true })
          ctl.signal.throwIfAborted()
          break
        }
        if (cls !== 'build' && changesOf(rows) !== 0) run.files = await files(s)
        runs.set(id, { ...run, crowd: crowdNow() })
        return { id }
      },
      async heavyEnd(p: Params<'heavy.end'>, c: object): Promise<Result<'heavy.end'>> {
        const { runs } = connOf(c),
          run = runs.get(p.id)
        if (!run) throw new HostError('absent', 'no such run')
        runs.delete(p.id)
        const { files: was, ...r } = run,
          now = was ? await files(cx.must(r.session)) : null
        const took = { cores: p.cpu === undefined ? null : p.cpu / Math.max(1, p.ms), memory: null }
        log.put({ ...r, ...took, host: '', ms: p.ms, code: p.code, changed: was && now ? was !== now : null })
        return {}
      },
      // The wrapper went: the agent's shell was stopped, and what runs elsewhere for it ends.
      heavyClosed: (c: object) => conns.get(c)?.ctl.abort(new HostError('unknown', 'the command was stopped')),
    },
  }
}
