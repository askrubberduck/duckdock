/** @jsxImportSource react */
// The PR tab's activity (pr-full.tsx): comments, reviews, review threads and pushed commits, with the comment box; Write,
// the Markdown box of each PR edit.
import { useState, type ReactNode, type RefObject } from 'react'

import { prState } from '../client/look.ts'
import { ago, notify, notifyError } from '../client/store.ts'
import { t, tn } from '../i18n/index.ts'
import type { Params, PrCommit, PrDetail, PrNote, PrThread, PullRequest } from '../protocol.ts'
import { prNoteItems } from './items/pr.ts'
import { Markdown } from './markdown.tsx'
import { prefs, setPrefs } from './prefs.ts'
import { Icon } from './ui/icons.tsx'
import { MenuButton, Seg } from './ui/menu.tsx'
import { IconButton } from './ui/ui.tsx'

// The PR edits: each a gh call on hostd, then the view and the list read again.
type Op =
  | 'pr.edit'
  | 'pr.comment'
  | 'pr.noteEdit'
  | 'pr.noteDelete'
  | 'pr.reply'
  | 'pr.resolve'
  | 'pr.updateBranch'
  | 'pr.close'
export type Do = <M extends Op>(m: M, p: Omit<Params<M>, 'project' | 'number'>) => Promise<boolean>

// A Markdown box: Write and Preview, ⌘Enter sends, Escape cancels.
export function Write({
  text,
  set,
  send,
  cancel,
  label,
  extra,
  placeholder,
  empty,
}: {
  text: string
  set: (s: string) => void
  send: () => unknown
  cancel?: () => void
  label: string
  extra?: ReactNode
  placeholder?: string
  empty?: boolean // sends an empty text too (the description)
}) {
  const [mode, setMode] = useState<'write' | 'preview'>('write')
  return (
    <div className="pr-write">
      <Seg
        value={mode}
        onChange={setMode}
        options={[
          { value: 'write', label: t('pr.write') },
          { value: 'preview', label: t('pr.preview') },
        ]}
      />
      {mode === 'write' ? (
        <textarea
          value={text}
          placeholder={placeholder}
          onChange={(e) => set(e.target.value)}
          onKeyDown={(e) =>
            e.key === 'Enter' && (e.metaKey || e.ctrlKey)
              ? (e.preventDefault(), (empty || text.trim()) && send())
              : e.key === 'Escape' && cancel?.()
          }
        />
      ) : (
        <div className="pr-box-body">
          {text.trim() ? <Markdown text={text} /> : <span className="dim">{t('pr.nothing')}</span>}
        </div>
      )}
      <div className="pr-line">
        <span className="dim small grow">{t('pr.markdown')}</span>
        {extra}
        {cancel && (
          <button
            className="sm"
            onClick={cancel}
          >
            {t('common.cancel')}
          </button>
        )}
        <button
          className="sm primary"
          disabled={!empty && !text.trim()}
          onClick={send}
        >
          {label}
        </button>
      </div>
    </div>
  )
}

// The activity: comments, reviews, review threads and pushed commits, newest first unless the human chose oldest;
// All, Unresolved (open threads) or Mine; the comment box over it.
type Ev =
  | { k: 'note'; at: string; n: PrNote }
  | { k: 'thread'; at: string; x: PrThread }
  | { k: 'commits'; at: string; cs: PrCommit[] }
