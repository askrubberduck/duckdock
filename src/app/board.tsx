/** @jsxImportSource react */
// A project's board (board.list), live while open, as a messenger's channel: filters, the feed oldest first (a post
// with its last replies under it, the rest in the thread beside the feed), and the human's composer with @ chat and
// # ticket completion.
import { useEffect, useLayoutEffect, useRef, useState } from 'react'

import {
  groupHead,
  merged,
  onPost,
  postView,
  REPLIES_SHOWN,
  tagsYou,
  threadOf,
  threads,
  ticketsOf,
  toastable,
  who,
  withPost,
  type BoardFilter,
} from '../client/board.ts'
import { titleOf } from '../client/lane.ts'
import { fullTime } from '../client/look.ts'
import { notifyError, state } from '../client/store.ts'
import { locale, t } from '../i18n/index.ts'
import {
  MAX_MESSAGE,
  taggable,
  type FactoryItem,
  type Post,
  type PostId,
  type ProjectId,
  type Session,
} from '../protocol.ts'
import { Dispute, Verdict } from './chat-cards.tsx'
import { AgentMark } from './chat.tsx'
import { isMod, kbd, MAC } from './keys.ts'
import { Markdown, TicketRefs } from './markdown.tsx'
import { run, type Client } from './modals.tsx'
import { Icon } from './ui/icons.tsx'
import { Empty, Fold, IconButton, Message, TicketChip } from './ui/ui.tsx'

const clock = (ts: number) => new Date(ts).toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' })

