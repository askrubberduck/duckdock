/** @jsxImportSource react */
// One board post as the feed and the thread draw it: its mark and head (unless it goes on from the one above), what it
// is (postView), the options it offers the human, its acts on hover.
import { useState, type ReactNode } from 'react'

import { groupHead, labelsOf, postView, type QuietFold, tagName, tagsYou, who } from '../../client/board/board.ts'
import { DUCK_GRID, DUCK_PALETTE, duckOf } from '../../client/ducks.ts'
import { clock, fullTime } from '../../client/time.ts'
import { t } from '../../i18n/index.ts'
import type { Post, Session, SessionId } from '../../protocol.ts'
import { Dispute, Verdict } from '../chat/cards.tsx'
import { Markdown, TicketScope } from '../chat/markdown.tsx'
import { Chev, Icon } from '../ui/icons.tsx'
import { Fold, IconButton } from '../ui/ui.tsx'

// A chat's duck: its breed's 8×8 picture (client/ducks.ts) in its agent's frame; no handle, the agent's mark.
export function DuckMark({ s }: { s: Pick<Session, 'agent' | 'handle'> }) {
  const b = duckOf(s.handle)
  if (!b) return <i className={`agent-mark a-${s.agent}`} />
  const [H, B, W, K] = DUCK_PALETTE[b],
    c: Record<string, string> = { H, B, W, K, E: '#111' }
  return (
    <span className={`duck a-${s.agent}`}>
      <svg
        viewBox="0 0 8 8"
        shapeRendering="crispEdges"
        aria-hidden
      >
        {DUCK_GRID.flatMap((row, y) =>
          [...row].flatMap((ch, x) =>
            c[ch]
              ? [
                  <rect
                    key={`${x}.${y}`}
                    x={x}
                    y={y}
                    width={1}
                    height={1}
                    fill={c[ch]}
                  />,
                ]
              : [],
          ),
        )}
      </svg>
    </span>
  )
}

export type PostDeps = {
  origin?: string | null // the post's project's (TicketScope); none: the feed's own chips (TicketRefs)
  chats: readonly Session[] // the project's, for titles
  chat: (id: SessionId) => Session | undefined
  named: (id: SessionId) => string | undefined // a chat's title, a removed one's too
  ticket: (key: string) => ReactNode
  picked: (p: Post) => string | undefined // the option the human answered the post with; '': a pick on its way
  reply: (p: Post) => void
  thread: (p: Post) => void
  hide: (p: Post) => void
  mute: (s: Session) => void
  answer: (p: Post, label: string) => void
  join: (p: Post) => (() => void) | undefined // a channel's call to the human, not taken yet: its Join
  where?: (p: Post) => ReactNode // its project, in the all-projects feed (board/all.tsx)
}

