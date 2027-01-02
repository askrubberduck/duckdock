// pr.list rows as the app and TUI show them: a workspace's PR and the stack around it; a forge's repositories.
import { t } from '../../i18n/index.ts'
import {
  FORGES,
  isKind,
  type PrCheck,
  type ProjectId,
  type PullRequest,
  type Workspace,
  type WorkspaceStatus,
  type WorkspaceId,
} from '../../protocol.ts'
import type { ElapsedTime } from '../clock.ts'
import { prRole, prState, prStatus, prWords, type GhRole, type PrStatus } from '../look.ts'
import { wsLabel, type Client, type HostState } from '../types.ts'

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

// The stack around pr, bottom (based on trunk) to top. GitHub's own stack (PullRequest.stack): the listed PRs of pr's
// stack, open and merged, by position. Else a guess from the chain: down through the PRs whose head is the base below,
// up through those based on a head above (siblings side by side, by number). An open PR's has open ones, a merged
// PR's merged ones. null: pr has no such neighbour. Fork PRs and PRs in GitHub's stacks are never part of a guessed one.
// A merged layer's lower one is the latest with that head that merged no later (a branch name may be reused).
// Several merged PRs on one merged head: a long-lived branch (a release of develop), not a layer.
export function stackOf(prs: PullRequest[], pr: PullRequest): PullRequest[] | null {
  const native = pr.stack?.number
  if (native !== undefined) {
    const all = prs
      .filter((p) => p.stack?.number === native)
      .sort((a, b) => (a.stack?.position ?? 0) - (b.stack?.position ?? 0))
    return all.length > 1 ? all : null
  }
  const merged = pr.state === 'merged'
  if (merged && pr.crossRepo) return null
  const pool = prs.filter((p) => p.state === (merged ? 'merged' : 'open') && !p.crossRepo && !p.stack)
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

// pr's place in its stack: GitHub's position and size (they count the merged layers that pr.list no longer has), else
// its index in the guess.
export const stackPlace = (stack: PullRequest[], pr: PullRequest) =>
  pr.stack
    ? { i: pr.stack.position, n: pr.stack.size }
    : { i: stack.findIndex((p) => p.number === pr.number) + 1, n: stack.length }

// Its head in words. All its layers merged (stackDone): that, in place of pr's own place in it.
export const stackDone = (stack: PullRequest[]) => stack.every((p) => p.state === 'merged')
export const stackTitle = (stack: PullRequest[], pr: PullRequest) =>
  stackDone(stack)
    ? t('pr.stackAll', { n: stackPlace(stack, pr).n, base: stackBase(stack, pr) })
    : t('pr.stackOf', stackPlace(stack, pr))

// The stack's rows, top layer first, each in its true place: merged neighbours are one row (an array), but pr is always
// its own. A stack merged whole has no such row.
export function stackRows(stack: PullRequest[], pr: PullRequest): (PullRequest | PullRequest[])[] {
  const rows: PullRequest[][] = [],
    folds = (p?: PullRequest) => p?.state === 'merged' && p.number !== pr.number && !stackDone(stack)
  for (const p of stack.toReversed()) {
    const last = rows.at(-1)
    if (last && folds(p) && folds(last[0])) last.push(p)
    else rows.push([p])
  }
  return rows.map((r) => (r.length > 1 ? r : r[0]!))
}

// A layer's colour, and what holds it in words: none for a merged or a ready one.
export function layerLook(p: PullRequest): { role: GhRole; words?: string } {
  const s = prStatus(p)
  const behind = p.state === 'open' && p.behind,
    words = [s !== 'ready' && s !== 'merged' && prWords(p), behind && t('pr.behind')].filter(Boolean).join(' · ')
  return { role: behind && s === 'ready' ? 'gh-attention' : prRole(p), ...(words && { words }) }
}

// What a stack merge up to pr merges (gh stack merge: each open layer up to it), and the lowest of them that holds it:
// prStatus's draft, conflict, failed or running checks, or a base that moved on (behind). pr's own other blocks are
// prMain's. undefined: pr is no open, ready layer of GitHub's stack.
export type StackHold = { pr: PullRequest; why: 'draft' | 'conflict' | 'failed' | 'pending' | 'behind' }
const HOLDS = ['draft', 'conflict', 'failed', 'pending'] as const
const holds = (s: PrStatus): s is (typeof HOLDS)[number] => (HOLDS as readonly string[]).includes(s)
export function stackGate(
  stack: PullRequest[] | null,
  pr: PullRequest,
): { merges: PullRequest[]; hold?: StackHold } | undefined {
  if (!stack || !pr.stack || prState(pr) !== 'open') return undefined
  const merges = stack.slice(0, stack.findIndex((p) => p.number === pr.number) + 1).filter((p) => p.state === 'open')
  for (const p of merges) {
    const s = p.number === pr.number ? undefined : prStatus(p)
    const why = s && holds(s) ? s : p.behind && 'behind'
    if (why) return { merges, hold: { pr: p, why } }
  }
  return { merges }
}
// Where a workspace's own layer pr moves on a rebase (workspace.git stackRebase): onto the nearest open layer below,
// else the trunk; from: the layer just below when that is another branch (merged, or GitHub's retarget pending), whose
// old tip marks where pr's own commits start. retarget: pr still merges into a merged layer's branch (GitHub did not
// retarget it), so the PR moves to onto after the rebase. due: pr is behind, conflicts or needs that retarget, so a
// rebase is offered. A closed layer below that never merged offers nothing by itself.
export function layerRebase(stack: PullRequest[], pr: PullRequest) {
  const i = stack.findIndex((p) => p.number === pr.number),
    below = stack.slice(0, i),
    onto = below.filter((p) => p.state === 'open').at(-1)?.head ?? stackBase(stack, pr),
    from = below.at(-1)?.head,
    stale = below.some((p) => p.state === 'merged' && p.head === pr.base) && pr.base !== onto
  return {
    onto,
    ...(from && from !== onto && { from }),
    ...(stale && { retarget: true }),
    due: i >= 0 && pr.state === 'open' && !pr.crossRepo && (!!pr.behind || pr.mergeable === 'conflict' || stale),
  }
}
// A stack's trunk: GitHub's own (its merged lower layers may have left pr.list), else the bottom layer's base.
export const stackBase = (stack: PullRequest[], pr: PullRequest) => pr.stack?.base ?? stack[0]!.base
// What holds a stack merge, in words: the head's (Waits for #1513), or the button's title (long: #1513 and its status).
export const holdWords = (h: StackHold, long?: boolean) =>
  h.why === 'behind'
    ? t(long ? 'pr.stackRebaseFirst' : 'pr.stackRebase')
    : long
      ? `#${h.pr.number}: ${prWords(h.pr)}`
      : t('pr.stackWaits', { n: h.pr.number })
// A folded stack in a few words (the TUI's head): a rebase it needs, else its lowest open
// layer that is not ready. Nothing holds it: undefined.
export function stackSum(stack: PullRequest[]) {
  const open = stack.filter((p) => p.state === 'open')
  if (open.some((p) => p.behind)) return t('pr.stackRebase')
  const p = open.find((x) => prStatus(x) !== 'ready')
  return p && `#${p.number} ${prWords(p)}`
}

// The live workspace of the project that has p; own (the workspace asked from) before any other.
export function holderOf(p: PullRequest, project: ProjectId, workspaces: Workspace[], own?: WorkspaceId) {
  const has = workspaces.filter((w) => !w.archivedAt && w.projectId === project && prOf([p], w.branch, w.createdAt))
  return has.find((w) => w.id === own) ?? has[0]
}

// What switchPr needs of a frontend: its asking (a dialog, a popup), its toasts, its way to open a workspace.
export interface PrSwitchDeps {
  call: Client['call']
  notify: (text: string, level?: 'ok' | 'error') => void
  pickWs: (id: WorkspaceId) => void
  ask: (c: { text: string; label: string; danger?: false; act: () => Promise<unknown>; alt?: PrSwitchAlt }) => void
  newWs: (project: ProjectId, pr: number) => Promise<Workspace & { existing?: true }> // creates only
  refresh: (why: 'here' | 'switched') => void // the status shown is behind the workspace's branch
}
type PrSwitchAlt = { label: string; act: () => Promise<unknown> }

// Check pr out in place in w, always asked first (or a new workspace on the PR instead); a dirty tree is saved to a
// checkpoint (force). A PR another workspace has opens that one.
export async function switchPr(d: PrSwitchDeps, h: HostState, w: Workspace, pr: PullRequest) {
  const holder = holderOf(pr, w.projectId, h.workspaces, w.id)
  if (holder?.id === w.id) return (d.notify(`#${pr.number} · ${t('pr.here')}`), d.refresh('here'))
  if (holder) return d.pickWs(holder.id)
  if (pr.state !== 'open') return d.notify(t('pr.mergedRow', { n: pr.number }), 'error')
  const branch = pr.crossRepo ? `pr/${pr.number}` : pr.head
  const go = (force: boolean) =>
    d.call(h.name, 'workspace.switch', { id: w.id, pr: pr.number, ...(force && { force }) }).then((r) => {
      if (r.existing) return (d.notify(t('pr.existing', { branch, name: wsLabel(r) })), d.pickWs(r.id))
      d.notify(t('pr.switched', { name: wsLabel(w), branch: r.branch ?? branch }), 'ok')
      d.refresh('switched')
    })
  const alt = h.projects.some((x) => x.id === w.projectId)
    ? {
        label: t('pr.newWs', { n: pr.number }),
        act: () =>
          d.newWs(w.projectId, pr.number).then((n) => {
            if (n.existing) d.notify(t('pr.existing', { branch: n.branch ?? '', name: wsLabel(n) }))
            d.pickWs(n.id)
          }),
      }
    : undefined
  const ask = () =>
    d.ask({
      text: t('pr.dirty', { name: wsLabel(w), n: pr.number, branch }),
      label: t('pr.switchForce'),
      act: () => go(true),
      alt,
    })
  if ((await d.call(h.name, 'workspace.status', { id: w.id })).dirty) return ask()
  d.ask({
    text: t('pr.switchConfirm', { name: wsLabel(w), n: pr.number, branch }),
    label: t('pr.switch'),
    danger: false,
    // the tree changed since: hostd's refusal asks the dirty question
    act: () => go(false).catch((e: Error) => (isKind(e, 'dirty') ? ask() : Promise.reject(e))),
    alt,
  })
}

export function checkTiming(c: PrCheck): ElapsedTime | undefined {
  if (!c.startedAt || c.state === 'skipped' || (!c.completedAt && c.state !== 'pending')) return
  return { from: Date.parse(c.startedAt), to: c.completedAt ? Date.parse(c.completedAt) : undefined }
}

// The layers below pr, nearest first. A merged one is in the trunk already, but for pr's base, till GitHub retargets pr.
export const layersBelow = (pr: PullRequest, stack: PullRequest[] | null) =>
  (stack ?? [])
    .slice(
      0,
      stack?.findIndex((p) => p.number === pr.number),
    )
    .filter((p) => p.state === 'open' || p.head === pr.base)
    .toReversed()

// What the Changes tab can diff against, for an open PR: this PR's own branch (only what is not pushed to it), each
// PR below it in the stack, nearest first, then the trunk. value undefined: the workspace's own base, the nearest
// one below (the default).
export type DiffBase = { value?: string; label: string; hint: string }
export function diffBases(pr: PullRequest | undefined, stack: PullRequest[] | null): DiffBase[] {
  if (!pr || pr.state !== 'open') return []
  const below = layersBelow(pr, stack)
  const trunk = pr.stack?.base ?? (stack?.[0] ?? pr).base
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

// The pick to ask the changes with: the default one ('') is against the layer below pr. hostd's own base is another one in
// a workspace whose stack was built in place (git checkout -b): then that layer is named.
export const askedPick = (
  pick: string,
  pr: PullRequest | undefined,
  stack: PullRequest[] | null,
  st: Pick<WorkspaceStatus, 'baseBranch'> | null,
) =>
  pick === ''
  && st
  && pr?.state === 'open'
  && st.baseBranch !== pr.base
  && stack?.some((p) => p.state === 'open' && p.head === pr.base)
    ? `b:${pr.base}`
    : pick

// The stack's layers over the changes, top first: pr's own and the open ones below it, each with the pick that shows the
// changes from it up to pr (diffBases' base below it), and whether the view takes it now; a layer above pr has no pick:
// its code is not in this workspace. Fewer than two layers: none.
type DiffLayer = { pr: PullRequest; pick?: string; on: boolean }
export function diffLayers(pr: PullRequest | undefined, stack: PullRequest[] | null, pick: string): DiffLayer[] {
  if (!pr || !stack) return []
  const at = stack.findIndex((p) => p.number === pr.number)
  const picks = diffBases(pr, stack)
    .slice(pr.crossRepo ? 0 : 1)
    .map((b) => (b.value === undefined ? '' : `b:${b.value}`))
  if (!picks.length) return []
  const taken = picks.indexOf(pick) // the layers from pr down to this one are in the view
  const own = [pr, ...layersBelow(pr, stack)]
  const rows: DiffLayer[] = [
    ...stack
      .slice(at + 1)
      .toReversed()
      .map((p) => ({ pr: p, on: false })),
    ...own.map((p, i) => ({ pr: p, pick: picks[i]!, on: i <= taken })),
  ].filter((r) => r.pr.state === 'open')
  return rows.length > 1 ? rows : []
}

// The changes view's default pick (client/changes.ts diffParams): a merged PR's own changes, else the whole branch
// (after a merge, often empty: HEAD is on or past the base).
export const defaultPick = (pr: PullRequest | undefined) => (pr?.state === 'merged' ? `p:${pr.number}` : '')

// A PR's forge by name ("Open on {forge}"), and the page of the PR's changed files or of one of its commits.
export const forgeName = (pr: Pick<PullRequest, 'forge'>) => FORGES[pr.forge].name
export const prPage = (pr: Pick<PullRequest, 'url' | 'forge'>, commit?: string) => FORGES[pr.forge].page(pr.url, commit)
