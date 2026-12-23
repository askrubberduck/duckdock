/** @jsxImportSource react */
// A task (Workspace.mode "task") in the sidebar and the panel: its PRs' sum, its repositories, and the way to one's own
// panel (its changes, PR, pull and push) and back.
import { prWords } from '../client/look.ts'
import { setupText } from '../client/store.ts'
import { checksSum, type mergedSum, type TaskRepo } from '../client/task-folder.ts'
import { t } from '../i18n/index.ts'
import { DOT, PrBadge, Spin } from './pr-parts.tsx'
import { Icon } from './ui/icons.tsx'
import { Stat } from './ui/ui.tsx'

// trees: its repositories; at: the one the panel shows (undefined: their list); pick: show one, or the list again.
export type TaskPanel = { trees: TaskRepo[]; at?: TaskRepo; pick: (x: TaskRepo | null) => void }

export const TaskBadge = ({ x }: { x: NonNullable<ReturnType<typeof mergedSum>> }) => (
  <span className={`badge pr-badge ${x.role}`}>{x.text}</span>
)

// The panel's head over the list: the branch the repositories share, how many have a PR, and their checks.
export function TaskHead({ trees }: Pick<TaskPanel, 'trees'>) {
  const { prs, checks } = checksSum(trees)
  return (
    <div className="topbar chrome">
      <span className="xs muted mono trunc grow">{trees[0]?.w.branch}</span>
      <span className="xs flex-none">{prs}</span>
      {checks && (
        <span className="xs muted hstack gap-2 flex-none">
          <span className={`dot ${DOT[checks.role] ?? 'hollow'}`} />
          {checks.text}
        </span>
      )}
    </div>
  )
}

// Over one repository's own head.
export const TaskBack = ({ at, pick }: { at: TaskRepo; pick: TaskPanel['pick'] }) => (
  <div className="topbar chrome">
    <button
      type="button"
      className="btn ghost sm"
      onClick={() => pick(null)}
    >
      <Icon
        name="arrowLeft"
        size={12}
      />
      {t('task.back')}
    </button>
    <span className="mono xs trunc">{at.path}</span>
  </div>
)

export const TaskRepos = ({ trees, pick }: Pick<TaskPanel, 'trees' | 'pick'>) => (
  <div className="task-repos">
    {trees.map((x) => {
      const { diff: d, setup } = x.w
      return (
        <button
          key={x.w.id}
          type="button"
          className="task-repo"
          onClick={() => pick(x)}
        >
          <Icon
            name="chevronRight"
            size={12}
          />
          <span className="mono trunc">{x.path}</span>
          {d && (d.added || d.removed) ? (
            <Stat
              className="meta"
              add={d.added}
              del={d.removed}
            />
          ) : (
            <span />
          )}
          <span className="task-repo-pr xs muted">
            {x.pr ? (
              <>
                <PrBadge pr={x.pr} />
                <span className="trunc">{prWords(x.pr)}</span>
              </>
            ) : (
              t('task.noPr')
            )}
            {setup?.state === 'failed' && <span className="err">{setupText(setup)}</span>}
            {setup?.state === 'running' && (
              <span title={`${t('dock.setup')}: ${setupText(setup)}`}>
                <Spin />
              </span>
            )}
          </span>
        </button>
      )
    })}
  </div>
)