function events(v: PrDetail): Ev[] {
  const xs: Ev[] = [
    ...v.notes.filter((n) => n.body || n.review !== 'commented').map((n): Ev => ({ k: 'note', at: n.at, n })),
    ...v.threads.map((x): Ev => ({ k: 'thread', at: x.comments[0]?.at ?? '', x })),
    ...v.commits.map((c): Ev => ({ k: 'commits', at: c.at, cs: [c] })),
  ].sort((a, b) => a.at.localeCompare(b.at))
  // commits in a row: one entry, as GitHub shows a push
  return xs.reduce<Ev[]>((out, e) => {
    const last = out.at(-1)
    if (e.k === 'commits' && last?.k === 'commits') last.cs.push(...e.cs)
    else out.push(e.k === 'commits' ? { ...e, cs: [...e.cs] } : e)
    return out
  }, [])
}
export function Activity({
  pr,
  v,
  act,
  fix,
  at,
}: {
  pr: PullRequest
  v: PrDetail
  act: Do
  fix?: (text: string) => Promise<unknown>
  at: RefObject<HTMLElement | null>
}) {
  const [filter, setFilter] = useState<'all' | 'open' | 'mine'>('all')
  const [oldest, setOldest] = useState(!!prefs().prOldest)
  const [text, setText] = useState('')
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null)
  const mine = (who: string) => who === v.viewer
  const shown = events(v).filter((e) =>
    filter === 'open'
      ? e.k === 'thread' && !e.x.resolved
      : filter === 'mine'
        ? (e.k === 'note' && mine(e.n.author)) || (e.k === 'thread' && e.x.comments.some((c) => mine(c.author)))
        : true,
  )
  if (!oldest) shown.reverse()
  const toAgent = fix && ((s: string) => void fix(s).then(() => notify(t('pr.sentToAgent'), 'ok'), notifyError))
  const open = v.threads.filter((x) => !x.resolved).length
  const st = prState(pr)
  return (
    <section
      className="pr-activity"
      ref={at}
    >
      <div className="pr-line">
        <h4 className="grow">{t('pr.activity')}</h4>
        <Seg
          value={filter}
          onChange={setFilter}
          options={[
            { value: 'all', label: t('pr.filter.all') },
            { value: 'open', label: open ? `${t('pr.filter.open')} ${open}` : t('pr.filter.open') },
            { value: 'mine', label: t('pr.filter.mine') },
          ]}
        />
        <MenuButton
          className="x"
          label={t('pr.order')}
          items={() => [
            { label: t('pr.newest'), act: () => (setOldest(false), setPrefs({ prOldest: false })), checked: !oldest },
            { label: t('pr.oldest'), act: () => (setOldest(true), setPrefs({ prOldest: true })), checked: oldest },
          ]}
        >
          <Icon name={oldest ? 'arrowUp' : 'arrowDown'} />
        </MenuButton>
      </div>
      <Write
        text={text}
        set={setText}
        placeholder={t('pr.commentHint')}
        label={t('pr.comment')}
        send={() => act('pr.comment', { body: text }).then((ok) => ok && setText(''))}
        extra={
          (st === 'open' || st === 'draft') && (
            <button
              className="sm"
              onClick={() =>
                void (text.trim() ? act('pr.comment', { body: text }) : Promise.resolve(true)).then(
                  (ok) => ok && (setText(''), act('pr.close', {})),
                )
              }
            >
              {t('pr.close')}
            </button>
          )
        }
      />
      {shown.length === 0 && <div className="dim small">{t('pr.noActivity')}</div>}
      <div className="pr-events">
        {shown.map((e) =>
          e.k === 'commits' ? (
            <div
              key={`c${e.cs[0]!.sha}`}
              className="pr-ev"
            >
              <div className="pr-line dim small">
                <Icon
                  name="circle"
                  size={14}
                />
                <b>{e.cs[0]!.author}</b>
                <span className="grow">{tn('pr.pushed', e.cs.length)}</span>
                <span title={e.at}>{ago(Date.now() - Date.parse(e.at))}</span>
              </div>
              {e.cs.map((c) => (
                <div
                  key={c.sha}
                  className="pr-line pr-commit"
                >
                  <span className="grow trunc">{c.headline}</span>
                  <span className="mono dim small">{c.sha.slice(0, 7)}</span>
                </div>
              ))}
            </div>
          ) : e.k === 'thread' ? (
            <Thread
              key={e.x.id}
              x={e.x}
              pr={pr}
              act={act}
              toAgent={toAgent}
            />
          ) : (
            <div
              key={e.n.id}
              className="pr-ev"
            >
              <div className="pr-line dim small">
                <span className={NOTE_ROLE[e.n.review ?? 'commented']}>
                  <Icon
                    name={NOTE_ICON[e.n.review ?? 'commented']}
                    size={14}
                  />
                </span>
                <b>{e.n.author}</b>
                <span className="grow">
                  {t(`pr.note.${e.n.kind === 'comment' ? 'commented' : (e.n.review ?? 'commented')}`)}
                </span>
                <span title={e.at}>{ago(Date.now() - Date.parse(e.at))}</span>
                {toAgent && e.n.review === 'changes' && (
                  <IconButton
                    icon="arrowUp"
                    label={t('pr.toAgent')}
                    onClick={() => toAgent(t('pr.noteMsg', { n: pr.number, who: e.n.author, body: e.n.body }))}
                  />
                )}
                {e.n.kind === 'comment' && (
                  <MenuButton
                    className="x"
                    label={t('menu.more')}
                    items={() =>
                      prNoteItems(mine(e.n.author), {
                        quote: () => setText(`${e.n.body.replace(/^/gm, '> ')}\n\n${text}`),
                        edit: () => setEditing({ id: e.n.id, text: e.n.body }),
                        remove: () => void act('pr.noteDelete', { id: e.n.id }),
                      })
                    }
                  >
                    <Icon name="more" />
                  </MenuButton>
                )}
              </div>
              {editing?.id === e.n.id ? (
                <Write
                  text={editing.text}
                  set={(s) => setEditing({ id: e.n.id, text: s })}
                  label={t('common.save')}
                  send={() =>
                    act('pr.noteEdit', { id: e.n.id, body: editing.text }).then((ok) => ok && setEditing(null))
                  }
                  cancel={() => setEditing(null)}
                />
              ) : (
                e.n.body && (
                  <div className="pr-box pr-box-body">
                    <Markdown text={e.n.body} />
                  </div>
                )
              )}
            </div>
          ),
        )}
      </div>
    </section>
  )
}
const NOTE_ICON = { approved: 'check', changes: 'circleX', commented: 'reply' } as const
const NOTE_ROLE = { approved: 'ok', changes: 'warn', commented: 'dim' } as const

