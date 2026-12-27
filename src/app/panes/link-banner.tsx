/** @jsxImportSource react */
// The page's own connection is lost: whether it is tried now, or the machine did not answer. Shown while it is down.
import { useEffect, useState, useSyncExternalStore } from 'react'

import { t } from '../../i18n/index.ts'
import type { WsClient } from '../app-types.ts'
import { isRemote } from '../tauri.ts'

const QUIET_MS = 1000 // a phone that woke is mostly back sooner

export function LinkBanner({ client }: { client: Pick<WsClient, 'link' | 'reconnect'> }) {
  const away = useSyncExternalStore(client.link.on, client.link.state) === 'away'
  const [late, setLate] = useState(!isRemote)
  useEffect(() => {
    const tm = setTimeout(setLate, QUIET_MS, true)
    return () => clearTimeout(tm)
  }, [])
  if (!late) return null
  return (
    <div
      className="banner warn flat"
      role="status"
    >
      {isRemote && !away && <span className="spin" />}
      <span className="grow">{t(!isRemote ? 'bar.disconnected' : away ? 'link.away' : 'link.again')}</span>
      {isRemote && away && (
        <button
          className="btn sm"
          onClick={() => void client.reconnect()}
        >
          {t('pair.retry')}
        </button>
      )}
    </div>
  )
}
