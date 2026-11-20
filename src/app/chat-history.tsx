/** @jsxImportSource react */
// The tab row's history: the workspace's agent conversations no chat holds (a removed chat's too), asked on open,
// one call per agent, each list shown as it comes (codex's takes seconds); one picked comes back as a chat
// (session.import into this workspace).
import { useRef, useState } from 'react'

import { ago } from '../client/store.ts'
import { t } from '../i18n/index.ts'
import { AGENTS, type ChatKind, type Result, type Session, type WorkspaceId } from '../protocol.ts'
import { type Client, run } from './modals.tsx'
import { Icon, type IconName } from './ui/icons.tsx'
import { Menu, type MenuItems } from './ui/menu.tsx'

type Past = Result<'workspace.history'>[number]

const KIND_ICON: Record<ChatKind, IconName> = {
  chat: 'circle',
  builder: 'wrench',
  reviewer: 'eye',
  role: 'listChecks',
  product: 'sparkles',
}

export function ChatHistory({
  call,
  host,
  ws,
  done,
}: {
  call: Client['call']
  host: string
  ws: WorkspaceId
  done: (s: Session) => void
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
  const rows: MenuItems = list.map((x) => ({
    label: x.title.replace(/\s+/g, ' ').trim() || x.agentSessionId,
    glyph: (
      <span
        className="hist-kind"
        data-kind={x.kind}
      >
        <Icon name={KIND_ICON[x.kind]} />
      </span>
    ),
    note: (
      <>
        <span
          className="hist-kind"
          data-kind={x.kind}
        >
          {t(`history.kind.${x.kind}`)}
        </span>
        {` · ${x.agent} · ${ago(Date.now() - x.at)}`}
      </>
    ),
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
        className="new-chat history"
        aria-label={t('history.title')}
        title={t('history.title')}
        aria-haspopup="menu"
        aria-expanded={!!at}
        onMouseDown={(e) => e.preventDefault()}
        onClick={(e) => (at ? setAt(null) : open(e.currentTarget.getBoundingClientRect()))}
      >
        <Icon name="history" />
      </button>
      {at && (
        <Menu
          anchor={at}
          items={items}
          close={() => setAt(null)}
        />
      )}
    </>
  )
}
