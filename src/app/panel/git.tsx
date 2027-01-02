/** @jsxImportSource react */
// The panel's git: an op run (Status, Checks), and the rows that the Checks tab and the PR page share.
import { type ReactNode, useState } from 'react'

import type { GitOp } from '../../client/domains/git-ops.ts'
import { gitRefusal, syncState } from '../../client/look.ts'
import { notify } from '../../client/notices.ts'
import { holdWords, layerRebase } from '../../client/prs/prs.ts'
import { runGit, useGitBusy } from '../../client/scope.ts'
import type { Client } from '../../client/types.ts'
import { t } from '../../i18n/index.ts'
import { isKind, type PullRequest, type Workspace, type WorkspaceId, type WorkspaceStatus } from '../../protocol.ts'
import type { Confirm } from '../files/changes.tsx'
import { PrAction, prMain, prVerdict, StatusIcon, type PrActs } from '../pr/parts.tsx'
import { holdRole, rebaseLayer } from '../pr/stack.tsx'
import { copy } from '../tauri.ts'
import type { IconName } from '../ui/icons.tsx'

// A busy workspace refuses pull and abort without force: a confirm says why, then retries with it. done: the status,
// diff and PRs asked again.
export const gitRun = (client: Client, host: string, ws: WorkspaceId, done: () => void, confirm: Confirm) => {
  const go = (op: GitOp, force = false): Promise<void> =>
    runGit(client.call, host, ws, op, force).then(done, (e: Error) =>
      isKind(e, 'busy') && !force
        ? confirm(t('git.busyAsk', { why: e.message, op }), t('git.anyway'), () => go(op, true))
        : void notify(e),
    )
  return go
}

// Sends text to the open chat, one at a time. No chat to send to: nothing.
export function AskButton({
  fix,
  text,
  ghost,
  label = t('pr.toChat'),
}: {
  fix: PrActs['fix']
  text: string
  ghost?: boolean
  label?: string
}) {
  const [sent, setSent] = useState(false)
  if (!fix) return null
  const send = () => {
    setSent(true)
    void fix(text)
      .then(() => notify(t('pr.sentToAgent'), 'ok'), notify)
      .finally(() => setSent(false))
  }
  return (
    <button
      type="button"
      className={`btn sm${ghost ? ' ghost' : ''}`}
      disabled={sent}
      title={t('git.askChat')}
      onClick={send}
    >
      {label}
    </button>
  )
}

// A merge, rebase or the like that stopped: its conflicts and the way out.
export function OpBanner({
  st,
  why,
  abort,
  confirm,
}: {
  st: WorkspaceStatus
  why?: string // no abort now
  abort: () => Promise<void>
  confirm: Confirm
}) {
  const files = st.conflicts ?? []
  return (
    <div className="banner warn vstack items-start">
      <div>{t(files.length ? 'git.opConflicts' : 'git.op', { op: st.op!, n: files.length })}</div>
      {files.map((f) => (
        <button
          key={f}
          type="button"
          className="link mono trunc"
          title={t('ports.copy')}
          onClick={() => copy(f)}
        >
          {f}
        </button>
      ))}
      <button
        className="btn sm"
        disabled={!!why}
        title={why}
        onClick={() => confirm(t('git.abortAsk', { op: st.op! }), t('git.abort'), abort)}
      >
        {t('git.abort')}
      </button>
    </div>
  )
}

// A row: a status icon, a name, the state in words, the next act.
type Row = {
  icon: IconName | 'spin'
  role: string
  name: string
  words: string
  act?: ReactNode
}

export function GitRow({ icon, role, name, words, act }: Row) {
  return (
    <div className="row git-row">
      <span className={`lead ${role}`}>
        <StatusIcon name={icon} />
      </span>
      <span className="git-name">{name}</span>
      <span
        className="grow trunc muted"
        title={words}
      >
        {words}
      </span>
      {act}
    </div>
  )
}

// The branch against its upstream. A diverged one goes to the chat: after an amend or a rebase a pull would bring the old
// commits back. fork: its PR's branch is in a fork, so it is never published here. into: where its PR merges; the
// state then shows only while there is something to send or take.
export function BranchRow({
  client,
  host,
  ws,
  st,
  stale,
  refresh,
  confirm,
  fix,
  fork,
  into,
}: {
  client: Client
  host: string
  ws: Workspace
  st: WorkspaceStatus
  stale: boolean
  refresh: () => void
  confirm: Confirm
  fix: PrActs['fix']
  fork?: boolean
  into?: string
}) {
  const busy = useGitBusy(host, ws.id),
    s = st.sync
  if (!st.branch || !st.origin || (fork && !st.upstream)) return null
  // the upstream is gone (a merged PR's branch): nothing to send it to
  const gone = !!st.upstream && !s,
    split = !!s?.ahead && !!s.behind,
    op = gone || split ? undefined : s?.behind ? 'pull' : !st.upstream || s?.ahead ? 'push' : undefined
  const why = op && gitRefusal(op, st, busy, stale)
  return (
    <GitRow
      icon={split ? 'refresh' : op === 'pull' ? 'arrowDown' : op ? 'arrowUp' : gone ? 'minus' : 'check'}
      role={op || split ? 'gh-attention' : gone ? 'gh-neutral' : 'gh-success'}
      name={t('git.branch')}
      words={[(op || split || !into) && syncState(st), into].filter(Boolean).join(' · ')}
      act={
        split ? (
          <AskButton
            fix={fix}
            text={t('git.splitMsg', { branch: st.branch!, dir: ws.dir })}
          />
        ) : (
          op && (
            <button
              type="button"
              className="btn sm"
              disabled={!!why}
              title={why}
              onClick={() => void gitRun(client, host, ws.id, refresh, confirm)(op)}
            >
              {busy === op
                ? t(op === 'pull' ? 'git.pulling' : 'git.pushing')
                : t(op === 'pull' ? 'git.pull' : st.upstream ? 'git.push' : 'git.publish')}
            </button>
          )
        )
      }
    />
  )
}

// The PR's merge: what holds it, which layers it takes, and the main action (prMain).
export function MergeRow({
  pr,
  ws,
  stack,
  failed,
  acts,
}: {
  pr: PullRequest
  ws: Workspace
  stack: PullRequest[] | null
  failed: number
  acts: PrActs
}) {
  const m = prMain(pr, ws, stack),
    [icon, role, words] = prVerdict(pr, failed)
  return (
    <GitRow
      icon={m.hold ? 'minus' : icon}
      role={m.hold ? holdRole(m.hold) : role}
      name={t('git.merge')}
      words={
        m.hold
          ? holdWords(m.hold)
          : m.merges && !m.why && m.merges.length > 1
            ? t('git.mergeList', { list: m.merges.map((p) => `#${p.number}`).join(', ') })
            : words
      }
      act={
        <PrAction
          pr={pr}
          m={m}
          acts={acts}
        />
      }
    />
  )
}

// The branch against its base. A stack's layer moves as its popover moves it (layerRebase); any other branch goes onto its base's tip. Without an
// upstream a rebase would publish the branch, so it is not offered.
export function BaseRow({
  host,
  ws,
  st,
  stale,
  pr,
  stack,
  acts,
}: {
  host: string
  ws: Workspace
  st: WorkspaceStatus
  stale: boolean
  pr?: PullRequest
  stack: PullRequest[] | null
  acts: PrActs
}) {
  const busy = useGitBusy(host, ws.id),
    open = pr?.state === 'open' ? pr : undefined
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
