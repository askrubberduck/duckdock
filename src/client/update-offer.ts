// The newer duckdock's offer, bottom right (app footer.tsx updateToast, TUI screen/update.tsx): install now, or wait
// for the chats to go quiet. Kept by this window's process only: closed, the wait is gone and the next start offers again.
import { midTurn, type Session } from '../protocol.ts'
import { changed, state } from './store.ts'
import type { HostState, SelfUpdate } from './types.ts'

// A chat at work: mid-turn, or holding background work. conn.ts replaces an outdated hostd only when none is.
export const busy = (s: Session) => midTurn(s.status) || !!s.bg
// The working chats of the connected hosts.
export const busyChats = (hosts: HostState[] = state.hosts) =>
  hosts.flatMap((h) => (h.connected ? h.sessions.filter(busy).map((session) => ({ host: h.name, session })) : []))

// hidden: the version dismissed (×) or taken; waiting: the version to install once no chat works.
export const offer = { hidden: null as string | null, waiting: null as string | null }
export const hide = (v: string) => (Object.assign(offer, { hidden: v, waiting: null }), changed())
export const wait = (v: string) => ((offer.waiting = v), changed())
export const unwait = () => ((offer.waiting = null), changed())
// The waited version once no chat works, taken (hidden): each frontend installs what it returns, once.
export function due(hosts: HostState[] = state.hosts) {
  const v = offer.waiting
  if (!v || busyChats(hosts).length) return null
  hide(v)
  return v
}

// What the offer shows for a newer duckdock: none (no update, or this version hidden); 'hand' (not by brew, or a paired
// device: what to do, by hand); else 'wait' (waiting for quiet), 'busy' (chats at work: offer the wait) or 'now'.
export type Offer = { latest: string; chats: ReturnType<typeof busyChats> } & (
  | { k: 'hand' }
  | { k: 'now' | 'busy' | 'wait'; brew: 'cask' | 'formula' }
)
export function offerOf(u: SelfUpdate | null | undefined, remote: boolean, hosts = state.hosts): Offer | null {
  if (!u || offer.hidden === u.latest) return null
  const { latest, brew } = u,
    chats = busyChats(hosts)
  if (!brew || remote) return { k: 'hand', latest, chats }
  return { k: offer.waiting === latest ? 'wait' : chats.length ? 'busy' : 'now', latest, brew, chats }
}
