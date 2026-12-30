/** @jsxImportSource react */
// A released chat's body: its agent's own TUI (client/agents/native.ts) in the chat's place. Back to chat takes the chat back,
// and hostd ends that TUI; the agent's own exit does the same. A dropped connection leaves it running: Reconnect
// attaches again.
import { useEffect, useRef, useState } from 'react'

import { nativeArgv, nativeEnded } from '../../client/agents/native.ts'
import { agentName } from '../../client/look.ts'
import { clear, notify } from '../../client/notices.ts'
import { t } from '../../i18n/index.ts'
import type { Row, WsClient } from '../app-types.ts'
import { kbd } from '../keys.ts'
import { Term } from '../term/term.tsx'

export function NativePane({
  row,
  client,
  active,
  back,
}: {
  row: Row
  client: WsClient
  active: boolean
  back: () => void
}) {
  const host = row.host.name,
    s = row.session,
    agent = agentName(s.agent)
  const [argv, setArgv] = useState<string[] | null>(null)
  const [dropped, setDropped] = useState(false)
  const [attach, setAttach] = useState(0) // each Reconnect: a new attach
  const live = useRef(true)
  useEffect(() => {
    live.current = true
    nativeArgv(client.call, host, s, () => live.current).then(
      (a) => (clear(`native:${host}/${s.id}`), live.current && setArgv(a)),
      (e: unknown) => void notify(e, 'error', { cause: `native:${host}/${s.id}` }),
    )
    return () => void (live.current = false)
  }, [host, s.id])
  // Unmounted, the chat is back already: a late reclaim here would end the next native view.
  const ended = (code: number) =>
    live.current
    && void nativeEnded(client.call, host, s.id, code, () => live.current).then(
      (gone) => !gone && live.current && setDropped(true),
      (e: unknown) => void notify(e, 'error', { cause: `native:${host}/${s.id}` }),
    )
  return (
    <>
      <div className="banner flat">
        <span className="grow">{t(dropped ? 'native.dropped' : 'native.on', { agent })}</span>
        {dropped && (
          <button
            className="btn sm"
            onClick={() => (setDropped(false), setAttach((n) => n + 1))}
          >
            {t('menu.reconnect')}
          </button>
        )}
        <button
          className="btn sm"
          title={`${t('cmd.backToChat')} ${kbd('o')}`}
          onClick={back}
        >
          {t('cmd.backToChat')}
        </button>
      </div>
      {argv && !dropped && (
        <Term
          key={attach}
          client={client}
          host={host}
          argv={argv}
          active={active}
          onExit={ended}
        />
      )}
    </>
  )
}