// A review thread on a line: its file, the diff's last lines, the comments, a reply, Resolve.
function Thread({ x, pr, act, toAgent }: { x: PrThread; pr: PullRequest; act: Do; toAgent?: (s: string) => void }) {
  const [reply, setReply] = useState<string | null>(null)
  const at = x.line ? `${x.path}:${x.line}` : x.path
  return (
    <div className={`pr-ev pr-thread${x.resolved ? ' done' : ''}`}>
      <div className="pr-line pr-thread-head mono small">
        <Icon
          name="file"
          size={12}
        />
        <span className="grow trunc">{at}</span>
        {x.outdated && <span className="dim">{t('pr.outdated')}</span>}
        <span className={x.resolved ? 'dim' : 'warn'}>{t(x.resolved ? 'pr.resolved' : 'pr.unresolved')}</span>
      </div>
      {x.hunk && <pre className="pr-hunk">{x.hunk.split('\n').slice(-4).join('\n')}</pre>}
      {x.comments.map((c, i) => (
        <div
          key={c.id}
          className="pr-thread-msg"
        >
          <div className="pr-line dim small">
            <b>{c.author}</b>
            <span
              className="grow"
              title={c.at}
            >
              {ago(Date.now() - Date.parse(c.at))}
            </span>
            {toAgent && i === 0 && !x.resolved && (
              <IconButton
                icon="arrowUp"
                label={t('pr.toAgent')}
                onClick={() => toAgent(t('pr.threadMsg', { n: pr.number, at, who: c.author, body: c.body }))}
              />
            )}
          </div>
          <Markdown text={c.body} />
        </div>
      ))}
      {reply === null ? (
        <div className="pr-line pr-thread-foot">
          <button
            className="sm grow pr-reply"
            onClick={() => setReply('')}
          >
            {t('pr.reply')}
          </button>
          <button
            className="sm"
            onClick={() => void act('pr.resolve', { thread: x.id, resolved: !x.resolved })}
          >
            {t(x.resolved ? 'pr.reopen' : 'pr.resolve')}
          </button>
        </div>
      ) : (
        <Write
          text={reply}
          set={setReply}
          label={t('pr.reply')}
          send={() => act('pr.reply', { thread: x.id, body: reply }).then((ok) => ok && setReply(null))}
          cancel={() => setReply(null)}
        />
      )}
    </div>
  )
}