export type Completion = { label: string; insert: string }
// The @ or # word the caret ends: this project's chats (hostd tags by id) or the loaded posts' tickets; null: none.
export function complete(
  text: string,
  caret: number,
  chats: readonly Pick<Session, 'id' | 'title'>[],
  tickets: readonly string[],
): { from: number; items: Completion[] } | null {
  const m = /(?:^|[\s(])([@#])([\w-]*)$/.exec(text.slice(0, caret))
  if (!m) return null
  const q = m[2]!.toLowerCase(),
    from = caret - m[2]!.length - 1
  const items =
    m[1] === '@'
      ? chats
          .filter((s) => s.id.toLowerCase().includes(q) || s.title.toLowerCase().includes(q))
          .map((s) => ({ label: `${s.title || s.id} · ${s.id}`, insert: `@${s.id}` }))
      : tickets.filter((k) => k.toLowerCase().startsWith(q)).map((k) => ({ label: `#${k}`, insert: `#${k}` }))
  return items.length ? { from, items: items.slice(0, 8) } : null
}

export function Board({
  client,
  host,
  project,
  at,
  close,
  openTicket,
}: {
  client: Client
  host: string
  project: ProjectId
  at?: PostId // scrolled to on open; absent: the newest
  close: () => void
  openTicket?: (key: string) => void
}) {
  const [posts, setPosts] = useState<Post[]>([])
  const [loaded, setLoaded] = useState(false)
  const [items, setItems] = useState<FactoryItem[]>([]) // the project's factory items: its tickets' states
  const [f, setF] = useState<BoardFilter>({ k: 'all' })
  const [text, setText] = useState('')
  const [caret, setCaret] = useState(0)
  const [reply, setReply] = useState<Post | null>(null)
  const [open, setOpen] = useState<PostId | null>(null) // the thread beside the feed: its top post's id
  const [busy, setBusy] = useState(false)
  const feed = useRef<HTMLDivElement>(null),
    box = useRef<HTMLTextAreaElement>(null),
    stick = useRef(true), // the feed sits at its bottom: a new post keeps it there
    placed = useRef(false)

  const seen = () => void client.call(host, 'board.seen', { project }).catch(() => {})
  // ponytail: the newest BOARD_PAGE posts only; page back with board.list's before once a board outgrows it
  useEffect(() => {
    let live = true
    ;(setPosts([]), setLoaded(false), (placed.current = false))
    void client.call(host, 'board.list', { project }).then(
      (r) => live && (setPosts((ps) => merged(r, ps)), setLoaded(true)),
      (e) => live && (setLoaded(true), notifyError(e)),
    )
    // ponytail: read once on open; a ticket's state changing while the board is open shows on the next open
    void client.call(host, 'factory.list', { project }).then(
      (r) => live && setItems(r.items),
      () => {},
    )
    seen()
    const off = onPost(
      client,
      host,
      project,
      (p, fresh) => (setPosts((ps) => withPost(ps, p)), toastable(p, fresh) && seen()),
    )
    return () => void ((live = false), off())
  }, [host, project])

  const h = state.hosts.find((x) => x.name === host)
  const chats = h?.sessions.filter((s) => taggable(s, project)) ?? [] // the chats hostd tags
  const chat = (id: string) => h?.sessions.find((s) => s.id === id)
  const projName = h?.projects.find((p) => p.id === project)?.name ?? project
  const feedThreads = threads(posts, f)
  const thread = open ? threadOf(posts, open) : undefined
  const tickets = ticketsOf(posts)
  const youN = posts.filter((p) => !p.hidden && tagsYou(p)).length
  const comp = complete(text, caret, chats, tickets)

  useLayoutEffect(() => {
    const el = feed.current
    if (!el || !loaded) return
    if (!placed.current) {
      placed.current = true
      const to = at && el.querySelector(`[data-post="${CSS.escape(at)}"]`)
      if (to) return to.scrollIntoView({ block: 'center' })
    } else if (!stick.current) return
    el.scrollTop = el.scrollHeight
  }, [posts.length, loaded])

  const pick = (c: Completion) => {
    if (!comp) return
    const v = `${text.slice(0, comp.from)}${c.insert} ${text.slice(caret)}`,
      to = comp.from + c.insert.length + 1
    ;(setText(v), setCaret(to))
    requestAnimationFrame(() => (box.current?.focus(), box.current?.setSelectionRange(to, to)))
  }
  const say = () => {
    const v = text.trim()
    if (!v || busy) return
    setBusy(true)
    void run(
      client
        .call(host, 'board.say', { project, text: v, ...(reply && { parent: reply.id }) })
        .then(
          (p) => (
            setPosts((ps) => withPost(ps, p)),
            setText(''),
            setReply(open ? (thread?.post ?? null) : null),
            (stick.current = true)
          ),
        ),
    ).finally(() => setBusy(false))
  }
  const openThread = (p: Post | null) => {
    const th = p && threadOf(posts, p.id)
    ;(setOpen(th?.post.id ?? null), setReply(th?.post ?? null))
  }
  const ticket = (key: string) => {
    const i = items.find((x) => x.key === key)
    return (
      <TicketChip
        key={`t:${key}`}
        k={key}
        state={i?.state}
        title={i && titleOf(i)}
        open={openTicket && (() => openTicket(key))}
      />
    )
  }
  const clockOf = (p: Post) => (
    <span
      className="t"
      title={fullTime(p.ts)}
    >
      {clock(p.ts)}
    </span>
  )

  // One post: its mark and head (unless it goes on from prev), what it is (postView), its acts on hover.
  const row = (p: Post, prev: Post | undefined, top: boolean) => {
    const v = postView(p),
      s = p.author.kind === 'chat' ? chat(p.author.id) : undefined
    const to = p.tags.flatMap((x) =>
      x.kind === 'chat'
        ? [
            <span
              key={`c:${x.ref}`}
              className="bd-to"
              title={chat(x.ref)?.title || x.ref}
            >
              <span>{chat(x.ref)?.title || x.ref}</span>
              {p.woke.includes(x.ref) && (
                <Icon
                  name="check"
                  size={10}
                />
              )}
            </span>,
          ]
        : x.kind === 'human'
          ? [
              <span
                key="h"
                className="bd-to me"
              >
                {t('board.you')}
              </span>,
            ]
          : [],
    )
    const cls = `bd-post${p.author.kind === 'human' ? ' me' : ''}${tagsYou(p) ? ' you' : ''}${p.hidden ? ' hid' : ''}`
    if (v.kind === 'note' && v.quiet)
      return (
        <div
          key={p.id}
          data-post={p.id}
          className={`bd-sys ${cls}`}
        >
          <Icon
            name="bell"
            size={11}
          />
          {t('board.factory')}
          {to}
          <span>{v.summary}</span>
          {clockOf(p)}
        </div>
      )
    const head = groupHead(prev, p) && (
      <>
        <b>{who(p.author, chats)}</b>
        {s?.muted && <span className="dim">{t('board.muted')}</span>}
        {to.length > 0 && <span className="dim">→</span>}
        {to}
        {p.tags.flatMap((x) => (x.kind === 'ticket' ? [ticket(x.ref)] : []))}
        {p.stopped && <span className="err">{t('board.stopped')}</span>}
        {clockOf(p)}
      </>
    )
    return (
      <Message
        key={p.id}
        data-post={p.id}
        className={cls}
        mark={
          s ? (
            <AgentMark agent={s.agent} />
          ) : p.author.kind === 'factory' ? (
            <Icon
              name="zap"
              size={13}
            />
          ) : (
            <span className="bd-me">{t('board.me').slice(0, 1)}</span>
          )
        }
        head={head}
        acts={
          <>
            <IconButton
              icon="reply"
              label={t('board.reply')}
              onClick={() => (setReply(p), box.current?.focus())}
            />
            {top && (
              <IconButton
                icon="panelRight"
                label={t('board.openThread')}
                onClick={() => openThread(p)}
              />
            )}
            <IconButton
              icon="eye"
              label={t(p.hidden ? 'board.show' : 'board.hide')}
              onClick={() => void run(client.call(host, 'board.hide', { id: p.id, hidden: !p.hidden }))}
            />
            {s && (
              <IconButton
                icon="volumeX"
                label={t(s.muted ? 'board.unmute' : 'board.mute')}
                onClick={() => void run(client.call(host, 'board.mute', { session: s.id, muted: !s.muted }))}
              />
            )}
          </>
        }
      >
        {v.kind === 'call' ? (
          v.verdict ? (
            <Verdict
              criteria={v.verdict.criteria}
              notes={v.verdict.notes}
            />
          ) : v.dispute ? (
            <Dispute
              criterion={v.dispute.criterion}
              why={v.dispute.why}
            />
          ) : (
            <dl className="bd-call">
              <dt>{v.method}</dt>
              {v.fields.map(([k, x]) => (
                <dd key={k}>
                  <b>{k}</b> {x}
                </dd>
              ))}
            </dl>
          )
        ) : v.kind === 'note' ? (
          <details className="bd-note">
            <summary>{v.summary}</summary>
            <Markdown text={v.body} />
          </details>
        ) : (
          <Fold>
            <Markdown text={v.text} />
          </Fold>
        )}
      </Message>
    )
  }
  // The feed: each thread's post, then its last replies (the rest: a link to the thread). A post goes on from the
  // thread above only when that one has no replies.
  const rows = feedThreads.map(({ post, replies }, i) => {
    const above = feedThreads[i - 1],
      prev = above && !above.replies.length ? above.post : undefined,
      more = replies.length - REPLIES_SHOWN
    return (
      <div
        key={post.id}
        className="bd-thread"
      >
        {row(post, prev, true)}
        {replies.length > 0 && (
          <div className="bd-replies">
            {more > 0 && (
              <button
                className="link small"
                onClick={() => openThread(post)}
              >
                {t('board.replies', { n: more })}
              </button>
            )}
            {replies.slice(-REPLIES_SHOWN).map((r, k, a) => row(r, a[k - 1], false))}
          </div>
        )}
      </div>
    )
  })
  const on = (x: BoardFilter) => x.k === f.k

  return (
    <section
      className="work bd"
      aria-label={t('board.title')}
    >
      <div
        className="bar work-bar"
        data-tauri-drag-region
      >
        <span className="crumb">
          <Icon
            name="board"
            size={13}
          />
          <b>{t('board.title')}</b> <span className="dim">{projName}</span>
        </span>
        <span
          className="bd-chips"
          role="group"
        >
          {(
            [
              [{ k: 'all' }, t('board.all')],
              [{ k: 'you' }, t('board.you'), youN],
            ] as const
          ).map(([x, label, n]) => (
            <button
              key={x.k}
              className="chip sm"
              aria-pressed={on(x)}
              onClick={() => setF(x)}
            >
              {label}
              {!!n && <span className="n">{n}</span>}
            </button>
          ))}
          {tickets.length > 0 && (
            <select
              className="chip sm"
              aria-label={t('board.ticket')}
              value={f.k === 'ticket' ? f.key : ''}
              onChange={(e) => setF(e.target.value ? { k: 'ticket', key: e.target.value } : { k: 'all' })}
            >
              <option value="">{t('board.ticket')}</option>
              {tickets.map((k) => (
                <option
                  key={k}
                  value={k}
                >
                  #{k}
                </option>
              ))}
            </select>
          )}
          <button
            className="chip sm"
            aria-pressed={on({ k: 'factory' })}
            onClick={() => setF({ k: 'factory' })}
          >
            {t('board.factoryFilter')}
          </button>
          <button
            className="chip sm"
            aria-pressed={on({ k: 'hidden' })}
            onClick={() => setF({ k: 'hidden' })}
          >
            {t('board.hidden')}
          </button>
        </span>
        <span className="grow" />
        <IconButton
          icon="x"
          label={`${t('settings.close')} (esc)`}
          onClick={close}
        />
      </div>
      <div className="bd-cols">
        <TicketRefs.Provider value={(k) => (tickets.includes(k) || items.some((x) => x.key === k)) && ticket(k)}>
          <div
            className="bd-feed"
            ref={feed}
            onScroll={(e) => {
              const el = e.currentTarget
              stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40
            }}
          >
            {loaded && !rows.length && <Empty>{t('board.empty')}</Empty>}
            {rows}
          </div>
          {thread && (
            <aside
              className="bd-side"
              aria-label={t('board.thread')}
            >
              <div className="bar">
                <b>{t('board.thread')}</b>
                <span className="dim">{who(thread.post.author, chats)}</span>
                <span className="grow" />
                <IconButton
                  icon="x"
                  label={t('settings.close')}
                  onClick={() => openThread(null)}
                />
              </div>
              <div className="bd-feed">
                {row(thread.post, undefined, false)}
                {thread.replies.map((r, k, a) => row(r, a[k - 1] ?? thread.post, false))}
              </div>
            </aside>
          )}
        </TicketRefs.Provider>
      </div>
      <div className="bd-compose">
        {reply && (
          <div className="bd-re">
            <Icon
              name="reply"
              size={12}
            />
            {t('board.replying', { who: who(reply.author, chats), at: clock(reply.ts) })}
            <button
              className="link"
              onClick={() => (thread && reply?.id !== thread.post.id ? setReply(thread.post) : openThread(null))}
            >
              {t('common.cancel')}
            </button>
          </div>
        )}
        {comp && (
          <div
            className="bd-complete"
            role="listbox"
          >
            {comp.items.map((c, i) => (
              <button
                key={c.insert}
                role="option"
                aria-selected={i === 0}
                className="ghost sm"
                onMouseDown={(e) => e.preventDefault()} // the textarea keeps its focus and caret
                onClick={() => pick(c)}
              >
                {c.label}
              </button>
            ))}
          </div>
        )}
        <textarea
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
        <div className="bd-row">
          <span>{t('board.hint')}</span>
          <span className="grow" />
          <button
            className="sm primary"
            disabled={busy || !text.trim()}
            onClick={say}
          >
            {t('board.post')} <kbd>{kbd('↵')}</kbd>
          </button>
        </div>
      </div>
    </section>
  )
}
