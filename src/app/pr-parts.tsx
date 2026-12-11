/** @jsxImportSource react */
// What the PR's views share: the panel's head and Checks (panel-pr.tsx, panel.tsx) and the main area's PR tab
// (pr-full.tsx). One rule picks the main action (prMain), one button does it (PrAction); the view's load, the verdict and
// the badge serve both. StackMap is the PR tab's.
import { useRef, useState } from 'react'

import {
  CHECK_ROLE,
  prBlock,
  prRole,
  prState,
  prStatus,
  PR_STATUS_ROLE,
  prWords,
  type PrStatus,
} from '../client/look.ts'
import { holderOf, prOf, forgeName } from '../client/prs.ts'
import { notify, wsLabel } from '../client/store.ts'
import type { Client } from '../client/types.ts'
import { t } from '../i18n/index.ts'
import {
  checksSum,
  type PrCheck,
  type PrDetail,
  type ProjectId,
  type PullRequest,
  type Workspace,
  type ForgeInfo,
} from '../protocol.ts'
import { type Confirm } from './changes.tsx'
import { stackRowItems } from './items/pr.ts'
import { links } from './markdown.tsx'
import { useLoad } from './settings-kit.tsx'
import { Icon, type IconName } from './ui/icons.tsx'
import { MenuButton } from './ui/menu.tsx'

// Glyph + #N on GitHub's solid label, in its status's colour (look.ts prRole); running checks spin in place of the
// glyph. The status in words only in the title and label, as the panel's head says it. bare: #N alone (kit.html's).
export const PR_ICON = { open: 'pullRequest', draft: 'pullRequest', merged: 'gitMerge', closed: 'prClosed' } as const
export function PrBadge({ pr, bare }: { pr: PullRequest; bare?: boolean }) {
  const label = `#${pr.number} · ${prWords(pr)}`
  return (
    <span
      className={`badge pr-badge gh-label ${prRole(pr)}`}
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
// never another branch's shown in a tab).
type PrMain = {
  act: 'ready' | 'merge' | 'archive' | null
  why?: 'conflict' | 'failed' | 'changes' | 'review' | 'blocked'
}
export function prMain(pr: PullRequest, ws: Pick<Workspace, 'branch' | 'createdAt' | 'mode' | 'archivedAt'>): PrMain {
  const st = prState(pr)
  if (st === 'draft') return { act: pr.crossRepo ? null : 'ready' }
  if (st === 'open') {
    const why = prBlock(pr)
    return why ? { act: 'merge', why } : { act: 'merge' }
  }
  return {
    act:
      st === 'merged' && ws.mode === 'worktree' && !ws.archivedAt && prOf([pr], ws.branch, ws.createdAt)
        ? 'archive'
        : null,
  }
}

// prMain's button: a short label, the full action as its title.
export function PrAction({
  pr,
  m,
  sum,
  acts,
}: {
  pr: PullRequest
  m: PrMain
  sum: PullRequest['checks']
  acts: Pick<PrActs, 'ready' | 'merge' | 'archive'>
}) {
  if (!m.act) return null
  const full = m.act === 'ready' ? undefined : m.act === 'archive' ? t('pr.merged') : t('pr.squash', { base: pr.base })
  return (
    <button
      className={`btn sm${m.act === 'merge' && !m.why && sum !== 'pending' ? ' solid' : ''}`}
      disabled={!!m.why}
      title={m.why ? t(`pr.why.${m.why}`) : full}
      onClick={() => (m.act === 'ready' ? acts.ready(pr) : m.act === 'merge' ? acts.merge(pr) : acts.archive())}
    >
      {t(m.act === 'archive' ? 'pr.archive' : m.act === 'ready' ? 'pr.ready' : 'pr.mergeBtn')}
    </button>
  )
}

const STATE_ICON: Record<PrCheck['state'], IconName | 'spin'> = {
  pass: 'check',
  fail: 'x',
  pending: 'spin',
  skipped: 'minus',
} // coloured by look.ts CHECK_ROLE

// What the PR views do; the panel and the PR tab get the same (main.tsx prActs). refresh: the panel's (tick + 1),
// which both read. openPr: the PR's tab in this workspace. fix: sends to the open chat (none: no send buttons).
export type PrActs = {
  forge?: ForgeInfo // the project's: the acts its caps lack are hidden (forgeCan)
  refresh: () => void
  hard: number // refresh's count: a change reads pr.view with refresh (past hostd's cache)
  ready: (pr: PullRequest) => void
  merge: (pr: PullRequest) => void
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
export function StateIcon({ s }: { s: PrCheck['state'] }) {
  const i = STATE_ICON[s]
  return (
    <span className={`state ${CHECK_ROLE[s]}`}>
      {i === 'spin' ? (
        <Spin />
      ) : (
        <Icon
          name={i}
          size={14}
        />
      )}
    </span>
  )
}

// The stack, top layer first and the trunk last. A row opens its PR in a tab; the workspace that has it: a button to
// it; ⋯: stackRowItems.
export function StackMap({
  host,
  ws,
  pr,
  stack,
  others,
  acts,
}: {
  host: string
  ws: Workspace
  pr: PullRequest
  stack: PullRequest[]
  others: Workspace[]
  acts: PrActs
}) {
  return (
    <section className="pr-stack">
      <h4>{t('pr.stackOf', { i: stack.findIndex((p) => p.number === pr.number) + 1, n: stack.length })}</h4>
      {stack.toReversed().map((p) => {
        const w = holderOf(p, ws.projectId, others, ws.id),
          other = w && w.id !== ws.id ? w : undefined
        return (
          <div
            key={p.number}
            role="button"
            tabIndex={0}
            aria-current={p.number === pr.number || undefined}
            className={`row stack-row${p.number === pr.number ? ' sel' : ''}`}
            title={t('pr.openPr')}
            onClick={() => acts.openPr(p.number)}
            onKeyDown={(e) =>
              e.target === e.currentTarget
              && (e.key === 'Enter' || e.key === ' ')
              && (e.preventDefault(), acts.openPr(p.number))
            }
          >
            <PrBadge pr={p} />
            <span className="name grow trunc">{p.title}</span>
            {other ? (
              <button
                className="sm"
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
              w && <span className="dim small">{t('pr.here')}</span>
            )}
            <span onClick={(e) => e.stopPropagation()}>
              <MenuButton
                className="x"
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
                    },
                  )
                }
              >
                <Icon name="more" />
              </MenuButton>
            </span>
          </div>
        )
      })}
      <div className="stack-trunk dim small mono">{stack[0]!.base}</div>
    </section>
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
