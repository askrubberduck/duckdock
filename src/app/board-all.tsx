/** @jsxImportSource react */
// The feed of all projects (DD-239): every project's posts in time order, each with its project; the list's @you, All
// and the projects, each a filter; the human's post to one project, the open one's by default, a reply to its post's.
// Agents stay in their project: this view only reads each board and posts to one.
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'

import {
  feedScopes,
  mutedPost,
  pickedOf,
  REPLIES_SHOWN,
  scopeOf,
  threadOf,
  threads,
  who,
  youOpen,
  type FeedScope,
  sayOnBoard,
} from '../client/board.ts'
import { complete, pickMention, type Mention } from '../client/complete.ts'
import { clock } from '../client/look.ts'
import { notifyError, state, run } from '../client/store.ts'
import { useFeedAll } from '../client/use-feed-all.ts'
import { t } from '../i18n/index.ts'
import { MAX_MESSAGE, liveIn, taggable, type Post, type PostId, type ProjectId } from '../protocol.ts'
import type { WsClient } from './app-types.ts'
import { postRow, type PostDeps } from './board-post.tsx'
import { dot, ScopeSwitch, type FeedGo } from './board-side.tsx'
import { scopeMenu } from './items/board.ts'
import { isMod, kbd, MAC } from './keys.ts'
import { prefs } from './prefs.ts'
import { Icon } from './ui/icons.tsx'
import { MenuButton } from './ui/menu.tsx'
import { Empty, IconButton, TicketChip } from './ui/ui.tsx'

