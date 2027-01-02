import { artName } from '../../client/artifacts.ts'
import { logRows, type WsLog } from '../../client/log.ts'
import { gitOpWord, RELEASED_GLYPH, prWords, syncState, usd, agentName } from '../../client/look.ts'
import { portWho } from '../../client/ports/ports.ts'
import {
  holderOf,
  holdWords,
  prOf,
  stackBase,
  stackDone,
  stackGate,
  stackOf,
  stackRows,
  stackSum,
  stackTitle,
} from '../../client/prs/prs.ts'
import { syncKey, syncPlace, useStackSync } from '../../client/prs/stack-sync.ts'
import { peekPrs, useDomainValue, useGitBusy, usePorts } from '../../client/scope.ts'
import { askOf, chatMark, key, setupText } from '../../client/store.ts'
import { checksSum, taskTrees } from '../../client/task-folder.ts'
import { ago, fmtTime } from '../../client/time.ts'
import type { HostState } from '../../client/types.ts'
import { t, tn } from '../../i18n/index.ts'
import { type Artifact, type PullRequest, type Workspace, type WorkspaceStatus } from '../../protocol.ts'
import { C, MARK, prChip } from '../views.tsx'

// The workspace's PR (by its live branch) and the stack around it (stackOf), bottom to top; [ and ] step through an open one.
export function wsStack(h: HostState, w: Workspace, st: WorkspaceStatus | null) {
  const list = peekPrs(h.name, w.projectId)
  const pr = prOf(list?.prs ?? [], st?.branch ?? w.branch, w.createdAt)
  return { list, pr, stack: pr ? stackOf(list!.prs, pr) : null }
}

