/** @jsxImportSource react */
// What the PR's views share: the panel's head and Checks (panel-pr.tsx, panel.tsx) and the main area's PR tab
// (pr-full.tsx). One rule picks the main action (prMain), one button does it (PrAction); the view's load, the verdict and
// the badge serve both. StackMap is the PR tab's.
import { useRef, useState } from 'react'

import { prBlock, prRole, prState, prStatus, PR_STATUS_ROLE, prWords, type PrStatus } from '../client/look.ts'
import { notify } from '../client/notices.ts'
import {
  layerRebase,
  holderOf,
  holdWords,
  prOf,
  forgeName,
  stackBase,
  stackGate,
  stackPlace,
  stackSum,
  type StackHold,
} from '../client/prs.ts'
import { useGitBusy } from '../client/scope.ts'
import { stopSync, syncKey, syncPlace, useStackSync } from '../client/stack-sync.ts'
import { wsLabel } from '../client/store.ts'
import type { Client } from '../client/types.ts'
import { t, tn } from '../i18n/index.ts'
import {
  checksSum,
  type PrDetail,
  type ProjectId,
  type PullRequest,
  type Workspace,
  type ForgeInfo,
  forgeCan,
  type WorkspaceStatus,
} from '../protocol.ts'
import { type Confirm } from './changes.tsx'
import { stackRowItems } from './items/pr.ts'
import { links } from './markdown.tsx'
import { prefs, setPrefs } from './prefs.ts'
import { useLoad } from './settings-kit.tsx'
import { Chev, Icon, type IconName } from './ui/icons.tsx'
import { MenuButton } from './ui/menu.tsx'

// Glyph + #N on GitHub's solid label, in its status's colour (look.ts prRole); running checks spin in place of the
// glyph. The status in words only in the title and label, as the panel's head says it. bare: #N alone (kit.html's).
const PR_ICON = { open: 'pullRequest', draft: 'pullRequest', merged: 'gitMerge', closed: 'prClosed' } as const
export function PrBadge({ pr, bare }: { pr: PullRequest; bare?: boolean }) {
  const label = `#${pr.number} · ${prWords(pr)}`
  return (
    <span
      className={`badge pr-badge ${prRole(pr)}`}
      role="img"
      aria-label={label}
      title={`${label} · ${pr.title}`}
    >
      {bare ? null : prStatus(pr) === 'pending' ? (
        <Spin />
      ) : (
        <Icon
          name={PR_ICON[prState(pr)]}
          size={11}
        />
      )}
      #{pr.number}
    </span>
  )
}

// The one main action on a PR, and what blocks it: Ready for review (a draft of this repo), Merge (open;
// why: it is disabled; blocked: GitHub's BLOCKED or BEHIND, gh.ts), Archive (merged, and the PR is this worktree's own,
// never another branch's shown in a tab). In GitHub's stack (stack given), Merge merges each open layer up to pr
// (merges); a layer that holds it (stackGate) disables it.
type PrMain = {
  act: 'ready' | 'merge' | 'archive' | null
  why?: 'conflict' | 'failed' | 'changes' | 'review' | 'blocked'
  merges?: PullRequest[]
  hold?: StackHold
}
export function prMain(
  pr: PullRequest,
  ws: Pick<Workspace, 'branch' | 'createdAt' | 'mode' | 'parent' | 'archivedAt'>,
  stack?: PullRequest[] | null,
): PrMain {
  const st = prState(pr)
  if (st === 'draft') return { act: pr.crossRepo ? null : 'ready' }
  if (st === 'open') {
    const why = prBlock(pr),
      gate = stack ? stackGate(stack, pr) : undefined
    return { act: 'merge', ...(why && { why }), ...gate }
  }
  return {
    act:
      st === 'merged' && ws.mode === 'worktree' && !ws.parent && !ws.archivedAt && prOf([pr], ws.branch, ws.createdAt)
        ? 'archive'
        : null,
  }
}

// prMain's button: a short label (long: the PR tab's, which names the squash), the full action as its title.
export function PrAction({
  pr,
  m,
  sum,
  acts,
  long,
}: {
  pr: PullRequest
  m: PrMain
  sum: PullRequest['checks']
  acts: Pick<PrActs, 'ready' | 'merge' | 'mergeStack' | 'archive' | 'forge'>
  long?: boolean
}) {
  if (!m.act) return null
  const full =
    m.act === 'ready'
      ? undefined
      : m.act === 'archive'
        ? t('pr.merged')
        : m.merges
          ? t('pr.squashStack', {
              list: m.merges.map((p) => `#${p.number}`).join(', '),
              base: pr.stack?.base ?? pr.base,
            })
          : t('pr.squash', { base: pr.base })
  const why = m.hold ? holdWords(m.hold, true) : m.why && t(`pr.why.${m.why}`)
  return (
    <button
      className={`btn sm${m.act === 'merge' && !why && sum !== 'pending' ? ' solid' : ''}`}
      disabled={!!why}
      title={why || full}
      onClick={() =>
        m.act === 'ready'
          ? acts.ready(pr)
          : m.act === 'merge'
            ? m.merges && forgeCan(acts.forge, 'pr.mergeStack')
              ? acts.mergeStack(pr, m.merges)
              : acts.merge(pr)
            : acts.archive()
      }
    >
      {m.act === 'merge' && m.merges
        ? t('pr.mergeN', { n: m.merges.length })
        : t(
            m.act === 'archive' ? 'pr.archive' : m.act === 'ready' ? 'pr.ready' : long ? 'pr.squashBtn' : 'pr.mergeBtn',
          )}
    </button>
  )
}

