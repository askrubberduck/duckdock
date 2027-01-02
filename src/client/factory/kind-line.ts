// A chat's kind line (DD-173), for the app and the TUI alike: under the chat bar, in a line chat where the ticket pin
// sits (it takes the pin's place and its needs-you). What the line chat is (Session.kind, a review's reviewer by
// reviewOf), its ticket, its review round and state, the chat it checks,
// and the chats that check it. Each chat named is a link, but a gone one.
import { t } from '../../i18n/index.ts'
import { builderOf, type Session, type SessionId, placeOf } from '../../protocol.ts'
import { checkOf, checkTitle, lastRound, withRound } from '../chat/children.ts'
import { itemWord, placeLook, type Role } from '../look.ts'
import type { LaneData } from '../tickets/lane.ts'
import type { HostState } from '../types.ts'
import { roundLine, type Shown } from './lane.ts'

export type ChatRef = { id: SessionId; name: string; gone?: true } // gone: not among the host's chats, no link
export interface KindLine {
  glyph?: '⚙' | '◇' // ⚙ a factory chat, ◇ a review's reviewer; absent: the human's chat, only its checkers shown
  label?: string
  ticket?: string // a builder's ticket key
  round?: string // its review round under way (roundLine)
  state?: { text: string; role: Role }
  of?: ChatRef // the chat it checks
  by: ChatRef[] // the chats that check it in their latest round, archived ones too, each with its verdict
  need?: Shown | null // a line chat's: its pin's needs-you (lane.pin.need)
  // its item waits for the human, but its hostd is older than this client, which reads no factory there (hosts/conn.ts
  // FACTORY_READS): what it waits for shows once hostd updates
  stale?: true
}

// null: nothing to say (the human's chat no one checks). ss: the host's chats; lane: the chat's (tickets/lane.ts).
export function kindLine(
  s: Session,
  ss: readonly Session[],
  lane?: LaneData | null,
  outdated?: HostState['outdated'],
): KindLine | null {
  const line = lineOf(s, ss, lane?.item && builderOf(lane.item)?.session === s.id ? lane.item : undefined)
  if (!line?.glyph) return line
  // its own question and approval come with the chat: their cards show
  const stale = outdated === 'hostd' && s.owes && !s.asking && s.status !== 'needs-approval'
  return { ...line, ...(lane && { need: lane.pin.need }), ...(stale && { stale }) }
}

function lineOf(s: Session, ss: readonly Session[], own: LaneData['item']): KindLine | null {
  const ref = (x: Session, name = x.title || x.id): ChatRef => ({ id: x.id, name })
  const by = lastRound(ss.filter((x) => checkOf(x) === s.id)).map((x) =>
    ref(x, [checkTitle(x, s), x.check?.pass === true && '✓', x.check?.pass === false && '✕'].filter(Boolean).join(' ')),
  )
  const of = checkOf(s)
  if (of) {
    // a checker's name less its chat's title (hostd's "reviewer 2: <title>"); its chat gone: that title as it knows it
    const ofS = ss.find((x) => x.id === of),
      cut = s.title.indexOf(': ')
    return {
      glyph: s.reviewOf ? '◇' : '⚙',
      label: ofS ? checkTitle(s, ofS) : withRound(cut > 0 ? s.title.slice(0, cut) : s.title || s.id, s),
      of: ofS ? ref(ofS) : { id: of, name: cut > 0 ? s.title.slice(cut + 2) : t('kind.removed'), gone: true },
      by,
    }
  }
  if (s.kind === 'builder')
    return {
      glyph: '⚙',
      label: t('kind.builder'),
      ticket: own?.key ?? s.factoryKey ?? s.workspace.ticket?.key,
      ...(own?.review && { round: roundLine(own.review) }),
      ...(own && {
        state: {
          text: `${placeLook(placeOf(own)).glyph} ${itemWord(own)}`,
          role: placeLook(placeOf(own)).role,
        },
      }),
      by,
    }
  if (s.kind === 'reviewer') return { glyph: '⚙', label: t('kind.reviewer'), by }
  return by.length ? { by } : null
}
