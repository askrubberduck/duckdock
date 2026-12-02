// pr.list rows as the app and TUI show them: a workspace's PR and the stack around it.
import { t } from '../i18n/index.ts'
import type { PrCheck, ProjectId, PullRequest, Workspace, WorkspaceId } from '../protocol.ts'
import type { ElapsedTime } from './clock.ts'

// The PR of a branch: pass the live one (workspace.status) once loaded, else Workspace.branch. An open PR wins,
// else the latest merged one, unless merged before since (Workspace.createdAt: a reused name's earlier PR). A fork PR
// matches only its local pr/<n> branch, never a same-named head.
export function prOf(prs: PullRequest[], branch: string | null | undefined, since?: number): PullRequest | undefined {
  if (!branch) return undefined
  const mine = prs.filter((p) => (p.crossRepo ? branch === `pr/${p.number}` : p.head === branch))
  return (
    mine.find((p) => p.state === 'open')
    ?? mine
      .filter((p) => p.state === 'merged' && !(since && p.mergedAt && Date.parse(p.mergedAt) < since))
      .sort((a, b) => (b.mergedAt ?? '').localeCompare(a.mergedAt ?? ''))[0]
  )
}

// The stack around pr, bottom (based on trunk) to top: down through the PRs whose head is the base below, up through
// those based on a head above (siblings side by side, by number). An open PR's has open ones, a merged PR's merged
// ones. null: pr has no such neighbour. Fork PRs are never part of one.
// A merged layer's lower one is the latest with that head that merged no later (a branch name may be reused).
// Several merged PRs on one merged head: a long-lived branch (a release of develop), not a layer.
// ponytail: pr.list has the 20 latest merged, so an older layer is missing, and so is one merged top down; a long-lived
// branch with one later PR counts as a layer. Read GitHub's own stack to fix these.
export function stackOf(prs: PullRequest[], pr: PullRequest): PullRequest[] | null {
  const merged = pr.state === 'merged'
  if (merged && pr.crossRepo) return null
  const pool = prs.filter((p) => p.state === (merged ? 'merged' : 'open') && !p.crossRepo)
  const at = (p: PullRequest) => p.mergedAt ?? ''
  const latest = (cur: PullRequest, seen?: Set<number>) =>
    pool
      .filter((p) => p.head === cur.base && !seen?.has(p.number) && (!merged || at(p) <= at(cur)))
      .sort((a, b) => at(b).localeCompare(at(a)))[0]
  const lower = (cur: PullRequest, seen?: Set<number>) => {
    const l = latest(cur, seen)
    return l && merged && pool.filter((p) => latest(p)?.number === l.number).length > 1 ? undefined : l
  }
  const onTop = (p: PullRequest, l: PullRequest) => p.base === l.head && (!merged || lower(p)?.number === l.number)
  const seen = new Set([pr.number])
  const down: PullRequest[] = []
  for (let cur = pr, below; (below = lower(cur, seen)); cur = below) {
    seen.add(below.number)
    down.unshift(below)
  }
  const up: PullRequest[] = []
  for (let level = [pr]; level.length; up.push(...level)) {
    level = pool
      .filter((p) => !seen.has(p.number) && level.some((l) => onTop(p, l)))
      .sort((a, b) => a.number - b.number)
    level.forEach((p) => seen.add(p.number))
  }
  const all = [...down, pr, ...up]
  return all.length > 1 ? all : null
}

// The live workspace of the project that has p; own (the workspace asked from) before any other.
export function holderOf(p: PullRequest, project: ProjectId, workspaces: Workspace[], own?: WorkspaceId) {
  const has = workspaces.filter((w) => !w.archivedAt && w.projectId === project && prOf([p], w.branch, w.createdAt))
  return has.find((w) => w.id === own) ?? has[0]
}

export function checkTiming(c: PrCheck): ElapsedTime | undefined {
  if (!c.startedAt || c.state === 'skipped' || (!c.completedAt && c.state !== 'pending')) return
  return { from: Date.parse(c.startedAt), to: c.completedAt ? Date.parse(c.completedAt) : undefined }
}

// What the Changes tab can diff against, for an open PR: this PR's own branch (only what is not pushed to it), each
// PR below it in the stack, nearest first, then the trunk. value undefined: the workspace's own base, the nearest
// one below (the default).
export type DiffBase = { value?: string; label: string; hint: string }
export function diffBases(pr: PullRequest | undefined, stack: PullRequest[] | null): DiffBase[] {
  if (!pr || pr.state !== 'open') return []
  const below = stack
    ? stack
        .slice(
          0,
          stack.findIndex((p) => p.number === pr.number),
        )
        .toReversed()
    : []
  const trunk = (stack?.[0] ?? pr).base
  return [
    ...(pr.crossRepo ? [] : [{ value: pr.head, label: `#${pr.number}`, hint: t('diff.hintOwn') }]),
    ...below.map((p, i) =>
      i
        ? { value: p.head, label: `#${p.number}`, hint: t('diff.hintBelow') }
        : { label: `#${p.number}`, hint: t('diff.hintPr') },
    ),
    below.length ? { value: trunk, label: trunk, hint: t('diff.hintBelow') } : { label: trunk, hint: t('diff.hintPr') },
  ]
}

// The changes view's default pick (client/changes.ts diffParams): a merged PR's own changes, else the whole branch
// (after a merge, often empty: HEAD is on or past the base).
export const defaultPick = (pr: PullRequest | undefined) => (pr?.state === 'merged' ? `p:${pr.number}` : '')
