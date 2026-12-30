// A board post tagging the human while its board is closed; an automation that failed; a push tapped on a paired device
// opens its chat or the foreman that waits.
import { useEffect, useRef, useState } from 'react'

import { type AutoRow, failNote } from '../../client/automations/automations.ts'
import { useAutoFails } from '../../client/automations/reads.ts'
import { onTagged } from '../../client/board/board.ts'
import type { Foremen } from '../../client/factory/foremen.ts'
import { key, type Key } from '../../client/store.ts'
import { t } from '../../i18n/index.ts'
import type { WsClient } from '../app-types.ts'
import type { LeaveScreen, Screen, SetScreen } from '../overlay.ts'
import { prefs, prefsMarks } from '../prefs.ts'
import { invoke, isRemote } from '../tauri.ts'
import { toldErrors } from './use-ws-events.ts'

export function useWatch({
  client,
  screen,
  setScreen,
  leaveScreen,
  foremen,
  facLab,
  autos,
}: {
  client: WsClient
  screen: Screen | null
  setScreen: SetScreen
  leaveScreen: LeaveScreen
  foremen: Foremen
  facLab: boolean
  autos: readonly AutoRow[] | null
}) {
  // A post tagging the human, its board (or all projects') not open: a toast whose Open shows it there; the window in the background and
  // the pref on, a desktop notification too.
  const ov = useRef(screen)
  ov.current = screen
  useEffect(
    () =>
      onTagged(client, {
        store: prefsMarks,
        shown: (host, project) => {
          const o = ov.current
          return o?.k === 'board' && (!!o.all || (o.host === host && o.project === project)) // all projects': shown
        },
        open: (host, project, at, view) => setScreen({ k: 'board', host, project, at, view }),
        sent: (who, project) => {
          if (prefs().notify.board && !document.hasFocus())
            invoke('notify', { title: `${who} · ${project}`, body: t('notify.board') })
        },
      }),
    [],
  )
  useAutoFails(autos, (row, host, r) => {
    if (!prefs().notify.auto || document.hasFocus() || (r.session && toldErrors.get(key(host, r.session)))) return
    invoke('notify', failNote(row, host, r))
  })
  useEffect(() => void (!facLab && leaveScreen((s) => s.k === 'factory' || s.k === 'foreman')), [facLab])
  // Needs you tapped: the foreman if it waits, as the push counted, once that is known; answered since, the Factory.
  const [tapped, setTapped] = useState(false),
    waits = foremen.rows.some((r) => r.own)
  useEffect(() => {
    if (!tapped || !(waits || foremen.read)) return
    setTapped(false)
    setScreen(waits ? { k: 'foreman' } : { k: 'factory' })
  }, [tapped, waits, foremen.read])
  // A push tapped (serve --remote's sw.js): its open, /?needs or /?chat=<key>, as the page's URL if the tap opened it, else
  // as a message to it.
  useEffect(() => {
    if (!isRemote) return
    const open = (at: string) => {
      const q = new URL(at, location.origin).searchParams,
        chat = q.get('chat')
      if (q.has('needs')) setTapped(true)
      else if (chat) {
        setScreen(null)
        ;(globalThis as { ddNotify?: (k: Key) => void }).ddNotify?.(chat)
      } else return false
      return true
    }
    if (open(location.href)) history.replaceState(null, '', '/')
    const on = (e: MessageEvent) => void (typeof e.data === 'string' && open(e.data))
    navigator.serviceWorker?.addEventListener('message', on)
    return () => navigator.serviceWorker?.removeEventListener('message', on)
  }, [])
}
