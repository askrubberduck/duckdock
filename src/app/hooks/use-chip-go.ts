// The chat's chips and cards as App wires them: a line comment into the draft, a chip's click (its diff or file, its
// reply to edit), and an artifact's comment.
import { useEffect, useState } from 'react'

import type { Chip } from '../../client/chat/quotes.ts'
import type { LineRange } from '../../client/factory/line-threads.ts'
import { notify } from '../../client/notices.ts'
import { key } from '../../client/store.ts'
import { t } from '../../i18n/index.ts'
import type { SessionId } from '../../protocol.ts'
import type { Row } from '../app-types.ts'
import type { QuoteActs } from '../chat/sel-pop.tsx'
import type { Focus } from '../files/diff.tsx'
import type { TabFile } from '../files/file-view.tsx'
import type { ShowChanges } from '../overlay.ts'
import type { ChatState } from './use-chat.ts'
import { draftId } from './use-draft-threads.ts'
import type { WsRow } from './use-workspace.ts'

export function useChipGo({
  quotes,
  draftFor,
  paneDrafts,
  wsRow,
  cur,
  setView,
  showChanges,
  inRepo,
  late,
}: {
  quotes: ChatState['quotes']
  draftFor: ChatState['draftFor']
  paneDrafts: ReadonlyMap<string, Pick<ChatState, 'quotes' | 'draftFor'>> // each chat pane's composer (panes/chat-pane.tsx ChatPanes)
  wsRow: WsRow | undefined
  cur: Row | undefined
  setView: (v: string) => void
  showChanges: ShowChanges
  inRepo: (path: string) => string // a path of the shown diff as the chat names it (a task's: its repository first)
  late: { openWsFile: (f: TabFile, pin?: boolean) => unknown } // composed after: its tabs
}) {
  // A line comment: a chip in the chat's draft (a new chat's when composing), after what is typed there; its card stays
  // on its lines until it goes (file: the file view's, else the diff's).
  const comment = (path: string, range: LineRange, text: string, file?: true) => {
    quotes.comment({ path: file ? path : inRepo(path), range, text, ...(file && { file }) })
    notify(t('diff.commentAdded'), 'ok')
  }
  // A comment chip's click: its diff or file, scrolled to its card, the card open to edit (n: each click's own).
  const [focus, setFocus] = useState<Focus>(null)
  // A reply chip's click: the chat, its mark, the field over it to edit (the open chat's composer only).
  // k: the composer the chip is in, the chat's or a child's; a chat switch drops it.
  const [replyEdit, setReplyEdit] = useState<(NonNullable<QuoteActs['editing']> & { k: string }) | null>(null)
  useEffect(() => setReplyEdit(null), [draftFor])
  const goChip = (c: Chip) => {
    if (c.kind === 'reply') {
      const k = quotes.replies.includes(c)
        ? draftFor
        : [...paneDrafts.values()].find((x) => x.quotes.replies.includes(c))?.draftFor
      if (k === draftFor) setView('chat')
      return void (k && setReplyEdit((e) => ({ c, n: (e?.n ?? 0) + 1, k })))
    }
    if (c.kind !== 'comment') return
    if (c.file) late.openWsFile({ path: c.path, art: undefined }, true) // as a file: an artifact's tab shows no drafts
    else showChanges(c.path)
    setFocus((f) => ({ id: draftId(draftFor ?? '', c), n: (f?.n ?? 0) + 1 }))
  }
  // An artifact's comment (artifacts.html step 4) goes to the chat that published it, else the open chat of its
  // workspace; Add to chat only when that chat is the open one.
  const artComment = (a: { session?: SessionId }): (QuoteActs & { session: SessionId }) | undefined => {
    if (!wsRow) return
    const host = wsRow.host.name
    const to = a.session ?? (cur?.session.workspace.id === wsRow.ws.id ? cur.session.id : undefined)
    if (!to || !wsRow.host.sessions.some((s) => s.id === to)) return
    const open = cur?.host.name === host && cur.session.id === to
    return {
      session: to,
      ...(open && { add: quotes.add }),
      reply: (quote, text) => (
        quotes.reply({ quote, text }, key(host, to)),
        open || notify(t('chat.replyAdded'), 'ok')
      ),
    }
  }
  return { comment, goChip, focus, replyEdit, setReplyEdit, artComment }
}
