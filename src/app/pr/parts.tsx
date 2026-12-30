/** @jsxImportSource react */
// What the PR's views share: the panel's head and Checks (panel/pr.tsx, panel/panel.tsx) and the main area's PR tab
// (pr/full.tsx). One rule picks the main action (prMain), one button does it (PrAction); the view's load, the verdict and
// the badge serve both. StackMap is the PR tab's.
import { useEffect, useRef, useState } from 'react'

import { prBlock, prRole, prState, prStatus, PR_STATUS_ROLE, prWords, type PrStatus } from '../../client/look.ts'
import { notify } from '../../client/notices.ts'
import {
  layerRebase,
  holderOf,
  holdWords,
  prOf,
  forgeName,
  layerLook,
  stackBase,
  stackDone,
  stackGate,
  stackRows,
  stackSum,
  stackTitle,
  type StackHold,
} from '../../client/prs/prs.ts'
import { stopSync, syncKey, syncPlace, useStackSync } from '../../client/prs/stack-sync.ts'
import { useGitBusy } from '../../client/scope.ts'
import { loadPrView, wsLabel } from '../../client/store.ts'
import type { Client } from '../../client/types.ts'
import { t, tn } from '../../i18n/index.ts'
import {
  type PrDetail,
  type ProjectId,
  type PullRequest,
  type Workspace,
  type ForgeInfo,
  forgeCan,
  type WorkspaceStatus,
} from '../../protocol.ts'
import { links } from '../chat/markdown.tsx'
import { type Confirm } from '../files/changes.tsx'
import { stackRowItems } from '../items/pr.ts'
import { prefs, setPrefs } from '../prefs.ts'
import { useLoad } from '../settings/kit.tsx'
import { Chev, Icon, type IconName } from '../ui/icons.tsx'
import { MenuButton } from '../ui/menu.tsx'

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
  acts,
  long,
}: {
  pr: PullRequest
  m: PrMain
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
      className={`btn sm${m.act === 'merge' && !why && pr.checks !== 'pending' ? ' solid' : ''}`}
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
type StackProps = {
  host: string
  ws: Workspace
  pr: PullRequest
  stack: PullRequest[]
  others: Workspace[]
  acts: PrActs
}
export function StackMap(o: StackProps) {
  return (
    <div className="section">
      <span className="section-label">{stackTitle(o.stack, o.pr)}</span>
      <StackList {...o} />
    </div>
  )
}

// The stack as a line of layers, top first and the trunk last (stackRows). A row opens its PR in a tab. Under its title:
// what holds it, and the workspace that has it, a button to it. ⋯: stackRowItems.
function StackList(o: StackProps) {
  const { pr, stack } = o
  const [shown, setShown] = useState<number[]>([]) // the open rows of merged layers, by their top one
  const row = (p: PullRequest) => (
    <StackRow
      key={p.number}
      {...o}
      p={p}
    />
  )
  return (
    <div className="stack-list">
      {stackRows(stack, pr).map((r) => {
        if (!Array.isArray(r)) return row(r)
        const id = r[0]!.number,
          open = shown.includes(id)
        return [
          <button
            key={`m${id}`}
            className="row stack-row"
            aria-expanded={open}
            onClick={() => setShown(open ? shown.filter((n) => n !== id) : [...shown, id])}
          >
            <span className="stack-mark">
              <span className="lead">
                <Chev />
              </span>
            </span>
            <span className="grow trunc muted">
              {tn('pr.stackMerged', r.length)}
              {open ? null : <span className="stack-n"> {r.map((p) => `#${p.number}`).join(' ')}</span>}
            </span>
          </button>,
          ...(open ? r.map(row) : []),
        ]
      })}
      <div className="stack-row trunk">
        <span className="stack-mark">
          <span className="lead">
            <Icon
              name="gitBranch"
              size={12}
            />
          </span>
        </span>
        <span className="stack-n trunc">{stackBase(stack, pr)}</span>
      </div>
    </div>
  )
}

// The folded stack: a segment a layer, the bottom one at the left, in its colour. A segment opens its PR; on touch they
// are too small for a finger, so a tap unfolds the stack.
const StackStrip = ({
  pr,
  stack,
  acts,
  unfold,
}: Pick<StackProps, 'pr' | 'stack' | 'acts'> & { unfold: () => void }) => (
  <span
    className="stack-strip grow"
    onClick={unfold}
  >
    {stack.map((p) => {
      const label = `#${p.number} ${p.title} · ${layerLook(p).words ?? prWords(p)}`
      return (
        <button
          key={p.number}
          className={`stack-seg ${layerLook(p).role}${prState(p) === 'draft' ? ' draft' : ''}`}
          aria-current={p.number === pr.number || undefined}
          aria-label={label}
          title={label}
          onClick={(e) => (e.stopPropagation(), acts.openPr(p.number))}
        />
      )
    })}
  </span>
)

// The panel's stack block, under the PR's head: StackList, or folded its StackStrip with what holds the stack, if the PR's
// head does not say that already. The fold is the app's pref (one choice a device). A stack merged whole starts as its
// title alone, and its fold is not kept.
export function StackBlock(o: StackProps & { st?: WorkspaceStatus | null }) {
  const { pr, stack, st, acts } = o
  const [kept, setKept] = useState(!!prefs().stackFolded),
    [doneOpen, setDoneOpen] = useState(false),
    [busy, setBusy] = useState(false),
    box = useRef<HTMLDivElement>(null)
  const done = stackDone(stack),
    folded = done ? !doneOpen : kept
  // this workspace's own layer: Rebase onto the layer below (layerRebase), then the rebase's banner while it stops
  const lr = layerRebase(stack, pr),
    sync = useStackSync(syncKey(o.host, stack)), // a sync under way: its place and Stop in place of Rebase
    rebasing = st?.op === 'rebase',
    files = st?.conflicts ?? [],
    hold = stackGate(stack, pr)?.hold,
    sum = stackSum(stack),
    says = sync ? syncPlace(sync) : hold && holdWords(hold) === sum ? undefined : sum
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
  const fold = () => (done ? setDoneOpen(folded) : (setKept(!folded), setPrefs({ stackFolded: !folded })))
  // a stack taller than the block: this PR's layer in view
  useEffect(() => {
    const b = box.current,
      row = b?.querySelector<HTMLElement>('.row.on')
    if (b && row) b.scrollTop += row.getBoundingClientRect().top - b.getBoundingClientRect().top - b.clientHeight / 2
  }, [folded, pr.number])
  return (
    <div
      className="stack-block"
      ref={box}
    >
      <div className="stack-head">
        <button
          className={`fold-row${folded && !done ? '' : ' grow'}`}
          aria-expanded={!folded}
          onClick={fold}
        >
          <Chev />
          <span className="trunc">
            {stackTitle(stack, pr)}
            {sync && !folded ? ` · ${syncPlace(sync)}` : null}
          </span>
        </button>
        {folded && !done ? (
          <StackStrip
            {...o}
            unfold={fold}
          />
        ) : null}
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
      {folded && says ? <div className="stack-says trunc">{says}</div> : null}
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
      {folded ? null : <StackList {...o} />}
    </div>
  )
}

function StackRow({ host, ws, pr, stack, others, acts, p }: StackProps & { p: PullRequest }) {
  const w = holderOf(p, ws.projectId, others, ws.id),
    other = w && w.id !== ws.id ? w : undefined,
    m = prMain(p, ws, stack),
    moving = useGitBusy(host, w?.id ?? ws.id) === 'stackRebase' && !!w,
    look = layerLook(p),
    words = moving ? t('pr.syncMoving') : look.words,
    merge = m.merges && !m.why && !m.hold && forgeCan(acts.forge, 'pr.mergeStack') ? m.merges : undefined
  return (
    <div
      role="button"
      tabIndex={0}
      aria-current={p.number === pr.number || undefined}
      className={`row stack-row${p.number === pr.number ? ' on' : ''}`}
      title={p.title}
      onClick={() => acts.openPr(p.number)}
      onKeyDown={(e) =>
        e.target === e.currentTarget
        && (e.key === 'Enter' || e.key === ' ')
        && (e.preventDefault(), acts.openPr(p.number))
      }
    >
      <span
        className={`stack-mark ${look.role}`}
        role="img"
        aria-label={prWords(p)}
      >
        <span className="lead">
          {moving || prStatus(p) === 'pending' ? (
            <Spin />
          ) : (
            <Icon
              name={PR_ICON[prState(p)]}
              size={12}
            />
          )}
        </span>
      </span>
      <span className="grow">
        <span className="hrow gap-1">
          <span className="stack-n">#{p.number}</span>
          <span className="trunc">{p.title}</span>
        </span>
        {words || other ? (
          <span className="stack-sub">
            {words ? (
              <span
                className={`trunc ${look.role}`}
                title={p.behind ? t('pr.behindHint') : undefined}
              >
                {words}
              </span>
            ) : null}
            {other ? (
              <button
                className="stack-ws"
                title={t('pr.toWs', { name: wsLabel(other) })}
                onClick={(e) => (e.stopPropagation(), acts.jump(other))}
              >
                <span className="trunc">{wsLabel(other)}</span>
                <Icon
                  name="chevronRight"
                  size={11}
                />
              </button>
            ) : null}
          </span>
        ) : null}
      </span>
      <span
        className="stack-more"
        onClick={(e) => e.stopPropagation()}
      >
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
// class, the words. failed: how many checks failed.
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
export function prVerdict(pr: PullRequest, failed: number) {
  const s = prStatus(pr)
  return [STATUS_ICON[s], PR_STATUS_ROLE[s], prWords(pr, failed)] as const
}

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
      return pr && project ? loadPrView(client, host, project, pr.number, force) : Promise.resolve(null)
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