type View = { k: 'all' | 'you'; bots?: false; only?: string } // only: a project's key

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
  const { posts, where, home, loaded } = useFeedAll(client, scopes, { fail: notifyError })
  const [v, setV] = useState<View>({ k: 'all' })
  const [to, setTo] = useState(() => scopeOf(scopes, host, project)?.key ?? scopes[0]?.key ?? '')
  const [text, setText] = useState('')
  const [caret, setCaret] = useState(0)
  const [reply, setReply] = useState<Post | null>(null)
  const [open, setOpen] = useState<PostId | null>(null)
  const [busy, setBusy] = useState(false)
  const feed = useRef<HTMLDivElement>(null),
    box = useRef<HTMLTextAreaElement>(null),
    answering = useRef<PostId | null>(null),
    stick = useRef(true)

  const sessionsOf = (s: { host: string }) => state.hosts.find((h) => h.name === s.host)?.sessions ?? []
  const mutedOf = (s: FeedScope | undefined) => (s && prefs().board?.[`${s.host}/${s.project}`]?.muted) || []
  // A post's project; a mute of its labels (its project's board marks) keeps it out of All, as there.
  const kept = posts.filter((p) => {
    const s = where.get(p.id)
    return (!v.only || s?.key === v.only) && (v.k === 'you' || !mutedPost(p, mutedOf(s)))
  })
  const feedThreads = threads(
    kept,
    v.k === 'you' ? { k: 'you' } : { k: 'all', ...(v.bots === false && { bots: false }) },
  )
  const thread = open ? threadOf(posts, open) : undefined
  const youIn = (key?: string) =>
    posts.filter((p) => (!key || where.get(p.id)?.key === key) && youOpen(p, posts)).length
  // where a post goes: the reply's post's own copy, else the project picked; target names its project
  const target = reply ? where.get(reply.id) : scopes.find((s) => s.key === to),
    dest = reply ? home.get(reply.id) : target
  const chats = dest ? sessionsOf(dest).filter((s) => taggable(s, dest.project)) : []
  const comp = complete(text, caret, { chats, tickets: [] })

  useLayoutEffect(() => {
    const el = feed.current
    if (el && loaded && stick.current) el.scrollTop = el.scrollHeight
  }, [posts.length, loaded, v.k, v.only])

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
    void run(post(x, reply).then(() => (setText(''), setReply(open ? (thread?.post ?? null) : null)))).finally(() =>
      setBusy(false),
    )
  }
  const openThread = (p: Post | null) => {
    const th = p && threadOf(posts, p.id)
    ;(setOpen(th?.post.id ?? null), setReply(th?.post ?? null))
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
          <span className="bd-pj">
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
  const rows = feedThreads.map(({ post: p, replies }, i) => {
    const above = feedThreads[i - 1],
      more = replies.length - REPLIES_SHOWN,
      d = dOf(p)
    return (
      <div
        key={p.id}
        className="bd-thread"
      >
        {postRow(p, above && !above.replies.length ? prevOf(p, above.post) : undefined, true, d)}
        {replies.length > 0 && (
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
        )}
      </div>
    )
  })

  const item = (x: View, glyph: ReactNode, name: string, n?: number) => {
    const on = x.k === v.k && x.only === v.only
    return (
      <button
        key={`${x.k}:${x.only ?? ''}`}
        type="button"
        className={`nav-it bd-it${on ? ' on' : ''}${n ? ' un' : ''}`}
        aria-current={on}
        onClick={() => (setV(x), openThread(null), x.only && setTo(x.only))}
      >
        <span className="ic">{glyph}</span>
        <span className="nm trunc">{name}</span>
        {!!n && <span className="b">{n}</span>}
      </button>
    )
  }
  const viewed = v.only ? scopes.find((s) => s.key === v.only) : undefined
  const td = thread && dOf(thread.post)

  return (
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
            all
            go={go}
          />
        </span>
        <span className="grow" />
        <IconButton
          icon="x"
          label={`${t('settings.close')} (esc)`}
          onClick={close}
        />
      </div>
      <div className="bd-body">
        <nav
          className="bd-list"
          aria-label={t('board.views')}
        >
          {item({ k: 'you' }, '⚑', t('board.you'), youIn())}
          {item({ k: 'all' }, '≡', t('board.all'))}
          {scopes.length > 0 && <div className="bd-sec">{t('board.projects')}</div>}
          {scopes.map((s) => item({ k: 'all', only: s.key }, dot(s.n), s.name, youIn(s.key)))}
        </nav>
        <div className="bd-main">
          <div className="bd-head">
            {viewed ? (
              <>
                {dot(viewed.n)}
                <b>{viewed.name}</b>
              </>
            ) : (
              <b>{t(v.k === 'you' ? 'board.you' : 'board.all')}</b>
            )}
            <span className="grow" />
            {v.k === 'all' && (
              <button
                className="chip"
                aria-pressed={v.bots === false}
                onClick={() => setV(({ bots: _, ...x }) => (v.bots === false ? x : { ...x, bots: false }))}
              >
                {t('board.bots')}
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
          </div>
          <div className="bd-cols">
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
            {thread && td && (
              <aside
                className="bd-side"
                aria-label={t('board.thread')}
              >
                <div className="bar">
                  <b>{t('board.thread')}</b>
                  <span className="muted">{who(thread.post.author, td.chats)}</span>
                  <span className="grow" />
                  <IconButton
                    icon="x"
                    label={t('settings.close')}
                    onClick={() => openThread(null)}
                  />
                </div>
                <div className="bd-feed">
                  {postRow(thread.post, undefined, false, td)}
                  {thread.replies.map((r, k, a) => postRow(r, a[k - 1] ?? thread.post, false, td))}
                </div>
              </aside>
            )}
          </div>
          <div className="bd-compose">
            {reply && (
              <div className="bd-re">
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
                className="bd-complete"
                role="listbox"
              >
                {comp.items.map((c, i) => (
                  <button
                    key={c.insert}
                    role="option"
                    aria-selected={i === 0}
                    className="btn ghost sm"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => pick(c)}
                  >
                    {c.label}
                    {c.detail && <span className="muted"> {c.detail}</span>}
                  </button>
                ))}
              </div>
            )}
            <div className="bd-in">
              <textarea
                className="textarea"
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
            <div className="bd-row">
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
              <span>{t('board.hint')}</span>
              <span className="grow" />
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
      </div>
    </section>
  )
}
