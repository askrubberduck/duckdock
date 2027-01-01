/** @jsxImportSource react */
// The panel's Status tab: the workspace's git sync, its upstream and the last commit (hooks/use-workspace-git.ts reads workspace.status).
import { type ReactNode, useEffect, useState } from 'react'

import type { GitOp } from '../../client/domains/git-ops.ts'
import { gitRefusal, syncState, usd, agentName } from '../../client/look.ts'
import { notify, clear } from '../../client/notices.ts'
import { runGit, useGitBusy } from '../../client/scope.ts'
import { key, select, state, msg } from '../../client/store.ts'
import { ago } from '../../client/time.ts'
import type { Client } from '../../client/types.ts'
import { t } from '../../i18n/index.ts'
import { isKind, type Workspace, type WorkspaceStatus } from '../../protocol.ts'
import { type Confirm } from '../files/changes.tsx'
import { prefs } from '../prefs.ts'
import { copy } from '../tauri.ts'
import { Icon } from '../ui/icons.tsx'
import { Stat, Loading } from '../ui/ui.tsx'

// A label and its value in one row (pr-panel.html Status); a long value is cut, its title keeps it all.
const Ctx = ({ label, title, children }: { label: string; title?: string; children: ReactNode }) => (
  <div className="ctx-row">
    <span className="muted xs flex-none">{label}</span>
    <span
      className="mono trunc"
      title={title}
    >
      {children}
    </span>
  </div>
)

