/** @jsxImportSource react */
// The PR tab's activity (pr/full.tsx): comments, reviews, review threads and pushed commits, with the comment box; Write,
// the Markdown box of each PR edit.
import { type Dispatch, type SetStateAction, useRef, useState } from 'react'
import { flushSync } from 'react-dom'

import { REVIEW_ROLE } from '../../client/look.ts'
import { notify } from '../../client/notices.ts'
import { forgeName } from '../../client/prs/prs.ts'
import { prLineThread, threadAt, threadsText } from '../../client/prs/threads.ts'
import { ago } from '../../client/time.ts'
import { t } from '../../i18n/index.ts'
import type { Params, PrCommit, PrDetail, PrNote, PrThread, PullRequest } from '../../protocol.ts'
import { Markdown } from '../chat/markdown.tsx'
import { LineThreadCard } from '../files/threads.tsx'
import { activityItems, type ActivityFilter, prNoteItems } from '../items/pr.ts'
import { imeKey, MOD, modEnter } from '../keys.ts'
import { prefs, setPrefs } from '../prefs.ts'
import { Chev, Icon } from '../ui/icons.tsx'
import { MenuButton, Seg } from '../ui/menu.tsx'
import { unsent } from '../unsent.ts'
import type { PrActs } from './parts.tsx'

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
  placeholder,
  name,
  empty,
  fold,
}: {
  text: string
  set: (s: string) => void
  send: () => unknown
  cancel?: () => void
  label: string
  placeholder?: string
  name?: string // the text box's, for a screen reader; none: the placeholder
  empty?: boolean // sends an empty text too (the description)
  fold?: boolean // one line until it has the focus or text
}) {
  const [mode, setMode] = useState<'write' | 'preview'>('write')
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  const area = useRef<HTMLTextAreaElement>(null)
  const folded = fold && !open && !text
  const shut = () => setOpen(false)
  const sending = useRef(false)
  const submit = async () => {
    if (sending.current) return
    sending.current = true
    try {
      await send()
    } finally {
      sending.current = false
    }
    shut()
  }
  return (
    <div
      ref={box}
      className={folded ? 'pr-write folded' : 'pr-write'}
      tabIndex={-1} // WebKit gives a pressed button no focus: the box takes it, with its keys, and stays open
      onFocus={() => (setOpen(true), folded && setMode('write'))}
      onBlur={(e) => {
        if (!fold || box.current?.contains(e.relatedTarget)) return
        const left = () => setTimeout(() => !box.current?.contains(document.activeElement) && shut())
        // a press elsewhere: fold after its click, else the content moves from under the pointer
        if (document.querySelector(':active')) window.addEventListener('mouseup', left, { once: true })
        else left()
      }}
      onKeyDown={(e) => {
        if (imeKey(e.nativeEvent)) return
        if (modEnter(e)) {
          e.preventDefault()
          if (!folded && !e.repeat && (empty || text.trim())) void submit()
          return
        }
        if (e.key !== 'Escape') return
        if (cancel) return cancel()
        if (!fold || folded || text) return
        flushSync(() => setMode('write'))
        area.current?.focus()
        shut()
      }}
    >
      {!folded && (
        <Seg
          value={mode}
          onChange={setMode}
          options={[
            { value: 'write', label: t('pr.write'), icon: 'pencil' },
            { value: 'preview', label: t('pr.preview'), icon: 'eye' },
          ]}
        />
      )}
      {folded || mode === 'write' ? (
        <textarea
          className="textarea"
          ref={area}
          value={text}
          placeholder={placeholder}
          aria-label={name ?? placeholder}
          rows={folded ? 1 : undefined}
          onClick={() => setOpen(true)} // folded by Esc, it keeps the focus
          onChange={(e) => (setOpen(true), set(e.target.value))}
        />
      ) : (
        <div className="cm-text">
          {text.trim() ? <Markdown text={text} /> : <span className="muted">{t('pr.nothing')}</span>}
        </div>
      )}
      {!folded && (
        <div className="hrow gap-2">
          <span className="xs muted grow">{t('pr.markdown')}</span>
          {cancel && (
            <button
              className="btn sm"
              onClick={cancel}
            >
              {t('common.cancel')}
            </button>
          )}
          <button
            className="btn sm solid"
            disabled={!empty && !text.trim()}
            onClick={() => void submit()}
          >
            {label} <kbd>{MOD}↵</kbd>
          </button>
        </div>
      )}
    </div>
  )
}

