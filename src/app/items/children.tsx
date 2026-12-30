/** @jsxImportSource react */
// The children chip's list (children.tsx): Archive finished, then the chat's children by group (client/chat/child-list.ts).
// A row opens its child beside the chat; its tab button or a ⌘-click opens it in a tab. A subchat or a checker archives; a subagent
// shows in the chat, goes on in a subchat or hides; a background one stops. Then a new subchat.
import { CHILD_GROUP, type ChildRow, type childList } from '../../client/chat/child-list.ts'
import { childRow } from '../../client/look.ts'
import { t } from '../../i18n/index.ts'
import { canSubchat, type BgTask, type Session } from '../../protocol.ts'
import { kbd, MOD } from '../keys.ts'
import { Elapsed } from '../ui/elapsed.tsx'
import type { MenuItems } from '../ui/menu.tsx'
import { IconButton } from '../ui/ui.tsx'

// archiving: Archive finished's progress, while it runs
type ChildMenuModel = { chat: Session; list: ReturnType<typeof childList>; archiving?: { n: number; all: number } }
type ChildMenuActions = {
  archiveDone: (rows: ChildRow[]) => void
  hide: (id: string) => void
  open: (r: ChildRow) => void
  tab: (r: ChildRow) => void
  archive: (s: Session) => void
  show: (call: string) => void
  cont: (a: BgTask) => void
  stop: (a: BgTask) => void
  create: () => void
}

export function childMenu({ chat, list, archiving }: ChildMenuModel, a: ChildMenuActions): MenuItems {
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
      title: opens ? t('sub.tabClick', { mod: MOD }) : undefined,
      alt: () => a.tab(r),
      end: (
        <span className="mi-acts">
          {opens && btn('panelRight', t('sub.tab'), () => a.tab(r))}
          {r.kind === 'agent'
            ? [
                r.call && btn('messageSquare', t('sub.show'), () => a.show(r.call!)),
                r.task && canSubchat(chat) && btn('gitBranch', t('sub.continue'), () => a.cont(r.task!)),
                r.task?.status === 'running' && btn('stop', t('tasks.stop'), () => a.stop(r.task!)),
                btn('x', t('sub.hide'), () => a.hide(r.id)),
              ]
            : btn('archive', t('sub.archive'), () => a.archive(r.s))}
        </span>
      ),
    }
  }
  const done = list.done
  return [
    ...(done.length || archiving
      ? [
          {
            label: archiving ? t('sub.archiving', archiving) : t('sub.archiveDone'),
            disabled: !!archiving,
            keep: true,
            act: () => a.archiveDone(done),
          },
          null,
        ]
      : []),
    ...list.groups.flatMap((g) => [{ label: t(CHILD_GROUP[g.kind]), disabled: true }, ...g.rows.map(row), null]),
    ...(chat.talk ? [] : [{ label: t('sub.new'), kbd: kbd('K'), disabled: !canSubchat(chat), act: a.create }]),
  ]
}
