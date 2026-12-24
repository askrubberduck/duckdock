// A workspace's artifacts (workspace.artifacts), one copy for the app and the TUI in the hosts domain
// (artifacts/<workspace>): read as a reader shows it, again on an artifact event or a turn end of a chat there.
import { useEffect } from 'react'

import {
  type ArtifactThread,
  byteType,
  type Params,
  type SessionEvent,
  type Workspace,
  type WorkspaceId,
} from '../protocol.ts'
import { watchEdits } from './changes.ts'
import { notify } from './notices.ts'
import { readHost, readKey, useDomainValue } from './scope.ts'
import { state } from './store.ts'
import type { Client } from './types.ts'

// An artifact's name for the human: its title, else its file's name.
export const artName = (a: { title?: string; path: string }) => a.title ?? a.path.split('/').pop()

// An open file read again as the agent changes it: a text after a tool's result in its workspace (watchEdits, at most
// once a second); a file read whole (a pdf, an image: up to 13 MB of base64) only when a chat there publishes it again.
export function watchFile(client: Client, host: string, ws: string, path: string, stale: () => void) {
  if (!byteType(path)) return watchEdits(client, host, ws, stale)
  return client.on((u) => {
    if (u.type !== 'event' || u.host !== host || u.event.type !== 'artifact' || u.event.path !== path) return
    const s = state.hosts.find((h) => h.name === host)?.sessions.find((x) => x.id === u.event.session)
    if (s?.workspace.id === ws) stale()
  })
}

// A workspace's read in the hosts domain, one copy for both frontends: read as a reader shows it, again when a chat
// there gives one of the events (at most once a second). reading false: the value kept, no reads (a hidden reader).
function useWsRead<K extends 'artifacts' | 'threads'>(
  client: Pick<Client, 'call' | 'on' | 'hosts'>,
  host: string | undefined,
  ws: Workspace | undefined,
  kind: K,
  on: readonly SessionEvent['type'][],
  reading = true,
) {
  const id = host && ws ? ws.id : undefined
  useEffect(() => {
    if (!host || !id || !reading) return
    let timer: ReturnType<typeof setTimeout> | undefined
    const read = () => void readHost(client.call, host, kind, { ws: id }).catch(() => {})
    read()
    const here = (session: string) =>
      client
        .hosts()
        .find((h) => h.name === host)
        ?.sessions.some((s) => s.id === session && s.workspace.id === id)
    const off = client.on((u) => {
      if (u.type !== 'event' || u.host !== host || !on.includes(u.event.type) || !here(u.event.session)) return
      timer ??= setTimeout(() => ((timer = undefined), read()), 1000)
    })
    return () => (off(), clearTimeout(timer))
  }, [host, id, reading])
  return useDomainValue('hosts', (s) => (host && id ? s.by[host]?.reads[readKey(kind, { ws: id })] : undefined))
}

// A workspace's artifacts (workspace.artifacts): again on a publish or a turn's end there.
export const useArtifacts = (client: Pick<Client, 'call' | 'on' | 'hosts'>, host?: string, ws?: Workspace) =>
  useWsRead(client, host, ws, 'artifacts', ['artifact', 'turn_end'])
// Its comment threads (artifact.threads): again on a message (a note's send), a tool's result (an artifact_reply) or a
// turn's end there. The human's own note reads them at once (readThreads).
export const useThreads = (
  client: Pick<Client, 'call' | 'on' | 'hosts'>,
  host?: string,
  ws?: Workspace,
  reading?: boolean,
) => useWsRead(client, host, ws, 'threads', ['user', 'tool_result', 'turn_end'], reading)
// A file as a reader shows it: a pdf or an image whole, as bytes; the rest as text.
export const readFile = (call: Client['call'], host: string, ws: WorkspaceId, path: string) =>
  call(host, 'workspace.read', { id: ws, path, ...(byteType(path) && { as: 'bytes' as const }) })
export const readThreads = (call: Client['call'], host: string, ws: WorkspaceId) =>
  readHost(call, host, 'threads', { ws }).catch(() => {})
// The human's acts on the threads of a file or a page; the threads read again at once (their own note need not wait for
// an event). true: the host took it.
export function threadActs(call: Client['call'], host: string, ws: WorkspaceId, path: string) {
  const said = (r: Promise<unknown>) =>
    r.then(
      () => (void readThreads(call, host, ws), true),
      (e) => (notify(e), false),
    )
  return {
    start: (p: Omit<Params<'artifact.comment'>, 'id' | 'path' | 'thread'>) =>
      said(call(host, 'artifact.comment', { id: ws, path, ...p })),
    note: (thread: string, text: string) => said(call(host, 'artifact.comment', { id: ws, path, thread, text })),
    resolve: (thread: string, open: boolean) => said(call(host, 'artifact.resolve', { thread, open })),
  }
}
// A file's threads: the open ones first, oldest first; and how many are open on each file.
export const threadsOn = (all: ArtifactThread[] | undefined, path: string) =>
  (all ?? [])
    .filter((t) => t.path === path)
    .sort((a, b) => +(a.state === 'resolved') - +(b.state === 'resolved') || a.at - b.at)
export const openThreads = (all: ArtifactThread[] | undefined, path: string) =>
  (all ?? []).filter((t) => t.path === path && t.state === 'open').length
// A thread waits for the agent while the human's note is its last.
export const waitsAgent = (t: ArtifactThread) => t.state === 'open' && t.notes.at(-1)?.by === 'human'
