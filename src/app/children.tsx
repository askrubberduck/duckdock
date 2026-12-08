/** @jsxImportSource react */
// The open chat's children chip, over its composer beside what runs: what waits for the human, failed or works (none
// of them: how many children), and their list on a click (items/children.tsx). No children: no chip.
import { childList, type ChildRow } from '../client/child-list.ts'
import { childChip } from '../client/look.ts'
import { key } from '../client/store.ts'
import type { HostState } from '../client/types.ts'
import { t } from '../i18n/index.ts'
import type { BgTask, Session, SessionEvent } from '../protocol.ts'
import type { Child } from './hooks/panes-area.ts'
import { childMenu } from './items/children.tsx'
import { lab } from './models.tsx'
import { prefs } from './prefs.ts'
import { MenuButton } from './ui/menu.tsx'

// open: beside the chat; tab: in a tab of its own
export type ChildActs = {
  open: (c: Child) => void
  tab: (c: Child) => void
  archive: (s: Session) => void
  show: (call: string) => void
  cont: (a: BgTask) => void
  stop: (a: BgTask) => void
  create: () => void
}

export function ChildrenChip({
  host,
  chat,
  events,
  acts,
}: {
  host: HostState
  chat: Session
  events: SessionEvent[]
  acts: ChildActs
}) {
  const list = childList(host, chat, events, {
    agents: prefs().subagents !== false,
    native: lab('subagents') ? { host: host.name } : undefined,
  })
  if (!list.groups.length) return null
  // a subagent row without its call is off: it has no pane
  const of = (r: ChildRow): Child =>
    r.kind === 'agent' ? { parent: key(host.name, chat.id), call: r.call ?? '' } : { sub: key(host.name, r.s.id) }
  return (
    <MenuButton
      className="chip"
      label={t('sub.list')}
      items={() => childMenu({ chat, list }, { ...acts, open: (r) => acts.open(of(r)), tab: (r) => acts.tab(of(r)) })}
    >
      ⑂ {childChip(list.count)} ▾
    </MenuButton>
  )
}
