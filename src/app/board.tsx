/** @jsxImportSource react */
// A project's board (board.list), live while open, as a messenger: its views in a list beside the feed (board-side.tsx),
// the view's head (a label's ticket as the factory has it, a chat's state), the feed oldest first (a post with its last
// replies under it, the rest in the thread beside the feed), and the human's composer with @ chat and # ticket
// completion, the view's tag put in front.
import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react'

import {
  NO_MARKS,
  humanIn,
  lastAsk,
  pickedOf,
  readAll,
  REPLIES_SHOWN,
  sideOf,
  threadOf,
  threads,
  ticketsOf,
  toastable,
  viewKey,
  viewTag,
  who,
  withTag,
  type BoardFilter,
  type BoardLabel,
  type BoardMarks,
  channelAct,
  followBoard,
  onPost,
  readBoard,
  readChannels,
  sayOnBoard,
  useBoardPage,
  foldQuiet,
} from '../client/board.ts'
import { complete, pickMention, type Mention } from '../client/complete.ts'
import { useFactoryList } from '../client/factory-reads.ts'
import { prOfItem, titleOf } from '../client/lane.ts'
import { AGENT_NAME, clock } from '../client/look.ts'
import { notifyError, state, run } from '../client/store.ts'
import { t } from '../i18n/index.ts'
import {
  MAX_MESSAGE,
  liveIn,
  taggable,
  type Channel,
  type FactoryItem,
  type Post,
  type PostId,
  type ProjectId,
  type Session,
} from '../protocol.ts'
import type { WsClient } from './app-types.ts'
import { FoldRow, postRow, type PostDeps } from './board-post.tsx'
import { boardSide, ScopeSwitch, type FeedGo } from './board-side.tsx'
import { labelMenu } from './items/board.ts'
import { isMod, kbd, keyChar, MAC } from './keys.ts'
import { Link, LinkHost, TicketRefs } from './markdown.tsx'
import { prefs, setPrefs } from './prefs.ts'
import { copy } from './tauri.ts'
import { Icon } from './ui/icons.tsx'
import { Menu, type MenuItems } from './ui/menu.tsx'
import { Empty, IconButton, TicketChip } from './ui/ui.tsx'

const NO_POSTS: Post[] = [],
  NO_CHANNELS: Channel[] = [],
  NO_ITEMS: FactoryItem[] = []
