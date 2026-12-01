/** @jsxImportSource react */
// The panel's PR tab and head: the PR's badge, details, checks and stack, and its Ready for review and merge.
import { Fragment, useState } from 'react'

import { CHECK_ROLE, prRole, prState, REVIEW_ROLE } from '../client/look.ts'
import { canSquash, checkTiming, prOf } from '../client/prs.ts'
import { notify, wsLabel, msg, notifyError } from '../client/store.ts'
import type { Client } from '../client/types.ts'
import { t } from '../i18n/index.ts'
import { type PrCheck, type ProjectId, type PullRequest, type Result, type Workspace } from '../protocol.ts'
import { type Confirm } from './changes.tsx'
import { links, Markdown } from './markdown.tsx'
import { Err, useLoad } from './settings-kit.tsx'
import { Elapsed } from './ui/elapsed.tsx'
import { Icon, type IconName } from './ui/icons.tsx'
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

const STATE_ICON: Record<PrCheck['state'], IconName | 'spin'> = {
  pass: 'check',
  fail: 'x',
  pending: 'spin',
  skipped: 'minus',
} // coloured by look.ts CHECK_ROLE

// A failed check's message to the agent, its failed log's tail fenced below when there is one.
export const checkMsg = (name: string, n: number, tail: string) =>
  tail ? `${t('pr.fixCheck', { name, n })}\n\n\`\`\`\n${tail}\n\`\`\`` : t('pr.fixCheckNoLog', { name, n })