// A GitHub role's status dot (ui.css .dot); none: hollow.
export const DOT: Partial<Record<string, string>> = {
  'gh-success': 'ok',
  'gh-attention': 'warn',
  'gh-danger': 'err',
  'gh-done': 'gh-merged',
}

// What the PR views do; the panel and the PR tab get the same (main.tsx prActs). refresh: the panel's (tick + 1),
// which both read. openPr: the PR's tab in this workspace. fix: sends to the open chat (none: no send buttons).
export type PrActs = {
  forge?: ForgeInfo // the project's: the acts its caps lack are hidden (forgeCan)
  refresh: () => void
  hard: number // refresh's count: a change reads pr.view with refresh (past hostd's cache)
  ready: (pr: PullRequest) => void
  merge: (pr: PullRequest) => void
  mergeStack: (pr: PullRequest, merges: PullRequest[]) => void // GitHub's stack up to pr (stackGate's merges)
  // workspace.git on this workspace's own stack layer; a busy workspace asks first. retarget: the PR (by number) that
  // moves onto onto once stackRebase ends clean; not after Continue, which may end a rebase duckdock did not push.
  stackGit: (
    op: 'stackRebase' | 'stackContinue' | 'abort',
    o: { onto?: string; from?: string; retarget?: number },
  ) => Promise<void>
  syncStack: (stack: PullRequest[], workspaces: Workspace[]) => void // each layer that needs it, in its workspace
  archive: () => void
  jump: (w: Workspace) => void
  switchTo: (pr: PullRequest) => void
  newWs: (pr: PullRequest) => void
  openPr: (n: number) => void
  confirm: Confirm
  diff: (o: { pr: PullRequest; path?: string; commit?: string }) => void // All changes: a file of the PR, or a commit
  fix?: (text: string) => Promise<unknown>
}

export const Spin = () => <span className="spin" />
// The stack, top layer first and the trunk last. A row opens its PR in a tab; the workspace that has it: a button to
// it; ⋯: stackRowItems.
type StackProps = {
  host: string
  ws: Workspace
  pr: PullRequest
  stack: PullRequest[]
  others: Workspace[]
  acts: PrActs
}
export function StackMap(o: StackProps) {
  const { pr, stack } = o
  return (
    <div className="section">
      <span className="section-label">{t('pr.stackOf', stackPlace(stack, pr))}</span>
      <div>
        {stack.toReversed().map((p) => (
          <StackRow
            key={p.number}
            {...o}
            p={p}
          />
        ))}
      </div>
      <span className="meta">{stackBase(stack, pr)}</span>
    </div>
  )
}

