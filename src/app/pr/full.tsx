/** @jsxImportSource react */
// A PR in full, in the main area's PR tab (pr/page.tsx), as GitHub's PR page: the head (title edited in place, state,
// branches, ⋯), Activity (what the merge needs, the description, the activity with its commits and comment box; reviewers,
// labels and the stack beside), Files, Checks (each one's log).
import { useState } from 'react'

import { prState } from '../../client/look.ts'
import { notify } from '../../client/notices.ts'
import { prOf, forgeName, prPage } from '../../client/prs/prs.ts'
import { threadsText } from '../../client/prs/threads.ts'
import { ago } from '../../client/time.ts'
import type { Client } from '../../client/types.ts'
import { useWsStatus } from '../../client/use-ws-git.ts'
import { t, tn } from '../../i18n/index.ts'
import {
  forgeCan,
  type Params,
  type PrDetail,
  type PullRequest,
  type Workspace,
  type WorkspaceStatus,
} from '../../protocol.ts'
import { links, Markdown } from '../chat/markdown.tsx'
import { prPageItems } from '../items/pr.ts'
import { AskButton, BranchRow, GitRow, MergeRow } from '../panel/git.tsx'
import { Err } from '../settings/kit.tsx'
import { Icon, type IconName } from '../ui/icons.tsx'
import { MenuButton } from '../ui/menu.tsx'
import { IconButton, Stat, Tab, Tabs } from '../ui/ui.tsx'
import { Activity, type Do, type NoteEdit, Write } from './activity.tsx'
import { canRerun, Checks, ChecksMeta, rerunChecks, useSendChecks } from './checks.tsx'
import { PrAction, PrBadge, prMain, type PrActs, usePrView } from './parts.tsx'
import { RebaseBanner, rebaseOnto, StackChip } from './stack.tsx'

