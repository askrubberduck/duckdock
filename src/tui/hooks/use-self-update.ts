import { useEffect, useState } from 'react'

import { pollSelfUpdate, selfUpdate } from '../../client/installs/self-update.ts'
import { due } from '../../client/installs/update-offer.ts'
import { notify } from '../../client/notices.ts'
import { type SelfUpdate } from '../../client/types.ts'
import { t } from '../../i18n/index.ts'
import { VERSION } from '../../protocol.ts'
import { type Away } from './use-away.ts'

// A newer duckdock (client/installs/self-update.ts): asked at start and each 1 h, offered in the update box (screen/update.tsx);
// check: asked now, by hand, which always says what it found. The update waited for runs once no chat works.
export function useSelfUpdate({ selfUpdate: install, away }: Pick<Away, 'selfUpdate' | 'away'>) {
  const [update, setUpdate] = useState<SelfUpdate | null>(null)
  useEffect(() => void pollSelfUpdate((ms, f) => setInterval(f, ms), setUpdate), [])
  useEffect(() => {
    const v = update?.brew && !away ? due() : null // away: the human's terminal is another program's
    if (v && update?.brew) void install(v, update.brew)
  })
  const check = () =>
    selfUpdate().then((u) => {
      setUpdate(u)
      if (!u) notify(t('selfUpdate.none', { version: VERSION }))
    })
  return { update, check }
}
