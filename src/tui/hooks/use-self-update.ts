import { useEffect, useRef, useState } from 'react'

import { pollSelfUpdate, selfUpdate } from '../../client/self-update.ts'
import { notify } from '../../client/store.ts'
import { type SelfUpdate } from '../../client/types.ts'
import { t } from '../../i18n/index.ts'
import { VERSION } from '../../protocol.ts'

// A newer duckdock (client/self-update.ts): asked at start and each 6 h, a version told once; check: asked now, by
// hand, which always says what it found.
export function useSelfUpdate() {
  const [update, setUpdate] = useState<SelfUpdate | null>(null)
  const told = useRef('')
  const found = (u: SelfUpdate | null) => {
    setUpdate(u)
    if (u && u.latest !== told.current)
      ((told.current = u.latest), notify(t('tui.selfUpdate.found', { version: u.latest })))
  }
  useEffect(() => void pollSelfUpdate((ms, f) => setInterval(f, ms), found), [])
  const check = () =>
    selfUpdate().then((u) => {
      found(u)
      if (!u) notify(t('selfUpdate.none', { version: VERSION }))
    })
  return { update, check }
}
export type SelfUpdates = ReturnType<typeof useSelfUpdate>
