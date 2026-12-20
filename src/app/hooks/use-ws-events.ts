// What the open workspace's feed moves: a script or a turn ending ticks its reloads, a notification for what the human
// isn't looking at, the workspace's run scripts, and the PRs and tickets of every project.
import { useEffect, useRef, type Dispatch, type RefObject, type SetStateAction } from 'react'

import { type Attention, noteOf, watchAttention } from '../../client/attention.ts'
import { beside, key, loadPrs, rows, state, wsLabel, type Key } from '../../client/store.ts'
import { setTicketRepos } from '../../client/ticket-links.ts'
import { useListsPoll } from '../../client/use-lists-poll.ts'
import type { Project, Session } from '../../protocol.ts'
import type { WsClient } from '../app-types.ts'
import { scriptDone, useScripts } from '../dock.tsx'
import { prefs } from '../prefs.ts'
import { invoke } from '../tauri.ts'
import type { WsRow } from './use-workspace.ts'

// Desktop notification for what a chat tells (attention.ts) the human isn't looking at, as
// enabled in app prefs (no-op in a browser).
function onAttention(host: string, s: Session, kind: Attention) {
  // a question and another chat's message (it waits for Deliver) go by the approvals' switch
  if (!prefs().notify[kind === 'question' || kind === 'message' ? 'approval' : kind]) return
  const k = key(host, s.id) // on screen: the selected chat, or one beside it (a chat's pane, a child)
  if ((k === state.selected || beside.has(k)) && document.hasFocus()) return
  // its key: the chat a click opens, also after an app restart (desktop notes.rs, App's ddNotify)
  invoke('notify', noteOf(host, s, kind))
}

// A run script ending (dock.tsx scriptDone) while the window is in the background: its title where known (the selected
// workspace's scripts), else its name.
function onScriptExit(u: Parameters<typeof scriptDone>[0] & { host: string; workspace: string }, title: string) {
  const body = scriptDone(u, title)
  if (!body || document.hasFocus()) return
  const w = state.hosts.find((h) => h.name === u.host)?.workspaces.find((x) => x.id === u.workspace)
  invoke('notify', { title: `${w ? wsLabel(w) : u.workspace} · ${u.host}`, body })
}

export function useWsEvents({
  client,
  wsRef,
  wsKey,
  wsRow,
  project,
  tick,
  setTick,
  setNoted,
}: {
  client: WsClient
  wsRef: RefObject<string | null>
  wsKey: string | null
  wsRow: WsRow | undefined
  project: Project | undefined
  tick: number
  setTick: Dispatch<SetStateAction<number>>
  setNoted: Dispatch<SetStateAction<Key | null>>
}) {
  useEffect(() => {
    const off = client.on((u) => {
      if (u.type === 'scriptExit') {
        const mine = key(u.host, u.workspace) === wsRef.current,
          s = mine ? scriptsRef.current.find((x) => x.name === u.name) : undefined
        onScriptExit(u, s?.title ?? u.name)
        return void (mine && setTick((n) => n + 1))
      }
      if (u.type !== 'event') return
      const k = key(u.host, u.event.session)
      if (u.event.type === 'turn_start') return setNoted((x) => (x === k ? null : x)) // the turn that runs the new model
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
  // tick also moves on a script exit here, after run/stop, and as the project's trust changes (its file's scripts appear or go)
  useEffect(() => setTick((n) => n + 1), [project?.trustColor, project?.trustMode])
  const wsHost = wsRow?.host.connected ? wsRow.host.name : null
  const scripts = useScripts(
    client,
    wsHost && wsRow ? { host: wsHost, id: wsRow.ws.id, running: wsRow.ws.running } : null,
    tick,
  )
  const scriptsRef = useRef(scripts)
  scriptsRef.current = scripts
  // PRs and tickets of every connected project (client/use-lists-poll.ts), each 60 s while the window has focus; picking a
  // workspace reads its PRs at once (hostd caches 60 s); the panel's refresh skips that cache.
  const open = wsHost && project ? key(wsHost, project.id) : undefined
  useListsPoll(client, client.tickets.list, true, () => document.hasFocus(), open)
  useEffect(() => void (wsHost && project?.git && loadPrs(client, wsHost, project.id)), [wsKey])
  // The trackers' repo map, for the ticket keys that link (ticket-links.ts); the Work board sets it again as it reads it.
  useEffect(
    () =>
      void client.tickets.config().then(
        (v) => setTicketRepos(v.repos),
        () => {},
      ),
    [],
  )
  return { scripts }
}
