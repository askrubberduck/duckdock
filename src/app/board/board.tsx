/** @jsxImportSource react */
// A project's board (board.list), live while open, as a messenger: the conversation in a list beside the feed
// (board/side.tsx), the view's head (a chat's state), the feed oldest first (a post with its last replies under it, the
// rest in the thread beside the feed), and the human's composer with @ chat and # ticket completion, the view's tag
// put in front.
import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react'

import {
  humanIn,
  lastAsk,
  pickedOf,
  REPLIES_SHOWN,
  sideOf,
  threadOf,
  threads,
  ticketsOf,
  viewKey,
  viewTag,
  waitingOf,
  who,
  withTag,
  type BoardFilter,
  channelAct,
  sayOnBoard,
  pageKey,
  muteLabel,
  useBoardMarks,
  useNextWait,
  viewOfPost,
  useBoardOpen,
  useBoardPage,
} from '../../client/board/board.ts'
import { titleOf } from '../../client/factory/lane.ts'
import { chatNamed } from '../../client/hosts/rows.ts'
import { agentName } from '../../client/look.ts'
import { run } from '../../client/notices.ts'
import { state, ticketIdOf } from '../../client/store.ts'
import { t, tn } from '../../i18n/index.ts'
import {
  liveIn,
  taggable,
  type Channel,
  type Post,
  type PostId,
  type ProjectId,
  type Session,
  placeOf,
} from '../../protocol.ts'
import type { WsClient } from '../app-types.ts'
import { LinkHost, TicketRefs } from '../chat/markdown.tsx'
import { labelMenu } from '../items/board.ts'
import { keyChar } from '../keys.ts'
import { prefsMarks } from '../prefs.ts'
import { copy } from '../tauri.ts'
import { Icon } from '../ui/icons.tsx'
import { Menu, type MenuItems } from '../ui/menu.tsx'
import { Empty, IconButton, TicketChip } from '../ui/ui.tsx'
import { feedRows, threadPane, useFeedField } from './feed.tsx'
import { type PostDeps } from './post.tsx'
import { boardSide, ScopeSwitch, type FeedGo } from './side.tsx'

const NO_POSTS: Post[] = [],
  NO_CHANNELS: Channel[] = []
