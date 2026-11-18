/** @jsxImportSource react */
// The tab row's history: the workspace's agent conversations no chat holds (a removed chat's too), asked on open;
// one picked comes back as a chat (session.import into this workspace).
import { useState } from 'react'

import { ago } from '../client/store.ts'
import { t } from '../i18n/index.ts'
import type { ChatKind, Result, Session, WorkspaceId } from '../protocol.ts'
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
  const [list, setList] = useState<Past[] | null>(null)
  const open = (r: DOMRect) => (
    setAt(r),
    setList(null),
    call(host, 'workspace.history', { id: ws }).then(setList, (e) => (setAt(null), run(Promise.reject(e))))
  )
  const items: MenuItems = !list
    ? [{ label: t('history.loading'), disabled: true }]
    : !list.length
      ? [{ label: t('history.none'), disabled: true }]
      : list.map((x) => ({
          label: x.title.replace(/\s+/g, ' ').trim() || x.agentSessionId,
          glyph: (
            <span className={`hist-kind ${x.kind}`}>
              <Icon name={KIND_ICON[x.kind]} />
            </span>
          ),
          note: (
            <>
              <span className={`hist-kind ${x.kind}`}>{t(`history.kind.${x.kind}`)}</span>
              {` · ${x.agent} · ${ago(Date.now() - x.at)}`}
            </>
          ),
          act: () =>
            void run(
              call(host, 'session.import', { agent: x.agent, agentSessionId: x.agentSessionId, workspace: ws }).then(
                done,
              ),
            ),
        }))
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
