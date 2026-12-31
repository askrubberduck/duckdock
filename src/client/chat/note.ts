// A message that came to a chat or left it (another chat's, the feed's, the factory's, a review's) as both frontends
// draw it. Rendering is theirs.
import { t } from '../../i18n/index.ts'
import type { FactoryItem, SessionId, UserOrigin } from '../../protocol.ts'
import { type BoardSay, quiet, quoteOf, who } from '../board/board.ts'
import { FROM_LOOK, msgState, type Role } from '../look.ts'
import { disputeState, type FactorySay } from './tools.ts'
import type { Ev } from './transcript.ts'

export interface Note {
  glyph: string // its source's, with its colour (FROM_LOOK; a failure's report err)
  tone: (typeof FROM_LOOK)[keyof typeof FROM_LOOK]['tone'] | 'err'
  out?: boolean // the chat sent it
  quiet?: boolean // it only reminds or informs: one line
  label: string // where it came from or went to
  chat?: { id: SessionId; title: string } // the other chat, to link
  by?: string // another other side, by name
  state?: { text: string; role?: Role }
  ticket?: string
  quote?: string // the post it answers
  title?: string
  text: string // without the agent's frame
}
export const noteArrow = (n: Note) => (n.out ? '→' : '←')

// A message hostd sent the chat, not the human's.
function originNote(o: UserOrigin): Note {
  const base = { ...FROM_LOOK[o.kind], text: o.body }
  switch (o.kind) {
    case 'factory':
      return {
        ...base,
        ...(o.bad && { tone: 'err' as const }),
        quiet: quiet(o.note),
        label: t('msg.fromFactory'),
        state: { text: t(`board.note.${o.note}`) },
        ticket: o.ticket,
      }
    case 'board': {
      const a = o.author,
        tag = o.why === 'tag'
      return {
        ...base,
        label: t('msg.board'),
        ...(a.kind === 'chat' && { chat: { id: a.id, title: who(a) } }),
        ...((a.kind === 'remote' || (a.kind !== 'chat' && !tag)) && { by: who(a) }),
        state: {
          text: t(
            !tag
              ? 'msg.replied'
              : a.kind === 'human'
                ? 'msg.youTagged'
                : a.kind === 'factory'
                  ? 'msg.factoryTagged'
                  : 'msg.tagged',
          ),
        },
      }
    }
    case 'chat':
      return {
        ...base,
        label: t(o.task ? 'msg.taskFrom' : o.auto ? 'msg.fromSub' : 'msg.fromChat'),
        chat: { id: o.from, title: o.title },
      }
    case 'review':
      return {
        ...base,
        quiet: o.remind,
        label: t('msg.review'),
        state: { text: t(`board.note.${o.remind ? 'remind' : 'review'}`) },
      }
  }
}

// A user event that is not the human's words, as its note; undefined: theirs.
export const noteOfUser = (e: Ev<'user'>): Note | undefined =>
  e.origin ? originNote(e.origin) : e.alarm && { ...FROM_LOOK.alarm, label: t('msg.alarm'), text: e.text }

// Another chat's message that waits for the human.
export const heldNote = (e: Ev<'message'>): Note => ({
  ...FROM_LOOK.chat,
  label: t(e.returned ? 'msg.fromSub' : 'msg.fromChat'),
  chat: { id: e.from, title: e.fromTitle },
  state: msgState(),
  text: e.text,
})

// The chat's message to another chat; end: how it was resolved.
export const sentNote = (e: Ev<'message_sent'>, end?: { delivered: boolean }): Note => ({
  ...FROM_LOOK.chat,
  out: true,
  label: t('msg.to'),
  chat: { id: e.to, title: e.toTitle },
  state: msgState(end),
  text: e.text,
})

// The chat's post to the feed: the post's author it answers, else the ones it tags. A tagged ticket shows in the text.
export function postNote(p: BoardSay, titleOf: (id: SessionId) => string | undefined): Note {
  const a = p.to?.author,
    to = a ? [] : p.tags.filter((x) => x.kind !== 'ticket'),
    one = to.length === 1 ? to[0]! : undefined
  const name = (x: (typeof to)[number]) => (x.kind === 'chat' ? titleOf(x.ref) || x.ref : '@human')
  return {
    ...FROM_LOOK.board,
    out: true,
    label: t(p.reply ? 'say.reply' : 'say.board'),
    ...(a?.kind === 'chat'
      ? { chat: { id: a.id, title: who(a) } }
      : a
        ? { by: who(a) }
        : one?.kind === 'chat'
          ? { chat: { id: one.ref, title: name(one) } }
          : to.length > 0 && { by: to.map(name).join(', ') }),
    ...(p.to && { quote: quoteOf(p.to) }),
    text: p.text,
  }
}

// A line chat's words to the factory; item: the chat's own, where a dispute stands.
const DISPUTE_ROLE = { waits: 'warn', kept: 'muted', dropped: 'ok' } as const
export function factoryNote(p: FactorySay, item?: Pick<FactoryItem, 'waits'>): Note {
  const state = disputeState(p, item)
  return {
    ...FROM_LOOK.factory,
    out: true,
    label: t('fsay.to'),
    state: {
      text: state ? `${p.label} · ${t(`fsay.${state}`)}` : p.label,
      ...(state && { role: DISPUTE_ROLE[state] }),
    },
    ticket: p.key,
    title: p.title,
    text: p.text,
  }
}