type Sub = 'activity' | 'files' | 'checks'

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
  const [sub, setSub] = useState<Sub>('activity')
  const forge = forgeName(pr)
  const [draft, setDraft] = useState('') // the comment box's text: Close sends it first
  const [body, setBody] = useState<string | null>(null) // the description's and a note's edits: kept over a tab switch
  const [note, setNote] = useState<NoteEdit | null>(null)
  const [v, err, again] = usePrView(client, host, ws.projectId, pr, tick, acts)
  // this workspace's PR: a file or a commit opens in All changes; another's on its forge
  const held = !!prOf([pr], ws.branch, ws.createdAt)
  // a Rebase from the stack's popover may stop on a conflict: the panel with its banner may be closed
  const { st, err: stErr } = useWsStatus(client.call, host, ws.id, { on: held, again: [tick] })
  const openCommit = (sha: string) => (held ? acts.diff({ pr, commit: sha }) : links.git(prPage(pr, sha), host))
  const act: Do = (m, p) =>
    client.call(host, m, { project: ws.projectId, number: pr.number, ...p } as Params<typeof m>).then(
      () => (again(), acts.refresh(), true),
      (e: unknown) => (notify(e), false),
    )
  const closePr = () =>
    (draft.trim() ? act('pr.comment', { body: draft }) : Promise.resolve(true)).then(
      (ok) => ok && (setDraft(''), act('pr.close', {})),
    )
  const checks = v?.checks ?? []
  const ok = !!v && !v.error
  // each tab's count (pr-panel.html): the activity's notes and threads, the files' lines, the checks done of all
  const meta = (s: Sub) =>
    !ok
      ? null
      : s === 'activity'
        ? v.notes.length + v.threads.length > 0 && <span className="meta">{v.notes.length + v.threads.length}</span>
        : s === 'files'
          ? v.files.length > 0 && (
              <>
                <span className="meta ok">+{v.files.reduce((a, f) => a + f.added, 0)}</span>{' '}
                <span className="meta err">−{v.files.reduce((a, f) => a + f.removed, 0)}</span>
              </>
            )
          : checks.length > 0 && <ChecksMeta checks={checks} />
  return (
    <div className="pr-page">
      <Head
        pr={pr}
        v={v}
        host={host}
        ws={ws}
        stack={stack}
        others={others}
        held={held}
        st={st}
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
      {stack && st?.op === 'rebase' ? (
        <RebaseBanner
          onto={rebaseOnto(stack, pr)}
          st={st}
          acts={acts}
        />
      ) : null}
      <Tabs className="px-4">
        {(['activity', 'files', 'checks'] as const).map((s) => (
          <Tab
            key={s}
            on={sub === s}
            onClick={() => setSub(s)}
          >
            {t(`pr.sub.${s}`)} {meta(s)}
          </Tab>
        ))}
      </Tabs>
      <div className="pr-body">
        <Err
          e={err || v?.error || ''}
          retry={() => again()}
        />
        {!v && !err && <div className="muted">{t('common.loading')}</div>}
        {v && !v.error && sub === 'activity' && (
          <div className="pr-cols">
            <div className="vstack gap-4">
              <MergeCard
                client={client}
                host={host}
                ws={ws}
                st={st}
                stale={!!stErr}
                pr={pr}
                stack={stack}
                v={v}
                acts={acts}
                act={act}
              />
              <Body
                v={v}
                act={act}
                text={body}
                setText={setBody}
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
                editing={note}
                setEditing={setNote}
              />
            </div>
            <Side v={v} />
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
        {v && !v.error && sub === 'files' && (
          <>
            <div className="muted">
              <Stat
                add={v.files.reduce((a, f) => a + f.added, 0)}
                del={v.files.reduce((a, f) => a + f.removed, 0)}
              />{' '}
              {tn('pr.filesN', v.files.length)}
            </div>
            <div className="cm-card">
              {v.files.map((f) => (
                <button
                  key={f.path}
                  className="row w-full"
                  title={held ? t('pr.openDiff') : t('pr.openFiles', { forge })}
                  onClick={() => (held ? acts.diff({ pr, path: f.path }) : links.git(prPage(pr), host))}
                >
                  <Icon
                    name="file"
                    size={12}
                  />
                  <span
                    className="mono grow trunc"
                    title={f.path}
                  >
                    {f.path}
                  </span>
                  <Stat
                    add={f.added}
                    del={f.removed}
                  />
                  {!held && (
                    <Icon
                      name="arrowUpRight"
                      size={12}
                    />
                  )}
                </button>
              ))}
            </div>
          </>
        )}
      </div>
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
  stack,
  others,
  held,
  st,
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
  stack: PullRequest[] | null
  others: Workspace[]
  held: boolean // this workspace's PR
  st: WorkspaceStatus | null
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
    <div className="topbar chrome">
      <span className="hstack gap-2">
        {stack && (
          <StackChip
            host={host}
            ws={ws}
            pr={pr}
            stack={stack}
            others={others}
            acts={acts}
            own={held}
            st={st}
          />
        )}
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
      </span>
      <span className="hstack flex-none">
        <PrAction
          pr={pr}
          m={prMain(pr, ws, stack)}
          acts={acts}
          long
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
      </span>
    </div>
  ) : (
    <div className="topbar chrome">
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

// What the merge needs, a row each: the branch, the review, the checks, the merge itself. st: the workspace's status, for
// its own PR: another's branch is not here, so its row only names it.
function MergeCard({
  client,
  host,
  ws,
  st,
  stale,
  pr,
  stack,
  v,
  acts,
  act,
}: {
  client: Client
  host: string
  ws: Workspace
  st: WorkspaceStatus | null
  stale: boolean
  pr: PullRequest
  stack: PullRequest[] | null
  v: PrDetail
  acts: PrActs
  act: Do
}) {
  const { fix, forge, refresh } = acts
  const send = useSendChecks(client, host, ws.projectId, pr.number, fix)
  const into = `${pr.head} → ${pr.base}`,
    open = pr.state === 'open',
    talks = v.threads.filter((x) => !x.resolved && x.comments.length),
    approved = v.reviewers.filter((r) => r.state === 'approved'),
    failed = v.checks.filter((c) => c.state === 'fail'),
    pending = v.checks.some((c) => c.state === 'pending')
  // each fact that holds the merge, then who approved
  const said = [
      pr.review === 'changes' && t('pr.verdict.changes'),
      open && pr.review === 'required' && t('pr.verdict.review'),
      talks.length > 0 && tn('pr.talksOpen', talks.length),
      approved.length > 0 && `${tn('pr.approvals', approved.length)}: ${approved.map((r) => r.login).join(', ')}`,
    ].filter(Boolean),
    review: [IconName, string] =
      pr.review === 'changes'
        ? ['circleX', 'gh-danger']
        : talks.length
          ? ['messageSquare', 'gh-attention']
          : open && pr.review === 'required'
            ? ['minus', 'gh-attention']
            : approved.length
              ? ['check', 'gh-success']
              : ['minus', 'gh-neutral']
  // this workspace's commits to send or take come before the base: an update on the forge first would split the branch
  const own = open && st?.branch && st.origin && !(pr.crossRepo && !st.upstream) ? st : undefined,
    due = !!own && (!own.upstream || !!own.sync?.ahead || !!own.sync?.behind),
    behind = open && !!pr.behind
  return (
    <div className="cm-card merge-card">
      {own && (due || !behind) ? (
        <BranchRow
          client={client}
          host={host}
          ws={ws}
          st={own}
          stale={stale}
          refresh={refresh}
          confirm={acts.confirm}
          fix={fix}
          into={into}
        />
      ) : (
        <GitRow
          icon={behind || st?.op ? 'refresh' : 'gitBranch'}
          role={behind || st?.op ? 'gh-attention' : 'gh-neutral'}
          name={t('git.branch')}
          words={st?.op ? t('git.op', { op: st.op }) : behind ? t('git.baseNewer', { base: pr.base }) : into}
          act={
            behind
            && !st?.op
            && forgeCan(forge, 'pr.updateBranch') && (
              <button
                type="button"
                className="btn sm"
                onClick={() => void act('pr.updateBranch', {}).then((ok) => ok && notify(t('pr.updated'), 'ok'))}
              >
                {t('pr.updateBranch')}
              </button>
            )
          }
        />
      )}
      <GitRow
        icon={review[0]}
        role={review[1]}
        name={t('pr.review')}
        words={said.join(' · ') || (open ? t('pr.noReviews') : '—')}
        act={
          open
          && talks.length > 0 && (
            <AskButton
              fix={fix}
              text={threadsText(pr.number, talks)}
            />
          )
        }
      />
      <GitRow
        icon={failed.length ? 'x' : pending ? 'spin' : v.checks.length ? 'check' : 'minus'}
        role={failed.length ? 'gh-danger' : pending ? 'gh-attention' : v.checks.length ? 'gh-success' : 'gh-neutral'}
        name={t('pr.sub.checks')}
        words={
          failed.length
            ? `${tn('pr.verdict.failed', failed.length)}: ${failed.map((c) => c.name).join(', ')}`
            : pending
              ? t('pr.verdict.pending')
              : v.checks.length
                ? t('pr.checksPassed')
                : t('pr.noChecks')
        }
        act={
          open
          && failed.length > 0 && (
            <>
              {failed.some((c) => canRerun(c, forge)) && (
                <button
                  type="button"
                  className="btn sm"
                  title={t('pr.rerunAll')}
                  onClick={() => rerunChecks(client, host, ws.projectId, pr.number, refresh)}
                >
                  {t('pr.rerun')}
                </button>
              )}
              {send && (
                <button
                  type="button"
                  className="btn sm"
                  title={t('pr.sendAll')}
                  onClick={() => send(failed)}
                >
                  {t('pr.toChat')}
                </button>
              )}
            </>
          )
        }
      />
      <MergeRow
        pr={pr}
        ws={ws}
        stack={stack}
        failed={failed.length}
        acts={acts}
      />
    </div>
  )
}

// The description, ✎ edits it: Write and Preview.
function Body({
  v,
  act,
  text,
  setText,
}: {
  v: PrDetail
  act: Do
  text: string | null // being edited
  setText: (s: string | null) => void
}) {
  return (
    <div className="cm-card">
      <div className="cm-head">
        <span>
          <b>{v.author}</b> · {t('pr.opened', { ago: ago(Date.now() - Date.parse(v.createdAt)) })}
        </span>
        {text === null && (
          <IconButton
            icon="pencil"
            label={t('pr.editBody')}
            onClick={() => setText(v.body)}
          />
        )}
      </div>
      {text === null ? (
        <div className="cm-text">
          {v.body ? <Markdown text={v.body} /> : <span className="muted">{t('pr.noBody')}</span>}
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

// Reviewers and labels (their settings on GitHub).
function Side({ v }: { v: PrDetail }) {
  const REV = {
    approved: ['check', 'ok'],
    changes: ['circleX', 'warn'],
    commented: ['reply', 'muted'],
    requested: ['clock', 'muted'],
  } as const
  return (
    <aside className="vstack gap-3">
      <div className="section">
        <span className="section-label">{t('pr.reviewers')}</span>
        {v.reviewers.length === 0 && <span className="xs muted">{t('pr.noReviewers')}</span>}
        {v.reviewers.map((r) => (
          <div
            key={r.login}
            className="ctx-row"
            title={t(`pr.reviewer.${r.state}`)}
          >
            <span className="trunc">{r.login}</span>
            <span className={REV[r.state][1]}>
              <Icon
                name={REV[r.state][0]}
                size={12}
              />
            </span>
          </div>
        ))}
      </div>
      {v.labels.length > 0 && (
        <div className="section">
          <span className="section-label">{t('pr.labels')}</span>
          <div className="hrow flex-wrap gap-1">
            {v.labels.map((l) => (
              <span
                key={l.name}
                className="badge hstack gap-1"
              >
                <span
                  className="dot"
                  style={{ background: `#${l.color}` }}
                />
                {l.name}
              </span>
            ))}
          </div>
        </div>
      )}
    </aside>
  )
}
