/** @jsxImportSource react */
// The panel's Checks tab: all that a PR needs before its merge, in one place. What it says, the workspace's git against
// its upstream and base, its checks (pr/checks.tsx), its open threads. A git row has one act at most, the next one.
import { useState } from 'react'

import { gitRefusal } from '../../client/look.ts'
import { layerRebase } from '../../client/prs/prs.ts'
import { threadsText } from '../../client/prs/threads.ts'
import { useGitBusy } from '../../client/scope.ts'
import { msg } from '../../client/store.ts'
import { ago } from '../../client/time.ts'
import type { Client } from '../../client/types.ts'
import { t, tn } from '../../i18n/index.ts'
import type { PrDetail, PrThread, PullRequest, Workspace, WorkspaceStatus } from '../../protocol.ts'
import { Markdown } from '../chat/markdown.tsx'
import type { Confirm } from '../files/changes.tsx'
import { Checks } from '../pr/checks.tsx'
import type { PrActs } from '../pr/parts.tsx'
import { RebaseBanner, rebaseLayer } from '../pr/stack.tsx'
import { Err } from '../settings/kit.tsx'
import { Loading } from '../ui/ui.tsx'
import { AskButton, BranchRow, GitRow, gitRun, MergeRow, OpBanner } from './git.tsx'

type GitProps = {
  client: Client
  host: string
  ws: Workspace
  st: WorkspaceStatus
  stale: boolean // st is the last good one: no act
  pr?: PullRequest
  failed: number
  stack: PullRequest[] | null
  known: boolean // the PR list is read: no pr means there is none
  acts: PrActs
  refresh: () => void
  confirm: Confirm
}

// Uncommitted files, the branch against its upstream, its base, then the PR's merge, or the PR to open.
function Git({ client, host, ws, st, stale, pr, failed, stack, known, acts, refresh, confirm }: GitProps) {
  const busy = useGitBusy(host, ws.id)
  const open = pr?.state === 'open' ? pr : undefined
  const files = () => {
    const n = st.dirty
    if (n === null) return null
    return (
      <GitRow
        icon={n ? 'pencil' : 'check'}
        role={n ? 'gh-attention' : 'gh-success'}
        name={t('git.files')}
        words={n ? tn('git.dirty', n) : t('git.clean')}
        act={
          n > 0
          && !st.op && (
            <AskButton
              fix={acts.fix}
              label={t('git.commit')}
              text={t('git.commitMsg', { dir: ws.dir })}
            />
          )
        }
      />
    )
  }
  // A stack's layer moves as its popover moves it (layerRebase); any other branch goes onto its base's tip. Without an
  // upstream a rebase would publish the branch, so it is not offered.
  const base = () => {
    if (pr && !open) return null
    const lr = open && stack ? layerRebase(stack, open) : undefined,
      onto = lr?.onto ?? open?.base ?? st.baseBranch
    if (!onto || !st.branch || onto === st.branch) return null
    // st counts against the workspace's base: another one is known only by what the forge says
    const known = onto === st.baseBranch,
      n = known ? (st.behind ?? 0) : 0,
      due = n > 0 || !!lr?.due || !!open?.behind || open?.mergeable === 'conflict',
      why = gitRefusal('stackRebase', st, busy, stale) ?? (st.sync?.behind ? t('git.syncFirst') : undefined)
    return (
      <GitRow
        icon={due ? 'refresh' : known ? 'check' : 'gitBranch'}
        role={due ? 'gh-attention' : known ? 'gh-success' : 'gh-neutral'}
        name={t('git.base')}
        words={
          n
            ? t('git.baseMoved', { base: onto, n })
            : due
              ? t('git.baseDue', { base: onto })
              : known
                ? t('git.baseOk', { base: onto })
                : onto
        }
        act={
          due
          && !!st.upstream
          && !open?.crossRepo && (
            <button
              type="button"
              className="btn sm"
              disabled={!!why}
              title={why ?? t(lr ? 'pr.stackRebaseHint' : 'git.rebaseHint', { onto })}
              onClick={() =>
                open && stack ? void rebaseLayer(acts, stack, open) : void acts.stackGit('stackRebase', { onto })
              }
            >
              {t('pr.stackRebaseBtn')}
            </button>
          )
        }
      />
    )
  }
  const merge = () => {
    if (!pr) {
      if (!known || !acts.forge || !st.branch || st.branch === st.baseBranch) return null
      return (
        <GitRow
          icon="pullRequest"
          role="gh-neutral"
          name="PR"
          words={t('git.noPr')}
          act={
            !!(st.ahead || st.dirty) && (
              <AskButton
                fix={acts.fix}
                label={t('git.openPr')}
                text={t('git.openPrMsg', { dir: ws.dir })}
              />
            )
          }
        />
      )
    }
    return (
      <MergeRow
        pr={pr}
        ws={ws}
        stack={stack}
        failed={failed}
        acts={acts}
      />
    )
  }
  return (
    <div>
      <h4 className="section-label">Git</h4>
      {files()}
      <BranchRow
        client={client}
        host={host}
        ws={ws}
        st={st}
        stale={stale}
        refresh={refresh}
        confirm={confirm}
        fix={acts.fix}
        fork={pr?.crossRepo}
      />
      {base()}
      {merge()}
    </div>
  )
}