// The panel's stack block (pr-stack.html), under the PR's head: StackMap's rows, ⚠ on a layer whose base moved on, the
// merged layers folded into one row. The head folds it (the app's prefs: one choice a device) and then sums it up.
export function StackBlock(o: StackProps & { st?: WorkspaceStatus | null }) {
  const { pr, stack, st, acts } = o
  const [folded, setFolded] = useState(!!prefs().stackFolded),
    [showMerged, setShowMerged] = useState(false),
    [busy, setBusy] = useState(false)
  // this workspace's own layer: Rebase onto the layer below (layerRebase), then the rebase's banner while it stops
  const lr = layerRebase(stack, pr),
    sync = useStackSync(syncKey(o.host, stack)), // a sync under way: its place and Stop in place of Rebase
    rebasing = st?.op === 'rebase',
    files = st?.conflicts ?? []
  const git = (op: 'stackRebase' | 'stackContinue' | 'abort') => (
    setBusy(true),
    acts
      .stackGit(
        op,
        op === 'stackRebase'
          ? { onto: lr.onto, ...(lr.from && { from: lr.from }), ...(lr.retarget && { retarget: pr.number }) }
          : {},
      )
      .finally(() => setBusy(false))
  )
  const top = stack.toReversed(),
    merged = top.filter((p) => p.state === 'merged' && p.number !== pr.number),
    open = top.filter((p) => !merged.includes(p))
  const fold = () => (setFolded(!folded), setPrefs({ stackFolded: !folded }))
  const row = (p: PullRequest) => (
    <StackRow
      key={p.number}
      {...o}
      p={p}
    />
  )
  return (
    <div className="stack-block">
      <div className="stack-head">
        <button
          className="fold-row grow"
          aria-expanded={!folded}
          onClick={fold}
        >
          <Chev />
          <span className="trunc">
            {t('pr.stackOf', stackPlace(stack, pr))}
            {sync ? ` · ${syncPlace(sync)}` : folded && ` · ${stackSum(stack)}`}
          </span>
        </button>
        {sync ? (
          <button
            className="btn sm flex-none"
            disabled={sync.stop}
            onClick={() => stopSync(syncKey(o.host, stack))}
          >
            {t('pr.syncStop')}
          </button>
        ) : lr.due && !rebasing ? (
          <button
            className="btn sm solid flex-none"
            disabled={busy || !!st?.op}
            title={t('pr.stackRebaseHint', { onto: lr.onto })}
            onClick={() => void git('stackRebase')}
          >
            <Icon
              name="refresh"
              size={12}
            />
            {t('pr.stackRebaseBtn')}
          </button>
        ) : null}
      </div>
      {rebasing ? (
        <div className="banner warn vstack items-start">
          <div>{t(files.length ? 'git.opConflicts' : 'git.op', { op: 'rebase', n: files.length })}</div>
          {files.map((f) => (
            <div
              key={f}
              className="mono xs"
            >
              {f}
            </div>
          ))}
          <div className="hrow gap-1">
            <button
              className="btn sm solid"
              disabled={busy}
              onClick={() => void git('stackContinue')}
            >
              {t('pr.stackContinue')}
            </button>
            {acts.fix && files.length ? (
              <button
                className="btn sm"
                onClick={() => void acts.fix?.(t('pr.stackFix', { onto: lr.onto, files: files.join(', ') }))}
              >
                {t('pr.toChat')}
              </button>
            ) : null}
            <button
              className="btn sm"
              disabled={busy}
              onClick={() => acts.confirm(t('git.abortAsk', { op: 'rebase' }), t('git.abort'), () => git('abort'))}
            >
              {t('git.abort')}
            </button>
          </div>
        </div>
      ) : null}
      {folded ? null : (
        <>
          {open.map(row)}
          {merged.length ? (
            <button
              className="fold-row stack-merged"
              aria-expanded={showMerged}
              onClick={() => setShowMerged(!showMerged)}
            >
              <Chev />
              <span className="grow trunc">
                {tn('pr.stackMerged', merged.length)}
                {showMerged ? '' : `: ${merged.map((p) => `#${p.number}`).join(', ')}`}
              </span>
            </button>
          ) : null}
          {showMerged ? merged.map(row) : null}
          <span className="meta trunk">{stackBase(stack, pr)}</span>
        </>
      )}
    </div>
  )
}

function StackRow({ host, ws, pr, stack, others, acts, p }: StackProps & { p: PullRequest }) {
  const w = holderOf(p, ws.projectId, others, ws.id),
    other = w && w.id !== ws.id ? w : undefined,
    m = prMain(p, ws, stack),
    moving = useGitBusy(host, w?.id ?? ws.id) === 'stackRebase' && !!w,
    merge = m.merges && !m.why && !m.hold && forgeCan(acts.forge, 'pr.mergeStack') ? m.merges : undefined
  return (
    <div
      role="button"
      tabIndex={0}
      aria-current={p.number === pr.number || undefined}
      className={`row${p.number === pr.number ? ' on' : ''}`}
      title={t('pr.openPr')}
      onClick={() => acts.openPr(p.number)}
      onKeyDown={(e) =>
        e.target === e.currentTarget
        && (e.key === 'Enter' || e.key === ' ')
        && (e.preventDefault(), acts.openPr(p.number))
      }
    >
      <PrBadge pr={p} />
      <span className="grow trunc">{p.title}</span>
      {moving ? (
        <span
          className="muted xs flex-none"
          title={t('pr.syncMoving')}
        >
          <Spin />
        </span>
      ) : null}
      {p.state === 'open' && p.behind ? (
        <span
          className="stack-behind"
          role="img"
          aria-label={t('pr.behindHint')}
          title={t('pr.behindHint')}
        >
          <Icon name="alert" />
        </span>
      ) : null}
      {other ? (
        <button
          className="btn sm flex-none"
          title={t('pr.toWs', { name: wsLabel(other) })}
          onClick={(e) => (e.stopPropagation(), acts.jump(other))}
        >
          <span className="trunc">{wsLabel(other)}</span>
          <Icon
            name="chevronRight"
            size={12}
          />
        </button>
      ) : (
        w && <span className="muted">{t('pr.here')}</span>
      )}
      <span onClick={(e) => e.stopPropagation()}>
        <MenuButton
          className="icon-btn"
          label={t('menu.more')}
          first
          items={() =>
            stackRowItems(
              { n: p.number, merged: p.state === 'merged', held: !!w, forge: forgeName(p) },
              {
                openTab: () => acts.openPr(p.number),
                newWs: () => acts.newWs(p),
                switchTo: () => acts.switchTo(p),
                openGh: () => links.git(p.url, host),
                ...(merge && { merge: () => acts.mergeStack(p, merge) }),
              },
            )
          }
        >
          <Icon name="more" />
        </MenuButton>
      </span>
    </div>
  )
}

// The PR's status in one line (the panel's head, the PR tab's merge box): an icon (spin: a spinner), its role
// class, the words. sum: the checks as the view read them; failed: how many failed.
const STATUS_ICON: Record<PrStatus, IconName | 'spin'> = {
  draft: 'pullRequest',
  merged: 'gitMerge',
  closed: 'prClosed',
  conflict: 'x',
  failed: 'x',
  changes: 'circleX',
  pending: 'spin',
  review: 'minus',
  blocked: 'minus',
  ready: 'check',
}
export function prVerdict(pr: PullRequest, sum: PullRequest['checks'], failed: number) {
  const p = { ...pr, checks: sum },
    s = prStatus(p)
  return [STATUS_ICON[s], PR_STATUS_ROLE[s], prWords(p, failed)] as const
}

// The checks in one word: once read, the view's own decide (a rerun's running one), not the list's older summary.
export const viewSum = (pr: PullRequest, v: PrDetail | null) => (v && !v.error ? checksSum(v.checks) : pr.checks)

// The PR's view, read again on a tick, a retry (again), a refresh (past hostd's cache) or a list row that moved (its
// checks, its update). The shown view stays while it reads again: the tab keeps its scroll.
export function usePrView(
  client: Client,
  host: string,
  project: ProjectId | undefined,
  pr: PullRequest | undefined, // none: nothing to read
  tick: number,
  acts: Pick<PrActs, 'hard'>,
  scope?: string, // a view of another scope (the panel's workspace) starts again, its error too
) {
  const [fresh, setFresh] = useState(0)
  const hard = useRef(acts.hard),
    retried = useRef(fresh)
  const [v, err] = useLoad<PrDetail | null>(
    () => {
      const force = retried.current !== fresh || hard.current !== acts.hard
      hard.current = acts.hard
      retried.current = fresh
      return pr && project
        ? client.call(host, 'pr.view', { project, number: pr.number, ...(force && { refresh: true }) })
        : Promise.resolve(null)
    },
    // nothing to read: a tick reads nothing again
    [host, project, pr?.number, pr && tick, fresh, pr && acts.hard, pr?.checks, pr?.updatedAt, scope],
    [host, project, pr?.number, scope],
  )
  return [v, err, () => setFresh((n) => n + 1)] as const
}

// Ready for review, Merge (the panel's and the Work board's): asked first, then a toast and done().
export const prAct = (
  op: 'ready' | 'merge',
  call: Client['call'],
  confirm: Confirm,
  host: string,
  project: ProjectId,
  pr: PullRequest,
  done: () => unknown,
) =>
  op === 'ready'
    ? confirm(
        t('pr.readyConfirm', { n: pr.number, title: pr.title, forge: forgeName(pr) }),
        t('pr.ready'),
        async () => {
          await call(host, 'pr.ready', { project, number: pr.number })
          notify(t('pr.readyDone', { n: pr.number }))
          await done()
        },
        false,
      )
    : confirm(
        t('pr.squashConfirm', { n: pr.number, title: pr.title, base: pr.base, forge: forgeName(pr) }),
        t('pr.mergeBtn'),
        async () => {
          await call(host, 'pr.merge', { project, number: pr.number })
          notify(t('pr.squashDone', { n: pr.number }), 'ok')
          await done()
        },
      )

// Merge GitHub's stack up to pr (each layer of merges, its own squash commit): asked first, naming the layers.
export const stackMergeAct = (
  call: Client['call'],
  confirm: Confirm,
  host: string,
  project: ProjectId,
  pr: PullRequest,
  merges: PullRequest[],
  done: () => unknown,
) => {
  const list = merges.map((p) => `#${p.number}`).join(', ')
  confirm(
    t('pr.stackConfirm', { list, base: pr.stack?.base ?? pr.base, forge: forgeName(pr) }),
    t('pr.mergeN', { n: merges.length }),
    async () => {
      await call(host, 'pr.mergeStack', { project, number: pr.number })
      notify(t('pr.stackDone', { list }), 'ok')
      await done()
    },
  )
}