// The activity: comments, reviews, review threads and pushed commits, newest first unless the human chose oldest;
// All, Unresolved (open threads) or Mine (activityItems); the comment box over it.
type Ev =
  | { k: 'note'; at: string; n: PrNote }
  | { k: 'thread'; at: string; x: PrThread }
  | { k: 'commit'; at: string; c: PrCommit }
const events = (v: PrDetail): Ev[] =>
  [
    ...v.notes.filter((n) => n.body || n.review !== 'commented').map((n): Ev => ({ k: 'note', at: n.at, n })),
    ...v.threads.map((x): Ev => ({ k: 'thread', at: x.comments[0]?.at ?? '', x })),
    ...v.commits.map((c): Ev => ({ k: 'commit', at: c.at, c })),
  ].sort((a, b) => a.at.localeCompare(b.at))
export type NoteEdit = { id: string; text: string }
export function Activity({
  pr,
  v,
  act,
  fix,
  confirm,
  forge,
  openCommit,
  text,
  setText,
  editing,
  setEditing,
}: {
  pr: PullRequest
  v: PrDetail
  act: Do
  fix: PrActs['fix']
  confirm: PrActs['confirm']
  forge?: PrActs['forge']
  openCommit?: (sha: string) => void // this workspace's PR: a commit row opens its diff
  text: string // the comment box's
  setText: Dispatch<SetStateAction<string>>
  editing: NoteEdit | null
  setEditing: (x: NoteEdit | null) => void
}) {
  const [filter, setFilter] = useState<ActivityFilter>('all')
  const [oldest, setOldest] = useState(!!prefs().prOldest)
  const mine = (who: string) => who === v.viewer
  const shown = events(v).filter((e) =>
    filter === 'open'
      ? e.k === 'thread' && !e.x.resolved
      : filter === 'mine'
        ? (e.k === 'note' && mine(e.n.author)) || (e.k === 'thread' && e.x.comments.some((c) => mine(c.author)))
        : true,
  )
  if (!oldest) shown.reverse()
  const toAgent = fix && ((s: string) => void fix(s).then(() => notify(t('pr.sentToAgent'), 'ok'), notify))
  const open = v.threads.filter((x) => !x.resolved).length
  return (
    <div className="vstack gap-3">
      <div className="spread">
        <b>
          {t('pr.activity')}
          {open > 0 && <span className="muted"> · {t('pr.unresolved', { n: open })}</span>}
        </b>
        <MenuButton
          className={filter === 'all' ? 'icon-btn' : 'icon-btn on'}
          label={filter === 'all' ? t('pr.filter') : `${t('pr.filter')}: ${t(`pr.filter.${filter}`)}`}
          items={() =>
            activityItems(
              { filter, open, oldest },
              { show: setFilter, order: (o) => (setOldest(o), setPrefs({ prOldest: o })) },
            )
          }
          first
        >
          <Icon name="listFilter" />
          {filter !== 'all' && <span>{t(`pr.filter.${filter}`)}</span>}
        </MenuButton>
      </div>
      <Write
        text={text}
        set={setText}
        placeholder={t('pr.commentHint')}
        label={t('pr.comment')}
        send={() => act('pr.comment', { body: text }).then((ok) => ok && setText(unsent(text)))}
        fold
      />
      {shown.length === 0 && <div className="muted">{t('pr.noActivity')}</div>}
      <div className="vstack gap-3">
        {shown.map((e) =>
          e.k === 'commit' ? (
            <Commit
              key={`c${e.c.sha}`}
              c={e.c}
              open={openCommit}
            />
          ) : e.k === 'thread' ? (
            <Thread
              key={e.x.id}
              x={e.x}
              pr={pr}
              act={act}
              forge={forge}
              toAgent={toAgent}
            />
          ) : (
            <div
              key={e.n.id}
              className="cm-card"
            >
              <div className="cm-head">
                <span>
                  <b>{e.n.author}</b> ·{' '}
                  <span className={NOTE_ROLE[e.n.review ?? 'commented']}>
                    {t(`pr.note.${e.n.kind === 'comment' ? 'commented' : (e.n.review ?? 'commented')}`)}
                  </span>{' '}
                  · <span title={e.at}>{ago(Date.now() - Date.parse(e.at))}</span>
                </span>
                <span className="hstack gap-2">
                  {toAgent && e.n.review === 'changes' && (
                    <button
                      className="btn ghost sm"
                      onClick={() => toAgent(t('pr.noteMsg', { n: pr.number, who: e.n.author, body: e.n.body }))}
                    >
                      {t('file.toChat')}
                    </button>
                  )}
                  {e.n.kind === 'comment' && (
                    <MenuButton
                      className="icon-btn"
                      label={t('menu.more')}
                      items={() =>
                        prNoteItems(mine(e.n.author), {
                          quote: () => setText(`${e.n.body.replace(/^/gm, '> ')}\n\n${text}`),
                          edit: () => setEditing({ id: e.n.id, text: e.n.body }),
                          remove: () =>
                            confirm(t('pr.deleteNoteConfirm', { forge: forgeName(pr) }), t('pr.deleteNote'), () =>
                              act('pr.noteDelete', { id: e.n.id }),
                            ),
                        })
                      }
                      first
                    >
                      <Icon name="more" />
                    </MenuButton>
                  )}
                </span>
              </div>
              {editing?.id === e.n.id ? (
                <Write
                  text={editing.text}
                  set={(s) => setEditing({ id: e.n.id, text: s })}
                  label={t('common.save')}
                  name={t('pr.editNote')}
                  send={() =>
                    act('pr.noteEdit', { id: e.n.id, body: editing.text }).then((ok) => ok && setEditing(null))
                  }
                  cancel={() => setEditing(null)}
                />
              ) : (
                e.n.body && (
                  <div className="cm-text">
                    <Markdown text={e.n.body} />
                  </div>
                )
              )}
            </div>
          ),
        )}
      </div>
    </div>
  )
}

