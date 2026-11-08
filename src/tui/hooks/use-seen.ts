import { useEffect } from 'react'

import { see } from '../../client/store.ts'
import { type Away } from './use-away.ts'
import { type Nav } from './use-nav.ts'

// The chat being read: the one on screen, seen at once or after a glance.
const SEE_DELAY = 1500
type SeenModel = Pick<Nav, 'cur' | 'focus' | 'pop' | 'view'> & Pick<Away, 'away'>
export function useSeen(m: SeenModel) {
  const { away, cur, focus, pop, view } = m
  // The transcript on screen is the chat being read (see; not under a popup, another view or a native session:
  // replies then stay unread), and scrolling to its top asks for the page before. Reaching the top does, not
  // staying there.
  // ponytail: polls; the scrollbox emits no scroll event.
  const shownChat = view === 'chats' && cur && !pop && !away ? cur.key : undefined
  // Arrowing through the workspaces panel passes its chats: one is read once the cursor stays on it SEE_DELAY.
  const glance = focus === 'ws'
  useEffect(() => {
    if (!shownChat || !glance) return void see(shownChat ?? null)
    see(null)
    const timer = setTimeout(() => see(shownChat), SEE_DELAY)
    return () => clearTimeout(timer)
  }, [shownChat, glance])

  return { shownChat }
}
export type Seen = ReturnType<typeof useSeen>
