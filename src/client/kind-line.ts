// A chat's kind line (DD-173), for the app and the TUI alike: under the chat bar, where the ticket pin sits. What the
// line chat is (Session.kind, a review's reviewer by reviewOf), its ticket, its review round and state, the chat it
// checks or the builder whose question it must answer, and the chats that check it. Each chat named is a link.
import { t } from '../i18n/index.ts'
import type { FactoryItem, Session, SessionId } from '../protocol.ts'
import { keyOf } from '../tickets-shared.ts'
import { roundLine } from './lane.ts'
import { FACTORY_LOOK, type Role } from './look.ts'
import { checkOf, checkTitle } from './store.ts'

export type ChatRef = { id: SessionId; name: string }
export interface KindLine {
  glyph?: '⚙' | '◇' // ⚙ a factory chat, ◇ a review's reviewer; absent: the human's chat, only its checkers shown
  label?: string
  ticket?: string // a builder's ticket key
  round?: string // its review round under way (roundLine)
  state?: { text: string; role: Role }
  of?: ChatRef & { how: 'checks' | 'asks' } // the chat it checks; a role's: the builder asking it
  by: ChatRef[] // the chats that check it
}

// null: nothing to say (the human's chat no one checks). ss: the host's chats; item: the chat's factory item, as its
// lane has it (ticket-lane.ts itemOf).
export function kindLine(s: Session, ss: readonly Session[], item?: FactoryItem): KindLine | null {
  const ref = (id: SessionId, name?: string) => ({ id, name: name || ss.find((x) => x.id === id)?.title || id })
  const by = ss.filter((x) => checkOf(x) === s.id).map((x) => ref(x.id, checkTitle(x, s)))
  const of = checkOf(s),
    ofS = of && ss.find((x) => x.id === of)
  // a checker's name less its chat's title (hostd's "reviewer 2", "review r1")
  if (of)
    return {
      glyph: s.reviewOf ? '◇' : '⚙',
      label: checkTitle(s, ofS || undefined),
      of: { ...ref(of), how: 'checks' },
      by,
    }
  if (s.kind === 'builder') {
    const own = item?.session === s.id ? item : undefined
    return {
      glyph: '⚙',
      label: t('kind.builder'),
      ticket: own?.key ?? keyOf(s.workspace.branch),
      ...(own?.review && { round: roundLine(own.review) }),
      ...(own && {
        state: {
          text: `${FACTORY_LOOK[own.state].glyph} ${t(`factory.state.${own.state}`)}`,
          role: FACTORY_LOOK[own.state].role,
        },
      }),
      by,
    }
  }
  if (s.kind === 'role') {
    const asker = ss.find(
      (x) => !!x.asking && x.asking.to === s.role && !x.asking.answered && x.asking.project === s.workspace.projectId,
    )
    return {
      glyph: '⚙',
      label: t('kind.role', { name: s.role ?? '' }),
      ...(asker && { of: { ...ref(asker.id), how: 'asks' }, state: { text: t('kind.waits'), role: 'warn' } }),
      by,
    }
  }
  if (s.kind === 'product') return { glyph: '⚙', label: t('kind.product'), by }
  if (s.kind === 'reviewer') return { glyph: '⚙', label: t('kind.reviewer'), by }
  return by.length ? { by } : null
}
