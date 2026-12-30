/** @jsxImportSource react */
// The feed of all projects (DD-239): every project's posts in time order, each with its project; the list's projects
// each a filter; the human's post to one project, the open one's by default, a reply to its post's.
// Agents stay in their project: this view only reads each board and posts to one.
import { useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react'

import {
  feedScopes,
  feedAllView,
  muteLabel,
  pageKey,
  pickedOf,
  scopeOf,
  threadOf,
  threads,
  useNextWait,
  type FeedScope,
  sayOnBoard,
} from '../../client/board/board.ts'
import { useFeedAll } from '../../client/board/use-feed-all.ts'
import { chatNamed } from '../../client/hosts/rows.ts'
import { run } from '../../client/notices.ts'
import { projectOrigin, state, ticketIdOf } from '../../client/store.ts'
import { ticketIdIn } from '../../client/tickets/links.ts'
import { t, tn } from '../../i18n/index.ts'
import { liveIn, taggable, type Post, type PostId, type ProjectId } from '../../protocol.ts'
import type { WsClient } from '../app-types.ts'
import { labelMenu, scopeMenu } from '../items/board.ts'
import { prefsMarks } from '../prefs.ts'
import { copy } from '../tauri.ts'
import { Icon } from '../ui/icons.tsx'
import { Menu, type MenuItems, MenuButton } from '../ui/menu.tsx'
import { Empty, IconButton, TicketChip } from '../ui/ui.tsx'
import { feedRows, threadPane, useFeedField } from './feed.tsx'
import { type PostDeps } from './post.tsx'
import { dot, ScopeSwitch, type FeedGo } from './side.tsx'

type View = { only?: string } // only: a project's key

export function BoardAll({
  client,
  host,
  project,
  close,
  nav,
  go,
  openTicket,
}: {
  client: WsClient
  host: string // the open project's: a post goes to it by default
  project: ProjectId
  close: () => void
  nav?: ReactNode
  go: FeedGo
  openTicket?: (id: string) => void // by its ticketId
}) {
  const scopes = feedScopes(state.hosts, { host, project })
  const { posts, where, home, loaded } = useFeedAll(client, scopes)
  const [v, setV] = useState<View>({})
  const [to, setTo] = useState(() => scopeOf(scopes, host, project)?.key ?? scopes[0]?.key ?? '')
  const [reply, setReply] = useState<Post | null>(null)
  const [open, setOpen] = useState<PostId | null>(null)
  const [ctx, setCtx] = useState<{ at: { x: number; y: number }; items: MenuItems } | null>(null)
  const [jump, setJump] = useState<PostId | null>(null)
  const nextWait = useNextWait()
  const feed = useRef<HTMLDivElement>(null),
    box = useRef<HTMLTextAreaElement>(null),
    answering = useRef<PostId | null>(null),
    stick = useRef(true)

  const hostOf = (s: { host: string }) => state.hosts.find((h) => h.name === s.host)
  const sessionsOf = (s: { host: string }) => hostOf(s)?.sessions ?? []
  const { shown, waiting, youIn, muted } = feedAllView(prefsMarks, scopes, { posts, where }, v.only)
  const feedThreads = threads(shown, { k: 'all' })
  const thread = open ? threadOf(posts, open) : undefined
  const openThread = (p: Post | null) => {
    const th = p && threadOf(posts, p.id)
    ;(setOpen(th?.post.id ?? null), setReply(th?.post ?? null))
  }
  // the reply cancelled: back to the open thread's post, else the thread goes
  const unreply = () => (thread && reply?.id !== thread.post.id ? setReply(thread.post) : openThread(null))
  // where a post goes: the reply's post's own copy, else the project picked; target names its project
  const target = reply ? where.get(reply.id) : scopes.find((s) => s.key === to),
    dest = reply ? home.get(reply.id) : target
  const chats = dest ? sessionsOf(dest).filter((s) => taggable(s, dest.project)) : []

  useLayoutEffect(() => {
    const el = feed.current
    if (el && jump) {
      const to = el.querySelector(`[data-post="${CSS.escape(jump)}"]`)
      if (to) to.scrollIntoView({ block: 'center' })
      else {
        const p = posts.find((x) => x.id === jump)
        if (p) openThread(p)
      }
      setJump(null)
      return
    }
    if (el && loaded && stick.current) el.scrollTop = el.scrollHeight
  }, [posts.length, loaded, v.only, jump])

  // To the post's project when it answers one (its channel kept), else to the project picked.
  const post = (x: string, parent?: Post | null) => {
    const s = parent ? home.get(parent.id) : target
    if (!s) return Promise.resolve()
    if (!parent) stick.current = true // before the call: the post can show before its answer
    return sayOnBoard(client.call, s.host, {
      project: s.project,
      text: x,
      ...(parent && { parent: parent.id }),
      ...(parent?.channel && { channel: parent.channel }),
    })
  }
  // A post's deps by the copy it was read from (its host's chats, hides and mutes there), labelled with its scope.
  const depsOf = (c: { host: string; project: ProjectId } | undefined, s: FeedScope | undefined): PostDeps => {
    const h = c && hostOf(c),
      ss = h?.sessions ?? []
    return {
      origin: c && projectOrigin(c.host, c.project),
      chats: c ? ss.filter((x) => liveIn(x, c.project)) : [],
      chat: (id) => ss.find((x) => x.id === id),
      named: (id) => h && chatNamed(h, id)?.title,
      ticket: (key) => (
        <TicketChip
          key={`t:${key}`}
          k={key}
          open={openTicket && (() => openTicket(c ? ticketIdOf(c.host, c.project, key) : ticketIdIn(key, undefined)))}
          menu={
            s
            && ((e: MouseEvent) => {
              const at = pageKey(s.host, s.project)
              setCtx({
                at: { x: e.clientX, y: e.clientY },
                items: labelMenu(
                  { key, muted: prefsMarks.load(at).muted.includes(key) },
                  { mute: (k, on) => muteLabel(prefsMarks, at, k, on), copy },
                ),
              })
            })
          }
        />
      ),
      picked: (p) => pickedOf(p, posts) ?? (answering.current === p.id ? '' : undefined),
      reply: (p) => (setReply(p), box.current?.focus()),
      thread: openThread,
      hide: (p) => c && void run(client.call(c.host, 'board.hide', { id: p.id, hidden: !p.hidden })),
      mute: (x) => c && void run(client.call(c.host, 'board.mute', { session: x.id, muted: !x.muted })),
      join: () => undefined,
      answer: (p, label) => {
        if (answering.current) return
        answering.current = p.id
        void run(post(label, p)).finally(() => (answering.current = null))
      },
      where: () =>
        s && (
          <span className="badge line gap-1">
            {dot(s.n)}
            {s.name}
          </span>
        ),
    }
  }
  const deps = new Map(scopes.flatMap((s) => s.on.map((c) => [`${c.host}/${c.project}`, depsOf(c, s)] as const)))
  const dOf = (p: Post) =>
    ((c) => (c && deps.get(`${c.host}/${c.project}`)) || depsOf(undefined, undefined))(home.get(p.id))
  // A post goes on from the one above only in the same project.
  const rows = feedRows(feedThreads, dOf, (p, above) => where.get(above.id) === where.get(p.id))

  const item = (x: View, glyph: ReactNode, name: string, n?: number) => {
    const on = x.only === v.only
    return (
      <button
        key={x.only ?? 'all'}
        type="button"
        className={`nav-it${on ? ' on' : ''}${n ? ' strong' : ''}`}
        aria-current={on}
        onClick={() => (setV(x), openThread(null), x.only && setTo(x.only))}
      >
        <span className="lead">
          {glyph != null && <span className="ic-slot">{glyph}</span>}
          <span className="trunc">{name}</span>
        </span>
        {!!n && <span className="meta">{n}</span>}
      </button>
    )
  }
  const viewed = v.only ? scopes.find((s) => s.key === v.only) : undefined
  const jumpWait = () => {
    const p = nextWait(waiting)
    if (p) setJump(p.id)
  }
  const field = useFeedField({
    box,
    chats,
    tickets: [],
    reply: reply && { post: reply, chats: dOf(reply).chats, cancel: unreply },
    to: (
      <MenuButton
        className="chip hstack gap-1"
        label={t('board.pickProject')}
        disabled={!!reply}
        items={() => scopeMenu({ scopes, on: to, all: false }, { pick: (s) => s && setTo(s.key), dot })}
      >
        {target && dot(target.n)}
        {target ? t('board.to', { project: target.name }) : ''}
        {!reply && (
          <Icon
            name="chevronDown"
            size={11}
          />
        )}
      </MenuButton>
    ),
    off: !dest, // no copy to post to (its host gone): the text stays
    send: (x) => post(x, reply).then(() => setReply(open ? (thread?.post ?? null) : null)),
  })

  return (
    <section
      className="feed"
      aria-label={t('board.title')}
    >
      <nav
        className="rail"
        aria-label={t('board.views')}
      >
        <div className="topbar">
          <span className="strong">{t('board.title')}</span>
        </div>
        <div className="rail-scroll">
          <div className="rail-group">{item({}, null, t('board.allProjects'))}</div>
          {scopes.length > 0 && (
            <div className="rail-group">
              <div className="rail-lbl">{t('board.projects')}</div>
              {scopes.map((s) => item({ only: s.key }, dot(s.n), s.name, youIn(s.key)))}
            </div>
          )}
          {muted.length > 0 && (
            <div className="rail-group">
              {muted.map(({ s, label }) => (
                <button
                  key={`m:${s.key}:${label}`}
                  type="button"
                  title={t('board.unmuteLabel')}
                  className="nav-it mute"
                  onClick={() => muteLabel(prefsMarks, pageKey(s.host, s.project), label, false)}
                >
                  <span className="lead">
                    {dot(s.n)}
                    <span className="trunc">{label}</span>
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>
      </nav>
      <div className="feed-col">
        <header
          className="topbar"
          data-tauri-drag-region
        >
          <div className="hrow gap-2 grow">
            {nav}
            {viewed && dot(viewed.n)}
            <h1 className={`title trunc${viewed ? '' : ' feed-dup'}`}>
              {viewed ? viewed.name : t('board.allProjects')}
            </h1>
            <ScopeSwitch
              host={host}
              project={project}
              all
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
            {viewed && (
              <button
                className="btn ghost sm"
                onClick={() => go({ host: viewed.host, project: viewed.project })}
              >
                {t('board.pickProject')}
              </button>
            )}
            <IconButton
              icon="x"
              label={`${t('settings.close')} (esc)`}
              onClick={close}
            />
          </div>
        </header>
        <div className="feed-cols">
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
          {thread && threadPane(thread, dOf(thread.post), () => openThread(null))}
        </div>
        <div className="feed-comp">{field}</div>
      </div>
      {ctx && (
        <Menu
          anchor={ctx.at}
          items={ctx.items}
          close={() => setCtx(null)}
        />
      )}
    </section>
  )
}
