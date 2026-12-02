/** @jsxImportSource react */
// A PR in full, in the main area's PR tab (pr-page.tsx), as GitHub's PR page: the head (title edited in place, state,
// branches), Overview (the merge box, the description, the activity with its comment box; reviewers, labels and the
// stack beside), Commits, Checks (each one's log), Files.
import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react'

import { prRole, prState } from '../client/look.ts'
import { checkTiming } from '../client/prs.ts'
import { ago, msg, notify, notifyError } from '../client/store.ts'
import type { Client } from '../client/types.ts'
import { t, tn } from '../i18n/index.ts'
import {
  checksSum,
  type Params,
  type PrCheck,
  type PrCommit,
  type PrDetail,
  type PrNote,
  type PrThread,
  type PullRequest,
  type Workspace,
} from '../protocol.ts'
import { prNoteItems } from './items/pr.ts'
import { links, Markdown } from './markdown.tsx'
import { prMain, prVerdict, PR_ICON, Spin, StackMap, StateIcon, type PrActs, useSendChecks } from './panel-pr.tsx'
import { prefs, setPrefs } from './prefs.ts'
import { Err, useLoad } from './settings-kit.tsx'
import { Elapsed } from './ui/elapsed.tsx'
import { Icon } from './ui/icons.tsx'
import { MenuButton, Seg } from './ui/menu.tsx'
import { IconButton, Stat, Tab, Tabs } from './ui/ui.tsx'

type Sub = 'overview' | 'commits' | 'checks' | 'files'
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
type Do = <M extends Op>(m: M, p: Omit<Params<M>, 'project' | 'number'>) => Promise<boolean>

