/** @jsxImportSource react */
// A project's board (board.list), live while open, as a messenger: its views in a list beside the feed (board-side.tsx),
// the view's head (a label's ticket as the factory has it, a chat's state), the feed oldest first (a post with its last
// replies under it, the rest in the thread beside the feed), and the human's composer with @ chat and # ticket
// completion, the view's tag put in front.
import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react'

import {
  merged,
  NO_MARKS,
  humanIn,
  lastAsk,
  onChannel,
  onPost,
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
  withChannel,
  withPost,
  withTag,
  type BoardFilter,
  type BoardLabel,
  type BoardMarks,
} from '../client/board.ts'
import { duckLabel } from '../client/ducks.ts'
import { prOfItem, titleOf } from '../client/lane.ts'
import { notifyError, state } from '../client/store.ts'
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
import { clock, postRow, type PostDeps } from './board-post.tsx'
import { boardSide, ScopeSwitch, type FeedGo } from './board-side.tsx'
import { labelMenu } from './items/board.ts'
import { isMod, kbd, keyChar, MAC } from './keys.ts'
import { Link, LinkHost, TicketRefs } from './markdown.tsx'
import { run, type Client } from './modals.tsx'
import { prefs, setPrefs } from './prefs.ts'
import { copy } from './tauri.ts'
import { Icon } from './ui/icons.tsx'
import { Menu, type MenuItems } from './ui/menu.tsx'
import { Empty, IconButton, TicketChip } from './ui/ui.tsx'