export function Board({
  client,
  host,
  project,
  at,
  close,
  nav,
  openTicket,
  openFactory,
  openChat,
  go,
}: {
  client: WsClient
  host: string
  project: ProjectId
  at?: PostId // scrolled to on open; absent: the newest
  close: () => void
  nav?: ReactNode
  go: FeedGo // another project's feed, or all projects'
  openTicket?: (key: string) => void
  openFactory?: (key: string) => void // the factory on the ticket's card
  openChat?: (host: string, s: Session) => void
}) {
  // the project's page in the board domain (client/board.ts): its last one shows at once when it opens again
  const page = useBoardPage(host, project)
  const posts = page?.posts ?? NO_POSTS,
    loaded = !!page?.loaded,
    channels = page?.channels ?? NO_CHANNELS
  const [f, setF] = useState<BoardFilter>({ k: 'all' })
  const marksAt = `${host}/${project}`
  const [marks, setMarks] = useState<BoardMarks>(() => prefs().board?.[marksAt] ?? NO_MARKS)
  const [text, setText] = useState('')
  const [tag, setTag] = useState<string | null>(null)
  const [caret, setCaret] = useState(0)
  const [reply, setReply] = useState<Post | null>(null)
  const [open, setOpen] = useState<PostId | null>(null) // the thread beside the feed: its top post's id
  const [ctx, setCtx] = useState<{ at: { x: number; y: number }; items: MenuItems } | null>(null)
  const [busy, setBusy] = useState(false)
  const [doneOpen, setDoneOpen] = useState(false) // the list's Done, unfolded
  const [archOpen, setArchOpen] = useState(false) // the list's channel archive, unfolded
  const feed = useRef<HTMLDivElement>(null),
    box = useRef<HTMLTextAreaElement>(null),
    answering = useRef<PostId | null>(null), // the post an option's pick is on its way to
    stick = useRef(true), // the feed sits at its bottom: a new post keeps it there
    placed = useRef(false)
  // this mount's read settled: the post at is placed in its answer, not in the last page shown meanwhile
  const [read, setRead] = useState(false)

  const seen = () => void client.call(host, 'board.seen', { project }).catch(() => {})
  // The marks changed from the latest ones (a menu's act may run after a read saved newer ones).
  const save = (f: (m: BoardMarks) => BoardMarks) =>
    setMarks((cur) => {
      const m = f(cur)
      if (m !== cur) setPrefs({ board: { ...prefs().board, [marksAt]: m } })
      return m
    })
  // ponytail: the newest BOARD_PAGE posts only; page back with board.list's before once a board outgrows it
  useEffect(() => {
    let live = true
    placed.current = false
    followBoard(client)
    setRead(false)
    readBoard(client.call, host, project)
      .catch((e) => live && notifyError(e))
      .finally(() => live && setRead(true))
    return () => void (live = false)
  }, [host, project])
  // the project's factory items: its tickets' states (read after the board, before its seen)
  const items = useFactoryList(client, host, project)?.v?.items ?? NO_ITEMS
  useEffect(() => {
    seen()
    const off = onPost(host, project, (p, fresh) => void (toastable(p, fresh) && seen()))
    void readChannels(client.call, host, project)
    return off
  }, [host, project])
  // The view shown is read up to its newest post.
  useEffect(() => void (loaded && save((m) => readAll(posts, f, m))), [loaded, posts, viewKey(f)])
  useEffect(() => setTag(viewTag(f)), [viewKey(f)])

  const h = state.hosts.find((x) => x.name === host)
  const chats = h?.sessions.filter((s) => liveIn(s, project)) ?? [] // the list's, out of the feed ones greyed
  const feedOff = h?.projects.find((p) => p.id === project)?.feed === false
  const chat = (id: string) => h?.sessions.find((s) => s.id === id)
  const feedThreads = threads(posts, f, marks.muted)
  const thread = open ? threadOf(posts, open) : undefined
  const tickets = ticketsOf(posts)
  const side = sideOf(posts, items, chats, marks, channels)
  const chan = f.k === 'channel' ? channels.find((c) => c.id === f.id) : undefined
  const chanIn = chan && !chan.closed ? humanIn(chan) : undefined
  const chMethod = (m: 'channel.join' | 'channel.close', c: Channel) =>
    void run(channelAct(client.call, host, m, { project, channel: c.id }))
  const joinCh = (c: Channel) => chMethod('channel.join', c)
  const [closing, setClosing] = useState(false) // Close channel asked once: the second click closes
  const comp = complete(text, caret, {
    chats: chats.filter((s) => taggable(s, project)), // the chats hostd tags
    tickets: tickets.map((key) => ({ key })),
  })

  useLayoutEffect(() => {
    const el = feed.current
    if (!el || !loaded) return
    if (!placed.current && read) {
      placed.current = true
      const to = at && el.querySelector(`[data-post="${CSS.escape(at)}"]`)
      if (to) return to.scrollIntoView({ block: 'center' })
    } else if (placed.current && !stick.current) return
    el.scrollTop = el.scrollHeight
  }, [posts.length, loaded, read, viewKey(f)])

  const pick = (c: Mention) => {
    if (!comp) return
    const { text: v, at: to } = pickMention(text, comp, c)
    ;(setText(v), setCaret(to))
    requestAnimationFrame(() => (box.current?.focus(), box.current?.setSelectionRange(to, to)))
  }
  const post = (v: string, parent?: Post | null) =>
    sayOnBoard(client.call, host, {
      project,
      text: v,
      ...(parent && { parent: parent.id }),
      ...((ch) => ch && { channel: ch })(parent?.channel ?? (f.k === 'channel' ? f.id : undefined)),
    }).then(() => void (stick.current = true))
  const say = () => {
    const v = text.trim()
    if (!v || busy) return
    setBusy(true)
    void run(
      post(reply ? v : withTag(v, tag), reply).then(
        () => (setText(''), setReply(open ? (thread?.post ?? null) : null)),
      ),
    ).finally(() => setBusy(false))
  }
  const openThread = (p: Post | null) => {
    const th = p && threadOf(posts, p.id)
    ;(setOpen(th?.post.id ?? null), setReply(th?.post ?? null))
  }
  const view = (x: BoardFilter) => (setF(x), openThread(null))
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
  const menuOf = (l: Pick<BoardLabel, 'key' | 'unread' | 'muted'>, e: MouseEvent) =>
    setCtx({
      at: { x: e.clientX, y: e.clientY },
      items: labelMenu(
        ((i) => ({ ...l, ...(i?.url && { url: i.url }), ...(i && { onLine: true }) }))(
          items.find((x) => x.key === l.key),
        ),
        {
          read: (key) => save((m) => readAll(posts, { k: 'ticket', key }, m)),
          mute: (key, on) => save((m) => ({ ...m, muted: on ? [...m.muted, key] : m.muted.filter((k) => k !== key) })),
          ...(openTicket && { openTicket }),
          ...(openFactory && { openFactory }),
          copy,
        },
      ),
    })
  const d: PostDeps = {
    chats,
    chat,
    ticket,
    picked: (p) => pickedOf(p, posts) ?? (answering.current === p.id ? '' : undefined),
    reply: (p) => (setReply(p), box.current?.focus()),
    thread: openThread,
    hide: (p) => void run(client.call(host, 'board.hide', { id: p.id, hidden: !p.hidden })),
    mute: (s) => void run(client.call(host, 'board.mute', { session: s.id, muted: !s.muted })),
    join: (p) => {
      const c = p.channel ? channels.find((x) => x.id === p.channel) : undefined
      return c && !c.closed && humanIn(c) === 'called' && p.tags.some((x) => x.kind === 'human')
        ? () => joinCh(c)
        : undefined
    },
    answer: (p, label) => {
      if (answering.current) return
      answering.current = p.id
      void run(post(label, p)).finally(() => (answering.current = null))
    },
  }

  // The feed: each thread's post, then its last replies (the rest: a link to the thread). A post goes on from the
  // thread above only when that one has no replies.
  const rows = foldQuiet(feedThreads).map((x, i, all) => {
    if ('note' in x)
      return (
        <FoldRow
          key={x.posts[0]!.id}
          f={x}
          d={d}
        />
      )
    const { post: p, replies } = x,
      above = all[i - 1]
    const prev = above && !('note' in above) && !above.replies.length ? above.post : undefined,
      more = replies.length - REPLIES_SHOWN
    return postRow(
      p,
      prev,
      true,
      d,
      replies.length > 0 && (
        <div className="thread">
          {more > 0 && (
            <button
              className="link"
              onClick={() => openThread(p)}
            >
              {t('board.replies', { n: more })}
            </button>
          )}
          {replies.slice(-REPLIES_SHOWN).map((r, k, a) => postRow(r, a[k - 1], false, d))}
        </div>
      ),
    )
  })
  // 1–9 with no field focused: an option of the newest open ask shown (the thread's, when one is open). A focused
  // option group picks its own post first (board-post.tsx); macOS's webview seldom puts the focus there.
  const ask = lastAsk(
    thread
      ? [thread.post, ...thread.replies]
      : feedThreads.flatMap(({ post: p, replies }) => [p, ...replies.slice(-REPLIES_SHOWN)]),
    posts,
  )
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement,
        n = keyChar(e)
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || !/^[1-9]$/.test(n)) return
      if (el.isContentEditable || el.matches?.('input, textarea, select') || el.closest?.('.menu, .modal')) return
      const o = ask?.options?.[+n - 1]
      if (o) (e.preventDefault(), d.answer(ask, o.label))
    }
    addEventListener('keydown', onKey)
    return () => removeEventListener('keydown', onKey)
  })

  // The view's head: a label's ticket as the factory has it, a chat's state, All's factory switch.
  const item = f.k === 'ticket' ? items.find((x) => x.key === f.key) : undefined
  const pr = item && prOfItem(item)
  const builder = item?.session ? chat(item.session) : undefined
  const viewed = f.k === 'chat' ? chat(f.id) : undefined
  const fact = (k: 'board.state' | 'board.builder' | 'board.review' | 'board.pr', v: ReactNode) =>
    v && (
      <span
        key={k}
        className="hrow gap-1"
      >
        <span className="muted">{t(k)}</span>
        {v}
      </span>
    )
  const head =
    f.k === 'ticket' ? (
      <>
        {ticket(f.key)}
        <h1 className="title trunc">{item ? titleOf(item) : f.key}</h1>
      </>
    ) : f.k === 'channel' ? (
      <>
        <Icon
          name="lock"
          size={13}
        />
        <h1 className="title trunc">{chan?.name ?? f.id}</h1>
        {chan?.members
          .filter((m) => m.left === undefined)
          .map((m) => (
            <span
              key={m.member}
              className="badge line"
            >
              {m.member === 'human'
                ? t('board.me')
                : ((s) => (s ? who({ kind: 'chat', id: s.id, title: s.title }, chats) : m.member))(chat(m.member))}
            </span>
          ))}
      </>
    ) : f.k === 'chat' ? (
      <>
        <h1 className="title trunc">{viewed?.title || f.id}</h1>
        {viewed && (
          <span className="xs muted">
            {f.id} · {AGENT_NAME[viewed.agent]} · {t(`status.${viewed.status}`)}
          </span>
        )}
      </>
    ) : (
      <h1 className="title">{t(f.k === 'you' ? 'board.you' : f.k === 'hidden' ? 'board.hidden' : 'board.all')}</h1>
    )

  return (
    <LinkHost.Provider value={host}>
      <section
        className="feed"
        aria-label={t('board.title')}
      >
        {boardSide({ side, f, doneOpen, archOpen }, { pick: view, menu: menuOf, setDoneOpen, setArchOpen })}
        <div className="feed-col">
          <header
            className="topbar"
            data-tauri-drag-region
          >
            <div className="hrow gap-2 grow">
              {nav}
              {head}
              <ScopeSwitch
                host={host}
                project={project}
                go={go}
              />
            </div>
            <div className="hrow gap-2">
              {(f.k === 'all' || f.k === 'none') && (
                <button
                  className="chip"
                  aria-pressed={f.k === 'none'}
                  onClick={() => setF(f.k === 'none' ? { k: 'all' } : { k: 'none' })}
                >
                  {t('board.noTicket')}
                </button>
              )}
              {f.k === 'all' && (
                <button
                  className="chip"
                  aria-pressed={f.bots === false}
                  onClick={() => setF(f.bots === false ? { k: 'all' } : { k: 'all', bots: false })}
                >
                  {t('board.bots')}
                </button>
              )}
              <button
                className="chip"
                aria-pressed={f.k === 'hidden'}
                onClick={() => view(f.k === 'hidden' ? { k: 'all' } : { k: 'hidden' })}
              >
                {t('board.hidden')}
              </button>
              {f.k === 'ticket' && openTicket && (
                <button
                  className="btn ghost sm"
                  onClick={() => openTicket(f.key)}
                >
                  {t('board.openTicket')}
                </button>
              )}
              {f.k === 'ticket' && (
                <IconButton
                  icon="more"
                  label={t('board.labelMenu')}
                  onClick={(e) =>
                    menuOf(
                      side.labels.find((l) => l.key === f.key)
                        ?? side.done.find((l) => l.key === f.key) ?? { key: f.key, unread: 0, muted: false },
                      e,
                    )
                  }
                />
              )}
              {chan && !chan.closed && (
                <button
                  className={`btn sm${closing ? ' danger' : ' ghost'}`}
                  onClick={() => (closing ? (setClosing(false), chMethod('channel.close', chan)) : setClosing(true))}
                  onBlur={() => setClosing(false)}
                >
                  {t(closing ? 'board.closeSure' : 'board.closeChannel')}
                </button>
              )}
              {viewed && openChat && (
                <button
                  className="btn ghost sm"
                  onClick={() => openChat(host, viewed)}
                >
                  {t('board.openChat')}
                </button>
              )}
              <IconButton
                icon="x"
                label={`${t('settings.close')} (esc)`}
                onClick={close}
              />
            </div>
          </header>
          {chan && (
            <div className="toolbar xs">
              <div className="hrow gap-4">
                {chan.purpose && (
                  <span className="hrow gap-1">
                    <span className="muted">{t('board.purpose')}</span>
                    {chan.purpose}
                  </span>
                )}
                <span className="hrow gap-1">
                  <span className="muted">{t('board.you')}</span>
                  {t(
                    chan.closed
                      ? 'board.chArchived'
                      : chanIn === 'in'
                        ? 'board.chIn'
                        : chanIn === 'called'
                          ? 'board.chCalled'
                          : 'board.chReads',
                  )}
                </span>
              </div>
            </div>
          )}
          {item && (
            <div className="toolbar xs">
              <div className="hrow gap-4">
                {fact('board.state', t(`factory.state.${item.state}`))}
                {fact('board.builder', builder && (builder.title || builder.id))}
                {fact('board.review', item.review && t('board.round', { n: item.review.round }))}
                {fact(
                  'board.pr',
                  pr && (
                    <Link
                      href={pr.url}
                      kind="git"
                      host={host}
                      className="no-ext"
                    >
                      #{pr.n}
                    </Link>
                  ),
                )}
              </div>
            </div>
          )}
          <div className="feed-cols">
            <TicketRefs.Provider value={(k) => (tickets.includes(k) || items.some((x) => x.key === k)) && ticket(k)}>
              <div
                className="feed-stream"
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
                  className="inspector feed-thread"
                  aria-label={t('board.thread')}
                >
                  <div className="panel-head">
                    <span className="hrow gap-2">
                      <b>{t('board.thread')}</b>
                      <span className="muted trunc">{who(thread.post.author, chats)}</span>
                    </span>
                    <IconButton
                      icon="x"
                      label={t('settings.close')}
                      onClick={() => openThread(null)}
                    />
                  </div>
                  <div className="feed-stream">
                    {postRow(thread.post, undefined, false, d)}
                    {thread.replies.map((r, k, a) => postRow(r, a[k - 1] ?? thread.post, false, d))}
                  </div>
                </aside>
              )}
            </TicketRefs.Provider>
          </div>
          {f.k === 'channel' && chanIn !== 'in' ? (
            <div className="feed-comp">
              <div className="info-strip">
                <span className="hrow gap-2 muted">
                  <Icon
                    name="eye"
                    size={13}
                  />
                  {t(chan?.closed ? 'board.chArchived' : chanIn === 'called' ? 'board.chCalled' : 'board.readOnly')}
                </span>
                {chan && chanIn === 'called' && (
                  <button
                    className="btn sm solid"
                    onClick={() => joinCh(chan)}
                  >
                    {t('board.join')}
                  </button>
                )}
              </div>
            </div>
          ) : (
            <div className="feed-comp">
              {feedOff && (
                <div className="hrow gap-2 muted">
                  {t('board.projectOff')}
                  <button
                    className="link"
                    onClick={() => void run(client.call(host, 'settings.setLocal', { project, patch: { feed: true } }))}
                  >
                    {t('board.turnOn')}
                  </button>
                </div>
              )}
              {reply && (
                <div className="hrow gap-2 muted">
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
                {tag && (
                  <button
                    className="chip on hstack gap-1"
                    aria-label={t('board.untag', { tag })}
                    onClick={() => setTag(null)}
                  >
                    {tag}
                    <Icon
                      name="x"
                      size={10}
                    />
                  </button>
                )}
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
                    if (comp && (e.key === 'Tab' || e.key === 'Enter'))
                      return (e.preventDefault(), pick(comp.items[0]!))
                  }}
                />
              </div>
              <div className="hrow gap-2 xs muted">
                <span className="grow">{t('board.hint')}</span>
                <button
                  className="btn sm solid"
                  disabled={busy || !text.trim()}
                  onClick={say}
                >
                  {t('board.post')} <kbd>{kbd('↵')}</kbd>
                </button>
              </div>
            </div>
          )}
        </div>
        {ctx && (
          <Menu
            anchor={ctx.at}
            items={ctx.items}
            close={() => setCtx(null)}
          />
        )}
      </section>
    </LinkHost.Provider>
  )
}