// Main view on a workspace row: what the tree knows about it, then workspace.status once loaded, and the workspace.git
// op running on it (f P U). err: the status read's failure; with a kept status, that one may be stale.
export function WsInfo({
  h,
  w,
  st,
  err,
  arts,
  log,
}: {
  h: HostState
  w: Workspace
  st: WorkspaceStatus | null
  err?: string
  arts?: Artifact[] // its artifacts (workspace.artifacts), newest first
  log?: WsLog // its history (workspace.log)
}) {
  const ss = h.sessions.filter((s) => s.workspace.id === w.id)
  const busy = useGitBusy(h.name, w.id)
  const many = new Set(log?.turns.map((x) => x.session)).size > 1 // turns of several chats: each names its own
  const trees = taskTrees(h, w),
    sum = checksSum(trees)
  // its listening ports (hostd host.ports), read while this shows; none listening: its own port (DUCKDOCK_PORT)
  const ports = usePorts(h.name, w.id, h.connected)
  const line = (k: string, v: string) => (
    <text
      key={k}
      fg={C.text}
      flexShrink={0}
    >
      <span fg={C.dim}>{k}: </span>
      {v}
    </text>
  )
  const { list, pr, stack } = wsStack(h, w, st)
  const hold = pr && stackGate(stack, pr)?.hold
  // a stack merged whole: its title and one row of all its layers
  const rows = !pr || !stack ? [] : stackDone(stack) ? [stack.toReversed()] : stackRows(stack, pr)
  const holder = (p: PullRequest) => {
    const x = holderOf(p, w.projectId, h.workspaces, w.id)
    return x?.id === w.id ? undefined : x
  }
  // a stack sync under way (client/prs/stack-sync.ts): its place, and the layer whose workspace moves it now
  const sync = useStackSync(syncKey(h.name, stack ?? [])),
    // the workspaces a layer Rebase runs in, as one string: the panel draws again only when that set changes
    rebasing = useDomainValue('gitOps', (s) =>
      Object.keys(s.by)
        .filter((k) => s.by[k] === 'stackRebase')
        .join('\n'),
    ).split('\n')
  const moving = (p: PullRequest) => {
    const x = holderOf(p, w.projectId, h.workspaces, w.id)
    return !!x && rebasing.includes(key(h.name, x.id))
  }
  return (
    <box flexDirection="column">
      {line(t('common.host'), h.name)}
      {err ? (
        <text
          fg={C.err}
          flexShrink={0}
        >
          {st ? `${t('panel.stale')} ` : ''}
          {err}
        </text>
      ) : null}
      {w.branch ? line(t('common.branch'), w.branch + (st?.upstream ? ` → ${st.upstream}` : '')) : null}
      {st && st.branch !== null && st.upstream !== undefined ? (
        <text
          fg={st.sync && !(st.sync.ahead && st.sync.behind) ? C.text : C.warn}
          flexShrink={0}
        >
          <span fg={C.dim}>{t('git.sync')}: </span>
          {st.sync ? `↑${st.sync.ahead} ↓${st.sync.behind} ` : ''}
          {syncState(st)}
          {st.origin ? (
            <span fg={C.dim}>
              {' '}
              · {t('git.fetched')} {st.fetchedAt ? ago(Date.now() - st.fetchedAt) : t('git.never')}
            </span>
          ) : null}
        </text>
      ) : null}
      {busy ? (
        <text
          fg={C.accentText}
          flexShrink={0}
        >
          {gitOpWord(busy)}
        </text>
      ) : null}
      {st?.op ? (
        <text
          fg={C.warn}
          flexShrink={0}
        >
          {t(st.conflicts?.length ? 'git.opConflicts' : 'git.op', { op: st.op, n: st.conflicts?.length ?? 0 })}
        </text>
      ) : null}
      {line(t('common.path'), w.dir)}
      {trees.length ? line(t('task.repos'), trees.map((x) => x.path).join(', ')) : null}
      {sum.checks ? line(t('panel.tab.pr'), `${sum.prs} · ${sum.checks.text}`) : null}
      {ports.length
        ? line(t('tui.portLabel'), ports.map((p) => `:${p.port} ${p.name} · ${portWho(p)}`).join(', '))
        : w.port === undefined
          ? null
          : line(t('tui.portLabel'), String(w.port))}
      {line(t('dock.setup'), setupText(w.setup))}
      {st && (st.baseBranch ?? st.baseSha)
        ? line(
            t('tui.base'),
            `${st.baseBranch ?? st.baseSha!.slice(0, 8)}${st.ahead === null ? '' : ` ↑${st.ahead} ↓${st.behind ?? 0}`}`,
          )
        : null}
      {st?.dirty ? (
        <text
          fg={C.warn}
          flexShrink={0}
        >
          {t('tui.dirty', { n: st.dirty })}
        </text>
      ) : null}
      {w.archivedAt ? (
        <text
          fg={C.warn}
          flexShrink={0}
        >
          {t('side.archivedNote')}
        </text>
      ) : null}
      {list?.error && w.branch ? (
        <text
          fg={C.err}
          flexShrink={0}
        >
          {t('panel.tab.pr')}: {list.error}
        </text>
      ) : null}
      {pr ? (
        <text
          fg={C.text}
          flexShrink={0}
          wrapMode="none"
        >
          <span fg={C.dim}>{t('panel.tab.pr')}:</span>
          {prChip(pr)}
          {pr.title}{' '}
          <span fg={C.dim}>
            {[
              hold ? holdWords(hold) : prWords(pr),
              pr.review === 'approved' && t('pr.review.approved'), // the others are statuses
            ]
              .filter(Boolean)
              .join(' · ')}
          </span>
        </text>
      ) : null}
      {pr ? (
        <text
          fg={C.dim}
          flexShrink={0}
          wrapMode="none"
        >
          {'    '}
          {pr.url}
        </text>
      ) : null}
      {pr && stack ? (
        <text
          fg={C.dim}
          marginTop={1}
          flexShrink={0}
        >
          {[stackTitle(stack, pr), sync ? syncPlace(sync) : stackSum(stack)].filter(Boolean).join(' · ')}
          {pr.state === 'merged' ? '' : ' · [ ]'}
        </text>
      ) : null}
      {rows.map((p) => {
        if (Array.isArray(p))
          return (
            <text
              key={p[0]!.number}
              fg={C.dim}
              flexShrink={0}
              wrapMode="none"
            >
              {'  '}
              {p.length === stack?.length ? '' : `${tn('pr.stackMerged', p.length)}: `}
              {p.map((x) => `#${x.number}`).join(', ')}
            </text>
          )
        const other = p === pr ? undefined : holder(p)
        return (
          <text
            key={p.number}
            fg={p === pr ? C.accentText : C.text}
            flexShrink={0}
            wrapMode="none"
          >
            {p === pr ? '›' : ' '}
            {prChip(p)}
            {p.title}
            {p.state === 'open' && p.behind ? <span fg={C.warn}> ⚠</span> : ''}{' '}
            <span fg={C.dim}>
              {moving(p) ? t('pr.syncMoving') : other ? t('pr.inWs', { name: other.name }) : p.head}
            </span>
          </text>
        )
      })}
      {stack ? (
        <text
          fg={C.dim}
          flexShrink={0}
        >
          {'  └ '}
          {pr ? stackBase(stack, pr) : stack[0]!.base}
        </text>
      ) : null}
      <text
        fg={C.dim}
        marginTop={1}
        flexShrink={0}
      >
        {tn('count.chats', ss.length)}
      </text>
      {ss.map((s) => {
        const cost = st?.sessions.find((x) => x.id === s.id)?.costUsd,
          m = chatMark(h.name, s),
          [g, fg] = s.status === 'released' ? [RELEASED_GLYPH, C.dim] : m ? MARK(m, askOf(s)) : ['○', C.dim]
        return (
          <text
            key={s.id}
            fg={C.text}
            flexShrink={0}
          >
            {'  '}
            <span fg={fg}>{g}</span> {s.id} {s.title}{' '}
            <span fg={C.dim}>
              {agentName(s.agent)}
              {cost ? ` · ${usd(cost)}` : ''}
            </span>
          </text>
        )
      })}
      {arts?.length ? (
        <text
          fg={C.dim}
          marginTop={1}
          flexShrink={0}
        >
          {t('panel.tab.artifacts')}
        </text>
      ) : null}
      {arts?.map((a) => (
        <text
          key={a.path}
          fg={C.text}
          flexShrink={0}
          wrapMode="none"
        >
          {'  '}
          <span fg={a.kind === 'auto' ? C.dim : C.accentText}>
            {a.kind === 'doc' ? '↗' : a.kind === 'published' ? '●' : '○'}
          </span>{' '}
          {artName(a)}{' '}
          <span fg={C.dim}>
            {a.path} · {ago(Date.now() - a.at)}
          </span>
        </text>
      ))}
      {log && log.commits.length + log.turns.length ? (
        <text
          fg={C.dim}
          marginTop={1}
          flexShrink={0}
        >
          {t('panel.tab.history')}
        </text>
      ) : null}
      {(log ? logRows(log) : []).map((r, i) => (
        <text
          key={i}
          fg={r.k === 'loose' ? C.dim : C.text}
          flexShrink={0}
          wrapMode="none"
        >
          {r.k === 'loose' ? (
            `  ${t('hist.loose')}`
          ) : r.k === 'turn' ? (
            <>
              {'  '}
              <span fg={C.dim}>
                {many ? `${ss.find((s) => s.id === r.turn.session)?.title ?? r.turn.session} · ` : ''}
                {t('hist.turn', { n: r.turn.turn })}
              </span>{' '}
              {r.turn.text.split('\n')[0] || t('hist.own')}{' '}
              <span fg={C.dim}>
                {r.turn.added + r.turn.removed ? `+${r.turn.added} −${r.turn.removed} · ` : ''}
                {r.turn.running ? t('hist.running') : fmtTime(r.turn.at)}
              </span>
            </>
          ) : (
            <>
              {'    '}
              <span fg={r.c.unpushed ? C.warn : C.dim}>{r.c.unpushed ? '↑' : '●'}</span> {r.c.subject}{' '}
              <span fg={C.dim}>{r.c.sha.slice(0, 7)}</span>
            </>
          )}
        </text>
      ))}
    </box>
  )
}
