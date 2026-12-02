/** @jsxImportSource react */
// What the PR's views share: the panel's head and Checks (panel-pr.tsx, panel.tsx) and the main area's PR tab
// (pr-full.tsx). One rule picks the main action (prMain), one button does it (PrAction); the view's load, the verdict and
// the badge serve both. StackMap is the PR tab's.
import { useRef, useState } from 'react'

import { CHECK_ROLE, prRole, prState } from '../client/look.ts'
import { holderOf, prOf } from '../client/prs.ts'
import { notify, wsLabel } from '../client/store.ts'
import type { Client } from '../client/types.ts'
import { t, tn } from '../i18n/index.ts'
import {
  checksSum,
  type PrCheck,
  type PrDetail,
  type ProjectId,
  type PullRequest,
  type Workspace,
} from '../protocol.ts'
import { type Confirm } from './changes.tsx'
import { stackRowItems } from './items/pr.ts'
import { links } from './markdown.tsx'
import { useLoad } from './settings-kit.tsx'
import { Icon, type IconName } from './ui/icons.tsx'
import { MenuButton } from './ui/menu.tsx'

// Glyph + #N on GitHub's solid label; the state is its glyph and colour (look.ts prRole), in words only in the title
// and label.
export const PR_ICON = { open: 'pullRequest', draft: 'pullRequest', merged: 'gitMerge', closed: 'prClosed' } as const
export function PrBadge({ pr }: { pr: PullRequest }) {
  const st = prState(pr),
    label = t('pr.chip', { n: pr.number, state: t(`pr.state.${st}`) })
  return (
    <span
      className={`badge pr-badge gh-label ${prRole(pr)}`}
      role="img"
      aria-label={label}
      title={[label, pr.title, pr.checks && t(`pr.checks.${pr.checks}`)].filter(Boolean).join(' · ')}
    >
      <Icon
        name={PR_ICON[st]}
        size={11}
      />
      #{pr.number}
    </span>
  )
}

// The one main action on a PR, and what blocks it: Ready for review (a draft of this repo), Squash and merge (open;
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
    const why =
      pr.mergeable === 'conflict'
        ? 'conflict'
        : pr.checks === 'fail'
          ? 'failed'
          : pr.review === 'changes'
            ? 'changes'
            : pr.review === 'required'
              ? 'review'
              : pr.mergeable === 'blocked'
                ? 'blocked'
                : undefined
    return why ? { act: 'merge', why } : { act: 'merge' }
  }
  return {
    act:
      st === 'merged' && ws.mode === 'worktree' && !ws.archivedAt && prOf([pr], ws.branch, ws.createdAt)
        ? 'archive'
        : null,
  }
}

// prMain's button. brief: the panel head's (a short label, no icon, the full action as its title).
export function PrAction({
  pr,
  m,
  sum,
  acts,
  brief,
}: {
  pr: PullRequest
  m: PrMain
  sum: PullRequest['checks']
  acts: Pick<PrActs, 'ready' | 'merge' | 'archive'>
  brief?: boolean
}) {
  if (!m.act) return null
  const label = t(
    m.act === 'archive' ? 'pr.archive' : m.act === 'ready' ? 'pr.ready' : brief ? 'pr.mergeBtn' : 'pr.squash',
  )
  const full = brief && m.act !== 'ready' ? t(m.act === 'archive' ? 'pr.merged' : 'pr.squash') : undefined
  return (
    <button
      className={`sm${m.act === 'merge' && !m.why && sum !== 'pending' ? (brief ? ' primary' : ' go') : ''}`}
      disabled={!!m.why}
      title={m.why ? t(`pr.why.${m.why}`) : full}
      onClick={() => (m.act === 'ready' ? acts.ready(pr) : m.act === 'merge' ? acts.merge(pr) : acts.archive())}
    >
      {!brief && (
        <Icon
          name={m.act === 'archive' ? 'archive' : m.act === 'merge' ? 'gitMerge' : 'pullRequest'}
          size={12}
        />
      )}
      {label}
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
// which both read. openPr: the PR's tab in this workspace. fix: sends to the open chat (none: no ↑).
export type PrActs = {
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
            title={t('pr.openTab')}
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
                items={() =>
                  stackRowItems(
                    { n: p.number, merged: p.state === 'merged', held: w ? (other ? 'other' : 'self') : undefined },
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

// The PR's state in one line (the panel's head, the PR tab's merge box): an icon (spin: a spinner), its role
// class, the words.
export function prVerdict(pr: PullRequest, m: PrMain, sum: PullRequest['checks'], failed: number) {
  const st = prState(pr)
  return st === 'draft'
    ? (['pullRequest', 'gh-neutral', t('pr.verdict.draft')] as const)
    : st === 'merged'
      ? (['gitMerge', 'gh-done', t('pr.verdict.merged', { base: pr.base })] as const)
      : st === 'closed'
        ? (['prClosed', 'gh-danger', t('pr.verdict.closed')] as const)
        : m.why === 'conflict'
          ? (['x', 'err', t('pr.verdict.conflict', { base: pr.base })] as const)
          : m.why === 'failed'
            ? (['x', 'err', failed ? tn('pr.verdict.failed', failed) : t('pr.verdict.failing')] as const)
            : m.why === 'changes'
              ? (['circleX', 'warn', t('pr.verdict.changes')] as const)
              : sum === 'pending'
                ? (['spin', '', t('pr.verdict.pending')] as const)
                : m.why
                  ? (['minus', 'warn', t(`pr.verdict.${m.why}`)] as const)
                  : (['check', 'ok', t('pr.verdict.ready')] as const)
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
    [host, project, pr?.number, pr && tick, fresh, pr && acts.hard, pr?.checks, pr?.updatedAt],
    [host, project, pr?.number],
  )
  return [v, err, () => setFresh((n) => n + 1)] as const
}

// Ready for review, Squash and merge (the panel's and the Work board's): asked first, then a toast and done().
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
        t('pr.readyConfirm', { n: pr.number, title: pr.title }),
        t('pr.ready'),
        async () => {
          await call(host, 'pr.ready', { project, number: pr.number })
          notify(t('pr.readyDone', { n: pr.number }))
          await done()
        },
        false,
      )
    : confirm(t('pr.squashConfirm', { n: pr.number, title: pr.title, base: pr.base }), t('pr.squash'), async () => {
        await call(host, 'pr.merge', { project, number: pr.number })
        notify(t('pr.squashDone', { n: pr.number }), 'ok')
        await done()
      })
