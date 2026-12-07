/** @jsxImportSource react */
// The panel's head: the workspace's PR in one row, over every tab. The main area's PR tab is pr-full.tsx, their shared
// parts pr-parts.tsx.
import { forgeName } from '../client/prs.ts'
import { t } from '../i18n/index.ts'
import type { PullRequest, Workspace } from '../protocol.ts'
import { stackItems } from './items/pr.ts'
import { links } from './markdown.tsx'
import { PrAction, prMain, prVerdict, Spin, type PrActs } from './pr-parts.tsx'
import { Icon } from './ui/icons.tsx'
import { MenuButton } from './ui/menu.tsx'
import { IconButton } from './ui/ui.tsx'

// The stack's menu, the PR's number (opens its tab), GitHub, the verdict (its role tints the row) and the main action.
// sum, failed: the checks' (viewSum). No PR: the branch, so the tabs under it never move.
export function PrHead({
  host,
  ws,
  pr,
  sum,
  failed,
  stack,
  others,
  branch,
  acts,
}: {
  host: string
  ws: Workspace
  pr?: PullRequest
  sum: PullRequest['checks']
  failed: number
  stack: PullRequest[] | null
  others: Workspace[]
  branch?: string | null
  acts: PrActs
}) {
  if (!pr)
    return (
      <div className="panel-head">
        <span className="name dim mono trunc">{branch}</span>
      </div>
    )
  const m = prMain({ ...pr, checks: sum }, ws),
    [icon, role, words] = prVerdict(pr, sum, failed)
  const pos = stack && { i: stack.findIndex((p) => p.number === pr.number) + 1, n: stack.length }
  return (
    <div
      className="panel-head"
      data-tone={role}
    >
      {stack && pos && (
        <MenuButton
          key={stack.map((p) => p.number).join()} // the stack moved: an open menu closes, its rows are other PRs
          className="sm pr-num"
          label={t('pr.stackOf', pos)}
          first
          items={() => stackItems({ pr, stack, ws, others }, { ...acts, openGh: (p) => links.git(p.url, host) })}
        >
          <Icon
            name="layers"
            size={12}
          />
          {pos.i}/{pos.n}
          <Icon
            name="chevronDown"
            size={12}
          />
        </MenuButton>
      )}
      <button
        className="sm pr-num"
        title={`${pr.title} · ${t('pr.openPr')}`}
        onClick={() => acts.openPr(pr.number)}
      >
        #{pr.number}
      </button>
      <IconButton
        icon="arrowUpRight"
        label={t('pr.openOnGh', { forge: forgeName(pr) })}
        onClick={() => links.git(pr.url, host)}
      />
      <span
        className={`pr-ic ${role}`}
        title={words}
      >
        {icon === 'spin' ? (
          <Spin />
        ) : (
          <Icon
            name={icon}
            size={14}
          />
        )}
      </span>
      <b
        className="name trunc"
        title={words}
      >
        {words}
      </b>
      <PrAction
        pr={pr}
        m={m}
        sum={sum}
        acts={acts}
      />
    </div>
  )
}
