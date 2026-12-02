/** @jsxImportSource react */
// A PR in full, in the main area's PR tab (pr-page.tsx), as GitHub's PR page: the head (title edited in place, state,
// branches), Overview (the merge box, the description, the activity with its comment box; reviewers, labels and the
// stack beside), Commits, Checks (each one's log), Files.
import { useRef, useState, type ReactNode } from 'react'

import { prRole, prState } from '../client/look.ts'
import { prOf } from '../client/prs.ts'
import { ago, notify, notifyError } from '../client/store.ts'
import type { Client } from '../client/types.ts'
import { t, tn } from '../i18n/index.ts'
import {
  checksSum,
  type Params,
  type PrCheck,
  type PrCommit,
  type PrDetail,
  type PullRequest,
  type Workspace,
} from '../protocol.ts'
import { links, Markdown } from './markdown.tsx'
import { Activity, type Do, Write } from './pr-activity.tsx'
import { Checks } from './pr-checks.tsx'
import { prMain, prVerdict, PR_ICON, Spin, StackMap, type PrActs, usePrView } from './pr-parts.tsx'
import { Err } from './settings-kit.tsx'
import { Icon } from './ui/icons.tsx'
import { IconButton, Stat, Tab, Tabs } from './ui/ui.tsx'

type Sub = 'overview' | 'commits' | 'checks' | 'files'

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
  const [v, err, again] = usePrView(client, host, ws.projectId, pr, tick, acts)
  // this workspace's PR: a file or a commit opens in All changes; another's on GitHub
  const held = !!prOf([pr], ws.branch, ws.createdAt)
  const openCommit = (sha: string) =>
    held ? acts.diff({ pr, commit: sha }) : links.git(`${pr.url}/commits/${sha}`, host)
  const act: Do = (m, p) =>
    client.call(host, m, { project: ws.projectId, number: pr.number, ...p } as Params<typeof m>).then(
      () => (again(), acts.refresh(), true),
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
        refresh={() => (again(), acts.refresh())}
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
        retry={() => again()}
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
              openCommit={held ? openCommit : undefined}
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
        <Checks
          client={client}
          host={host}
          project={ws.projectId}
          n={pr.number}
          checks={checks}
          acts={acts}
          all
        />
      )}
      {v && !v.error && sub === 'commits' && (
        <Commits
          commits={v.commits}
          open={openCommit}
          title={t(held ? 'pr.openDiff' : 'pr.openOnGh')}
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
                title={t(held ? 'pr.openDiff' : 'pr.openFiles')}
                onClick={() => (held ? acts.diff({ pr, path: f.path }) : links.git(`${pr.url}/files`, host))}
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

// The commits by day, newest first; a row opens it (open).
function Commits({ commits, open, title }: { commits: PrCommit[]; open: (sha: string) => void; title: string }) {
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
                title={title}
                onClick={() => open(c.sha)}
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
