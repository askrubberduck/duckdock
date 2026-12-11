/** @jsxImportSource react */
// The panel's head: the workspace's PR in one row, over every tab. The main area's PR tab is pr-full.tsx, their shared
// parts pr-parts.tsx.
import { forgeName } from '../client/prs.ts'
import { t } from '../i18n/index.ts'
import type { PullRequest, Workspace } from '../protocol.ts'
import { stackItems } from './items/pr.ts'
import { links } from './markdown.tsx'
import { PrAction, prMain, prVerdict, type PrActs } from './pr-parts.tsx'
import { Icon } from './ui/icons.tsx'
import { MenuButton } from './ui/menu.tsx'
import { SplitAction } from './ui/ui.tsx'

// The PR in one row (pr-panel.html): its number (opens its tab; the arrow: the forge) and the verdict in words at the
// left, the main action and ⋯ at the right. ⋯: the stack (when there is one), the forge, refresh. sum, failed: the
// checks' (viewSum). No PR: the branch, so the tabs under it never move.
const DOT: Partial<Record<string, string>> = { 'gh-success': 'ok', 'gh-attention': 'warn', 'gh-danger': 'err' }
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
        <span className="xs muted mono trunc">{branch}</span>
      </div>
    )
  const m = prMain({ ...pr, checks: sum }, ws),
    [, role, words] = prVerdict(pr, sum, failed),
    openGh = (p: PullRequest) => links.git(p.url, host)
  return (
    <div className="panel-head">
      <span className="panel-head-l">
        <SplitAction
          title={`${pr.title} · ${t('pr.openPr')}`}
          onClick={() => acts.openPr(pr.number)}
          extTitle={t('pr.openOnGh', { forge: forgeName(pr) })}
          onExternal={() => openGh(pr)}
        >
          <span className={`dot ${DOT[role] ?? 'hollow'}`} />#{pr.number}
        </SplitAction>
        <span
          className="xs muted trunc"
          title={words}
        >
          {words}
        </span>
      </span>
      <PrAction
        pr={pr}
        m={m}
        sum={sum}
        acts={acts}
      />
      <MenuButton
        key={stack?.map((p) => p.number).join()} // the stack moved: an open menu closes, its rows are other PRs
        className="icon-btn"
        label={
          stack
            ? t('pr.stackOf', { i: stack.findIndex((p) => p.number === pr.number) + 1, n: stack.length })
            : t('menu.more')
        }
        items={() => [
          ...(stack ? [...stackItems({ pr, stack, ws, others }, { ...acts, openGh }), null] : []),
          { label: t('pr.openOnGh', { forge: forgeName(pr) }), act: () => openGh(pr) },
          { label: t('pr.refresh'), act: acts.refresh },
        ]}
      >
        <Icon name="more" />
      </MenuButton>
    </div>
  )
}
