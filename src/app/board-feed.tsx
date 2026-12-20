/** @jsxImportSource react */
// What a project's feed (board.tsx) and the feed of all projects (board-all.tsx) share: the rows, the thread beside
// them and the human's field.
import { useState, type ReactNode, type RefObject } from 'react'

import { foldQuiet, REPLIES_SHOWN, who, type Thread } from '../client/board.ts'
import { complete, pickMention, type Mention } from '../client/complete.ts'
import { clock } from '../client/look.ts'
import { run } from '../client/notices.ts'
import { t } from '../i18n/index.ts'
import { MAX_MESSAGE, type Post } from '../protocol.ts'
import { FoldRow, postRow, type PostDeps } from './board-post.tsx'
import { isMod, kbd, MAC } from './keys.ts'
import { Icon } from './ui/icons.tsx'
import { IconButton } from './ui/ui.tsx'
import { unsent } from './unsent.ts'

// Each thread's post, then its last replies (the rest: a link to the thread). A post goes on from the thread above only
// when that one has no replies and goesOn says so.
export const feedRows = (
  ths: readonly Thread[],
  dOf: (p: Post) => PostDeps,
  goesOn = (_p: Post, _above: Post) => true,
) =>
  foldQuiet(ths).map((x, i, all) => {
    if ('note' in x)
      return (
        <FoldRow
          key={x.posts[0]!.id}
          f={x}
          d={dOf(x.posts[0]!)}
        />
      )
    const { post: p, replies } = x,
      above = all[i - 1],
      d = dOf(p),
      more = replies.length - REPLIES_SHOWN
    return postRow(
      p,
      above && !('note' in above) && !above.replies.length && goesOn(p, above.post) ? above.post : undefined,
      true,
      d,
      replies.length > 0 && (
        <div className="thread">
          {more > 0 && (
            <button
              className="link"
              onClick={() => d.thread(p)}
            >
              {t('board.replies', { n: more })}
            </button>
          )}
          {replies.slice(-REPLIES_SHOWN).map((r, k, a) => postRow(r, a[k - 1], false, d))}
        </div>
      ),
    )
  })

export const threadPane = ({ post, replies }: Thread, d: PostDeps, close: () => void) => (
  <aside
    className="inspector feed-thread"
    aria-label={t('board.thread')}
  >
    <div className="panel-head">
      <span className="hrow gap-2">
        <b>{t('board.thread')}</b>
        <span className="muted trunc">{who(post.author, d.chats)}</span>
      </span>
      <IconButton
        icon="x"
        label={t('settings.close')}
        onClick={close}
      />
    </div>
    <div className="feed-stream">
      {postRow(post, undefined, false, d)}
      {replies.map((r, k, a) => postRow(r, a[k - 1] ?? post, false, d))}
    </div>
  </aside>
)

// The human's field, drawn or not (a channel they only read keeps its text): the post it replies to, @ and # completion,
// the text. reply.chats: they name its author; tag: goes before the text; to: where the post goes; off: nowhere now.
export function useFeedField(o: {
  box: RefObject<HTMLTextAreaElement | null>
  chats: Parameters<typeof complete>[2]['chats']
  tickets: Parameters<typeof complete>[2]['tickets']
  reply: { post: Post; chats: PostDeps['chats']; cancel: () => void } | null
  tag?: ReactNode
  to?: ReactNode
  off?: boolean
  send: (text: string) => Promise<unknown>
}) {
  const { box, reply } = o
  const [text, setText] = useState('')
  const [caret, setCaret] = useState(0)
  const [busy, setBusy] = useState(false)
  const comp = complete(text, caret, { chats: o.chats, tickets: o.tickets })
  const pick = (c: Mention) => {
    if (!comp) return
    const { text: v, at } = pickMention(text, comp, c)
    ;(setText(v), setCaret(at))
    requestAnimationFrame(() => (box.current?.focus(), box.current?.setSelectionRange(at, at)))
  }
  const say = () => {
    const v = text.trim()
    if (!v || busy || o.off) return
    setBusy(true)
    void run(o.send(v).then(() => setText(unsent(text)))).finally(() => setBusy(false))
  }
  return (
    <>
      {reply && (
        <div className="hrow gap-2 muted">
          <Icon
            name="reply"
            size={12}
          />
          {t('board.replying', { who: who(reply.post.author, reply.chats), at: clock(reply.post.ts) })}
          <button
            className="link"
            onClick={reply.cancel}
          >
            {t('common.cancel')}
          </button>
        </div>
      )}
      {comp && (
        <div
          className="menu feed-complete"
          role="listbox"
        >
          {comp.items.map((c, i) => (
            <button
              key={c.insert}
              role="option"
              aria-selected={i === 0}
              className={`mi${i === 0 ? ' is-hover' : ''}`}
              onMouseDown={(e) => e.preventDefault()} // the textarea keeps its focus and caret
              onClick={() => pick(c)}
            >
              <span className="trunc">{c.label}</span>
              {c.detail && <span className="meta">{c.detail}</span>}
            </button>
          ))}
        </div>
      )}
      <div className="hrow gap-2 items-start">
        {o.tag}
        <textarea
          className="textarea grow"
          ref={box}
          rows={3}
          value={text}
          maxLength={MAX_MESSAGE}
          aria-label={t('board.post')}
          placeholder={t('board.placeholder')}
          onChange={(e) => (setText(e.target.value), setCaret(e.target.selectionStart))}
          onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && isMod(e, MAC, false)) return (e.preventDefault(), say())
            if (comp && (e.key === 'Tab' || e.key === 'Enter')) return (e.preventDefault(), pick(comp.items[0]!))
          }}
        />
      </div>
      <div className="hrow gap-2 xs muted">
        {o.to}
        <span className="grow">{t('board.hint')}</span>
        <button
          className="btn sm solid"
          disabled={busy || !text.trim() || o.off}
          onClick={say}
        >
          {t('board.post')} <kbd>{kbd('↵')}</kbd>
        </button>
      </div>
    </>
  )
}
