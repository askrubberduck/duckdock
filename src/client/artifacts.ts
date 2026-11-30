// A workspace's artifacts (workspace.artifacts), one copy for the app and the TUI in the hosts domain
// (artifacts/<workspace>): read as a reader shows it, again on an artifact event or a turn end of a chat there.
import { useEffect } from 'react'

import { byteType, type Workspace } from '../protocol.ts'
import { watchEdits } from './changes.ts'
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

export function useArtifacts(
  client: Pick<Client, 'call' | 'on' | 'hosts'>,
  host: string | undefined,
  ws: Workspace | undefined,
) {
  const id = host && ws ? ws.id : undefined
  useEffect(() => {
    if (!host || !id) return
    const read = () => void readHost(client.call, host, 'artifacts', { ws: id }).catch(() => {})
    read()
    const here = (session: string) =>
      client
        .hosts()
        .find((h) => h.name === host)
        ?.sessions.some((s) => s.id === session && s.workspace.id === id)
    return client.on((u) => {
      if (u.type !== 'event' || u.host !== host) return
      if ((u.event.type === 'artifact' || u.event.type === 'turn_end') && here(u.event.session)) read()
    })
  }, [host, id])
  return useDomainValue('hosts', (s) => (host && id ? s.by[host]?.reads[readKey('artifacts', { ws: id })] : undefined))
}
