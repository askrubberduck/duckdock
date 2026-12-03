// Views (protocol.ts ViewSettings): an agent chat builds files in a directory, then the view's serve shows them on a
// host port. duckdock knows this contract only, nothing of what a view draws. The chat is an adapter of its own, not a
// session: a gate's worktree has no workspace, and a view's chat is not the user's to talk to.
import { type ChildProcess, spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync } from 'node:fs'
import { cp, lstat } from 'node:fs/promises'
import { basename, join } from 'node:path'

import type { AdapterFactory, AgentKind, Notifications, ProjectId, ViewSettings, ViewState } from '../protocol.ts'
import { killGroup } from './proc.ts'
import { capRedacted } from './redact.ts'
import type { Settings } from './settings.ts'

// A repo's directory name, as its worktree and gate dirs start: the leading dots gone (.dotfiles -> dotfiles).
export const repoDir = (path: string) => basename(path).replace(/^\.+/, '')

const viewLimits = { buildMs: 30 * 60_000, listenMs: 20_000, logChars: 2000, rawChars: 64 << 10 }
type Vars = { ticket: string; range: string; stage: ViewState['stage'] }
// child: null while it starts (its port reserved already); stopped: stopped before its child was spawned.
type Serve = { child: ChildProcess | null; port: number; ready: Promise<number>; stopped?: boolean }