// A git client's sync: the branch against its upstream, the last commit, a merge or rebase under way with its
// conflicts, and Fetch, Pull, Push (Publish without an upstream), Abort; the quiet fetches are use-workspace-git.ts's poll. done:
// the status, diff and PRs asked again.
function Sync({
  client,
  host,
  ws,
  st,
  done,
  stale,
  confirm,
}: {
  client: Client
  host: string
  ws: Workspace
  st: WorkspaceStatus
  done: () => void
  stale: boolean
  confirm: Confirm
}) {
  const busy = useGitBusy(host, ws.id)
  // A busy workspace refuses pull and abort without force: a confirm says why, then retries with it.
  const go = (op: GitOp, force = false): Promise<void> =>
    runGit(client.call, host, ws.id, op, force).then(done, (e: Error) =>
      isKind(e, 'busy') && !force
        ? confirm(t('git.busyAsk', { why: e.message, op }), t('git.anyway'), () => go(op, true))
        : void notify(e),
    )
  const s = st.sync,
    up = st.upstream
  const state = syncState(st)
  const no = (op: GitOp) => gitRefusal(op, st, busy, stale)
  const conflicts = st.conflicts ?? []
  return (
    <>
      {st.op && (
        <div className="banner warn vstack items-start">
          <div>{t(conflicts.length ? 'git.opConflicts' : 'git.op', { op: st.op, n: conflicts.length })}</div>
          {conflicts.map((f) => (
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
            disabled={!!no('abort')}
            title={no('abort')}
            onClick={() => confirm(t('git.abortAsk', { op: st.op! }), t('git.abort'), () => go('abort'))}
          >
            {t('git.abort')}
          </button>
        </div>
      )}
      <Ctx label={t('common.branch')}>
        {st.branch ? (
          <button
            type="button"
            className="link mono trunc"
            title={t('ports.copy')}
            onClick={() => copy(st.branch!)}
          >
            {st.branch}
          </button>
        ) : (
          t('git.detached')
        )}
        {up && <span className="muted"> → {up}</span>}
      </Ctx>
      {st.branch !== null && st.upstream !== undefined && <Ctx label={t('git.sync')}>{state}</Ctx>}
      {st.head && (
        <Ctx
          label={t('git.head')}
          title={st.head.sha.slice(0, 7) + ' ' + st.head.subject + ' · ' + ago(Date.now() - st.head.at)}
        >
          <button
            type="button"
            className="link mono muted sha"
            title={t('ports.copy')}
            onClick={() => copy(st.head!.sha)}
          >
            {st.head.sha.slice(0, 7)}
          </button>{' '}
          {st.head.subject} <span className="muted">·&nbsp;{ago(Date.now() - st.head.at)}</span>
        </Ctx>
      )}
      {st.origin && (
        <Ctx label={t('git.fetched')}>{st.fetchedAt ? ago(Date.now() - st.fetchedAt) : t('git.never')}</Ctx>
      )}
      {st.branch && st.origin && (
        <div className="hrow flex-wrap pane-acts">
          <button
            className="btn sm"
            disabled={!!no('fetch')}
            title={no('fetch')}
            onClick={() => go('fetch')}
          >
            <Icon
              name="refresh"
              size={12}
            />
            {busy === 'fetch' ? t('git.fetching') : t('git.fetch')}
          </button>
          <button
            className={`btn sm${s?.behind ? ' solid' : ''}`}
            disabled={!!no('pull')}
            title={no('pull')}
            onClick={() => go('pull')}
          >
            <Icon
              name="arrowDown"
              size={12}
            />
            {busy === 'pull' ? t('git.pulling') : t('git.pull')}
            {s?.behind ? ` ${s.behind}` : ''}
          </button>
          <button
            className={`btn sm${s?.ahead || !up ? ' solid' : ''}`}
            disabled={!!no('push')}
            title={no('push')}
            onClick={() => go('push')}
          >
            <Icon
              name="arrowUp"
              size={12}
            />
            {busy === 'push' ? t('git.pushing') : up ? t('git.push') : t('git.publish')}
            {up && s?.ahead ? ` ${s.ahead}` : ''}
          </button>
        </div>
      )}
    </>
  )
}

// st, err: the Panel's workspace.status.
export function Status({
  client,
  host,
  ws,
  st: current,
  err,
  done,
  confirm,
}: {
  client: Client
  host: string
  ws: Workspace
  st: WorkspaceStatus | null
  err: unknown
  done: () => void
  confirm: Confirm
}) {
  useEffect(() => {
    const cause = `load:status:${host}/${ws.id}`
    if (err) notify(err, 'error', { cause })
    else clear(cause)
  }, [err, current])
  // The hosts domain drops its value after repeated failures. Only this read-only view keeps the last one.
  const [last, setLast] = useState<{ host: string; id: Workspace['id']; data: WorkspaceStatus }>()
  useEffect(() => {
    if (current) setLast({ host, id: ws.id, data: current })
  }, [host, ws.id, current])
  const st = current ?? (!!err && last?.host === host && last.id === ws.id ? last.data : null)
  const failure = !!err && (
    <div
      role="alert"
      className="banner err flex-wrap"
    >
      <span className="grow">
        {st && <b>{t('panel.stale')} </b>}
        {msg(err)}
      </span>
      <button
        className="btn sm"
        onClick={done}
      >
        {t('tab.retry')}
      </button>
    </div>
  )
  if (!st) return failure || <Loading />
  const n = (x: number | null) => (x === null ? '—' : String(x))
  // The chats as they are now (the host's live rows, as the sidebar's); st only for their cost.
  const ss = state.hosts.find((h) => h.name === host)?.sessions.filter((s) => s.workspace.id === ws.id) ?? []
  return (
    <div className="panel-pane status-pane">
      {failure}
      {(st.branch || st.origin || st.head) && <h4 className="section-label">{t('panel.syncTitle')}</h4>}
      <Sync
        client={client}
        host={host}
        ws={ws}
        st={st}
        stale={!!err}
        done={done}
        confirm={confirm}
      />
      <div className="section">
        <h4 className="section-label">{t('common.workspace')}</h4>
        <Ctx label={t('common.mode')}>{ws.mode}</Ctx>
        <Ctx
          label={t('panel.dir')}
          title={ws.dir}
        >
          <button
            type="button"
            className="link mono trunc"
            title={t('ports.copy')}
            onClick={() => copy(ws.dir)}
          >
            {ws.dir}
          </button>
        </Ctx>
        {(st.baseBranch ?? st.baseSha) && (
          <>
            <Ctx label={t('panel.base')}>
              {st.baseBranch ?? '—'} <span className="muted">{st.baseSha?.slice(0, 8)}</span>
            </Ctx>
            {(st.ahead !== null || st.behind !== null) && (
              <Ctx label={t('panel.aheadBehind')}>
                {t('panel.commitDelta', { ahead: n(st.ahead), behind: n(st.behind) })}
              </Ctx>
            )}
          </>
        )}
        <Ctx label={t('panel.dirty')}>
          {n(st.dirty)}
          {ws.diff && (ws.diff.added || ws.diff.removed) ? (
            <>
              {' '}
              <Stat
                add={ws.diff.added}
                del={ws.diff.removed}
              />
            </>
          ) : null}
        </Ctx>
      </div>
      <div className="section">
        <span className="section-label">{t('panel.chats')}</span>
        {!ss.length && <span className="xs muted">{t('panel.none')}</span>}
        {ss.map((s) => {
          const cost = prefs().showCost ? st.sessions.find((x) => x.id === s.id)?.costUsd : undefined
          return (
            <button
              key={s.id}
              type="button"
              className="ctx-row xs hit"
              onClick={() => select(key(host, s.id))}
            >
              <span
                className="trunc"
                title={s.title ? s.title + ' · ' + s.id : s.id}
              >
                {s.title || s.id}
              </span>
              <span className="muted flex-none">
                {agentName(s.agent)} · {t(`status.${s.status}`)}
                {prefs().showCost ? ` · ${cost == null ? '—' : usd(cost)}` : ''}
              </span>
            </button>
          )
        })}
      </div>
    </div>
  )
}
