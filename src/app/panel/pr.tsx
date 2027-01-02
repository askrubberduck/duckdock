/** @jsxImportSource react */
// The panel's head: the workspace's PR in one row, over every tab. The main area's PR tab is pr/full.tsx, their shared
// parts pr/parts.tsx.
import { forgeName, holdWords } from '../../client/prs/prs.ts'
import { syncDue, syncKey, syncOn } from '../../client/prs/stack-sync.ts'
import { t } from '../../i18n/index.ts'
import type { PullRequest, Workspace, WorkspaceStatus } from '../../protocol.ts'
import { links } from '../chat/markdown.tsx'
import { PrAction, prMain, prVerdict, type PrActs } from '../pr/parts.tsx'
import { holdRole, RebaseBanner, StackChip } from '../pr/stack.tsx'
import { copy } from '../tauri.ts'
import { Icon } from '../ui/icons.tsx'
import { MenuButton } from '../ui/menu.tsx'
import { SplitAction } from '../ui/ui.tsx'

// The PR in one row (pr-panel.html): its number (opens its tab; the arrow: the forge) and the verdict in words at the
// left, the main action and ⋯ at the right. ⋯: the forge, refresh, a stack's sync. A stack: its chip before the number
// (pr/stack.tsx), and a layer below that holds its merge gives the words. failed: how many checks failed. No PR: the
// branch, so the tabs under it never move.
export function PrHead({
  host,
  ws,
  pr,
  failed,
  stack,
  st,
  others,
  branch,
  acts,
}: {
  host: string
  ws: Workspace
  pr?: PullRequest
  failed: number
  stack: PullRequest[] | null
  st?: WorkspaceStatus | null // the workspace's: a stack's rebase under way has its banner here
  others: Workspace[]
  branch?: string | null
  acts: PrActs
}) {
  if (!pr)
    return (
      <div className="topbar chrome">
        {branch ? (
          <button
            type="button"
            className="btn ghost sm mono trunc"
            title={t('ports.copy')}
            onClick={() => copy(branch)}
          >
            {branch}
          </button>
        ) : null}
      </div>
    )
  const m = prMain(pr, ws, stack),
    [, own, ownWords] = prVerdict(pr, failed),
    role = m.hold ? holdRole(m.hold) : own,
    words = m.hold ? holdWords(m.hold) : ownWords,
    openGh = (p: PullRequest) => links.git(p.url, host)
  return (
    <>
      <div
        className="topbar chrome"
        data-tone={role}
      >
        <span className="hstack gap-2 grow">
          {stack ? (
            <StackChip
              key={pr.stack?.number ?? stack[0]!.number} // another stack: its popover closes
              host={host}
              ws={ws}
              pr={pr}
              stack={stack}
              st={st}
              others={others}
              acts={acts}
              own
            />
          ) : null}
          <SplitAction
            title={`${pr.title} · ${t('pr.openPr')}`}
            onClick={() => acts.openPr(pr.number)}
            extTitle={t('pr.openOnGh', { forge: forgeName(pr) })}
            onExternal={() => openGh(pr)}
          >
            <span className={`dot ${role}`} />#{pr.number}
          </SplitAction>
          <span
            className="xs trunc"
            title={words}
          >
            {words}
          </span>
        </span>
        <PrAction
          pr={pr}
          m={m}
          acts={acts}
        />
        <MenuButton
          className="icon-btn"
          label={t('menu.more')}
          items={() => [
            ...(stack && syncDue(stack) && !syncOn(syncKey(host, stack))
              ? [{ label: `${t('pr.sync')}…`, act: () => acts.syncStack(stack, others) }, null]
              : []),
            { label: t('pr.openOnGh', { forge: forgeName(pr) }), act: () => openGh(pr) },
            { label: t('pr.refresh'), act: acts.refresh },
          ]}
        >
          <Icon name="more" />
        </MenuButton>
      </div>
      {stack && st?.op === 'rebase' ? (
        <RebaseBanner
          pr={pr}
          stack={stack}
          st={st}
          acts={acts}
        />
      ) : null}
    </>
  )
}
