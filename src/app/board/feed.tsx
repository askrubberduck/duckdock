/** @jsxImportSource react */
// What a project's feed (board/board.tsx) and the feed of all projects (board/all.tsx) share: the state (useFeed), the
// rows, the thread beside them and the human's field.
import { useRef, useState, type ReactNode, type RefObject, type UIEvent } from 'react'

import { foldQuiet, pickedOf, REPLIES_SHOWN, threadOf, who, type Thread } from '../../client/board/board.ts'
import type { MentionSrc } from '../../client/chat/complete.ts'
import { run } from '../../client/notices.ts'
import { clock } from '../../client/time.ts'
import { t } from '../../i18n/index.ts'
import { MAX_MESSAGE, type Post, type PostId } from '../../protocol.ts'
import { useMentionList } from '../chat/mention-list.tsx'
import { isMod, kbd, MAC } from '../keys.ts'
import { Icon } from '../ui/icons.tsx'
import { IconButton } from '../ui/ui.tsx'
import { unsent } from '../unsent.ts'
import { FoldRow, postRow, type PostDeps } from './post.tsx'

// A feed's state: the post that the field answers, the thread beside the feed, the place in the stream.
export function useFeed(posts: Post[]) {
  const [reply, setReply] = useState<Post | null>(null)
  const [open, setOpen] = useState<PostId | null>(null) // the thread beside the feed: its top post's id
  const [jump, setJump] = useState<PostId | null>(null) // a waiting post the header count asked for
  const feed = useRef<HTMLDivElement>(null),
    box = useRef<HTMLTextAreaElement>(null),
    answering = useRef<PostId | null>(null), // the post an option's pick is on its way to
    stick = useRef(true) // the feed sits at its bottom: a new post keeps it there
  const thread = open ? threadOf(posts, open) : undefined
  const openThread = (p: Post | null) => {
    const th = p && threadOf(posts, p.id)
    ;(setOpen(th?.post.id ?? null), setReply(th?.post ?? null))
  }
  return {
    reply,
    thread,
    openThread,
    jump,
    setJump,
    feed,
    box,
    stick,
    // the reply cancelled: back to the open thread's post, else the thread goes
    unreply: () => (thread && reply?.id !== thread.post.id ? setReply(thread.post) : openThread(null)),
    // the field's post sent: it answers the open thread again
    sent: () => setReply(open ? (thread?.post ?? null) : null),
    // Scrolls el to a post. False: the post is not in it, and its thread opens (a reply folded under it).
    show(el: HTMLElement, id: PostId) {
      const to = el.querySelector(`[data-post="${CSS.escape(id)}"]`)
      if (to) return (to.scrollIntoView({ block: 'center' }), true)
      const p = posts.find((x) => x.id === id)
      if (p) openThread(p)
      return false
    },
    onScroll(e: UIEvent<HTMLElement>) {
      const el = e.currentTarget
      stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40
    },
    // What a post's row does the same in both feeds. post: the feed's own way to send.
    deps: (post: (text: string, parent: Post) => Promise<unknown>) => ({
      picked: (p: Post) => pickedOf(p, posts) ?? (answering.current === p.id ? '' : undefined),
      reply: (p: Post) => (setReply(p), box.current?.focus()),
      thread: openThread,
      answer: (p: Post, label: string) => {
        if (answering.current) return
        answering.current = p.id
        void run(post(label, p)).finally(() => (answering.current = null))
      },
    }),
  }
}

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
  chats: MentionSrc['chats']
  tickets: MentionSrc['tickets']
  reply: { post: Post; chats: PostDeps['chats']; cancel: () => void } | null
  tag?: ReactNode
  to?: ReactNode
  off?: boolean
  send: (text: string) => Promise<unknown>
}) {
  const { box, reply } = o
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const mention = useMentionList({ box, text, setText, src: { chats: o.chats, tickets: o.tickets } })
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
      {mention.list}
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
          onChange={(e) => (setText(e.target.value), mention.setCaret(e.target.selectionStart))}
          onSelect={(e) => mention.setCaret(e.currentTarget.selectionStart)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && isMod(e, MAC, false)) return (e.preventDefault(), say())
            mention.onKey(e)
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
