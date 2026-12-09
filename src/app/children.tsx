/** @jsxImportSource react */
// The open chat's children chip, over its composer beside what runs: what waits for the human, failed or works (none
// of them: how many children), and their list on a click (items/children.tsx). No children: no chip.
import { useMemo, useState } from 'react'

import { childList, type ChildRow } from '../client/child-list.ts'
import { childChip } from '../client/look.ts'
import { hideSubs, useHidden } from '../client/scope.ts'
import { key } from '../client/store.ts'
import type { HostState } from '../client/types.ts'
import { t } from '../i18n/index.ts'
import type { BgTask, Session, SessionEvent } from '../protocol.ts'
import type { Child } from './hooks/panes-area.ts'
import { childMenu } from './items/children.tsx'
import { lab } from './models.tsx'
import { prefs } from './prefs.ts'
import { MenuButton } from './ui/menu.tsx'

// open: beside the chat; tab: in a tab of its own; archiveDone: Archive finished, step told how many chats are archived
export type ChildActs = {
  open: (c: Child) => void
  tab: (c: Child) => void
  archive: (s: Session) => void
  archiveDone: (rows: ChildRow[], step: (n: number) => void) => Promise<unknown>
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
  const k = key(host.name, chat.id),
    hidden = useHidden(k),
    [archiving, setArchiving] = useState<{ n: number; all: number }>()
  const agents = prefs().subagents !== false,
    native = lab('subagents'),
    { sessions } = host
  // the composer renders on each key: the list waits for its inputs to change
  const list = useMemo(
    () => childList({ sessions }, chat, events, { agents, native: native ? { host: host.name } : undefined, hidden }),
    [sessions, chat, events, agents, native, host.name, hidden],
  )
  if (!list.groups.length && !archiving) return null
  // a subagent row without its call is off: it has no pane
  const of = (r: ChildRow): Child =>
    r.kind === 'agent' ? { parent: k, call: r.call ?? '' } : { sub: key(host.name, r.s.id) }
  // Archive finished: the list stays open with its progress while chats go
  const archiveDone = (rows: ChildRow[]) => {
    const all = rows.filter((r) => r.kind !== 'agent').length
    if (all) setArchiving({ n: 0, all })
    void acts.archiveDone(rows, (n) => setArchiving({ n, all })).finally(() => setArchiving(undefined))
  }
  return (
    <MenuButton
      className="chip"
      label={t('sub.list')}
      items={() =>
        childMenu(
          { chat, list, archiving },
          {
            ...acts,
            open: (r) => acts.open(of(r)),
            tab: (r) => acts.tab(of(r)),
            archiveDone,
            hide: (id) => hideSubs(k, [id]),
          },
        )
      }
    >
      ⑂ {archiving ? t('sub.archiving', archiving) : childChip(list)} ▾
    </MenuButton>
  )
}
