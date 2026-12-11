/** @jsxImportSource react */
// A PR in full, in the main area's PR tab (pr-page.tsx), as GitHub's PR page: the head (title edited in place, state,
// branches, ⋯), Overview (the verdict, the description, the activity with its comment box; reviewers, labels and the
// stack beside), Commits, Checks (each one's log), Files.
import { useState } from 'react'

import { prState } from '../client/look.ts'
import { prOf, forgeName, prPage } from '../client/prs.ts'
import { ago, notify, notifyError } from '../client/store.ts'
import type { Client } from '../client/types.ts'
import { t, tn } from '../i18n/index.ts'
import { forgeCan, type Params, type PrCommit, type PrDetail, type PullRequest, type Workspace } from '../protocol.ts'
import { prPageItems } from './items/pr.ts'
import { links, Markdown } from './markdown.tsx'
import { Activity, type Do, Write } from './pr-activity.tsx'
import { Checks } from './pr-checks.tsx'
import { PrAction, PrBadge, prMain, prVerdict, Spin, StackMap, type PrActs, usePrView, viewSum } from './pr-parts.tsx'
import { Err } from './settings-kit.tsx'
import { Icon } from './ui/icons.tsx'
import { MenuButton } from './ui/menu.tsx'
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
  const forge = forgeName(pr)
  const [draft, setDraft] = useState('') // the comment box's text: Close sends it first
  const [v, err, again] = usePrView(client, host, ws.projectId, pr, tick, acts)
  // this workspace's PR: a file or a commit opens in All changes; another's on its forge
  const held = !!prOf([pr], ws.branch, ws.createdAt)
  const openCommit = (sha: string) => (held ? acts.diff({ pr, commit: sha }) : links.git(prPage(pr, sha), host))
  const act: Do = (m, p) =>
    client.call(host, m, { project: ws.projectId, number: pr.number, ...p } as Params<typeof m>).then(
      () => (again(), acts.refresh(), true),
      (e: unknown) => (notifyError(e), false),
    )
  const closePr = () =>
    (draft.trim() ? act('pr.comment', { body: draft }) : Promise.resolve(true)).then(
      (ok) => ok && (setDraft(''), act('pr.close', {})),
    )
  const checks = v?.checks ?? []
  const sum = viewSum(pr, v)
  const count = (s: Sub) =>
    v && !v.error ? { commits: v.commits.length, checks: checks.length, files: v.files.length, overview: 0 }[s] : 0
  return (
    <div className="pr-page">
      <Head
        pr={pr}
        v={v}
        host={host}
        ws={ws}
        sum={sum}
        acts={acts}
        act={act}
        refresh={() => (again(), acts.refresh())}
        openPr={() => acts.openPr(pr.number)}
        close={() =>
          acts.confirm(
            [t('pr.closeConfirm', { n: pr.number, title: pr.title, forge }), draft.trim() && t('pr.closeSends')]
              .filter(Boolean)
              .join(' '),
            t('pr.close'),
            closePr,
          )
        }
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
              {count(s) > 0 && <span className="meta">{count(s)}</span>}
            </Tab>
          ))}
        </Tabs>
      </div>
      <div className="pr-meta xs muted">
        <span className="trunc">
          {tn('pr.wants', v?.commits.length ?? 0, { who: pr.author, base: pr.base, head: pr.head })}
        </span>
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
              v={v}
              sum={sum}
              acts={acts}
              act={act}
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
              confirm={acts.confirm}
              forge={acts.forge}
              openCommit={held ? openCommit : undefined}
              text={draft}
              setText={setDraft}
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
        />
      )}
      {v && !v.error && sub === 'commits' && (
        <Commits
          commits={v.commits}
          open={openCommit}
          title={held ? t('pr.openDiff') : t('pr.openOnGh', { forge })}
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
                title={held ? t('pr.openDiff') : t('pr.openFiles', { forge })}
                onClick={() => (held ? acts.diff({ pr, path: f.path }) : links.git(prPage(pr), host))}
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

// The bar (pr-panel.html): the badge and the title (✎ edits it in place), the main action, the forge and ⋯
// (prPageItems); under it who merges what into what.
function Head({
  pr,
  v,
  host,
  ws,
  sum,
  acts,
  act,
  refresh,
  openPr,
  close,
}: {
  pr: PullRequest
  v: PrDetail | null
  host: string
  ws: Workspace
  sum: PullRequest['checks']
  acts: PrActs
  act: Do
  refresh: () => void
  openPr: () => void
  close: () => void
}) {
  const [title, setTitle] = useState<string | null>(null)
  const shown = v?.title || pr.title // the view's: an edit shows before the list reads again
  const save = () =>
    title?.trim() && title.trim() !== shown
      ? void act('pr.edit', { title: title.trim() }).then((ok) => ok && setTitle(null))
      : setTitle(null)
  return title === null ? (
    <div className="pr-top">
      <button
        type="button"
        className="pr-top-badge"
        title={`${shown} · ${t('pr.openPr')}`}
        onClick={openPr}
      >
        <PrBadge pr={pr} />
      </button>
      <b
        className="trunc"
        title={shown}
      >
        {shown}
      </b>
      <IconButton
        icon="pencil"
        label={t('pr.editTitle')}
        onClick={() => setTitle(shown)}
      />
      <span className="grow" />
      <PrAction
        pr={pr}
        m={prMain({ ...pr, checks: sum }, ws)}
        sum={sum}
        acts={acts}
      />
      <IconButton
        icon="arrowUpRight"
        label={t('pr.openOnGh', { forge: forgeName(pr) })}
        onClick={() => links.git(pr.url, host)}
      />
      <MenuButton
        className="icon-btn"
        label={t('menu.more')}
        items={() =>
          prPageItems(
            { state: prState(pr), forge: forgeName(pr) },
            { openGh: () => links.git(pr.url, host), refresh, close },
          )
        }
        first
      >
        <Icon name="more" />
      </MenuButton>
    </div>
  ) : (
    <div className="pr-top">
      <input
        className="input grow"
        autoFocus
        value={title}
        aria-label={t('pr.editTitle')}
        onChange={(e) => setTitle(e.target.value)}
        onKeyDown={(e) => (e.key === 'Enter' ? save() : e.key === 'Escape' && setTitle(null))}
      />
      <button
        className="btn solid sm"
        onClick={save}
      >
        {t('common.save')}
      </button>
      <button
        className="btn sm"
        onClick={() => setTitle(null)}
      >
        {t('common.cancel')}
      </button>
    </div>
  )
}

// The verdict (Update branch when the base moved on), in one row; the main action is in the bar.
function MergeBox({
  pr,
  v,
  sum,
  acts,
  act,
}: {
  pr: PullRequest
  v: PrDetail
  sum: PullRequest['checks']
  acts: PrActs
  act: Do
}) {
  const [icon, role, words] = prVerdict(pr, sum, v.checks.filter((c) => c.state === 'fail').length)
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
        {pr.behind && forgeCan(acts.forge, 'pr.updateBranch') && (
          <button
            className="sm"
            onClick={() => void act('pr.updateBranch', {}).then((ok) => ok && notify(t('pr.updated'), 'ok'))}
          >
            {t('pr.updateBranch')}
          </button>
        )}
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
          label={t('common.save')}
          name={t('pr.editBody')}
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
      {v.labels.length > 0 && (
        <section>
          <h4 className="dim">{t('pr.labels')}</h4>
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
      )}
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