export type Completion = { label: string; insert: string }
// The @ or # word the caret ends: this project's chats (hostd tags by id) or the loaded posts' tickets; null: none.
export function complete(
  text: string,
  caret: number,
  chats: readonly Pick<Session, 'id' | 'title' | 'handle'>[],
  tickets: readonly string[],
): { from: number; items: Completion[] } | null {
  const m = /(?:^|[\s(])([@#])([\w-]*)$/.exec(text.slice(0, caret))
  if (!m) return null
  const q = m[2]!.toLowerCase(),
    from = caret - m[2]!.length - 1
  const items =
    m[1] === '@'
      ? chats
          .filter((s) =>
            [s.id, s.title, s.handle, s.handle && duckLabel(s.handle)].some((x) => x?.toLowerCase().includes(q)),
          )
          .map((s) => ({
            label: s.handle ? `${duckLabel(s.handle)} @${s.handle} · ${s.title}` : `${s.title || s.id} · ${s.id}`,
            insert: `@${s.handle ?? s.id}`,
          }))
      : tickets.filter((k) => k.toLowerCase().startsWith(q)).map((k) => ({ label: `#${k}`, insert: `#${k}` }))
  return items.length ? { from, items: items.slice(0, 8) } : null
}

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
  client: Client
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
  const [posts, setPosts] = useState<Post[]>([])
  const [loaded, setLoaded] = useState(false)
  const [items, setItems] = useState<FactoryItem[]>([]) // the project's factory items: its tickets' states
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
  const [channels, setChannels] = useState<Channel[]>([])
  const feed = useRef<HTMLDivElement>(null),
    box = useRef<HTMLTextAreaElement>(null),
    answering = useRef<PostId | null>(null), // the post an option's pick is on its way to
    stick = useRef(true), // the feed sits at its bottom: a new post keeps it there
    placed = useRef(false)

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
    ;(setPosts([]), setLoaded(false), (placed.current = false))
    void client.call(host, 'board.list', { project }).then(
      (r) => live && (setPosts((ps) => merged(r, ps)), setLoaded(true)),
      (e) => live && (setLoaded(true), notifyError(e)),
    )
    const read = () =>
      void client.call(host, 'factory.list', { project }).then(
        (r) => live && setItems(r.items),
        () => {},
      )
    read()
    seen()
    const off = onPost(
      client,
      host,
      project,
      (p, fresh) => (setPosts((ps) => withPost(ps, p)), toastable(p, fresh) && seen()),
    )
    const offF = client.on((u) => void (u.type === 'factory' && u.host === host && u.project === project && read()))
    void client.call(host, 'channel.list', { project }).then(
      (r) => live && setChannels(r),
      () => {},
    )
    const offC = onChannel(client, host, project, (c) => setChannels((cs) => withChannel(cs, c)))
    return () => void ((live = false), off(), offF(), offC())
  }, [host, project])
  // The view shown is read up to its newest post.
  useEffect(() => void (loaded && save((m) => readAll(posts, f, m))), [loaded, posts, viewKey(f)])
  useEffect(() => setTag(viewTag(f)), [viewKey(f)])

  const h = state.hosts.find((x) => x.name === host)
  const chats = h?.sessions.filter((s) => liveIn(s, project)) ?? [] // the list's, out of the feed ones greyed
  const projFeed = h?.projects.find((p) => p.id === project)?.feed
  const feedOff = projFeed === false
  const chat = (id: string) => h?.sessions.find((s) => s.id === id)
  const feedThreads = threads(posts, f, marks.muted)
  const thread = open ? threadOf(posts, open) : undefined
  const tickets = ticketsOf(posts)
  const side = sideOf(posts, items, chats, marks, channels)
  const chan = f.k === 'channel' ? channels.find((c) => c.id === f.id) : undefined
  const chanIn = chan && !chan.closed ? humanIn(chan) : undefined
  const chMethod = (m: 'channel.join' | 'channel.close', c: Channel) =>
    void run(client.call(host, m, { project, channel: c.id }).then((n) => setChannels((cs) => withChannel(cs, n))))
  const joinCh = (c: Channel) => chMethod('channel.join', c)
  const [closing, setClosing] = useState(false) // Close channel asked once: the second click closes
  const comp = complete(
    text,
    caret,
    chats.filter((s) => taggable(s, project)), // the chats hostd tags
    tickets,
  )

  useLayoutEffect(() => {
    const el = feed.current
    if (!el || !loaded) return
    if (!placed.current) {
      placed.current = true
      const to = at && el.querySelector(`[data-post="${CSS.escape(at)}"]`)
      if (to) return to.scrollIntoView({ block: 'center' })
    } else if (!stick.current) return
    el.scrollTop = el.scrollHeight
  }, [posts.length, loaded, viewKey(f)])

  const pick = (c: Completion) => {
    if (!comp) return
    const v = `${text.slice(0, comp.from)}${c.insert} ${text.slice(caret)}`,
      to = comp.from + c.insert.length + 1
    ;(setText(v), setCaret(to))
    requestAnimationFrame(() => (box.current?.focus(), box.current?.setSelectionRange(to, to)))
  }
  const post = (v: string, parent?: Post | null) =>
    client
      .call(host, 'board.say', {
        project,
        text: v,
        ...(parent && { parent: parent.id }),
        ...((ch) => ch && { channel: ch })(parent?.channel ?? (f.k === 'channel' ? f.id : undefined)),
      })
      .then((p) => (setPosts((ps) => withPost(ps, p)), (stick.current = true)))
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
  const rows = feedThreads.map(({ post: p, replies }, i) => {
    const above = feedThreads[i - 1],
      prev = above && !above.replies.length ? above.post : undefined,
      more = replies.length - REPLIES_SHOWN
    return (
      <div
        key={p.id}
        className="bd-thread"
      >
        {postRow(p, prev, true, d)}
        {replies.length > 0 && (
          <div className="bd-replies">
            {more > 0 && (
              <button
                className="link small"
                onClick={() => openThread(p)}
              >
                {t('board.replies', { n: more })}
              </button>
            )}
            {replies.slice(-REPLIES_SHOWN).map((r, k, a) => postRow(r, a[k - 1], false, d))}
          </div>
        )}
      </div>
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
      <div key={k}>
        <span>{t(k)}</span>
        {v}
      </div>
    )
  const head =
    f.k === 'ticket' ? (
      <>
        {ticket(f.key)}
        <b>{item ? titleOf(item) : f.key}</b>
      </>
    ) : f.k === 'channel' ? (
      <>
        <Icon
          name="lock"
          size={13}
        />
        <b>{chan?.name ?? f.id}</b>
        {chan?.members
          .filter((m) => m.left === undefined)
          .map((m) => (
            <span
              key={m.member}
              className="bd-mem"
            >
              {m.member === 'human'
                ? t('board.me')
                : ((s) => (s ? who({ kind: 'chat', id: s.id, title: s.title }, chats) : m.member))(chat(m.member))}
            </span>
          ))}
      </>
    ) : f.k === 'chat' ? (
      <>
        <b>{viewed?.title || f.id}</b>
        {viewed && (
          <span className="dim">
            {f.id} · {viewed.agent} · {t(`status.${viewed.status}`)}
          </span>
        )}
      </>
    ) : (
      <b>
        {t(f.k === 'all' ? 'board.all' : f.k === 'you' ? 'board.you' : f.k === 'none' ? 'board.none' : 'board.hidden')}
      </b>
    )

  return (
    <LinkHost.Provider value={host}>
      <section
        className="work bd"
        aria-label={t('board.title')}
      >
        <div
          className="bar work-bar"
          data-tauri-drag-region
        >
          {nav}
          <span className="crumb">
            <Icon
              name="board"
              size={13}
            />
            <b>{t('board.title')}</b>
            <ScopeSwitch
              host={host}
              project={project}
              go={go}
            />
          </span>
          <span className="grow" />
          <button
            className="chip sm"
            aria-pressed={f.k === 'hidden'}
            onClick={() => view(f.k === 'hidden' ? { k: 'all' } : { k: 'hidden' })}
          >
            {t('board.hidden')}
          </button>
          <IconButton
            icon="x"
            label={`${t('settings.close')} (esc)`}
            onClick={close}
          />
        </div>
        <div className="bd-body">
          {boardSide({ side, f, doneOpen, archOpen }, { pick: view, menu: menuOf, setDoneOpen, setArchOpen })}
          <div className="bd-main">
            <div className="bd-head">
              {head}
              <span className="grow" />
              {f.k === 'all' && (
                <button
                  className="chip sm"
                  aria-pressed={f.bots === false}
                  onClick={() => setF(f.bots === false ? { k: 'all' } : { k: 'all', bots: false })}
                >
                  {t('board.bots')}
                </button>
              )}
              {f.k === 'ticket' && openTicket && (
                <button
                  className="ghost sm"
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
                  className={`sm${closing ? ' danger' : ' ghost'}`}
                  onClick={() => (closing ? (setClosing(false), chMethod('channel.close', chan)) : setClosing(true))}
                  onBlur={() => setClosing(false)}
                >
                  {t(closing ? 'board.closeSure' : 'board.closeChannel')}
                </button>
              )}
              {viewed && openChat && (
                <button
                  className="ghost sm"
                  onClick={() => openChat(host, viewed)}
                >
                  {t('board.openChat')}
                </button>
              )}
            </div>
            {chan && (
              <div className="bd-sum">
                {chan.purpose && (
                  <div>
                    <span>{t('board.purpose')}</span>
                    {chan.purpose}
                  </div>
                )}
                <div>
                  <span>{t('board.you')}</span>
                  {t(
                    chan.closed
                      ? 'board.chArchived'
                      : chanIn === 'in'
                        ? 'board.chIn'
                        : chanIn === 'called'
                          ? 'board.chCalled'
                          : 'board.chReads',
                  )}
                </div>
              </div>
            )}
            {item && (
              <div className="bd-sum">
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
                    >
                      #{pr.n}
                    </Link>
                  ),
                )}
              </div>
            )}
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
                      {postRow(thread.post, undefined, false, d)}
                      {thread.replies.map((r, k, a) => postRow(r, a[k - 1] ?? thread.post, false, d))}
                    </div>
                  </aside>
                )}
              </TicketRefs.Provider>
            </div>
            {f.k === 'channel' && chanIn !== 'in' ? (
              <div className="bd-ro">
                <Icon
                  name="eye"
                  size={13}
                />
                {t(chan?.closed ? 'board.chArchived' : chanIn === 'called' ? 'board.chCalled' : 'board.readOnly')}
                <span className="grow" />
                {chan && chanIn === 'called' && (
                  <button
                    className="sm primary"
                    onClick={() => joinCh(chan)}
                  >
                    {t('board.join')}
                  </button>
                )}
              </div>
            ) : (
              <div className="bd-compose">
                {projFeed === 'local' && <div className="bd-re">{t('board.local')}</div>}
                {feedOff && (
                  <div className="bd-re">
                    {t('board.projectOff')}
                    <button
                      className="link"
                      onClick={() =>
                        void run(client.call(host, 'settings.setLocal', { project, patch: { feed: true } }))
                      }
                    >
                      {t('board.turnOn')}
                    </button>
                  </div>
                )}
                {reply && (
                  <div className="bd-re">
                    <Icon
                      name="reply"
                      size={12}
                    />
                    {t('board.replying', { who: who(reply.author, chats), at: clock(reply.ts) })}
                    <button
                      className="link"
                      onClick={() =>
                        thread && reply?.id !== thread.post.id ? setReply(thread.post) : openThread(null)
                      }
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
                <div className="bd-in">
                  {tag && (
                    <button
                      className="bd-tagx"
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
            )}
          </div>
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
