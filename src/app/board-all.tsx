/** @jsxImportSource react */
// The feed of all projects (DD-239): every project's posts in time order, each with its project; the list's projects
// each a filter; the human's post to one project, the open one's by default, a reply to its post's.
// Agents stay in their project: this view only reads each board and posts to one.
import { useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react'

import {
  feedScopes,
  mutedPost,
  pageKey,
  pickedOf,
  REPLIES_SHOWN,
  saveMarks,
  scopeOf,
  threadOf,
  threads,
  who,
  youOpen,
  type FeedScope,
  sayOnBoard,
  foldQuiet,
} from '../client/board.ts'
import { complete, pickMention, type Mention } from '../client/complete.ts'
import { clock } from '../client/look.ts'
import { run } from '../client/notices.ts'
import { state } from '../client/store.ts'
import { useFeedAll } from '../client/use-feed-all.ts'
import { t, tn } from '../i18n/index.ts'
import { MAX_MESSAGE, liveIn, taggable, type Post, type PostId, type ProjectId } from '../protocol.ts'
import type { WsClient } from './app-types.ts'
import { FoldRow, postRow, type PostDeps } from './board-post.tsx'
import { dot, ScopeSwitch, type FeedGo } from './board-side.tsx'
import { labelMenu, scopeMenu } from './items/board.ts'
import { isMod, kbd, MAC } from './keys.ts'
import { prefs, prefsMarks } from './prefs.ts'
import { copy } from './tauri.ts'
import { Icon } from './ui/icons.tsx'
import { Menu, type MenuItems, MenuButton } from './ui/menu.tsx'
import { Empty, IconButton, TicketChip } from './ui/ui.tsx'
import { unsent } from './unsent.ts'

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
  openTicket?: (key: string) => void
}) {
  const scopes = feedScopes(state.hosts, { host, project })
  const { posts, where, home, loaded } = useFeedAll(client, scopes)
  const [v, setV] = useState<View>({})
  const [to, setTo] = useState(() => scopeOf(scopes, host, project)?.key ?? scopes[0]?.key ?? '')
  const [text, setText] = useState('')
  const [caret, setCaret] = useState(0)
  const [reply, setReply] = useState<Post | null>(null)
  const [open, setOpen] = useState<PostId | null>(null)
  const [busy, setBusy] = useState(false)
  const [ctx, setCtx] = useState<{ at: { x: number; y: number }; items: MenuItems } | null>(null)
  const [jump, setJump] = useState<PostId | null>(null)
  const waitAt = useRef(0)
  const feed = useRef<HTMLDivElement>(null),
    box = useRef<HTMLTextAreaElement>(null),
    answering = useRef<PostId | null>(null),
    stick = useRef(true)

  const sessionsOf = (s: { host: string }) => state.hosts.find((h) => h.name === s.host)?.sessions ?? []
  const mutedOf = (s: FeedScope | undefined) => (s && prefs().board?.[`${s.host}/${s.project}`]?.muted) || []
  // A post's project; a mute of its labels (its project's board marks) keeps it out of All, as there.
  const kept = posts.filter((p) => {
    const s = where.get(p.id)
    return (!v.only || s?.key === v.only) && !mutedPost(p, mutedOf(s))
  })
  const feedThreads = threads(kept, { k: 'all' })
  const thread = open ? threadOf(posts, open) : undefined
  const waits = (p: Post, key?: string) => {
    const s = where.get(p.id)
    return (!key || s?.key === key) && youOpen(p, posts) && !mutedPost(p, mutedOf(s))
  }
  const youIn = (key?: string) => posts.filter((p) => waits(p, key)).length
  const waiting = posts.filter((p) => waits(p, v.only))
  const openThread = (p: Post | null) => {
    const th = p && threadOf(posts, p.id)
    ;(setOpen(th?.post.id ?? null), setReply(th?.post ?? null))
  }
  // where a post goes: the reply's post's own copy, else the project picked; target names its project
  const target = reply ? where.get(reply.id) : scopes.find((s) => s.key === to),
    dest = reply ? home.get(reply.id) : target
  const chats = dest ? sessionsOf(dest).filter((s) => taggable(s, dest.project)) : []
  const comp = complete(text, caret, { chats, tickets: [] })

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

  const pick = (c: Mention) => {
    if (!comp) return
    const { text: x, at } = pickMention(text, comp, c)
    ;(setText(x), setCaret(at))
    requestAnimationFrame(() => (box.current?.focus(), box.current?.setSelectionRange(at, at)))
  }
  // To the post's project when it answers one (its channel kept), else to the project picked.
  const post = (x: string, parent?: Post | null) => {
    const s = parent ? home.get(parent.id) : target
    if (!s) return Promise.resolve()
    return sayOnBoard(client.call, s.host, {
      project: s.project,
      text: x,
      ...(parent && { parent: parent.id }),
      ...(parent?.channel && { channel: parent.channel }),
    }).then(() => void (stick.current = true))
  }
  const say = () => {
    const x = text.trim()
    if (!x || busy || !dest) return // no copy to post to (its host gone): the text stays
    setBusy(true)
    void run(
      post(x, reply).then(() => (setText(unsent(text)), setReply(open ? (thread?.post ?? null) : null))),
    ).finally(() => setBusy(false))
  }
  // A post's deps by the copy it was read from (its host's chats, hides and mutes there), labelled with its scope.
  const depsOf = (c: { host: string; project: ProjectId } | undefined, s: FeedScope | undefined): PostDeps => {
    const ss = c ? sessionsOf(c) : []
    return {
      chats: c ? ss.filter((x) => liveIn(x, c.project)) : [],
      chat: (id) => ss.find((x) => x.id === id),
      ticket: (key) => (
        <TicketChip
          key={`t:${key}`}
          k={key}
          open={openTicket && (() => openTicket(key))}
          menu={
            s
            && ((e: MouseEvent) => {
              const muted = mutedOf(s).includes(key)
              setCtx({
                at: { x: e.clientX, y: e.clientY },
                items: labelMenu(
                  { key, muted },
                  {
                    mute: (k, on) =>
                      saveMarks(prefsMarks, pageKey(s.host, s.project), (m) => ({
                        ...m,
                        muted: on ? [...m.muted, k] : m.muted.filter((x) => x !== k),
                      })),
                    copy,
                  },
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
  const prevOf = (p: Post, above: Post | undefined) =>
    above && where.get(above.id) === where.get(p.id) ? above : undefined
  const rows = foldQuiet(feedThreads).map((x, i, all) => {
    if ('note' in x)
      return (
        <FoldRow
          key={x.posts[0]!.id}
          f={x}
          d={dOf(x.posts[0]!)}
        />
      )
    const { post: p, replies } = x,
      above = ((a) => (a && !('note' in a) ? a : undefined))(all[i - 1]),
      more = replies.length - REPLIES_SHOWN,
      d = dOf(p)
    return postRow(
      p,
      above && !above.replies.length ? prevOf(p, above.post) : undefined,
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
  const td = thread && dOf(thread.post)
  const jumpWait = () => {
    if (!waiting.length) return
    const p = waiting[waitAt.current % waiting.length]!
    waitAt.current += 1
    setJump(p.id)
  }
  const mutedRows = scopes.flatMap((s) => (!v.only || v.only === s.key ? mutedOf(s) : []).map((key) => ({ s, key })))
  const unmute = (s: FeedScope, key: string) =>
    saveMarks(prefsMarks, pageKey(s.host, s.project), (m) => ({ ...m, muted: m.muted.filter((x) => x !== key) }))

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
          {mutedRows.length > 0 && (
            <div className="rail-group">
              {mutedRows.map(({ s, key }) => (
                <button
                  key={`m:${s.key}:${key}`}
                  type="button"
                  title={t('board.unmuteLabel')}
                  className="nav-it mute"
                  onClick={() => unmute(s, key)}
                >
                  <span className="lead">
                    {dot(s.n)}
                    <span className="trunc">{key}</span>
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
            <h1 className="title trunc">{viewed ? viewed.name : t('board.allProjects')}</h1>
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
          {thread && td && (
            <aside
              className="inspector feed-thread"
              aria-label={t('board.thread')}
            >
              <div className="panel-head">
                <span className="hrow gap-2">
                  <b>{t('board.thread')}</b>
                  <span className="muted trunc">{who(thread.post.author, td.chats)}</span>
                </span>
                <IconButton
                  icon="x"
                  label={t('settings.close')}
                  onClick={() => openThread(null)}
                />
              </div>
              <div className="feed-stream">
                {postRow(thread.post, undefined, false, td)}
                {thread.replies.map((r, k, a) => postRow(r, a[k - 1] ?? thread.post, false, td))}
              </div>
            </aside>
          )}
        </div>
        <div className="feed-comp">
          {reply && (
            <div className="hrow gap-2 muted">
              <Icon
                name="reply"
                size={12}
              />
              {t('board.replying', { who: who(reply.author, dOf(reply).chats), at: clock(reply.ts) })}
              <button
                className="link"
                onClick={() => (thread && reply.id !== thread.post.id ? setReply(thread.post) : openThread(null))}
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
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => pick(c)}
                >
                  <span className="trunc">{c.label}</span>
                  {c.detail && <span className="meta">{c.detail}</span>}
                </button>
              ))}
            </div>
          )}
          <textarea
            className="textarea w-full"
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
          <div className="hrow gap-2 xs muted">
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
            <span className="grow">{t('board.hint')}</span>
            <button
              className="btn sm solid"
              disabled={busy || !text.trim() || !dest}
              onClick={say}
            >
              {t('board.post')} <kbd>{kbd('↵')}</kbd>
            </button>
          </div>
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
  )
}
