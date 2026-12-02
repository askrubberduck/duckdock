/** @jsxImportSource react */
// The PR in the panel's PR tab and its head; the main area's PR tab is pr-full.tsx, their shared parts pr-parts.tsx.
import { prRole, prState } from '../client/look.ts'
import type { Client } from '../client/types.ts'
import { t, tn } from '../i18n/index.ts'
import { checksSum, type PullRequest, type Workspace } from '../protocol.ts'
import { links, Markdown } from './markdown.tsx'
import { Checks } from './pr-checks.tsx'
import { prMain, prVerdict, Spin, StackMap, type PrActs, usePrView } from './pr-parts.tsx'
import { Err } from './settings-kit.tsx'
import { Icon } from './ui/icons.tsx'
import { IconButton } from './ui/ui.tsx'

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

// The PR in the panel: verdict and action, met conditions, checks, stack, the description's start.
export function PrView({
  client,
  host,
  ws,
  tick,
  pr,
  stack,
  others,
  acts,
}: {
  client: Client
  host: string
  ws: Workspace
  tick: number
  pr: PullRequest
  stack: PullRequest[] | null
  others: Workspace[]
  acts: PrActs
}) {
  const [v, err, again] = usePrView(client, host, ws.projectId, pr, tick, acts)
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
      client={client}
      host={host}
      project={ws.projectId}
      n={pr.number}
      checks={checks}
      acts={acts}
    />
  )
  const error = (
    <Err
      e={err || v?.error || ''}
      retry={again}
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
  const verdict = prVerdict(pr, m, sum, failed)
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