// tell: changed, a build in dir started or ended (its workspace's views moved); ended, what a build's owner says of
// its end (server.ts, factory-line.ts), to every client.
export function createViews(
  settings: Settings,
  adapters: (a: AgentKind) => AdapterFactory,
  home: string,
  tell: { changed: (dir: string) => void; ended: (n: Notifications['view']) => void },
) {
  const k = (dir: string, name: string) => `${dir}\n${name}`
  const under = (at: string, dir?: string) => dir === undefined || at.startsWith(`${dir}\n`)
  // under way; stop: ends its chat now (a failure)
  const builds = new Map<string, { p: Promise<ViewState>; stop: () => void; stage: ViewState['stage'] }>()
  const last = new Map<string, ViewState>() // this hostd run's last build in a dir
  const serves = new Map<string, Serve>()
  const of = (project: ProjectId, name: string): ViewSettings => {
    const v = settings.effective(project).views?.[name]
    if (!v) throw new Error(`no view ${name} in this project's settings`)
    return v
  }

  // keep from main (the project's checkout) first, never through a link in dir; then one turn of the view's chat in
  // dir. Never throws.
  function build(project: ProjectId, main: string, dir: string, name: string, vars: Vars) {
    const done = (state: 'ready' | 'failed', log?: string): ViewState => ({
      name,
      state,
      stage: vars.stage,
      ...(log && { log: log.slice(-viewLimits.logChars) }),
    })
    let end: (ok: boolean) => void = () => {},
      stopped = false,
      out = ''
    const stop = () => ((stopped = true), (out += 'stopped: its directory went away\n'), end(false))
    const p = (async () => {
      let secrets: Record<string, string> = {}
      try {
        const v = of(project, name)
        if (v.keep && dir !== main && existsSync(join(main, v.keep))) {
          if ((await lstat(join(dir, v.keep)).catch(() => null))?.isSymbolicLink())
            throw new Error(`keep: ${v.keep} is a link in the view's directory`)
          await cp(join(main, v.keep), join(dir, v.keep), { recursive: true, verbatimSymlinks: true })
        }
        if (stopped) return done('failed', out)
        const agent = v.agent ?? 'claude',
          s = settings.spawn(agent, project, { ...(v.model && { model: v.model }) })
        secrets = s.secrets
        const prompt = v.prompt
          .replaceAll('{ticket}', vars.ticket)
          .replaceAll('{range}', vars.range)
          .replaceAll('{stage}', vars.stage)
        let failed = false
        const ended = new Promise<boolean>((r) => (end = r))
        const a = await adapters(agent)({
          cwd: dir,
          permission: 'bypass',
          env: s.env,
          binary: s.binary,
          model: s.model,
          effort: s.effort,
          instructions: s.instructions,
          trusted: s.trusted,
          beforeTool: async () => {},
          emit: (e) => {
            if (e.type === 'assistant_text' && !e.parent) out += `${e.text}\n` // a sub-agent's is not the view's
            else if (e.type === 'error') ((out += `${e.message}\n`), (failed = true))
            else if (e.type === 'exit') ((out += `${e.message}\n`), end(false))
            else if (e.type === 'turn_complete') end(!failed)
          },
        })
        const timer = setTimeout(
          () => ((out += `timed out after ${viewLimits.buildMs / 60_000} min\n`), end(false)),
          viewLimits.buildMs,
        )
        if (!stopped) void a.send(prompt)
        const ok = !stopped && (await ended)
        clearTimeout(timer)
        await a.stop().catch(() => {})
        return done(
          ok ? 'ready' : 'failed',
          ok ? undefined : settings.redact(out.trim(), secrets) || "the view's chat failed",
        )
      } catch (e) {
        return done('failed', settings.redact(`${out}${(e as Error).message}`, secrets))
      }
    })()
    return { p, stop }
  }

  // A free port of the OS's.
  const freePort = () => {
    const l = Bun.listen({ hostname: '127.0.0.1', port: 0, socket: { data() {} } }),
      p = l.port
    l.stop(true)
    return p
  }
  const listening = (port: number) =>
    Bun.connect({ hostname: '127.0.0.1', port, socket: { data() {} } }).then(
      (s) => (s.end(), true),
      () => false,
    )
  const alive = (c: ChildProcess) => c.exitCode === null && c.signalCode === null
  const kill = (c: ChildProcess) => killGroup(c.pid!, 'SIGTERM')
  // Listening: its own child alive and its port answering.
  async function listen(
    name: string,
    child: ChildProcess,
    port: number,
    out: () => string,
    secrets: Record<string, string>,
  ) {
    for (const t = Date.now(); Date.now() - t < viewLimits.listenMs; await Bun.sleep(100)) {
      if (!alive(child))
        throw new Error(
          `${name}: serve exited: ${capRedacted(out().trim(), (s) => settings.redact(s, secrets), viewLimits.logChars, 'tail')}`,
        )
      if ((await listening(port)) && alive(child)) return port
    }
    kill(child)
    throw new Error(`${name}: serve did not listen on ${port} within ${viewLimits.listenMs / 1000} s`)
  }

  const state = (dir: string, name: string): ViewState | undefined => {
    const b = builds.get(k(dir, name))
    return b ? { name, state: 'building', stage: b.stage } : last.get(k(dir, name))
  }
  return {
    state,
    // Each view's in dir: its build under way, else its last.
    inDir: (dir: string) =>
      [...new Set([...builds.keys(), ...last.keys()])]
        .filter((at) => under(at, dir))
        .map((at) => state(dir, at.slice(dir.length + 1))!),
    ended: tell.ended,
    // A gate's worktree's directory, made empty under DUCKDOCK_HOME ($TMPDIR is cleaned under a long-lived one). Named
    // gate-<project dir>-XXXXXX, the project's worktree dir name (sessions.ts), so the usage scanner can map it.
    gateDir: (project: string) => (
      mkdirSync(join(home, 'views'), { recursive: true }),
      mkdtempSync(join(home, 'views', `gate-${repoDir(project)}-`))
    ),
    // A build under way in dir is joined. onStart: it started (not joined).
    run(
      project: ProjectId,
      main: string,
      dir: string,
      name: string,
      vars: Vars,
      onStart?: () => void,
    ): Promise<ViewState> {
      of(project, name)
      const at = k(dir, name),
        going = builds.get(at)
      if (going) return going.p
      const b = build(project, main, dir, name, vars)
      const changed = () => {
        try {
          tell.changed(dir)
        } catch {} // its database closed meanwhile (a shutdown): the build's end stands
      }
      const p = b.p.then((s) => (last.set(at, s), builds.delete(at), changed(), s)) // b.p never throws
      builds.set(at, { p, stop: b.stop, stage: vars.stage })
      onStart?.()
      changed()
      return p
    },
    // Its serve in dir, started unless its own runs or starts (that one is joined); answers once it listens. Its port
    // is reserved before any await, so serves started together never share one. want: a port asked for (a workspace's
    // last), taken only while no other serve of ours holds it and nothing else listens there.
    serve(project: ProjectId, dir: string, name: string, want?: number): Promise<number> {
      const at = k(dir, name),
        was = serves.get(at)
      if (was && (!was.child || alive(was.child))) return was.ready
      const v = of(project, name),
        se = settings.scriptEnv(project, true)
      const taken = (p: number) => [...serves.values()].some((x) => x.port === p && (!x.child || alive(x.child)))
      const free = () => {
        let p = freePort()
        while (taken(p)) p = freePort()
        return p
      }
      const me: Serve = {
        child: null,
        port: want !== undefined && !taken(want) ? want : free(),
        ready: Promise.resolve(0),
      }
      serves.set(at, me)
      me.ready = (async () => {
        if (me.port === want && (await listening(want))) me.port = free() // a user's server there
        if (me.stopped) throw new Error(`${name}: stopped`)
        const shell = settings.shell(project)
        const child = spawn(shell, ['-lc', v.serve.replaceAll('$PORT', String(me.port))], {
          cwd: dir,
          env: { ...process.env, ...se.env, PORT: String(me.port) },
          detached: true,
          stdio: ['ignore', 'pipe', 'pipe'],
        })
        let out = ''
        for (const x of [child.stdout!, child.stderr!])
          x.on('data', (d: Buffer) => (out = (out + d).slice(-viewLimits.rawChars)))
        child.on('error', (e) => (out += e.message))
        me.child = child
        return listen(name, child, me.port, () => out, se.secrets)
      })().catch((e) => {
        if (serves.get(at) === me) serves.delete(at)
        throw e
      })
      return me.ready
    },
    // Builds and serves in dir (all without one) stopped: a build's chat, a serve's process group.
    stop(dir?: string) {
      for (const at of last.keys()) if (under(at, dir)) last.delete(at) // a new workspace in dir starts with none
      for (const [at, b] of builds) if (under(at, dir)) b.stop()
      for (const [at, s] of serves)
        if (under(at, dir)) (s.child ? kill(s.child) : (s.stopped = true), serves.delete(at))
    },
    // Those whose directory is gone (a workspace archived or removed).
    stopGone() {
      for (const at of [...builds.keys(), ...serves.keys(), ...last.keys()]) {
        const dir = at.slice(0, at.lastIndexOf('\n'))
        if (!existsSync(dir)) this.stop(dir)
      }
    },
  }
}
export type Views = ReturnType<typeof createViews>
