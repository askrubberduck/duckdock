/** @jsxImportSource react */
// The PR's views: the panel's PR tab and head, and the PR tab of the main area (pr-page.tsx, full). One rule picks the
// main action (prMain); Checks and StackMap are shared by both.
import { useRef, useState } from 'react'

import { CHECK_ROLE, prRole, prState } from '../client/look.ts'
import { checkTiming, prOf } from '../client/prs.ts'
import { ago, notify, wsLabel, msg, notifyError } from '../client/store.ts'
import type { Client } from '../client/types.ts'
import { t, tn } from '../i18n/index.ts'
import {
  checksSum,
  type PrCheck,
  type PrNote,
  type ProjectId,
  type PullRequest,
  type Result,
  type Workspace,
} from '../protocol.ts'
import { type Confirm } from './changes.tsx'
import { stackRowItems } from './items/pr.ts'
import { links, Markdown } from './markdown.tsx'
import { Err, useLoad } from './settings-kit.tsx'
import { Elapsed } from './ui/elapsed.tsx'
import { Icon, type IconName } from './ui/icons.tsx'
import { MenuButton, Popover } from './ui/menu.tsx'
import { IconButton } from './ui/ui.tsx'

// Glyph + #N on GitHub's solid label; the state is its glyph and colour (look.ts prRole), in words only in the title
// and label.
const PR_ICON = { open: 'pullRequest', draft: 'pullRequest', merged: 'gitMerge', closed: 'prClosed' } as const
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

const STATE_ICON: Record<PrCheck['state'], IconName | 'spin'> = {
  pass: 'check',
  fail: 'x',
  pending: 'spin',
  skipped: 'minus',
} // coloured by look.ts CHECK_ROLE

// A failed check's message to the agent, its failed log's tail fenced below when there is one.
export const checkMsg = (name: string, n: number, tail: string) =>
  tail ? `${t('pr.fixCheck', { name, n })}\n\n\`\`\`\n${tail}\n\`\`\`` : t('pr.fixCheckNoLog', { name, n })
// Several failed checks in one message: each one's as checkMsg.
const checksMsg = (n: number, xs: { name: string; tail: string }[]) =>
  xs.map((x) => checkMsg(x.name, n, x.tail)).join('\n\n')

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
  fix?: (text: string) => Promise<unknown>
}

const Spin = () => <span className="spin" />
function StateIcon({ s }: { s: PrCheck['state'] }) {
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

// Failed first, then running; the passed ones on one row (not in full: the met line counts them). The list opens by
// itself while one fails or runs. ↻ reruns an Actions check, ↑ sends its log to the agent; two or more failed: both
// for all, above the list.
function Checks({
  checks,
  full,
  rerun,
  send,
  host,
}: {
  checks: PrCheck[]
  full?: boolean
  rerun: (url?: string) => void
  send?: (cs: PrCheck[]) => void
  host: string
}) {
  const fail = checks.filter((c) => c.state === 'fail'),
    pending = checks.filter((c) => c.state === 'pending'),
    pass = checks.filter((c) => c.state === 'pass')
  const [open, setOpen] = useState<boolean>()
  const shown = full || (open ?? fail.length + pending.length > 0)
  const go = (c: PrCheck) => c.url && links.git(c.url, host)
  const counts = [
    fail.length && tn('pr.failedN', fail.length),
    pending.length && tn('pr.pendingN', pending.length),
    pass.length && tn('pr.passedN', pass.length),
  ]
    .filter(Boolean)
    .join(' · ')
  return (
    <div className="checks">
      {!full && (
        <div
          className="row"
          role="button"
          tabIndex={0}
          aria-expanded={shown}
          onClick={() => setOpen(!shown)}
          onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), setOpen(!shown))}
        >
          <Icon
            name={shown ? 'chevronDown' : 'chevronRight'}
            size={12}
          />
          <b>{t('pr.checks')}</b>
          <span className="dim small grow trunc">{checks.length ? counts : t('pr.noChecks')}</span>
        </div>
      )}
      {shown && fail.length > 1 && (
        <div className="row off">
          <b className="err grow small">{tn('pr.failedN', fail.length)}</b>
          {fail.some((c) => c.actions) && (
            <IconButton
              icon="refresh"
              label={t('pr.rerunAll')}
              onClick={() => rerun()}
            />
          )}
          {send && (
            <IconButton
              icon="arrowUp"
              label={t('pr.sendAll')}
              onClick={() => send(fail)}
            />
          )}
        </div>
      )}
      {shown
        && [...fail, ...pending].map((c) => {
          const timing = checkTiming(c)
          return (
            <div
              key={c.name}
              className={`row${c.url ? '' : ' off'}`}
              role={c.url ? 'link' : undefined}
              tabIndex={c.url ? 0 : -1}
              title={c.url ? t('pr.openCheck') : undefined}
              onClick={() => go(c)}
              onKeyDown={(e) => e.target === e.currentTarget && e.key === 'Enter' && go(c)}
            >
              <StateIcon s={c.state} />
              <span className="name grow trunc">{c.name}</span>
              {c.state === 'fail' && c.actions && c.url && (
                <IconButton
                  icon="refresh"
                  label={t('pr.rerun')}
                  onClick={(e) => (e.stopPropagation(), rerun(c.url))}
                />
              )}
              {c.state === 'fail' && send && (
                <IconButton
                  icon="arrowUp"
                  label={t('pr.sendToAgent')}
                  onClick={(e) => (e.stopPropagation(), send([c]))}
                />
              )}
              <span className="dim small">{timing && <Elapsed {...timing} />}</span>
            </div>
          )
        })}
      {shown && !full && pass.length > 0 && (
        <div className="row off dim">
          <StateIcon s="pass" />
          <span className="grow trunc">{pass.map((c) => c.name).join(', ')}</span>
          <span className="small">{t('pr.passed')}</span>
        </div>
      )}
    </div>
  )
}