// The workspace's PR: title and body, its git state, CI checks, and the stack around it. A stack row switches this
// workspace to that PR, or opens the workspace that has it. fix: sends a message to the open chat (none open: no
// Send to agent under a failed check).
export function PrView({
  client,
  host,
  ws,
  tick,
  pr,
  stack,
  others,
  switchTo,
  jump,
  archive,
  ready,
  merge,
  fix,
}: {
  client: Client
  host: string
  ws: Workspace
  tick: number
  pr: PullRequest
  stack: PullRequest[] | null
  others: Workspace[]
  switchTo?: (pr: PullRequest) => void
  jump: (w: Workspace) => void
  archive: () => void
  ready: () => void
  merge: () => void
  fix?: (text: string) => Promise<unknown>
}) {
  const [fresh, setFresh] = useState(0)
  const [sending, setSending] = useState<string | null>(null)
  const sendCheck = (c: PrCheck) => {
    if (!fix) return
    setSending(c.name)
    void client
      .call(host, 'pr.checkLog', { project: ws.projectId, url: c.url ?? '' })
      .then(
        (r) => ({ tail: r.tail, why: '' }),
        (e) => ({ tail: '', why: msg(e) }),
      )
      .then(({ tail, why }) =>
        fix(checkMsg(c.name, pr.number, tail)).then(() =>
          notify(tail ? t('pr.fixSent') : t('pr.fixSentNoLog', { why }), 'ok'),
        ),
      )
      .catch((e) => notifyError(e))
      .finally(() => setSending(null))
  }
  const [v, err] = useLoad<Result<'pr.view'>>(
    () => client.call(host, 'pr.view', { project: ws.projectId, number: pr.number, ...(fresh && { refresh: true }) }),
    [host, ws.projectId, pr.number, tick, fresh],
  )
  const holder = (p: PullRequest) =>
    others.find((w) => w.id !== ws.id && !w.archivedAt && prOf([p], w.branch, w.createdAt))
  const ps = prState(pr)
  const checks = v?.checks ?? []
  return (
    <div className="pr-view pad">
      <div className="pr-title">
        <b>{pr.title}</b>
      </div>
      <div className="pr-line">
        <span className="grow dim small">{t('pr.by', { author: pr.author, head: pr.head, base: pr.base })}</span>
        <button
          className="sm"
          onClick={() => links.git(pr.url, host)}
        >
          {t('pr.openOnGh')}{' '}
          <Icon
            name="arrowUpRight"
            size={12}
          />
        </button>
      </div>
      <Err
        e={err || v?.error || ''}
        retry={() => setFresh((n) => n + 1)}
      />
      {v?.body ? (
        <div className="pr-body">
          <Markdown text={v.body} />
        </div>
      ) : (
        v && !v.error && <div className="dim small">{t('pr.noBody')}</div>
      )}
      <section>
        <h4>{t('pr.gitStatus')}</h4>
        <div className="pr-line">
          <span className={prRole(pr)}>
            <Icon
              name={ps === 'merged' ? 'pullRequest' : ps === 'draft' ? 'circle' : 'check'}
              size={14}
            />
          </span>
          <span className="grow">{t(`pr.line.${ps}`)}</span>
          {ps === 'draft' && !pr.crossRepo && (
            <button
              className="sm"
              onClick={ready}
            >
              {t('pr.ready')}
            </button>
          )}
          {ps === 'open' && canSquash(client.hosts().find((h) => h.name === host)?.version) && (
            <button
              className="sm"
              disabled={pr.mergeable === 'conflict'}
              title={pr.mergeable === 'conflict' ? t('pr.merge.conflict') : undefined}
              onClick={merge}
            >
              <Icon
                name="gitMerge"
                size={12}
              />
              {t('pr.squash')}
            </button>
          )}
        </div>
        <div className="chips small">
          {pr.review && (
            <span className={`badge ${REVIEW_ROLE[pr.review]}`}>
              {pr.review === 'changes' && (
                <Icon
                  name="circleX"
                  size={11}
                />
              )}
              {t(`pr.review.${pr.review}`)}
            </span>
          )}
          {pr.state === 'open' && (
            <span className={`badge ${pr.mergeable === 'clean' ? 'ok' : pr.mergeable === 'conflict' ? 'err' : ''}`}>
              {pr.mergeable === 'conflict' && (
                <Icon
                  name="x"
                  size={11}
                />
              )}
              {t(`pr.merge.${pr.mergeable}`)}
            </span>
          )}
        </div>
        {pr.state === 'merged' && ws.mode === 'worktree' && !ws.archivedAt && (
          <div className="banner">
            {t('pr.merged')} <button onClick={archive}>{t('cmd.archive')}</button>
          </div>
        )}
      </section>
      <section>
        <h4 className="pr-h">
          {t('pr.checks')}
          <span className="grow" />
          <IconButton
            icon="refresh"
            label={t('common.refresh')}
            onClick={() => setFresh((n) => n + 1)}
          />
        </h4>
        {!v ? (
          !err && <div className="dim small">{t('common.loading')}</div>
        ) : !checks.length ? (
          <div className="dim small">{t('pr.noChecks')}</div>
        ) : (
          <div className="checks">
            {checks.map((c, i) => {
              const icon = STATE_ICON[c.state],
                timing = checkTiming(c)
              return (
                <Fragment key={i}>
                  <div
                    className={`row check${c.url ? '' : ' off'}`}
                    role={c.url ? 'link' : undefined}
                    tabIndex={c.url ? 0 : -1}
                    title={c.url ? t('pr.openCheck') : undefined}
                    onClick={() => c.url && links.git(c.url, host)}
                    onKeyDown={(e) => e.key === 'Enter' && c.url && links.git(c.url, host)}
                  >
                    <span className={`state ${CHECK_ROLE[c.state]}`}>
                      {icon === 'spin' ? (
                        <span className="spin" />
                      ) : (
                        <Icon
                          name={icon}
                          size={14}
                        />
                      )}
                    </span>
                    <span className="name trunc">{c.name}</span>
                    <span className="dim small">
                      {c.state === 'skipped' ? t('pr.skipped') : timing && <Elapsed {...timing} />}
                    </span>
                  </div>
                  {c.state === 'fail' && fix && (
                    <div className="pr-line check-note">
                      <button
                        className="sm"
                        disabled={sending !== null}
                        onClick={() => sendCheck(c)}
                      >
                        {t('pr.sendToAgent')}
                      </button>
                    </div>
                  )}
                </Fragment>
              )
            })}
          </div>
        )}
      </section>
      {stack && (
        <section className="pr-stack">
          <h4>{t('pr.stack')}</h4>
          <div className="dim small">{t('pr.stackNote')}</div>
          <div className="stack-trunk dim small mono">{stack[0]!.base}</div>
          {stack.map((p) => {
            const here = p.number === pr.number
            const other = here ? undefined : holder(p)
            const off = !here && !other && (p.state !== 'open' || !switchTo)
            return (
              <div
                key={p.number}
                role="button"
                tabIndex={off || here ? -1 : 0}
                aria-disabled={off}
                aria-current={here || undefined}
                className={`row stack-row${here ? ' sel' : ''}${off ? ' off' : ''}`}
                title={off && p.state !== 'open' ? t('pr.mergedRow', { n: p.number }) : p.head}
                onClick={() => (here || off ? undefined : other ? jump(other) : switchTo?.(p))}
                onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), e.currentTarget.click())}
              >
                <PrBadge pr={p} />
                <span className="name trunc">{p.title}</span>
                <span className="dim small">
                  {here ? t('pr.here') : other ? t('pr.inWs', { name: wsLabel(other) }) : p.head}
                </span>
              </div>
            )
          })}
        </section>
      )}
    </div>
  )
}

// Stack position, the PR's number (opens it on GitHub), its state, and Ready for review for a draft. No PR: the branch,
// so the tabs under it never move.
export function PrHead({
  host,
  pr,
  stack,
  ready,
  branch,
}: {
  host: string
  pr?: PullRequest
  stack: PullRequest[] | null
  ready: () => void
  branch?: string | null
}) {
  if (!pr)
    return (
      <div className="panel-head">
        <span className="name dim mono trunc">{branch}</span>
      </div>
    )
  const ps = prState(pr)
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
        title={t('pr.openOnGh')}
        onClick={() => links.git(pr.url, host)}
      >
        #{pr.number}
        <Icon
          name="arrowUpRight"
          size={12}
        />
      </button>
      <b className="name trunc">{t(`pr.head.${ps}`)}</b>
      {ps === 'draft' && !pr.crossRepo && (
        <button
          className="sm ready"
          onClick={ready}
        >
          <Icon
            name="pullRequest"
            size={14}
          />
          {t('pr.ready')}
        </button>
      )}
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
