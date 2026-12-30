// What the open workspace's feed moves: a script or a turn ending ticks its reloads, a notification for what the human
// isn't looking at, the workspace's run scripts, and the PRs and tickets of every project.
import { useEffect, type Dispatch, useRef, type SetStateAction } from 'react'

import {
  type Attention,
  callSwitch,
  noteOf,
  noteOfCall,
  switchOf,
  type TermCall,
  watchAttention,
  watchCalls,
} from '../../client/attention.ts'
import { scriptDone } from '../../client/ports/scripts.ts'
import { readTerms } from '../../client/scope.ts'
import { beside, key, loadPrs, rows, state } from '../../client/store.ts'
import { rowWs, taskTrees } from '../../client/task-folder.ts'
import { setTrackers } from '../../client/tickets/links.ts'
import { useListsPoll } from '../../client/use-lists-poll.ts'
import { ttlCache } from '../../lib/cache.ts'
import { Duration } from '../../lib/time.ts'
import type { Project, Session } from '../../protocol.ts'
import type { WsClient } from '../app-types.ts'
import { useScripts } from '../layout/dock.tsx'
import { prefs } from '../prefs.ts'
import { terminals } from '../shared-prefs.ts'
import { invoke } from '../tauri.ts'
import { inView } from '../term/calls.tsx'
import type { WsRow } from './use-workspace.ts'

// Desktop notification for what a chat tells (attention.ts) the human isn't looking at, as
// enabled in app prefs (no-op in a browser).
// The chats whose error it told a moment ago: an automation that failed in one says nothing more (use-watch.ts).
export const toldErrors = ttlCache<true>(Duration.Minute, 100)
function onAttention(host: string, s: Session, kind: Attention) {
  if (!prefs().notify[switchOf(kind)]) return
  const k = key(host, s.id) // on screen: the selected chat, or one beside it (a chat's pane, a child)
  if ((k === state.selected || beside.has(k)) && document.hasFocus()) return
  if (kind === 'error') toldErrors.set(k, true)
  // its key: the chat a click opens, also after an app restart (desktop notes.rs, App's ddNotify)
  invoke('notify', noteOf(host, s, kind))
}

function onCall(pane: string, x: TermCall) {
  if (prefs().notify[callSwitch(x)] && !(inView.has(pane) && document.hasFocus())) invoke('notify', noteOfCall(pane, x))
}

// A run script ending (client scriptDone) while the window is in the background, as enabled in app prefs.
function onScriptExit(u: Parameters<typeof scriptDone>[0]) {
  const done = prefs().notify.script && !document.hasFocus() && scriptDone(u)
  if (done) invoke('notify', { title: done.where, body: done.text })
}

export function useWsEvents({
  client,
  wsKey,
  wsRow,
  runs,
  project,
  tick,
  setTick,
}: {
  client: WsClient
  wsKey: string | null
  wsRow: WsRow | undefined
  runs: WsRow | undefined // whose scripts show: wsRow, or a task's picked repository
  project: Project | undefined
  tick: number
  setTick: Dispatch<SetStateAction<number>>
}) {
  const wsRef = useRef(wsKey)
  wsRef.current = wsKey
  useEffect(() => {
    const off = client.on((u) => {
      if (u.type === 'scriptExit') {
        onScriptExit(u)
        const h = state.hosts.find((x) => x.name === u.host)
        return void (key(u.host, rowWs(h, u.workspace)) === wsRef.current && setTick((n) => n + 1))
      }
      if (u.type !== 'event') return
      const k = key(u.host, u.event.session)
      if (u.event.type !== 'turn_end') return
      const row = rows().find((r) => r.key === k)
      if (row && key(u.host, row.session.workspace.id) === wsRef.current) setTick((n) => n + 1)
    })
    return () => void off()
  }, [])
  useEffect(() => {
    const off = watchAttention(client, onAttention)
    return () => void off()
  }, [])
  useEffect(() => {
    const read = (host: string) => (terminals() ? readTerms(client.call, host) : Promise.resolve([]))
    return watchCalls(client, read, onCall).off as () => void
  }, [])
  // tick also moves on a script exit here, after run/stop, and as the project's trust changes (its file's scripts appear or go)
  useEffect(() => setTick((n) => n + 1), [project?.trustColor, project?.trustMode])
  const wsHost = wsRow?.host.connected ? wsRow.host.name : null
  const scripts = useScripts(
    client,
    wsHost && runs ? { host: wsHost, id: runs.ws.id, running: runs.ws.running } : null,
    tick,
  )
  // PRs and tickets of every connected project (client/use-lists-poll.ts), each 60 s while the window has focus; picking a
  // workspace reads its PRs at once (hostd caches 60 s); the panel's refresh skips that cache.
  const open = wsHost && project ? key(wsHost, project.id) : undefined
  useListsPoll(client, client.tickets.list, true, () => document.hasFocus(), open)
  useEffect(() => {
    if (!wsHost) return
    const repos = wsRow!.ws.mode === 'task' ? taskTrees(wsRow!.host, wsRow!.ws).map((x) => x.w.projectId) : []
    for (const id of project?.git ? [project.id] : repos) void loadPrs(client, wsHost, id)
  }, [wsKey])
  // The trackers' repo map, for the ticket keys that link (client/tickets/links.ts); the Work board sets it again as it reads it.
  useEffect(() => void client.tickets.config().then(setTrackers, () => {}), [])
  return { scripts }
}
