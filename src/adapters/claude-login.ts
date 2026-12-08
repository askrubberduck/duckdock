// claude's sign-in as hostd runs it: `claude auth login` in a pseudo-terminal, its code page. The CLI prints that page
// ("If the browser didn't open, visit:", an OSC 8 link) and waits at "Paste code here if prompted >"; the code the page
// shows goes back through send. No localhost callback: the page works from any machine. BROWSER=true opens nothing on
// the host. A wrong code prints "Couldn't log in: <why>" and still exits 0, so the end is read from the output and
// `claude auth status`. Both run without ANTHROPIC_API_KEY, as hostd's status check does: a key would read as a login.
import { claudeAuthStatus } from '../external-auth-schema.ts'
import { killGroup, runFile, which } from '../hostd/proc.ts'
import type { AgentLogin } from '../protocol.ts'
import { parse } from '../settings-schema.ts'

const LINK = /\x1b\]8;;(https:\/\/[^\x07\x1b]+)/ // the OSC 8 target
const PRINTED = /https:\/\/\S+/
const FAILED = /Couldn't log in: (.+)/
const URL_MS = 30_000

export const login: AgentLogin = async (o, _how, ways) => {
  // claude.ts claudeExe's lookup; not imported: claude.ts imports this module (a cycle)
  const exe = o.binary ?? which('claude', o.env?.PATH)
  if (!exe) throw new Error('claude executable not found on PATH')
  const { ANTHROPIC_API_KEY: _, ...env }: Record<string, string | undefined> = {
    ...process.env,
    ...o.env,
    BROWSER: 'true',
  }
  let raw = ''
  const page = Promise.withResolvers<string>()
  const dec = new TextDecoder()
  const eof = Promise.withResolvers<void>()
  const p = Bun.spawn(
    [exe, 'auth', 'login', ...(ways?.console ? ['--console'] : []), ...(ways?.sso ? ['--sso'] : [])],
    {
      cwd: o.cwd,
      env,
      detached: true,
      terminal: {
        cols: 1000, // a long URL on one line
        rows: 40,
        data(_, d) {
          raw = (raw + dec.decode(d, { stream: true })).slice(-65_536)
          const url = LINK.exec(raw)?.[1] ?? PRINTED.exec(Bun.stripANSI(raw).split('visit:')[1] ?? '')?.[0]
          if (url) page.resolve(url)
        },
        exit: () => eof.resolve(),
      },
    },
  )
  const text = () => Bun.stripANSI(raw).replaceAll('\r', '')
  const tail = () =>
    text()
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('Paste code')) // its line echoes the code
      .at(-1) ?? ''
  let cancelled = false
  const stop = () => killGroup(p.pid, 'SIGTERM', () => p.kill())
  const done = p.exited.then(async (rc) => {
    // its last output: the pty's end, or a moment when a child it left holds the pty (host-ops.ts execPty)
    await Promise.race([eof.promise, Bun.sleep(200)])
    p.terminal?.close()
    if (cancelled) return { ok: false, error: 'cancelled' }
    const failed = FAILED.exec(text())?.[1]?.trim()
    if (failed || rc !== 0) return { ok: false, error: failed || tail() || `claude exited ${rc}` }
    try {
      const r = await runFile([exe, 'auth', 'status', '--json'], {
        cwd: o.cwd,
        env: { ...env, ANTHROPIC_API_KEY: undefined },
        timeoutMs: 15_000,
      })
      if (parse(claudeAuthStatus, JSON.parse(r.stdout), 'claude auth status').loggedIn) return { ok: true }
    } catch {}
    return { ok: false, error: tail() || 'claude auth status says signed out' }
  })
  const timer = setTimeout(() => page.reject(new Error('claude auth login printed no sign-in page')), URL_MS)
  void p.exited.then(() => page.reject(new Error(tail() || 'claude auth login exited')))
  try {
    const url = await page.promise
    return {
      url,
      done,
      cancel: () => ((cancelled = true), stop()),
      send: (code) => void p.terminal?.write(`${code.trim()}\r`),
    }
  } catch (e) {
    stop()
    throw e
  } finally {
    clearTimeout(timer)
  }
}
