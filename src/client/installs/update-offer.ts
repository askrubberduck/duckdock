// The newer duckdock's offer, bottom right (app toasts.tsx updateToast, TUI screen/update.tsx): install now, or wait
// for the chats to go quiet. Kept by this window's process only: closed, the wait is gone and the next start offers again.
import { t } from '../../i18n/index.ts'
import { SITE } from '../../lib/product.ts'
import { atWork } from '../../protocol.ts'
import { changed, state } from '../store.ts'
import type { HostState, SelfUpdate } from '../types.ts'

// The chats at work (protocol.ts atWork) of the connected hosts. A chat waiting on the human is not, unless a restart
// would cut it: its question or approval waits again after the update.
export const busyChats = (hosts: HostState[] = state.hosts) =>
  hosts.flatMap((h) => (h.connected ? h.sessions.filter(atWork).map((session) => ({ host: h.name, session })) : []))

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
type Offer = { latest: string; chats: ReturnType<typeof busyChats> } & (
  | { k: 'hand'; dmg?: string }
  | { k: 'now' | 'busy' | 'wait'; brew: 'cask' | 'formula' }
)
export function offerOf(u: SelfUpdate | null | undefined, remote: boolean, hosts = state.hosts): Offer | null {
  if (!u || offer.hidden === u.latest) return null
  const { latest, brew } = u,
    chats = busyChats(hosts)
  if (!brew || remote) return { k: 'hand', latest, chats, dmg: remote ? undefined : u.dmg }
  return { k: offer.waiting === latest ? 'wait' : chats.length ? 'busy' : 'now', latest, brew, chats }
}

// The update by hand (not by brew, a paired device): the command the toast's Copy takes, and its line. With a dmg the
// toast has Download instead.
export const HAND_CMD = 'brew update && brew upgrade duckdock'
export const byHand = ({ latest: version, dmg }: Pick<SelfUpdate, 'latest' | 'dmg'>) =>
  dmg ? t('selfUpdate.byDmg', { version }) : t('selfUpdate.byHand', { version, cmd: HAND_CMD })
// The version's notes on the site's changelog, by its anchor.
export const notesUrl = (version: string) => `${SITE}/changelog#v${version.split('+')[0]}`
