// The Factory's sidebar counts while it is closed, by every host's line as it changes; a board post tagging the human
// while its board is closed; an automation that failed; a push tapped on a paired device opens its chat or Needs you.
import { useEffect, useRef, type Dispatch, type SetStateAction } from 'react'

import { useAutoFails } from '../../client/automation-reads.ts'
import { type AutoRow, failNote } from '../../client/automations.ts'
import { onTagged } from '../../client/board.ts'
import { useFactoryCounts } from '../../client/factory-reads.ts'
import { factoryCounts } from '../../client/lane.ts'
import { key, type Key, state } from '../../client/store.ts'
import { t } from '../../i18n/index.ts'
import type { Result } from '../../protocol.ts'
import type { WsClient } from '../app-types.ts'
import type { FactoryCounts } from '../factory.tsx'
import type { LeaveScreen, Screen, SetScreen } from '../overlay.ts'
import { prefs, prefsMarks } from '../prefs.ts'
import { invoke, isRemote } from '../tauri.ts'
import { toldErrors } from './use-ws-events.ts'

// The factory's wire gets no compatibility, and the page may be of another build than its machine's hostd: an answer it
// cannot read counts 0, as a failed one, and never takes the app down.
function countsOf(r: Result<'factory.counts'> | null, host: string | undefined) {
  try {
    if (r) return factoryCounts(r, state.hosts.find((x) => x.name === host)?.sessions)
  } catch {}
  return { needs: 0, gate: 0 }
}

export function useWatch({
  client,
  screen,
  setScreen,
  leaveScreen,
  setFacN,
  connected,
  facLab,
  autos,
}: {
  client: WsClient
  screen: Screen | null
  setScreen: SetScreen
  leaveScreen: LeaveScreen
  setFacN: Dispatch<SetStateAction<FactoryCounts>>
  connected: string[]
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
  useEffect(() => void (!facLab && leaveScreen((s) => s.k === 'factory')), [facLab])
  // The Factory closed: its counts for the sidebar row and the phone's tab (factory.counts, read by the factory reads
  // per host); one that fails counts 0.
  const facClosed = facLab && screen?.k !== 'factory'
  const counts = useFactoryCounts(client, connected, facClosed)
  // the sums as numbers: the selection is a new array each render, the effect runs only as a sum changes
  const ns = counts.map((r, i) => countsOf(r, connected[i])),
    needs = ns.reduce((s, n) => s + n.needs, 0),
    gate = ns.reduce((s, n) => s + n.gate, 0)
  useEffect(() => void (facClosed && setFacN((f) => ({ ...f, needs, gate }))), [facClosed, needs, gate])
  // A push tapped (serve --remote's sw.js): its open, /?needs or /?chat=<key>, as the page's URL if the tap opened it, else
  // as a message to it.
  useEffect(() => {
    if (!isRemote) return
    const open = (at: string) => {
      const q = new URL(at, location.origin).searchParams,
        chat = q.get('chat')
      if (q.has('needs')) setScreen({ k: 'factory' })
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
