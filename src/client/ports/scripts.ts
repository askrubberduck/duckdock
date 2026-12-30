// A workspace's run scripts (script.list), one copy for the app and the TUI in the hosts domain (scripts/<workspace>).
// Each reader reads it again on its own cues; all of them show the last answer.
import { useEffect, useRef, useState } from 'react'

import { t } from '../../i18n/index.ts'
import type { Notifications, WorkspaceId } from '../../protocol.ts'
import { tail } from '../format.ts'
import { notify } from '../notices.ts'
import { report, readHost, readKey, scope, useDomainValue } from '../scope.ts'
import { type Client, wsLabel } from '../types.ts'
import { portUrl } from './ports.ts'

export const readScripts = (call: Client['call'], host: string, ws: WorkspaceId) =>
  readHost(call, host, 'scripts', { ws })
export const useScriptList = (host: string | undefined, ws: WorkspaceId | undefined) =>
  useDomainValue('hosts', (s) => (host && ws ? s.by[host]?.reads[readKey('scripts', { ws })] : undefined))

// A count that moves as hostd's count of a workspace's running run scripts (Workspace.running) grows: one started,
// here or elsewhere. Another workspace (k) starts over. A drop is no cue: each exit and stop sends its scriptExit, and
// the readers re-list on it.
export function useStarts(k: string, running = 0) {
  const at = useRef({ k, running, n: 0 }),
    r = at.current
  if (r.k !== k || r.running !== running) at.current = { k, running, n: r.n + +(r.k === k && running > r.running) }
  return at.current.n
}

// The notification for a run script that ended after 10 s or more: where it ran and what to say, with the script's
// title where its list was read; none for setup, teardown or a stopped one (code null).
export function scriptDone(u: { host: string } & Notifications['scriptExit']) {
  if (
    u.code === null
    || u.name === 'setup'
    || u.name === 'teardown'
    || u.startedAt === undefined
    || u.endedAt === undefined
    || u.endedAt - u.startedAt < 10_000
  )
    return null
  const h = scope.read('hosts').by[u.host],
    w = h?.host?.workspaces.find((x) => x.id === u.workspace),
    title = h?.reads[readKey('scripts', { ws: u.workspace })]?.v?.find((s) => s.name === u.name)?.title ?? u.name
  return {
    where: `${w ? wsLabel(w) : u.workspace} · ${u.host}`,
    text: u.code === 0 ? t('script.done', { title }) : t('script.doneFailed', { title, code: u.code }),
  }
}

const same = (s: string) => s
// A workspace's script logs by name, empty again for another workspace. A streamed chunk appends; a script.log read
// of each name in read replaces what streamed in before it (one socket keeps order, so later chunks append to it).
// Each keeps its last lines (tail). The reads go after delay, again as again changes, and not when read changes first.
// clean: each frontend's cleanup of the text (the TUI strips ANSI; the app's xterm renders it).
export function useScriptLogs(
  client: Pick<Client, 'call' | 'on'>,
  host: string | undefined,
  ws: WorkspaceId | undefined,
  read: string[],
  { again, delay = 0, clean = same }: { again?: unknown; delay?: number; clean?: (s: string) => string } = {},
) {
  const [logs, setLogs] = useState<Record<string, string>>({})
  useEffect(() => {
    setLogs({})
    if (!host || !ws) return
    return client.on((u) => {
      if (u.type === 'script' && u.host === host && u.workspace === ws)
        setLogs((l) => ({ ...l, [u.name]: tail((l[u.name] ?? '') + clean(u.chunk)) }))
    })
  }, [host, ws])
  const names = read.join('\0')
  useEffect(() => {
    if (!host || !ws || !read.length) return
    let live = true
    const go = () => {
      for (const name of read)
        client.call(host, 'script.log', { workspace: ws, name }).then(
          (r) => live && setLogs((l) => ({ ...l, [name]: tail(clean(r.text)) })),
          () => {},
        )
    }
    const timer = delay ? setTimeout(go, delay) : void go()
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [host, ws, names, again])
  return logs
}

// A toast for each heard port; open: the link as this frontend opens a host's.
export function useScriptPorts(open: (url: string, host: string) => void) {
  const heard = useDomainValue('scriptPorts', (s) => s.heard)
  useEffect(() => {
    if (!heard.length) return
    for (const x of heard)
      notify(t('ports.listening', { name: x.name, port: x.port.port }), 'ok', {
        act: { label: t('ports.open'), run: () => open(portUrl(x.port), x.host) },
      })
    scope.emit('scriptPorts.said', { n: heard.length }).catch(report)
  }, [heard])
}
