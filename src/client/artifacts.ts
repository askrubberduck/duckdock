// A workspace's artifacts (workspace.artifacts), one copy for the app and the TUI in the hosts domain
// (artifacts/<workspace>): read as a reader shows it, again on an artifact event or a turn end of a chat there.
import { useEffect } from 'react'

import type { Workspace } from '../protocol.ts'
import { readHost, readKey, useDomainValue } from './scope.ts'
import type { Client } from './types.ts'

// An artifact's name for the human: its title, else its file's name.
export const artName = (a: { title?: string; path: string }) => a.title ?? a.path.split('/').pop()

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