export function PrFull({
  client,
  host,
  ws,
  tick,
  pr,
  stack,
  others,
  acts,
}: {
  client: Client
  host: string
  ws: Workspace
  tick: number
  pr: PullRequest
  stack: PullRequest[] | null
  others: Workspace[]
  acts: PrActs
}) {
  const [sub, setSub] = useState<Sub>('overview')
  const activity = useRef<HTMLElement>(null)
  const [fresh, setFresh] = useState(0)
  const [hard, setHard] = useState(acts.hard)
  const [v, err] = useLoad<PrDetail>(
    () => {
      const force = !!fresh || hard !== acts.hard
      if (hard !== acts.hard) setHard(acts.hard)
      return client.call(host, 'pr.view', { project: ws.projectId, number: pr.number, ...(force && { refresh: true }) })
    },
    [host, ws.projectId, pr.number, tick, fresh, acts.hard, pr.checks, pr.updatedAt],
    [host, ws.projectId, pr.number],
  ) // the shown view stays while it reads again: the tab keeps its scroll
  const act: Do = (m, p) =>
    client.call(host, m, { project: ws.projectId, number: pr.number, ...p } as Params<typeof m>).then(
      () => (setFresh((n) => n + 1), acts.refresh(), true),
      (e: unknown) => (notifyError(e), false),
    )
  const checks = v?.checks ?? []
  const sum = v && !v.error ? checksSum(checks) : pr.checks
  const count = (s: Sub) =>
    v && !v.error ? { commits: v.commits.length, checks: checks.length, files: v.files.length, overview: 0 }[s] : 0
  return (
    <div className="pr-page">
      <Head
        pr={pr}
        v={v}
        host={host}
        act={act}
        refresh={() => (setFresh((n) => n + 1), acts.refresh())}
      />
      <div className="pr-subtabs">
        <Tabs>
          {(['overview', 'commits', 'checks', 'files'] as const).map((s) => (
            <Tab
              key={s}
              on={sub === s}
              onClick={() => setSub(s)}
            >
              {t(`pr.sub.${s}`)}
              {count(s) > 0 && <span className="count">{count(s)}</span>}
            </Tab>
          ))}
        </Tabs>
      </div>
      <Err
        e={err || v?.error || ''}
        retry={() => setFresh((n) => n + 1)}
      />
      {!v && !err && <div className="dim small pad">{t('common.loading')}</div>}
      {v && !v.error && sub === 'overview' && (
        <div className="pr-cols">
          <div className="pr-main">
            <MergeBox
              pr={pr}
              ws={ws}
              v={v}
              sum={sum}
              acts={acts}
              act={act}
              go={setSub}
              toActivity={() => activity.current?.scrollIntoView({ behavior: 'smooth' })}
            />
            <Body
              v={v}
              act={act}
            />
            <Activity
              pr={pr}
              v={v}
              act={act}
              fix={acts.fix}
              at={activity}
            />
          </div>
          <Side
            v={v}
            host={host}
            ws={ws}
            pr={pr}
            stack={stack}
            others={others}
            acts={acts}
          />
        </div>
      )}
      {v && !v.error && sub === 'checks' && (
        <CheckList
          client={client}
          host={host}
          ws={ws}
          pr={pr}
          checks={checks}
          acts={acts}
        />
      )}
      {v && !v.error && sub === 'commits' && (
        <Commits
          pr={pr}
          host={host}
          commits={v.commits}
        />
      )}
      {v && !v.error && sub === 'files' && (
        <div className="pr-pane">
          <div className="dim small">
            <Stat
              add={v.files.reduce((a, f) => a + f.added, 0)}
              del={v.files.reduce((a, f) => a + f.removed, 0)}
            />{' '}
            {tn('pr.filesN', v.files.length)}
          </div>
          <div className="pr-box">
            {v.files.map((f) => (
              <button
                key={f.path}
                className="pr-file row"
                title={t('pr.openFiles')}
                onClick={() => links.git(`${pr.url}/files`, host)}
              >
                <Icon
                  name="file"
                  size={12}
                />
                <span className="mono grow trunc">{f.path}</span>
                <Stat
                  add={f.added}
                  del={f.removed}
                />
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}

// The title (✎ edits it in place) and #N; the state, who merges what into what; GitHub and refresh.
function Head({
  pr,
  v,
  host,
  act,
  refresh,
}: {
  pr: PullRequest
  v: PrDetail | null
  host: string
  act: Do
  refresh: () => void
}) {
  const [title, setTitle] = useState<string | null>(null)
  const shown = v?.title || pr.title // the view's: an edit shows before the list reads again
  const st = prState(pr)
  const save = () =>
    title?.trim() && title.trim() !== shown
      ? void act('pr.edit', { title: title.trim() }).then((ok) => ok && setTitle(null))
      : setTitle(null)
  return (
    <div className="pr-head">
      {title === null ? (
        <div className="pr-line">
          <h3 className="grow">
            {shown} <span className="dim">#{pr.number}</span>
          </h3>
          <IconButton
            icon="pencil"
            label={t('pr.editTitle')}
            onClick={() => setTitle(shown)}
          />
          <IconButton
            icon="arrowUpRight"
            label={t('pr.openOnGh')}
            onClick={() => links.git(pr.url, host)}
          />
          <IconButton
            icon="refresh"
            label={t('pr.refresh')}
            onClick={refresh}
          />
        </div>
      ) : (
        <div className="pr-line">
          <input
            className="grow"
            autoFocus
            value={title}
            aria-label={t('pr.editTitle')}
            onChange={(e) => setTitle(e.target.value)}
            onKeyDown={(e) => (e.key === 'Enter' ? save() : e.key === 'Escape' && setTitle(null))}
          />
          <button
            className="sm primary"
            onClick={save}
          >
            {t('common.save')}
          </button>
          <button
            className="sm"
            onClick={() => setTitle(null)}
          >
            {t('common.cancel')}
          </button>
        </div>
      )}
      <div className="pr-line dim small">
        <span className={`pr-pill ${prRole(pr)}`}>
          <Icon
            name={PR_ICON[st]}
            size={12}
          />
          {t(`pr.state.${st}`)}
        </span>
        <span className="trunc">
          {tn('pr.wants', v?.commits.length ?? 0, { who: pr.author, base: pr.base, head: pr.head })}
        </span>
      </div>
    </div>
  )
}

// GitHub's merge box: the verdict and the main action (Update branch when the base moved on), then three cells: the
// checks as a bar by state (opens Checks), the comments and the approvals.
function MergeBox({
  pr,
  ws,
  v,
  sum,
  acts,
  act,
  go,
  toActivity,
}: {
  pr: PullRequest
  ws: Workspace
  v: PrDetail
  sum: PullRequest['checks']
  acts: PrActs
  act: Do
  go: (s: Sub) => void
  toActivity: () => void
}) {
  const by = (s: PrCheck['state']) => v.checks.filter((c) => c.state === s).length
  const m = prMain({ ...pr, checks: sum }, ws),
    [icon, role, words] = prVerdict(pr, m, sum, by('fail'))
  const comments =
      v.notes.filter((n) => n.kind === 'comment').length + v.threads.reduce((a, x) => a + x.comments.length, 0),
    approvals = v.reviewers.filter((r) => r.state === 'approved').length
  const meter = (parts: [string, number][]) => (
    <div className="pr-meter">
      {parts.some(([, n]) => n) ? (
        parts.map(
          ([k, n]) =>
            n > 0 && (
              <i
                key={k}
                className={k}
                style={{ flex: n }}
              />
            ),
        )
      ) : (
        <i className="none" />
      )}
    </div>
  )
  const cell = (label: string, n: number, bar: ReactNode, onClick: () => void) => (
    <button
      className="pr-cell"
      onClick={onClick}
    >
      <span className="pr-line">
        <b className="grow">{label}</b>
        {n > 0 && <span className="dim small">{n}</span>}
        <Icon
          name="chevronRight"
          size={12}
        />
      </span>
      {bar}
    </button>
  )
  return (
    <div className="pr-merge">
      <div className="pr-line">
        <span className={`pr-st ${role}`}>
          {icon === 'spin' ? (
            <Spin />
          ) : (
            <Icon
              name={icon}
              size={16}
            />
          )}
        </span>
        <b className="grow">{words}</b>
        {pr.behind && (
          <button
            className="sm"
            onClick={() => void act('pr.updateBranch', {}).then((ok) => ok && notify(t('pr.updated'), 'ok'))}
          >
            {t('pr.updateBranch')}
          </button>
        )}
        {m.act && (
          <button
            className={`sm${m.act === 'merge' && !m.why && sum !== 'pending' ? ' go' : ''}`}
            disabled={!!m.why}
            title={m.why ? t(`pr.why.${m.why}`) : undefined}
            onClick={() => (m.act === 'ready' ? acts.ready(pr) : m.act === 'merge' ? acts.merge(pr) : acts.archive())}
          >
            <Icon
              name={m.act === 'archive' ? 'archive' : m.act === 'merge' ? 'gitMerge' : 'pullRequest'}
              size={12}
            />
            {t(m.act === 'archive' ? 'pr.archive' : m.act === 'merge' ? 'pr.squash' : 'pr.ready')}
          </button>
        )}
      </div>
      <div className="pr-cells">
        {cell(
          t('pr.checks'),
          v.checks.length,
          meter([
            ['ok', by('pass') + by('skipped')],
            ['run', by('pending')],
            ['err', by('fail')],
          ]),
          () => go('checks'),
        )}
        {cell(t('pr.comments'), comments, meter([['dim', comments]]), toActivity)}
        {cell(t('pr.approvals'), approvals, meter([['ok', approvals]]), toActivity)}
      </div>
    </div>
  )
}

// The description, ✎ edits it: Write and Preview.
function Body({ v, act }: { v: PrDetail; act: Do }) {
  const [text, setText] = useState<string | null>(null)
  return (
    <div className="pr-box">
      <div className="pr-box-head dim small">
        <b>{v.author}</b>
        <span className="grow">{t('pr.opened', { ago: ago(Date.now() - Date.parse(v.createdAt)) })}</span>
        {text === null && (
          <IconButton
            icon="pencil"
            label={t('pr.editBody')}
            onClick={() => setText(v.body)}
          />
        )}
      </div>
      {text === null ? (
        <div className="pr-box-body">
          {v.body ? <Markdown text={v.body} /> : <span className="dim">{t('pr.noBody')}</span>}
        </div>
      ) : (
        <Write
          text={text}
          set={setText}
          send={() => act('pr.edit', { body: text }).then((ok) => ok && setText(null))}
          cancel={() => setText(null)}
          label={t('pr.saveBody')}
          empty
        />
      )}
    </div>
  )
}

// A Markdown box: Write and Preview, ⌘Enter sends, Escape cancels.
function Write({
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
function Activity({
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

// Reviewers, labels (their settings on GitHub) and the stack.
function Side({
  v,
  host,
  ws,
  pr,
  stack,
  others,
  acts,
}: {
  v: PrDetail
  host: string
  ws: Workspace
  pr: PullRequest
  stack: PullRequest[] | null
  others: Workspace[]
  acts: PrActs
}) {
  const REV = {
    approved: ['check', 'ok'],
    changes: ['circleX', 'warn'],
    commented: ['reply', 'dim'],
    requested: ['clock', 'dim'],
  } as const
  return (
    <aside className="pr-side small">
      <section>
        <h4 className="dim">{t('pr.reviewers')}</h4>
        {v.reviewers.length === 0 && <span className="dim">{t('pr.noReviewers')}</span>}
        {v.reviewers.map((r) => (
          <div
            key={r.login}
            className="pr-line"
            title={t(`pr.reviewer.${r.state}`)}
          >
            <span className="grow trunc">{r.login}</span>
            <span className={REV[r.state][1]}>
              <Icon
                name={REV[r.state][0]}
                size={12}
              />
            </span>
          </div>
        ))}
      </section>
      <section>
        <h4 className="dim">{t('pr.labels')}</h4>
        {v.labels.length === 0 && <span className="dim">{t('pr.noLabels')}</span>}
        <div className="pr-labels">
          {v.labels.map((l) => (
            <span
              key={l.name}
              className="pr-label"
              style={{ color: `#${l.color}` }}
            >
              {l.name}
            </span>
          ))}
        </div>
      </section>
      {stack && (
        <StackMap
          host={host}
          ws={ws}
          pr={pr}
          stack={stack}
          others={others}
          acts={acts}
        />
      )}
    </aside>
  )
}

// Every check, failed first, then running, passed and skipped. A row opens its log tail (an Actions check), a failed
// one by itself; ↻ and ↑ on a failed one, ↗ its page.
const ORDER: Record<PrCheck['state'], number> = { fail: 0, pending: 1, pass: 2, skipped: 3 }
function CheckList({
  client,
  host,
  ws,
  pr,
  checks,
  acts,
}: {
  client: Client
  host: string
  ws: Workspace
  pr: PullRequest
  checks: PrCheck[]
  acts: PrActs
}) {
  const [open, setOpen] = useState<Record<string, boolean>>({})
  const [logs, setLogs] = useState<Record<string, string>>({}) // by attempt: a rerun's is read again
  const at = (c: PrCheck) => `${c.name}#${c.startedAt ?? ''}`
  const sorted = checks.toSorted((a, b) => ORDER[a.state] - ORDER[b.state])
  const load = (c: PrCheck) =>
    c.url
    && logs[at(c)] === undefined
    && void client.call(host, 'pr.checkLog', { project: ws.projectId, url: c.url, all: c.state !== 'fail' }).then(
      (r) => setLogs((l) => ({ ...l, [at(c)]: r.tail })),
      (e) => setLogs((l) => ({ ...l, [at(c)]: msg(e) })),
    )
  const isOpen = (c: PrCheck) => open[c.name] ?? (c.state === 'fail' && !!c.actions)
  // a failed Actions check opens with its log: read once
  const autoOpen = sorted
    .filter((c) => isOpen(c) && c.actions && logs[at(c)] === undefined)
    .map(at)
    .join('\n')
  useEffect(() => sorted.filter((c) => autoOpen.split('\n').includes(at(c))).forEach(load), [autoOpen])
  const rerun = (url?: string) =>
    void client
      .call(host, 'pr.rerun', { project: ws.projectId, number: pr.number, ...(url && { url }) })
      .then(() => notify(t('pr.reran'), 'ok'), notifyError)
      .finally(() => acts.refresh())
  const failed = checks.filter((c) => c.state === 'fail')
  const send = useSendChecks(client, host, ws.projectId, pr.number, acts.fix)
  return (
    <div className="pr-pane">
      <div className="pr-box">
        <div className="pr-box-head small">
          <b className="grow">{tn('pr.checksN', checks.length)}</b>
          {failed.some((c) => c.actions) && (
            <IconButton
              icon="refresh"
              label={t('pr.rerunAll')}
              onClick={() => rerun()}
            />
          )}
          {send && failed.length > 1 && (
            <IconButton
              icon="arrowUp"
              label={t('pr.sendAll')}
              onClick={() => send(failed)}
            />
          )}
        </div>
        {sorted.length === 0 && <div className="pr-box-body dim">{t('pr.noChecks')}</div>}
        {sorted.map((c) => {
          const timing = checkTiming(c),
            o = isOpen(c) && !!c.actions
          return (
            <div key={c.name}>
              <div
                className="row pr-check"
                role="button"
                tabIndex={0}
                aria-expanded={c.actions ? o : undefined}
                onClick={() =>
                  c.actions
                    ? (setOpen((x) => ({ ...x, [c.name]: !o })), !o && load(c))
                    : c.url && links.git(c.url, host)
                }
                onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.click()}
              >
                <span className="pr-chev">
                  {c.actions && (
                    <Icon
                      name={o ? 'chevronDown' : 'chevronRight'}
                      size={12}
                    />
                  )}
                </span>
                <StateIcon s={c.state} />
                <span className="grow trunc">{c.name}</span>
                {c.state === 'fail' && c.actions && c.url && (
                  <IconButton
                    icon="refresh"
                    label={t('pr.rerun')}
                    onClick={(e) => (e.stopPropagation(), rerun(c.url))}
                  />
                )}
                {c.state === 'fail' && send && (
                  <IconButton
                    icon="arrowUp"
                    label={t('pr.sendToAgent')}
                    onClick={(e) => (e.stopPropagation(), send([c]))}
                  />
                )}
                <span className="dim small">{timing && <Elapsed {...timing} />}</span>
                {c.url && (
                  <IconButton
                    icon="arrowUpRight"
                    label={t('pr.openCheck')}
                    onClick={(e) => (e.stopPropagation(), links.git(c.url!, host))}
                  />
                )}
              </div>
              {o && <pre className="pr-log">{logs[at(c)] ?? t('common.loading')}</pre>}
            </div>
          )
        })}
      </div>
    </div>
  )
}

// The commits by day, newest first; a row opens it on GitHub.
function Commits({ pr, host, commits }: { pr: PullRequest; host: string; commits: PrCommit[] }) {
  const days = Map.groupBy(commits.toReversed(), (c) => new Date(c.at).toLocaleDateString())
  return (
    <div className="pr-pane">
      {[...days].map(([day, cs]) => (
        <section key={day}>
          <div className="dim small pr-line">
            <Icon
              name="circle"
              size={12}
            />
            {day}
          </div>
          <div className="pr-box">
            {cs.map((c) => (
              <button
                key={c.sha}
                className="row pr-commit-row"
                title={t('pr.openOnGh')}
                onClick={() => links.git(`${pr.url}/commits/${c.sha}`, host)}
              >
                <span className="grow trunc">
                  {c.headline}
                  <span className="dim small">
                    {' '}
                    · {c.author} · {ago(Date.now() - Date.parse(c.at))}
                  </span>
                </span>
                <span className="mono dim small pr-sha">{c.sha.slice(0, 7)}</span>
              </button>
            ))}
          </div>
        </section>
      ))}
    </div>
  )
}