// The stack, top layer first and the trunk last. A row opens its PR in a tab; the workspace that has it: a button to
// it; ⋯: stackRowItems.
function StackMap({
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
  const holder = (p: PullRequest) =>
    others.find((w) => !w.archivedAt && w.projectId === ws.projectId && prOf([p], w.branch, w.createdAt))
  return (
    <section className="pr-stack">
      <h4>{t('pr.stackOf', { i: stack.findIndex((p) => p.number === pr.number) + 1, n: stack.length })}</h4>
      {stack.toReversed().map((p) => {
        const w = holder(p),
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
                    { n: p.number, held: w ? (other ? 'other' : 'self') : undefined },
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

// What the PR has: approved, checks passed, no conflicts; an icon each, its words in full and as the title.
function Met({ pr, passed }: { pr: PullRequest; passed: number }) {
  const met = [
    pr.review === 'approved' && (['eye', t('pr.review.approved')] as const),
    passed > 0 && (['check', tn('pr.passedN', passed)] as const),
    pr.mergeable === 'clean' && (['gitMerge', t('pr.noConflicts')] as const),
  ].filter((x) => !!x)
  return (
    met.length > 0 && (
      <div className="pr-met dim small">
        {met.map(([icon, text]) => (
          <span
            key={icon}
            className="ok"
            title={text}
          >
            <Icon
              name={icon}
              size={12}
            />
            <span className="dim">{text}</span>
          </span>
        ))}
      </div>
    )
  )
}

const NOTE_ICON = { approved: 'check', changes: 'circleX', commented: 'reply' } as const
const NOTE_ROLE = { approved: 'ok', changes: 'warn', commented: 'dim' } as const
function Notes({ notes }: { notes: PrNote[] }) {
  return (
    <div className="pr-notes">
      {notes.map((x, i) => {
        const k = x.review ?? 'commented'
        return (
          <div
            key={i}
            className="pr-note"
          >
            <span className={NOTE_ROLE[k]}>
              <Icon
                name={NOTE_ICON[k]}
                size={14}
              />
            </span>
            <div className="pr-line dim small">
              <b>{x.author}</b>
              {k !== 'commented' && <span>{t(`pr.note.${k}`)}</span>}
              <span className="grow" />
              <span title={x.at}>{ago(Date.now() - Date.parse(x.at))}</span>
            </div>
            {x.body && (
              <div className="pr-note-body">
                <Markdown text={x.body} />
              </div>
            )}
          </div>
        )
      })}
    </div>
  )
}

// The PR: in the panel (verdict and action, met conditions, checks, stack, the description's start) or full, in a
// main-area tab (a sticky head with the action, what blocks the merge, met conditions, description, reviews and
// comments newest first).
export function PrView({
  client,
  host,
  ws,
  tick,
  pr,
  stack,
  others,
  acts,
  full,
}: {
  client: Client
  host: string
  ws: Workspace
  tick: number
  pr: PullRequest
  stack: PullRequest[] | null
  others: Workspace[]
  acts: PrActs
  full?: boolean
}) {
  const [fresh, setFresh] = useState(0)
  const [busy, setBusy] = useState(false)
  const [map, setMap] = useState<DOMRect | null>(null)
  // read again on a tick, a retry, a refresh (past hostd's cache) or a list row that moved (its checks, its update)
  const hard = useRef(acts.hard)
  const [v, err] = useLoad<Result<'pr.view'>>(
    () => {
      const force = !!fresh || hard.current !== acts.hard
      hard.current = acts.hard
      return client.call(host, 'pr.view', { project: ws.projectId, number: pr.number, ...(force && { refresh: true }) })
    },
    [host, ws.projectId, pr.number, tick, fresh, acts.hard, pr.checks, pr.updatedAt],
    [host, ws.projectId, pr.number],
  ) // the shown view stays while it reads again: the tab keeps its scroll
  const { fix } = acts
  // ↑: each failed check's log tail (none: why), all in one message to the open chat.
  const send = fix
    ? (cs: PrCheck[]) => {
        setBusy(true)
        void Promise.all(
          cs.map((c) =>
            client.call(host, 'pr.checkLog', { project: ws.projectId, url: c.url ?? '' }).then(
              (r) => ({ name: c.name, tail: r.tail, why: '' }),
              (e) => ({ name: c.name, tail: '', why: msg(e) }),
            ),
          ),
        )
          .then((xs) =>
            fix(checksMsg(pr.number, xs)).then(() => {
              const why = xs.find((x) => !x.tail)?.why
              notify(why === undefined ? t('pr.fixSent') : t('pr.fixSentNoLog', { why }), 'ok')
            }),
          )
          .catch((e) => notifyError(e))
          .finally(() => setBusy(false))
      }
    : undefined
  // ↻: hostd reports it running until GitHub starts it; the panel's refresh reads it in the panel and the tab.
  const rerun = (url?: string) =>
    void client
      .call(host, 'pr.rerun', { project: ws.projectId, number: pr.number, ...(url && { url }) })
      .then(() => notify(t('pr.reran'), 'ok'))
      .catch((e) => notifyError(e))
      .finally(() => acts.refresh()) // a rerun of several runs may fail after an earlier one started
  const checks = v?.checks ?? []
  const failed = checks.filter((c) => c.state === 'fail').length,
    passed = checks.filter((c) => c.state === 'pass').length
  // once read, the rows' own checks decide (a rerun's running one), not the list's older summary
  const sum = v && !v.error ? checksSum(checks) : pr.checks
  const m = prMain({ ...pr, checks: sum }, ws),
    st = prState(pr)
  const action = m.act && (
    <button
      className={`sm${m.act === 'merge' && !m.why && sum !== 'pending' ? ' primary' : ''}`}
      disabled={!!m.why}
      title={
        m.act === 'archive'
          ? t('pr.merged')
          : m.why
            ? t(`pr.why.${m.why}`)
            : m.act === 'merge'
              ? t('pr.squash')
              : undefined
      }
      onClick={() => (m.act === 'ready' ? acts.ready(pr) : m.act === 'merge' ? acts.merge(pr) : acts.archive())}
    >
      <Icon
        name={m.act === 'archive' ? 'archive' : m.act === 'merge' ? 'gitMerge' : 'pullRequest'}
        size={12}
      />
      {t(m.act === 'archive' ? 'pr.archive' : m.act === 'merge' ? 'pr.mergeBtn' : 'pr.ready')}
    </button>
  )
  const checksEl = v && (
    <Checks
      checks={checks}
      full={full}
      rerun={rerun}
      send={busy ? undefined : send}
      host={host}
    />
  )
  const error = (
    <Err
      e={err || v?.error || ''}
      retry={() => setFresh((n) => n + 1)}
    />
  )
  const stackMap = stack && (
    <StackMap
      host={host}
      ws={ws}
      pr={pr}
      stack={stack}
      others={others}
      acts={acts}
    />
  )
  const open = st === 'open' || st === 'draft'
  if (full)
    return (
      <div className="pr-page">
        <div className="pr-page-head">
          <div className="pr-line">
            <span className={prRole(pr)}>
              <Icon
                name={PR_ICON[st]}
                size={16}
              />
            </span>
            <h3 className="grow trunc">{pr.title}</h3>
            {stack && (
              <button
                className="sm"
                title={t('pr.stackPos')}
                onClick={(e) => setMap(e.currentTarget.getBoundingClientRect())}
              >
                <Icon
                  name="layers"
                  size={12}
                />
                {stack.findIndex((p) => p.number === pr.number) + 1}/{stack.length}
              </button>
            )}
            <IconButton
              icon="arrowUpRight"
              label={t('pr.openOnGh')}
              onClick={() => links.git(pr.url, host)}
            />
            {action}
          </div>
          <div className="pr-line dim small">
            <span>#{pr.number}</span>
            <Icon
              name="gitBranch"
              size={12}
            />
            <span className="trunc">
              {pr.head} → {pr.base}
            </span>
          </div>
        </div>
        {map && (
          <Popover
            anchor={map}
            close={() => setMap(null)}
            className="pr-map"
          >
            {stackMap}
          </Popover>
        )}
        {error}
        {open && (
          <div className="pr-need">
            {checksEl}
            {pr.mergeable === 'conflict' && (
              <div className="row off">
                <StateIcon s="fail" />
                <span className="grow">{t('pr.verdict.conflict', { base: pr.base })}</span>
              </div>
            )}
            {pr.review === 'changes' && (
              <div className="row off">
                <span className="state warn">
                  <Icon
                    name="circleX"
                    size={14}
                  />
                </span>
                <span className="grow">{t('pr.verdict.changes')}</span>
              </div>
            )}
            <Met
              pr={pr}
              passed={passed}
            />
          </div>
        )}
        {v?.body && (
          <div className="pr-desc">
            <Markdown text={v.body} />
          </div>
        )}
        {v && v.notes.length > 0 && <Notes notes={v.notes} />}
      </div>
    )
  const verdict =
    st === 'draft'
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
  return (
    <div className="pr-view pad">
      <div className="pr-verdict">
        <div className="pr-line">
          <span className={verdict[1]}>
            {verdict[0] === 'spin' ? (
              <Spin />
            ) : (
              <Icon
                name={verdict[0]}
                size={14}
              />
            )}
          </span>
          <b className="grow trunc">{verdict[2]}</b>
          {action}
        </div>
        {open && (
          <Met
            pr={pr}
            passed={passed}
          />
        )}
      </div>
      {error}
      {!v && !err && <div className="dim small">{t('common.loading')}</div>}
      {checksEl}
      {stackMap}
      {v?.body ? (
        <div className="pr-body pr-peek">
          <Markdown text={v.body} />
        </div>
      ) : (
        v && !v.error && <div className="dim small">{t('pr.noBody')}</div>
      )}
      <div className="pr-more">
        <button
          className="sm"
          onClick={() => acts.openPr(pr.number)}
        >
          {t('pr.openTab')}
        </button>
      </div>
    </div>
  )
}

// Stack position, the PR's number (opens its tab), its title, and GitHub. No PR: the branch, so the tabs under it
// never move.
export function PrHead({
  host,
  pr,
  stack,
  branch,
  openPr,
}: {
  host: string
  pr?: PullRequest
  stack: PullRequest[] | null
  branch?: string | null
  openPr: (n: number) => void
}) {
  if (!pr)
    return (
      <div className="panel-head">
        <span className="name dim mono trunc">{branch}</span>
      </div>
    )
  return (
    <div className="panel-head">
      {stack && (
        <span
          className="badge"
          title={t('pr.stackPos')}
        >
          <Icon
            name="layers"
            size={12}
          />
          {stack.findIndex((p) => p.number === pr.number) + 1}/{stack.length}
        </span>
      )}
      <button
        className={`sm pr-link ${prRole(pr)}`}
        title={t('pr.openTab')}
        onClick={() => openPr(pr.number)}
      >
        #{pr.number}
      </button>
      <b
        className="name trunc"
        title={pr.title}
      >
        {pr.title}
      </b>
      <IconButton
        icon="arrowUpRight"
        label={t('pr.openOnGh')}
        onClick={() => links.git(pr.url, host)}
      />
    </div>
  )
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
