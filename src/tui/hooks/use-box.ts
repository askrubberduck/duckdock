import { useEffect, useState } from 'react'

import { boxesNow, boxPickName, withBox, type BoxesNow, type BoxPick } from '../../client/box.ts'
import { notify } from '../../client/notices.ts'
import { selectedRow, state } from '../../client/store.ts'
import { msg, type Client } from '../../client/types.ts'
import { t } from '../../i18n/index.ts'
import { type Nav } from './use-nav.ts'

// /run: where the open chat runs its commands. Its popup reads each host's containers as it opens, and closes once the
// choice of a host holds. A failed one leaves the choice as it was.
export function useBox({ call, cur, pop, setPop }: Pick<Nav, 'cur' | 'pop' | 'setPop'> & { call: Client['call'] }) {
  const [now, setNow] = useState<BoxesNow>({})
  const [going, setGoing] = useState<Record<string, BoxPick | undefined>>({}) // by chat
  const open = pop?.k === 'menu' && pop.kind === 'box'
  useEffect(() => void (open && boxesNow(call, state.hosts, undefined, setNow)), [open])
  const pick: BoxPick = { to: cur?.session.box?.host, sandbox: cur?.session.box?.sandbox }
  const busy = cur ? going[cur.key] : undefined
  const set = (next: BoxPick, close?: boolean) => {
    if (!cur || busy) return
    const { key } = cur,
      host = cur.host.name,
      session = cur.session.id
    setGoing((x) => ({ ...x, [key]: next }))
    withBox(call, host, next, (box) => call(host, 'session.configure', { session, box }))
      .then(
        () => close && selectedRow()?.key === key && setPop((m) => (m?.k === 'menu' && m.kind === 'box' ? null : m)),
        (e) =>
          void notify(
            t('box.failed', { host: boxPickName(next, host), error: msg(e), now: boxPickName(pick, host) }),
            'error',
          ),
      )
      .finally(() => setGoing((x) => ({ ...x, [key]: undefined })))
  }
  return { now, busy, pick, set }
}
export type Box = ReturnType<typeof useBox>
