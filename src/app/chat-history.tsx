/** @jsxImportSource react */
// The history: the workspace's agent conversations no live chat holds (a removed or archived chat's too), asked on
// open, one call per agent, each list shown as it comes (codex's takes seconds); one picked comes back as a chat
// (session.import into this workspace; an archived one is restored). The tab row's icon; label: the sidebar's row under
// a chats-layout project's chats (its folder workspace).
import { useRef, useState } from 'react'

import { ago, run } from '../client/store.ts'
import { t } from '../i18n/index.ts'
import { AGENTS, type Result, type Session, type WorkspaceId } from '../protocol.ts'
import type { WsClient } from './app-types.ts'
import { Icon } from './ui/icons.tsx'
import { Menu, type MenuItems } from './ui/menu.tsx'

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
  const [at, setAt] = useState<DOMRect | null>(null)
  const [list, setList] = useState<Past[]>([])
  const [waiting, setWaiting] = useState(0)
  const opened = useRef(0) // an earlier open's answers are dropped
  const open = (r: DOMRect) => {
    const n = ++opened.current
    setAt(r)
    setList([])
    setWaiting(AGENTS.length)
    for (const agent of AGENTS)
      void run(
        call(host, 'workspace.history', { id: ws, agent })
          .then((xs) => n === opened.current && setList((l) => [...l, ...xs].sort((a, b) => b.at - a.at)))
          .finally(() => n === opened.current && setWaiting((w) => w - 1)),
      )
  }
  // the human's own chat has no kind word
  const rows: MenuItems = list.map((x) => ({
    label: x.title.replace(/\s+/g, ' ').trim() || x.agentSessionId,
    aside: [x.kind !== 'chat' && t(`history.kind.${x.kind}`), x.agent, ago(Date.now() - x.at)]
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
    <>
      <button
        className={label ? 'proj-hist' : 'new-chat history'}
        aria-label={label ? undefined : t('history.title')}
        title={label ? undefined : t('history.title')}
        aria-haspopup="menu"
        aria-expanded={!!at}
        onMouseDown={(e) => e.preventDefault()}
        onClick={(e) => (at ? setAt(null) : open(e.currentTarget.getBoundingClientRect()))}
      >
        <Icon
          name="history"
          size={label ? 12 : undefined}
        />
        {label}
      </button>
      {at && (
        <Menu
          anchor={at}
          items={items}
          close={() => setAt(null)}
          right={!!label}
        />
      )}
    </>
  )
}