export function Board({
  client,
  host,
  project,
  at,
  view: first,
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
  view?: BoardFilter // the view it opens in; absent: the project stream
  close: () => void
  nav?: ReactNode
  go: FeedGo // another project's feed, or all projects'
  openTicket?: (id: string) => void // by its ticketId
  openFactory?: (key: string) => void // the factory on the ticket's card
  openChat?: (host: string, s: Session) => void
}) {
  // the project's page in the board domain (client/board/board.ts): its last one shows at once when it opens again
  const page = useBoardPage(host, project)
  const posts = page?.posts ?? NO_POSTS,
    loaded = !!page?.loaded,
    channels = page?.channels ?? NO_CHANNELS
  const [f, setF] = useState<BoardFilter>(first ?? { k: 'all' })
  const [tag, setTag] = useState<string | null>(null)
  const [reply, setReply] = useState<Post | null>(null)
  const [open, setOpen] = useState<PostId | null>(null) // the thread beside the feed: its top post's id
  const [ctx, setCtx] = useState<{ at: { x: number; y: number }; items: MenuItems } | null>(null)
  const [archOpen, setArchOpen] = useState(false) // the list's channel archive, unfolded
  const [jump, setJump] = useState<PostId | null>(null) // a waiting post the header count asked for
  const nextWait = useNextWait()
  const feed = useRef<HTMLDivElement>(null),
    box = useRef<HTMLTextAreaElement>(null),
    answering = useRef<PostId | null>(null), // the post an option's pick is on its way to
    stick = useRef(true), // the feed sits at its bottom: a new post keeps it there
    placed = useRef(false)
  useEffect(() => void (placed.current = false), [host, project])
  // ponytail: the newest BOARD_PAGE posts only; page back with board.list's before once a board outgrows it
  // read: this open's read settled: the post at is placed in its answer, not in the last page shown meanwhile
  const { items, read } = useBoardOpen(client, host, project)
  const marks = useBoardMarks(prefsMarks, pageKey(host, project), { posts, loaded, f })
  const mute = (label: string, on: boolean) => muteLabel(prefsMarks, pageKey(host, project), label, on)
  useEffect(() => setTag(viewTag(f)), [viewKey(f)])

  const h = state.hosts.find((x) => x.name === host)
  const chats = h?.sessions.filter((s) => liveIn(s, project)) ?? [] // the list's, out of the feed ones greyed
  const proj = h?.projects.find((p) => p.id === project)
  const pname = proj?.name ?? project
  const feedOff = proj?.feed === false
  const chat = (id: string) => h?.sessions.find((s) => s.id === id)
  const feedThreads = threads(posts, f, marks.muted)
  const thread = open ? threadOf(posts, open) : undefined
  const tickets = ticketsOf(posts)
  const side = sideOf(posts, chats, marks, channels)
  const waiting = waitingOf(posts, marks.muted)
  const chan = f.k === 'channel' ? channels.find((c) => c.id === f.id) : undefined
  const chanIn = chan && !chan.closed ? humanIn(chan) : undefined
  const chMethod = (m: 'channel.join' | 'channel.close', c: Channel) =>
    void run(channelAct(client.call, host, m, { project, channel: c.id }))
  const joinCh = (c: Channel) => chMethod('channel.join', c)
  const [closing, setClosing] = useState(false) // Close channel asked once: the second click closes

  useLayoutEffect(() => {
    const el = feed.current
    if (!el || !loaded) return
    if (!placed.current && read) {
      placed.current = true
      const to = at && el.querySelector(`[data-post="${CSS.escape(at)}"]`)
      if (to) return to.scrollIntoView({ block: 'center' })
      // a reply folded under its thread: the thread beside the feed shows it
      const p = at && posts.find((x) => x.id === at)
      if (p) openThread(p)
    } else if (jump) {
      const to = el.querySelector(`[data-post="${CSS.escape(jump)}"]`)
      if (to) {
        to.scrollIntoView({ block: 'center' })
        setJump(null)
        return
      }
      const p = posts.find((x) => x.id === jump)
      if (p) openThread(p)
      setJump(null)
      return
    } else if (placed.current && !stick.current) return
    el.scrollTop = el.scrollHeight
  }, [posts.length, loaded, read, viewKey(f), jump])

  const post = (v: string, parent?: Post | null) => {
    if (!parent) stick.current = true // before the call: the post can show before its answer
    return sayOnBoard(client.call, host, {
      project,
      text: v,
      ...(parent && { parent: parent.id }),
      ...((ch) => ch && { channel: ch })(parent?.channel ?? (f.k === 'channel' ? f.id : undefined)),
    })
  }
  const openThread = (p: Post | null) => {
    const th = p && threadOf(posts, p.id)
    ;(setOpen(th?.post.id ?? null), setReply(th?.post ?? null))
  }
  // the reply cancelled: back to the open thread's post, else the thread goes
  const unreply = () => (thread && reply?.id !== thread.post.id ? setReply(thread.post) : openThread(null))
  const view = (x: BoardFilter) => (setF(x), openThread(null))
  const ticket = (key: string) => {
    const i = items.find((x) => x.key === key)
    return (
      <TicketChip
        key={`t:${key}`}
        k={key}
        state={i && placeOf(i)}
        title={i && titleOf(i)}
        open={openTicket && (() => openTicket(ticketIdOf(host, project, key)))}
        menu={(e) => menuOf(key, e)}
      />
    )
  }
  const menuOf = (key: string, e: MouseEvent) =>
    setCtx({
      at: { x: e.clientX, y: e.clientY },
      items: labelMenu(
        ((i) => ({
          key,
          muted: marks.muted.includes(key),
          ...(i?.url && { url: i.url }),
          ...(i && { onLine: true }),
        }))(items.find((x) => x.key === key)),
        {
          mute,
          ...(openFactory && { openFactory }),
          copy,
        },
      ),
    })
  const jumpWait = () => {
    const p = nextWait(waiting)
    if (!p) return
    const next = viewOfPost(p)
    if (viewKey(f) !== viewKey(next)) view(next)
    setJump(p.id)
  }
  const d: PostDeps = {
    chats,
    chat,
    named: (id) => h && chatNamed(h, id)?.title,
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

  const rows = feedRows(feedThreads, () => d)
  // 1–9 with no field focused: an option of the newest open ask shown (the thread's, when one is open). A focused
  // option group picks its own post first (board/post.tsx); macOS's webview seldom puts the focus there.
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

  // The view's head: the project stream, a chat's state, a channel, Hidden.
  const viewed = f.k === 'chat' ? chat(f.id) : undefined
  const head =
    f.k === 'channel' ? (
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
            {f.id} · {agentName(viewed.agent)} · {t(`status.${viewed.status}`)}
          </span>
        )}
      </>
    ) : (
      <h1 className={`title trunc${f.k === 'all' ? ' feed-dup' : ''}`}>
        {f.k === 'hidden' ? t('board.hidden') : pname}
      </h1>
    )
  const field = useFeedField({
    box,
    chats: chats.filter((s) => taggable(s, project)), // the chats hostd tags
    tickets: tickets.map((key) => ({ key })),
    reply: reply && { post: reply, chats, cancel: unreply },
    tag: tag && (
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
    ),
    send: (v) => post(reply ? v : withTag(v, tag), reply).then(() => setReply(open ? (thread?.post ?? null) : null)),
  })

  return (
    <LinkHost.Provider value={host}>
      <section
        className="feed"
        aria-label={t('board.title')}
      >
        {boardSide(
          { side, f, name: pname, archOpen },
          {
            pick: view,
            setArchOpen,
            unmute: (key) => mute(key, false),
          },
        )}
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
              {waiting.length > 0 && (
                <button
                  className="chip"
                  title={tn('side.boardYou', waiting.length)}
                  onClick={jumpWait}
                >
                  {waiting.length}
                </button>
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
              {thread && threadPane(thread, d, () => openThread(null))}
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
              {field}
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
