import { useEffect, useState } from 'react'

import { state } from '../../client/store.ts'
import type { Row } from '../app-types.ts'
import { isRemote } from '../tauri.ts'
import { useSlice } from './use-slice.ts'

const MAX_MS = 3000 // a slow host or chat shows the app as it is

// Whether the launch is over (ui.css .splash), once. A paired device's: the last open chat is restored (settled) and its
// messages are in. The desktop's: at once, its sidebar works before a slow host answers.
export function useReady(settled: boolean, cur: Row | undefined) {
  const [ready, setReady] = useState(!isRemote)
  useSlice(`chat:${ready ? '' : (cur?.key ?? '')}`)
  useEffect(() => {
    const tm = setTimeout(setReady, MAX_MS, true)
    return () => clearTimeout(tm)
  }, [])
  useEffect(() => {
    if (!settled || ready) return
    // the store's selection may be a render ahead of cur
    if (!cur || (cur.key === state.selected && (!cur.session.lastSeq || state.events.get(cur.key)?.length)))
      setReady(true)
  })
  return ready
}
