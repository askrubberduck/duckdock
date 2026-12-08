/** @jsxImportSource react */
// The children chip's list (children.tsx): the chat's children by group (client/child-list.ts). A row opens its child
// beside the chat; ↗ or a ⌘-click opens it in a tab. A subchat or a checker archives; a subagent shows in the chat or
// goes on in a subchat; a background one stops. Then a new subchat.
import { CHILD_GROUP, type ChildRow, type childList } from '../../client/child-list.ts'
import { childRow } from '../../client/look.ts'
import { t } from '../../i18n/index.ts'
import { canSubchat, type BgTask, type Session } from '../../protocol.ts'
import { kbd } from '../keys.ts'
import { Elapsed } from '../ui/elapsed.tsx'
import type { MenuItems } from '../ui/menu.tsx'
import { IconButton } from '../ui/ui.tsx'

type ChildMenuModel = { chat: Session; list: ReturnType<typeof childList> }
type ChildMenuActions = {
  open: (r: ChildRow) => void
  tab: (r: ChildRow) => void
  archive: (s: Session) => void
  show: (call: string) => void
  cont: (a: BgTask) => void
  stop: (a: BgTask) => void
  create: () => void
}

export function childMenu({ chat, list }: ChildMenuModel, a: ChildMenuActions): MenuItems {
  const row = (r: ChildRow) => {
    const { label, note } = childRow(r, chat),
      opens = r.kind !== 'agent' || !!r.call // a subagent's pane is its call's steps
    const btn = (icon: Parameters<typeof IconButton>[0]['icon'], name: string, act: () => void) => (
      <IconButton
        key={icon}
        icon={icon}
        label={name}
        onClick={act}
      />
    )
    return {
      label,
      note:
        r.kind === 'agent' && (r.state === 'running' || r.endedAt) ? (
          <>
            {note} ·{' '}
            <Elapsed
              from={r.at}
              to={r.endedAt}
            />
          </>
        ) : (
          note
        ),
      disabled: !opens,
      act: () => a.open(r),
      alt: () => a.tab(r),
      end: (
        <span className="mi-acts">
          {opens && btn('arrowUpRight', t('sub.tab'), () => a.tab(r))}
          {r.kind === 'agent'
            ? [
                r.call && btn('messageSquare', t('sub.show'), () => a.show(r.call!)),
                r.task && canSubchat(chat) && btn('gitBranch', t('sub.continue'), () => a.cont(r.task!)),
                r.task?.status === 'running' && btn('stop', t('tasks.stop'), () => a.stop(r.task!)),
              ]
            : btn('archive', t('sub.archive'), () => a.archive(r.s))}
        </span>
      ),
    }
  }
  return [
    ...list.groups.flatMap((g) => [{ label: t(CHILD_GROUP[g.kind]), disabled: true }, ...g.rows.map(row), null]),
    { label: t('sub.new'), kbd: kbd('K'), disabled: !canSubchat(chat), act: a.create },
  ]
}