// The PR's title and description, cut to a few lines until opened.
function Summary({ v }: { v: PrDetail }) {
  const [open, setOpen] = useState(false)
  const body = v.body.trim(),
    long = body.length > 200 || body.split('\n').length > 3
  return (
    <div className="pr-sum">
      <b>{v.title}</b>
      {body ? (
        <div className={`cm-text${long && !open ? ' cut' : ''}`}>
          <Markdown text={body} />
        </div>
      ) : (
        <div className="muted xs">{t('pr.noBody')}</div>
      )}
      {long && (
        <button
          type="button"
          className="link xs"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          {t(open ? 'pane.fold' : 'pane.unfold')}
        </button>
      )}
    </div>
  )
}

// The open threads, each one's first comment: a press opens its line in the diff (an outdated one has none: the PR's
// tab), To chat sends it to the agent.
function Talks({ pr, xs, acts }: { pr: PullRequest; xs: PrThread[]; acts: PrActs }) {
  return (
    <div>
      <div className="spread">
        <h4 className="section-label">{t('pr.talks', { n: xs.length })}</h4>
        {xs.length > 1 && (
          <AskButton
            ghost
            fix={acts.fix}
            label={t('pr.talksAll')}
            text={threadsText(pr.number, xs)}
          />
        )}
      </div>
      {xs.map((x) => {
        const c = x.comments[0]!
        return (
          <div
            key={x.id}
            className="row pr-talk"
          >
            <button
              type="button"
              className="grow"
              onClick={() => (x.line && !x.outdated ? acts.diff({ pr, path: x.path }) : acts.openPr(pr.number))}
            >
              <span
                className="trunc"
                title={c.body}
              >
                {c.body}
              </span>
              <span className="trunc xs muted">
                <b>{c.author}</b> · {x.path.split('/').at(-1)}
                {x.line ? `:${x.line}` : ''} · {ago(Date.now() - Date.parse(c.at))}
              </span>
            </button>
            <AskButton
              ghost
              fix={acts.fix}
              text={threadsText(pr.number, [x])}
            />
          </div>
        )
      })}
    </div>
  )
}

// v: the PR's view, none while it loads. st: the workspace's status, none while it loads or cannot be read (err).
export function ChecksPane({
  v,
  st,
  err,
  ...o
}: Omit<GitProps, 'st' | 'stale' | 'failed'> & { v: PrDetail | null; st: WorkspaceStatus | null; err: unknown }) {
  const { client, host, ws, pr, acts, refresh, confirm } = o
  const busy = useGitBusy(host, ws.id)
  const ok = pr && v && !v.error ? v : undefined,
    failed = ok?.checks.filter((c) => c.state === 'fail').length ?? 0,
    talks = ok?.threads.filter((x) => !x.resolved && x.comments.length) ?? []
  return (
    <>
      {ok && <Summary v={ok} />}
      {!!err && (
        <Err
          e={msg(err)}
          retry={refresh}
        />
      )}
      {/* a rebase with a PR has its banner under the panel's head */}
      {st?.op === 'rebase'
        ? !pr && (
            <RebaseBanner
              onto={st.baseBranch ?? ''}
              st={st}
              acts={acts}
            />
          )
        : st?.op && (
            <OpBanner
              st={st}
              why={gitRefusal('abort', st, busy, !!err)}
              abort={() => gitRun(client, host, ws.id, refresh, confirm)('abort')}
              confirm={confirm}
            />
          )}
      {st ? (
        <Git
          {...o}
          st={st}
          stale={!!err}
          failed={failed}
        />
      ) : (
        <div>
          <h4 className="section-label">Git</h4>
          {!err && <Loading />}
          {pr && (
            <MergeRow
              {...o}
              pr={pr}
              failed={failed}
            />
          )}
        </div>
      )}
      {pr && ok && (
        <div>
          <Checks
            client={client}
            host={host}
            project={ws.projectId}
            n={pr.number}
            checks={ok.checks}
            acts={acts}
            brief
          />
        </div>
      )}
      {pr && talks.length > 0 && (
        <Talks
          pr={pr}
          xs={talks}
          acts={acts}
        />
      )}
    </>
  )
}
