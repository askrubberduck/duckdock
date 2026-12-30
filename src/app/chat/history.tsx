/** @jsxImportSource react */
// The history: the workspace's agent conversations no live chat holds (a removed or archived chat's too), asked on
// open, one call per agent, each list shown as it comes (codex's takes seconds); one picked comes back as a chat
// (session.import into this workspace; an archived one is restored). The main bar's icon; label: the sidebar's row under
// a chats-layout project's chats (its folder workspace).
import { useRef, useState } from 'react'

import { ago } from '../../client/format.ts'
import { run } from '../../client/notices.ts'
import { state } from '../../client/store.ts'
import { t } from '../../i18n/index.ts'
import { AGENTS, type Result, type Session, type WorkspaceId } from '../../protocol.ts'
import type { WsClient } from '../app-types.ts'
import { Icon } from '../ui/icons.tsx'
import { MenuButton, type MenuItems } from '../ui/menu.tsx'

type Past = Result<'workspace.history'>[number]

export function ChatHistory({
  call,
  host,
  ws,
  done,
  label,
}: {
  call: WsClient['call']
  host: string
  ws: WorkspaceId
  done: (s: Session) => void
  label?: string
}) {
  const [list, setList] = useState<Past[]>([])
  const [waiting, setWaiting] = useState(0)
  const opened = useRef(0) // an earlier open's answers are dropped
  const load = () => {
    const n = ++opened.current
    setList([])
    setWaiting(AGENTS.length)
    for (const agent of AGENTS)
      void run(
        call(host, 'workspace.history', { id: ws, agent })
          .then((xs) => n === opened.current && setList((l) => [...l, ...xs].sort((a, b) => b.at - a.at)))
          .finally(() => n === opened.current && setWaiting((w) => w - 1)),
      )
  }
  // its archived chat moved to another host
  const movedTo = (x: Past) => {
    const to = state.hosts
      .find((h) => h.name === host)
      ?.sessions.find((s) => s.agentSessionId === x.agentSessionId)?.movedTo
    return to && t('move.movedTo', { host: to.host })
  }
  // the human's own chat has no kind word
  const rows: MenuItems = list.map((x) => ({
    label: x.title.replace(/\s+/g, ' ').trim() || x.agentSessionId,
    aside: [x.kind !== 'chat' && t(`history.kind.${x.kind}`), movedTo(x), x.agent, ago(Date.now() - x.at)]
      .filter(Boolean)
      .join(' · '),
    act: () =>
      void run(
        call(host, 'session.import', { agent: x.agent, agentSessionId: x.agentSessionId, workspace: ws }).then(done),
      ),
  }))
  const items: MenuItems = waiting
    ? [...rows, { label: t('history.loading'), disabled: true }]
    : rows.length
      ? rows
      : [{ label: t('history.none'), disabled: true }]
  return (
    <MenuButton
      className={label ? 'proj-hist' : 'icon-btn'}
      label={label ? undefined : t('history.title')}
      right={!!label}
      onOpen={load}
      items={() => items}
    >
      <Icon
        name="history"
        size={label ? 12 : undefined}
      />
      {label}
    </MenuButton>
  )
}