// A commit in one row; its author in the title.
function Commit({ c, open }: { c: PrCommit; open?: (sha: string) => void }) {
  const title = c.author,
    row = (
      <>
        <span className="lead muted">
          <Icon
            name="gitCommit"
            size={13}
          />
        </span>
        <span className="grow trunc">{c.headline}</span>
        <span className="mono xs muted">{c.sha.slice(0, 7)}</span>
        <span className="flex-none xs muted">{ago(Date.now() - Date.parse(c.at))}</span>
      </>
    )
  return open ? (
    <button
      type="button"
      className="row commit-row"
      title={`${title} · ${t('pr.openDiff')}`}
      onClick={() => open(c.sha)}
    >
      {row}
    </button>
  ) : (
    <div
      className="row commit-row"
      title={title}
    >
      {row}
    </div>
  )
}
const NOTE_ROLE = { ...REVIEW_ROLE, commented: 'muted' } as const

// A review thread, a resolved one folded to a row, as a line thread's card (files/threads.tsx): path:line, outdated, its state; a button sends an open one
// to the agent. Reply and Resolve go to the forge, when it has them.
function Thread({
  x,
  pr,
  act,
  forge,
  toAgent,
}: {
  x: PrThread
  pr: PullRequest
  act: Do
  forge?: PrActs['forge']
  toAgent?: (s: string) => void
}) {
  const at = threadAt(x)
  const first = x.comments[0]
  // one open as the page shows it stays open when another resolves it: a reply may be half typed
  const [shown, setShown] = useState(!x.resolved)
  const fold = x.resolved && (
    <button
      type="button"
      className="row commit-row"
      aria-expanded={shown}
      onClick={() => setShown(!shown)}
    >
      <span className="lead">
        <Chev />
      </span>
      <b className="flex-none">{first?.author}</b>
      <span
        className="mono xs trunc grow"
        title={at}
      >
        {at}
      </span>
      <span className="flex-none xs muted">{t('thread.resolved')}</span>
      {first && <span className="flex-none xs muted">{ago(Date.now() - Date.parse(first.at))}</span>}
    </button>
  )
  if (fold && !shown) return fold
  const card = (
    <LineThreadCard
      th={prLineThread(
        x,
        {
          reply: (thread, body) => act('pr.reply', { thread, body }),
          resolve: (thread, resolved) =>
            act('pr.resolve', { thread, resolved }).then((ok) => (ok && setShown(!resolved), ok)),
        },
        forge,
      )}
      head={<span className="mono trunc">{at}</span>}
      aside={
        <>
          {x.outdated && <span className="muted">{t('pr.outdated')}</span>}
          {toAgent && first && !x.resolved && (
            <button
              className="btn sm"
              onClick={() => toAgent(threadsText(pr.number, [x]))}
            >
              {t('file.toChat')}
            </button>
          )}
          <span className="muted">{t(x.resolved ? 'thread.resolved' : 'thread.open')}</span>
        </>
      }
      quote={at}
    />
  )
  return fold ? (
    <div>
      {fold}
      {card}
    </div>
  ) : (
    card
  )
}
