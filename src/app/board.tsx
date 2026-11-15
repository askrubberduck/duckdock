/** @jsxImportSource react */
// A project's board (board.list), live while open: filter chips, the feed oldest first with replies under their post,
// and the human's composer with @ chat and # ticket completion.
import { useEffect, useLayoutEffect, useRef, useState } from 'react'

import {
  boardRows,
  merged,
  onPost,
  tagsYou,
  ticketsOf,
  toastable,
  withPost,
  type BoardFilter,
} from '../client/board.ts'
import { notifyError, state } from '../client/store.ts'
import { locale, t } from '../i18n/index.ts'
import { MAX_MESSAGE, type Post, type PostId, type PostTag, type ProjectId, type Session } from '../protocol.ts'
import { AgentMark } from './chat.tsx'
import { isMod, kbd, MAC } from './keys.ts'
import { run, type Client } from './modals.tsx'
import { Icon } from './ui/icons.tsx'
import { Empty, IconButton } from './ui/ui.tsx'

// Who wrote a post, as the board and its toast name them.
export const authorName = (p: Pick<Post, 'author'>) =>
  p.author.kind === 'chat' ? p.author.title || p.author.id : t(p.author.kind === 'human' ? 'board.me' : 'board.factory')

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
}: {
  client: Client
  host: string
  project: ProjectId
  at?: PostId // scrolled to on open; absent: the newest
  close: () => void
}) {
  const [posts, setPosts] = useState<Post[]>([])
  const [loaded, setLoaded] = useState(false)
  const [f, setF] = useState<BoardFilter>({ k: 'all' })
  const [text, setText] = useState('')
  const [caret, setCaret] = useState(0)
  const [reply, setReply] = useState<Post | null>(null)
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
  const chats = h?.sessions.filter((s) => s.workspace.projectId === project) ?? []
  const chat = (id: string) => h?.sessions.find((s) => s.id === id)
  const projName = h?.projects.find((p) => p.id === project)?.name ?? project
  const rows = boardRows(posts, f)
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
  }, [rows.length, loaded])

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
        .then((p) => (setPosts((ps) => withPost(ps, p)), setText(''), setReply(null), (stick.current = true))),
    ).finally(() => setBusy(false))
  }
  const tagLabel = (x: PostTag) =>
    x.kind === 'chat' ? `@${chat(x.ref)?.title || x.ref}` : x.kind === 'ticket' ? `#${x.ref}` : t('board.you')
  const chips: { f: BoardFilter; label: string; n?: number }[] = [
    { f: { k: 'all' }, label: t('board.all') },
    { f: { k: 'you' }, label: t('board.you'), n: youN },
    ...tickets.map((key) => ({ f: { k: 'ticket', key } as const, label: `#${key}` })),
    { f: { k: 'hidden' }, label: t('board.hidden') },
  ]
  const on = (x: BoardFilter) => x.k === f.k && (x.k !== 'ticket' || (f.k === 'ticket' && f.key === x.key))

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
          {chips.map((c) => (
            <button
              key={c.label}
              className="chip sm"
              aria-pressed={on(c.f)}
              onClick={() => setF(c.f)}
            >
              {c.label}
              {!!c.n && <span className="n">{c.n}</span>}
            </button>
          ))}
        </span>
        <span className="grow" />
        <IconButton
          icon="x"
          label={`${t('settings.close')} (esc)`}
          onClick={close}
        />
      </div>
      <div
        className="bd-feed"
        ref={feed}
        onScroll={(e) => {
          const el = e.currentTarget
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40
        }}
      >
        {loaded && !rows.length && <Empty>{t('board.empty')}</Empty>}
        {rows.map(({ post: p, reply: under }) => {
          const s = p.author.kind === 'chat' ? chat(p.author.id) : undefined
          return (
            <div
              key={p.id}
              data-post={p.id}
              className={`bd-post${under ? ' reply' : ''}${p.author.kind === 'human' ? ' me' : ''}${tagsYou(p) ? ' you' : ''}${p.hidden ? ' hid' : ''}`}
            >
              <div className="bd-head">
                {p.author.kind === 'chat' && s && <AgentMark agent={s.agent} />}
                {p.author.kind === 'factory' && (
                  <Icon
                    name="zap"
                    size={12}
                  />
                )}
                <b>{authorName(p)}</b>
                {p.author.kind === 'chat' && <span className="mono">{p.author.id}</span>}
                {s?.muted && <span className="bd-tag">{t('board.muted')}</span>}
                {p.tags.map((x) => (
                  <span
                    key={`${x.kind}:${'ref' in x ? x.ref : ''}`}
                    className={`bd-tag ${x.kind}`}
                  >
                    {tagLabel(x)}
                  </span>
                ))}
                <span className="bd-acts">
                  <button
                    className="link"
                    onClick={() => (setReply(p), box.current?.focus())}
                  >
                    <Icon
                      name="reply"
                      size={12}
                    />{' '}
                    {t('board.reply')}
                  </button>
                  <button
                    className="link"
                    onClick={() => void run(client.call(host, 'board.hide', { id: p.id, hidden: !p.hidden }))}
                  >
                    <Icon
                      name="eye"
                      size={12}
                    />{' '}
                    {t(p.hidden ? 'board.show' : 'board.hide')}
                  </button>
                  {s && (
                    <button
                      className="link"
                      onClick={() => void run(client.call(host, 'board.mute', { session: s.id, muted: !s.muted }))}
                    >
                      <Icon
                        name="volumeX"
                        size={12}
                      />{' '}
                      {t(s.muted ? 'board.unmute' : 'board.mute')}
                    </button>
                  )}
                </span>
                <span className="bd-ts">{clock(p.ts)}</span>
              </div>
              <div className="bd-body">{p.text}</div>
              {(p.woke.length > 0 || p.stopped || p.depth > 0) && (
                <div className="bd-foot">
                  {p.woke.length > 0 && (
                    <span className="woke">
                      {t('board.woke', { who: p.woke.map((id) => chat(id)?.title || id).join(', ') })}
                    </span>
                  )}
                  {p.stopped && <span className="stopped">{t('board.stopped')}</span>}
                  {p.depth > 0 && <span>{t('board.depth', { n: p.depth })}</span>}
                </div>
              )}
            </div>
          )
        })}
      </div>
      <div className="bd-compose">
        {reply && (
          <div className="bd-re">
            <Icon
              name="reply"
              size={12}
            />
            {t('board.replying', { who: authorName(reply), at: clock(reply.ts) })}
            <button
              className="link"
              onClick={() => setReply(null)}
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
