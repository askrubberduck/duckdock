// A workspace's scripts: one "dev" run script that prints a line a second, "test" that ends by itself, and the setup.
import { outlives, programStatus } from '../../protocol.ts'
import type { ProgramStatus, Workspace, WorkspaceId } from '../../protocol.ts'
import type { Deps, Handlers } from './index.ts'
import { notArchived, type Rows } from './workspaces-core.ts'

const RUN = [
  { name: 'dev', title: 'Dev server', command: 'bun run dev', default: true },
  { name: 'test', command: 'bun test', default: false },
]
const keyOf = (host: string, workspace: string, name: string) => `${host}/${workspace}/${name}`

export function createScripts(cx: Deps, { wsRow }: Rows) {
  const { ws, emit } = cx
  // each by keyOf
  const logs = new Map<string, string>()
  const running = new Map<string, Timer>()
  const exits = new Map<string, number | null>()
  const times = new Map<string, { startedAt: number; endedAt?: number }>()
  // Its OSC 7501 reports out of the log, into Workspace.scriptStatus, as hostd reads them (protocol/osc-status.ts).
  const readers = new Map<string, ReturnType<typeof programStatus>>()
  const said = (host: string, workspace: WorkspaceId, name: string, st: ProgramStatus | null) => {
    const w = ws(host, workspace),
      all = { ...w.scriptStatus }
    if (st) all[name] = st
    else delete all[name]
    if (Object.keys(all).length) w.scriptStatus = all
    else delete w.scriptStatus
    wsRow(host, w)
  }
  const ended = (host: string, workspace: WorkspaceId, name: string) => {
    const st = ws(host, workspace).scriptStatus?.[name]
    if (st && !outlives(st)) said(host, workspace, name, null)
  }
  const scriptOut = (host: string, workspace: WorkspaceId, name: string, raw: string, delay = 0) =>
    setTimeout(() => {
      const k = keyOf(host, workspace, name)
      if (!readers.has(k)) readers.set(k, programStatus())
      const { text: chunk, status } = readers.get(k)!(raw)
      if (status !== undefined) said(host, workspace, name, status)
      logs.set(k, (logs.get(k) ?? '') + chunk)
      emit({ type: 'script', host, workspace, name, chunk })
    }, delay)
  // Workspace.running, as hostd keeps it
  const counted = (host: string, workspace: WorkspaceId) => {
    const w = ws(host, workspace),
      n = [...running.keys()].filter((k) => k.startsWith(`${host}/${workspace}/`)).length
    if (n) w.running = n
    else delete w.running
    wsRow(host, w)
  }
  const end = (host: string, workspace: WorkspaceId, name: string, code: number | null) => {
    const k = keyOf(host, workspace, name)
    if (!running.has(k)) return
    clearInterval(running.get(k))
    running.delete(k)
    exits.set(k, code)
    times.get(k)!.endedAt = Date.now()
    ended(host, workspace, name)
    counted(host, workspace)
    emit({ type: 'scriptExit', host, workspace, name, code, ...times.get(k) })
  }
  // Every run of a workspace ended, as its archive does.
  const stopAll = (host: string, w: Workspace) => RUN.forEach((r) => end(host, w.id, r.name, null))
  // A new worktree's setup.
  const setup = (host: string, w: Workspace) => {
    w.setup = { state: 'running' }
    scriptOut(host, w.id, 'setup', '$ bun install\n', 300)
    scriptOut(host, w.id, 'setup', 'installed 42 packages\n', 1200)
    setTimeout(() => {
      w.setup = { state: 'ok', code: 0 }
      emit({ type: 'scriptExit', host, workspace: w.id, name: 'setup', code: 0 })
      wsRow(host, w)
    }, 1500)
  }
  const api = {
    // the dev script listens on its workspace's port, as hostd sees it (hostd/ports.ts)
    'host.ports': (host) => ({
      ports: [...running.keys()].flatMap((k, i) => {
        const [h, id, name] = k.split('/')
        const w = h === host && name === 'dev' ? cx.H(host).workspaces.find((x) => x.id === id) : undefined
        return w?.port === undefined
          ? []
          : [{ workspace: w.id, port: w.port, name: 'node', pid: 6000 + i, script: name }]
      }),
    }),
    'script.run': (host, p) => {
      const w = ws(host, p.workspace)
      notArchived(w)
      const name = p.name ?? 'dev'
      const s = RUN.find((r) => r.name === name)
      if (!s) throw new Error(`no run script ${name}`)
      end(host, w.id, name, null)
      const k = keyOf(host, w.id, name)
      logs.set(k, '')
      readers.delete(k)
      if (w.scriptStatus?.[name]) said(host, w.id, name, null) // a run's status is its own
      times.set(k, { startedAt: Date.now() })
      let n = 0
      // dev says it works (OSC 7501), as a program that knows the protocol would
      scriptOut(host, w.id, name, `$ ${s.command}\n${name === 'dev' ? '\x1b]7501;state=working:app=bun\x07' : ''}`)
      running.set(
        k,
        setInterval(() => {
          if (name === 'dev')
            return scriptOut(host, w.id, name, `\x1b[32mlistening\x1b[0m on http://localhost:${w.port} (tick ${++n})\n`)
          scriptOut(host, w.id, name, '\x1b[1m3 pass\x1b[0m, 0 fail\n')
          end(host, w.id, name, 0)
        }, 1000),
      )
      counted(host, w.id)
      return { ...s, running: true, ...times.get(k) }
    },
    'script.stop': (host, p) => (ws(host, p.workspace), end(host, p.workspace, p.name, null), {}),
    'script.list': (host, p) => {
      const w = ws(host, p.workspace)
      return {
        run: RUN.map((s) => {
          const k = keyOf(host, w.id, s.name)
          return { ...s, running: running.has(k), ...(exits.has(k) && { code: exits.get(k) }), ...times.get(k) }
        }),
      }
    },
    'script.log': (host, p) => {
      const w = ws(host, p.workspace)
      const name = p.name ?? 'setup'
      const fallback =
        name === 'setup' && w.setup?.state === 'failed' ? '$ bun install\nerror: lockfile out of date\n' : ''
      return { text: logs.get(keyOf(host, w.id, name)) ?? fallback, truncated: false }
    },
  } satisfies Partial<Handlers>
  return { api, stopAll, setup }
}
