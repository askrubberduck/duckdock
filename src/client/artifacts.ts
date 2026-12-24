// A workspace's artifacts (workspace.artifacts), one copy for the app and the TUI in the hosts domain
// (artifacts/<workspace>): read as a reader shows it, again on an artifact event or a turn end of a chat there.
import { useEffect } from 'react'

import { t as tr } from '../i18n/index.ts'
import {
  type ArtifactThread,
  byteType,
  type Params,
  type SessionEvent,
  type SessionId,
  type ThreadNote,
  canThread,
  type Workspace,
  type WorkspaceId,
} from '../protocol.ts'
import { watchEdits } from './changes.ts'
import { notify } from './notices.ts'
import { readHost, readKey, scope, useDomainValue } from './scope.ts'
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
    // a chat called into a thread may be of another workspace
    const called = (session: string) =>
      kind === 'threads'
      && !!scope
        .read('hosts')
        .by[host]?.reads[readKey('threads', { ws: id })]?.v?.some(
          (t) => t.session === session || t.chats?.some((c) => c === session),
        )
    const here = (session: string) =>
      called(session)
      || client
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
// The human's note, in the app and the TUI: said, though some of the chats that it calls did not take it.
export const comment = async (call: Client['call'], host: string, p: Params<'artifact.comment'>) => {
  const { missed, id } = await call(host, 'artifact.comment', p)
  if (missed) notify(tr('thread.missed', { why: missed.join('; ') }), 'error')
  return id
}
// The human's acts on the threads of a file or a page; the threads read again at once (their own note need not wait for
// an event). true: the host took it.
export function threadActs(call: Client['call'], host: string, ws: WorkspaceId, path: string) {
  const said = <T>(r: Promise<T>) =>
    r.then(
      (x) => (void readThreads(call, host, ws), x),
      (e) => (notify(e), undefined),
    )
  // the new thread's id; none: refused
  const open = (p: Omit<Params<'artifact.comment'>, 'id' | 'path' | 'thread'>) =>
    said(comment(call, host, { id: ws, path, ...p }))
  return {
    open,
    start: (p: Parameters<typeof open>[0]) => open(p).then(Boolean),
    note: (thread: string, text: string) => said(comment(call, host, { id: ws, path, thread, text })).then(Boolean),
    resolve: (thread: string, open: boolean) => said(call(host, 'artifact.resolve', { thread, open })).then(Boolean),
  }
}
// A file's threads: the open ones first, oldest first; and how many are open on each file.
export const threadsOn = (all: ArtifactThread[] | undefined, path: string) =>
  (all ?? [])
    .filter((t) => t.path === path)
    .sort((a, b) => +(a.state === 'resolved') - +(b.state === 'resolved') || a.at - b.at)
export const openThreads = (all: ArtifactThread[] | undefined, path: string) =>
  (all ?? []).filter((t) => t.path === path && t.state === 'open').length
// The chats that an @<name> in a note calls: of the project of chat id. And a chat's name in a thread.
export const callable = (id: SessionId) => {
  const h = state.hosts.find((x) => x.sessions.some((c) => c.id === id)),
    project = h?.sessions.find((c) => c.id === id)!.workspace.projectId
  return (project && h?.sessions.filter((c) => canThread(c, project))) || []
}
// Who wrote a note: a chat by its name once the thread has more than its own.
export const noteBy = (n: ThreadNote, t: ArtifactThread) => {
  if (n.by === 'human') return tr('thread.you')
  const id = n.session ?? t.session
  if (!t.chats?.length) return tr('thread.agent')
  const c = state.hosts.flatMap((h) => h.sessions).find((x) => x.id === id)
  return c?.handle ? `@${c.handle}` : (c?.title ?? tr('thread.agent'))
}
// A thread waits for the agent while the human's note is its last.
export const waitsAgent = (t: ArtifactThread) => t.state === 'open' && t.notes.at(-1)?.by === 'human'
