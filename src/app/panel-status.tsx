/** @jsxImportSource react */
// The panel's Status tab: the workspace's git sync, its upstream and the last commit (hooks/use-workspace-git.ts reads workspace.status).
import { useEffect, useState } from 'react'

import { AGENT_NAME, syncState, usd } from '../client/look.ts'
import { ago, state, notifyError } from '../client/store.ts'
import type { Client } from '../client/types.ts'
import { t } from '../i18n/index.ts'
import { isKind, type Workspace, type WorkspaceStatus } from '../protocol.ts'
import { type Confirm } from './changes.tsx'
import { prefs } from './prefs.ts'
import { Icon } from './ui/icons.tsx'
import { Empty, Stat } from './ui/ui.tsx'

// A git client's sync: the branch against its upstream, the last commit, a merge or rebase under way with its
// conflicts, and Fetch, Pull, Push (Publish without an upstream), Abort; the quiet fetches are use-workspace-git.ts's poll. done:
// the status, diff and PRs asked again.
function Sync({
  client,
  host,
  ws,
  st,
  done,
  confirm,
}: {
  client: Client
  host: string
  ws: Workspace
  st: WorkspaceStatus
  done: () => void
  confirm: Confirm
}) {
  const [busy, setBusy] = useState<string | null>(null)
  // A busy workspace refuses pull and abort without force: a confirm says why, then retries with it.
  const go = (op: 'fetch' | 'pull' | 'push' | 'abort', force = false): Promise<void> => {
    setBusy(op)
    return client
      .call(host, 'workspace.git', { id: ws.id, op, ...(force && { force }) })
      .then(done, (e: Error) =>
        isKind(e, 'busy') && !force
          ? confirm(t('git.busyAsk', { why: e.message, op }), t('git.anyway'), () => go(op, true))
          : void notifyError(e),
      )
      .finally(() => setBusy(null))
  }
  const s = st.sync,
    up = st.upstream
  const state = syncState(st)
  const conflicts = st.conflicts ?? []
  return (
    <>
      {st.op && (
        <div className="banner warn">
          <div>{t(conflicts.length ? 'git.opConflicts' : 'git.op', { op: st.op, n: conflicts.length })}</div>
          {conflicts.map((f) => (
            <div
              key={f}
              className="mono"
            >
              {f}
            </div>
          ))}
          <button
            className="btn sm"
            disabled={!!busy}
            onClick={() => confirm(t('git.abortAsk', { op: st.op! }), t('git.abort'), () => go('abort'))}
          >
            {t('git.abort')}
          </button>
        </div>
      )}
      <dl>
        <dt>{t('common.branch')}</dt>
        <dd>
          {st.branch ?? t('git.detached')}
          {up && <span className="muted"> → {up}</span>}
        </dd>
        {st.branch !== null && st.upstream !== undefined && (
          <>
            <dt>{t('git.sync')}</dt>
            <dd>
              {s ? (
                <span className="mono">
                  ↑{s.ahead} ↓{s.behind}{' '}
                </span>
              ) : null}
              {state}
            </dd>
          </>
        )}
        {st.head && (
          <>
            <dt>{t('git.head')}</dt>
            <dd>
              <span className="mono muted">{st.head.sha.slice(0, 7)}</span> {st.head.subject}{' '}
              <span className="muted">· {ago(Date.now() - st.head.at)}</span>
            </dd>
          </>
        )}
        {st.origin && (
          <>
            <dt>{t('git.fetched')}</dt>
            <dd>{st.fetchedAt ? ago(Date.now() - st.fetchedAt) : t('git.never')}</dd>
          </>
        )}
      </dl>
      {st.branch && st.origin && (
        <div className="row-btns">
          <button
            className="btn sm"
            disabled={!!busy}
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
            disabled={!!busy || !up || !!st.op}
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
            disabled={!!busy || !!st.op || (!!s && !!s.behind && !!s.ahead)}
            title={s?.behind && s.ahead ? t('git.pullFirst') : undefined}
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
  st,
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
  useEffect(() => void (err && notifyError(err)), [err])
  if (!st) return <Empty>{t('common.loading')}</Empty>
  const n = (x: number | null) => (x === null ? '—' : String(x))
  // The chats as they are now (the host's live rows, as the sidebar's); st only for their cost.
  const ss = state.hosts.find((h) => h.name === host)?.sessions.filter((s) => s.workspace.id === ws.id) ?? []
  return (
    <div className="status pad">
      <Sync
        client={client}
        host={host}
        ws={ws}
        st={st}
        done={done}
        confirm={confirm}
      />
      <dl>
        <dt>{t('common.mode')}</dt>
        <dd>{ws.mode}</dd>
        <dt>{t('panel.dir')}</dt>
        <dd className="mono">{ws.dir}</dd>
        {(st.baseBranch ?? st.baseSha) && (
          <>
            <dt>{t('panel.base')}</dt>
            <dd>
              {st.baseBranch ?? '—'} <span className="muted mono">{st.baseSha?.slice(0, 8)}</span>
            </dd>
            <dt>{t('panel.aheadBehind')}</dt>
            <dd className="mono">
              ↑{n(st.ahead)} ↓{n(st.behind)}
            </dd>
          </>
        )}
        <dt>{t('panel.dirty')}</dt>
        <dd>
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
        </dd>
      </dl>
      <h4>{t('panel.chats')}</h4>
      {!ss.length && <div className="muted">{t('panel.none')}</div>}
      {ss.map((s) => (
        <div
          key={s.id}
          className={`row st-${s.status}`}
        >
          <span className="name trunc">
            <span className="sid">{s.id}</span> {s.title}
          </span>
          <span className="muted">
            {AGENT_NAME[s.agent]} · {t(`status.${s.status}`)}
            {prefs().showCost ? ` · ${usd(st.sessions.find((x) => x.id === s.id)?.costUsd ?? 0)}` : ''}
          </span>
        </div>
      ))}
    </div>
  )
}
