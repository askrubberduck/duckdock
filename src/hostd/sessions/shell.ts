// A chat's shell runs (the `!` shell): their start, output, end and stop, and their text for the next send.
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'

import { capRedacted, redactStream } from '../../lib/redact.ts'
import { Duration } from '../../lib/time.ts'
import { exitOf, killGroup } from '../../node/proc.ts'
import type { AgentEvent, AgentId, Params, ProjectId, Result, Session, SessionId } from '../../protocol.ts'
import type { Live } from './live.ts'
import type { createOutput } from './output.ts'
import type { Ctx, Deps } from './sessions.ts'

// Mutable for tests. keep: output kept per run (tail); prompt: of that, what the next send gives the agent.
export const shellLimits = { timeoutMs: 10 * Duration.Minute, keep: 64 << 10, prompt: 16 << 10, killMs: 5_000 }

// What a chat's shell runs need of createTurns' own closure: its live chats, events and checks.
type Port = Pick<ReturnType<typeof createOutput>, 'liveOut' | 'outEnd'> & {
  lives: Map<SessionId, Live>
  live: (id: SessionId) => Live
  append: (id: SessionId, e: AgentEvent) => unknown
  liveSession: (id: SessionId) => Session
  notReleased: (s: Session) => void
  secretsOf: (a: AgentId, project: ProjectId, o: object) => Record<string, string>
}

export function createShells(cx: Deps, mods: () => Ctx, t: Port) {
  const { db, settings, scripts, redact } = cx
  const { lives, live, append, liveSession, notReleased, secretsOf, liveOut, outEnd } = t

  // session.shell, see protocol.ts.
  function runShell(p: Params<'session.shell'>): Result<'session.shell'> {
    const s = liveSession(p.session)
    notReleased(s)
    const w = mods().liveWs(s.workspace.id)
    const cwd = mods().dirOf(w)
    // The client reads the output, so no secret goes in: the project env less entries using one (as setup gets).
    // The agent's secrets are still redacted, in case one reached the output another way.
    const { env } = settings.scriptEnv(w.projectId, false)
    const secrets = secretsOf(s.agent, w.projectId, db.sessionOpts(s.id))
    const shell = settings.shell(w.projectId)
    const l = live(s.id)
    const id = randomBytes(4).toString('hex')
    const command = redact(p.command, secrets)
    append(s.id, { type: 'shell', id, command })
    const child = spawn(shell, ['-lc', p.command], {
      cwd,
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, ...env },
    })
    const { keep } = shellLimits
    // Redacted as it streams (lib/redact.ts), so only redacted text is ever cut.
    let out = '',
      cut = false,
      failed = ''
    const take = redactStream(
      () => settings.secretLines(secrets),
      (d) => {
        out += d
        if (out.length > 2 * keep) ((out = capRedacted(out, (x) => x, keep, 'tail', '')), (cut = true))
      },
    )
    for (const st of [child.stdout!, child.stderr!])
      st.setEncoding('utf8')
        .on('data', take)
        .on('data', (d: string) => liveOut(s.id, id, d, secrets))
    child.on('error', (e) => (failed = e.message))
    const kill = (sig: NodeJS.Signals) => killGroup(child.pid!, sig)
    const stop = () => {
      kill('SIGTERM')
      setTimeout(() => kill('SIGKILL'), shellLimits.killMs).unref()
    }
    const timer = setTimeout(
      () => (take(`\n[stopped after ${shellLimits.timeoutMs / Duration.Minute} min]\n`), stop()),
      shellLimits.timeoutMs,
    )
    ;(l.shells ??= new Map()).set(id, stop)
    // Recorded as a script's group is: the next start kills it if this hostd dies first (scripts.ts reap).
    const release = child.pid ? scripts.track(child.pid) : () => {}
    const closed = new Promise<number | null>((res) => child.on('close', (code) => res(code)))
    void (child.pid ? exitOf({ pid: child.pid, exited: closed }, true) : closed).then((code) => {
      clearTimeout(timer)
      outEnd(l, id)
      l.shells?.delete(id)
      take(failed && `${failed}\n`, true)
      if (out.length > keep) ((out = capRedacted(out, (x) => x, keep, 'tail', '')), (cut = true))
      if (cx.down) return // a stopping hostd: the next start ends it (and reaps the group, if it outlived the stop)
      release()
      if (!db.has(s.id)) return
      const exitCode = failed ? null : code
      append(s.id, { type: 'shell_end', id, output: out, exitCode, ...(cut && { cut }) })
      ;(l.ran ??= []).push({ command, output: out, exitCode })
    })
    return { id }
  }
  // The shell runs for a send's text, as Claude Code's bash mode gives them.
  const bashText = (ran: NonNullable<Live['ran']>) =>
    ran
      .map((r) => {
        const o = r.output.length > shellLimits.prompt ? `…${r.output.slice(-shellLimits.prompt)}` : r.output
        return `<bash-input>${r.command}</bash-input>\n<bash-stdout>${o}</bash-stdout>${r.exitCode === 0 ? '' : `\n<bash-exit-code>${r.exitCode ?? 'killed'}</bash-exit-code>`}`
      })
      .join('\n')

  const stopShells = (id: SessionId) => lives.get(id)?.shells?.forEach((stop) => stop())
  const shellsOf = (id: SessionId) => lives.get(id)?.shells?.size ?? 0

  return { runShell, bashText, stopShells, shellsOf }
}
