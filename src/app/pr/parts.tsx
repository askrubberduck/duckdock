/** @jsxImportSource react */
// What the PR's views share: the panel's head and Checks (panel/pr.tsx, panel/panel.tsx) and the main area's PR tab
// (pr/full.tsx). One rule picks the main action (prMain), one button does it (PrAction); the view's load, the verdict and
// the badge serve both. The stack is stack.tsx.
import { useRef, useState } from 'react'

import { prBlock, prRole, prState, prStatus, PR_STATUS_ROLE, prWords, type PrStatus } from '../../client/look.ts'
import { notify } from '../../client/notices.ts'
import { holdWords, prOf, forgeName, stackGate, type StackHold } from '../../client/prs/prs.ts'
import { loadPrView } from '../../client/store.ts'
import type { Client } from '../../client/types.ts'
import { t } from '../../i18n/index.ts'
import {
  type PrDetail,
  type ProjectId,
  type PullRequest,
  type Workspace,
  type ForgeInfo,
  forgeCan,
} from '../../protocol.ts'
import { type Confirm } from '../files/changes.tsx'
import { useLoad } from '../settings/kit.tsx'
import { Icon, type IconName } from '../ui/icons.tsx'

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
      {!bare && (
        <StatusIcon
          name={prStatus(pr) === 'pending' ? 'spin' : PR_ICON[prState(pr)]}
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
  switchTo: (pr: PullRequest) => void
  newWs: (pr: PullRequest) => void
  openPr: (n: number) => void
  confirm: Confirm
  diff: (o: { pr: PullRequest; path?: string; commit?: string }) => void // All changes: a file of the PR, or a commit
  fix?: (text: string) => Promise<unknown>
}

export const Spin = () => <span className="spin" />
// A status's icon (STATUS_ICON).
export const StatusIcon = ({ name, size = 13 }: { name: IconName | 'spin'; size?: number }) =>
  name === 'spin' ? (
    <Spin />
  ) : (
    <Icon
      name={name}
      size={size}
    />
  )

// The PR's status in one line (the panel's head, the PR tab's merge box): an icon (spin: a spinner), its role
// class, the words. failed: how many checks failed.
export const STATUS_ICON: Record<PrStatus, IconName | 'spin'> = {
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