// replies: its last replies, drawn in the post under its body (feed.html .thread)
export function postRow(p: Post, prev: Post | undefined, top: boolean, d: PostDeps, replies?: ReactNode) {
  const v = postView(p),
    s = p.author.kind === 'chat' ? d.chat(p.author.id) : undefined
  const clockOf = (
    <span
      className="t"
      title={fullTime(p.ts)}
    >
      {clock(p.ts)}
    </span>
  )
  const to = p.tags.flatMap((x) =>
    x.kind === 'chat'
      ? [
          <span
            key={`c:${x.ref}`}
            className="mention hstack gap-1"
            title={tagName(p, x.ref, d.named(x.ref))}
          >
            <span className="trunc">{tagName(p, x.ref, d.named(x.ref))}</span>
            {p.woke.includes(x.ref) && (
              <span className="ok">
                <Icon
                  name="check"
                  size={10}
                />
              </span>
            )}
          </span>,
        ]
      : x.kind === 'human'
        ? [
            <span
              key="h"
              className="mention me"
            >
              {t('board.you')}
            </span>,
          ]
        : [],
  )
  const cls = `${p.author.kind === 'human' ? ' me' : ''}${tagsYou(p) ? ' you' : ''}${p.hidden ? ' hid' : ''}`
  if (v.kind === 'note' && v.quiet)
    return (
      <div
        key={p.id}
        data-post={p.id}
        className={`feed-sys hrow gap-2 xs muted${cls}`}
      >
        <Icon
          name="bell"
          size={11}
        />
        {d.where?.(p)}
        {t('board.factory')}
        {to}
        <span>{v.summary}</span>
        {clockOf}
      </div>
    )
  const mark = s ? (
    <DuckMark s={s} />
  ) : p.author.kind === 'factory' || (p.author.kind === 'remote' && p.author.who === 'factory') ? (
    <Icon
      name="zap"
      size={13}
    />
  ) : null
  // its author, where it goes and its tickets; none when it goes on from the post above (its acts stay)
  const head = groupHead(prev, p) && (
    <div className="post-author">
      {d.where?.(p)}
      {mark}
      <b>{who(p.author, d.chats)}</b>
      {s?.muted && <span className="meta">{t('board.muted')}</span>}
      {to.length > 0 && <span className="meta">→</span>}
      {to}
      {labelsOf(p).map((l) =>
        l.inherited ? (
          <span
            key={`t:${l.key}`}
            className="inh"
            title={t('board.inherited')}
          >
            {d.ticket(l.key)}
          </span>
        ) : (
          <span key={`t:${l.key}`}>{d.ticket(l.key)}</span>
        ),
      )}
      {p.stopped && <span className="xs err">{t('board.stopped')}</span>}
      <span className="meta">{clockOf}</span>
    </div>
  )
  const md = (text: string) => (
    <TicketScope origin={d.origin}>
      <Markdown text={text} />
    </TicketScope>
  )
  const body =
    v.kind === 'call' ? (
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
        <dl className="call muted">
          <dt>{v.method}</dt>
          {v.fields.map(([k, x]) => (
            <dd key={k}>
              <b>{k}</b> {x}
            </dd>
          ))}
        </dl>
      )
    ) : v.kind === 'note' ? (
      <details className="note">
        <summary className="muted">
          {v.summary}
          {(v.note === 'task' || v.note === 'review') && <span className="accent"> · {t('board.openBrief')}</span>}
        </summary>
        {md(v.body)}
      </details>
    ) : (
      <Fold>{md(v.text)}</Fold>
    )
  const picked = p.options?.length ? d.picked(p) : undefined,
    join = d.join(p)
  return (
    <article
      key={p.id}
      data-post={p.id}
      className={`post${head ? '' : ' cont'}${cls}`}
    >
      <div className="post-head">
        {head || <span />}
        <div className="post-acts">
          <button
            className="btn ghost sm"
            onClick={() => d.reply(p)}
          >
            {t('board.reply')}
          </button>
          {top && (
            <IconButton
              icon="panelRight"
              label={t('board.openThread')}
              onClick={() => d.thread(p)}
            />
          )}
          <IconButton
            icon="eye"
            label={t(p.hidden ? 'board.show' : 'board.hide')}
            onClick={() => d.hide(p)}
          />
          {s && (
            <IconButton
              icon="volumeX"
              label={t(s.muted ? 'board.unmute' : 'board.mute')}
              onClick={() => d.mute(s)}
            />
          )}
        </div>
      </div>
      {p.options?.length || join ? (
        // it asks the human: the stream's one decision card, its options its buttons (1–9 too)
        <div className="decision">
          <div className="post-body">{body}</div>
          {!!p.options?.length && (
            <div
              className="decision-actions"
              role="radiogroup"
              aria-label={t('board.options')}
              onKeyDown={(e) =>
                picked === undefined
                && !e.metaKey
                && !e.ctrlKey
                && !e.altKey
                && /^[1-9]$/.test(e.key)
                && p.options![+e.key - 1]
                && (e.preventDefault(), d.answer(p, p.options![+e.key - 1]!.label))
              }
            >
              {p.options.map((o, i) => (
                <button
                  key={o.label}
                  role="radio"
                  className={`btn sm${picked === undefined && i === 0 ? ' accent' : ''}`}
                  aria-checked={picked === o.label}
                  disabled={picked !== undefined}
                  title={[`${i + 1}`, o.description].filter(Boolean).join(' · ')}
                  onClick={() => d.answer(p, o.label)}
                >
                  {o.label}
                </button>
              ))}
              {picked === undefined && <span className="xs muted">{t('board.orText')}</span>}
            </div>
          )}
          {join && (
            <div className="decision-actions">
              <button
                className="btn accent sm"
                onClick={join}
              >
                {t('board.join')}
              </button>
            </div>
          )}
        </div>
      ) : (
        <div className="post-body">{body}</div>
      )}
      {replies}
    </article>
  )
}

// A run of chat notes (foldQuiet) as one quiet line: its count and time span; a click lists each chat with its time.
export function FoldRow({ f, d }: { f: QuietFold; d: PostDeps }) {
  const [open, setOpen] = useState(false)
  const first = f.posts[0]!,
    last = f.posts.at(-1)!
  const span = clock(first.ts) === clock(last.ts) ? clock(first.ts) : `${clock(first.ts)}–${clock(last.ts)}`
  return (
    <>
      <button
        type="button"
        data-post={first.id}
        className="feed-sys feed-fold hrow gap-2 xs muted"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <Icon
          name="bell"
          size={11}
        />
        {d.where?.(first)}
        {t('board.factory')}
        <span>{t(f.note === 'gone' ? 'board.fold.gone' : 'board.fold.hatch', { n: f.posts.length })}</span>
        <Chev />
        <span
          className="t"
          title={fullTime(first.ts)}
        >
          {span}
        </span>
      </button>
      {open && (
        <div className="fold-list">
          {f.posts.map((p) => (
            <div
              key={p.id}
              data-post={p.id}
              className="feed-sys hrow gap-2 xs muted"
            >
              {p.tags.flatMap((x) =>
                x.kind === 'chat'
                  ? [
                      <span
                        key={x.ref}
                        className="mention trunc"
                      >
                        {tagName(p, x.ref, d.named(x.ref))}
                      </span>,
                    ]
                  : [],
              )}
              <span
                className="t"
                title={fullTime(p.ts)}
              >
                {clock(p.ts)}
              </span>
            </div>
          ))}
        </div>
      )}
    </>
  )
}
