// The view builds' ends as toasts and the Factory's sidebar counts while it is closed, by every host's line as it
// changes; a board post tagging the human while its board is closed; a push tapped on a paired device opens its chat or Needs you.
import { useEffect, useRef, type Dispatch, type SetStateAction } from 'react'

import { mutedPost, toastable, who as whoOf } from '../../client/board.ts'
import { factoryCounts } from '../../client/lane.ts'
import { readHost, useDomainValue } from '../../client/scope.ts'
import { type Key, notifyAct, state } from '../../client/store.ts'
import { FACTORY_FALLBACK_MS, onFactory } from '../../client/ticket-lane.ts'
import { useViewEnds } from '../../client/views.ts'
import { t } from '../../i18n/index.ts'
import type { WsClient } from '../app-types.ts'
import type { FactoryCounts } from '../factory.tsx'
import { links } from '../markdown.tsx'
import { lab } from '../models.tsx'
import type { Overlay } from '../overlay.ts'
import { prefs } from '../prefs.ts'
import { invoke, isRemote } from '../tauri.ts'

export function useWatch({
  client,
  overlay,
  setOverlay,
  setFacN,
  call,
  connected,
  facLab,
  viewsOn,
  viewFailed,
}: {
  client: WsClient
  overlay: Overlay | null
  setOverlay: Dispatch<SetStateAction<Overlay | null>>
  setFacN: Dispatch<SetStateAction<FactoryCounts>>
  call: WsClient['call']
  connected: string[]
  facLab: boolean
  viewsOn: boolean
  viewFailed: (host: string, name: string, key: string, log: string) => void
}) {
  // Each build's end that hostd says, an item's or a workspace's, whichever client started it.
  useViewEnds(client, viewsOn, ({ host, at, v, target, ws }) =>
    v.state === 'failed'
      ? viewFailed(host, v.name, target, v.log ?? '')
      : notifyAct(t('view.toastReady', { name: v.name, key: target }), 'ok', t('view.open'), () =>
          links.view({ host, name: v.name, target, at, ws }),
        ),
  )
  // A post tagging the human, its board (or all projects') not open: a toast whose Open shows it there; the window in the background and
  // the pref on, a desktop notification too.
  const ov = useRef(overlay)
  ov.current = overlay
  useEffect(() => {
    const off = client.on((u) => {
      if (u.type !== 'post' || !lab('board') || !toastable(u, !!u.new)) return
      const o = ov.current
      if (o?.k === 'board' && (o.all || (o.host === u.host && o.project === u.project))) return // all projects': shown
      if (mutedPost(u, prefs().board?.[`${u.host}/${u.project}`]?.muted ?? [])) return // its labels muted
      const who = whoOf(u.author),
        project =
          state.hosts.find((h) => h.name === u.host)?.projects.find((p) => p.id === u.project)?.name ?? u.project
      const text = u.text.split('\n')[0]!.slice(0, 120)
      notifyAct(t('board.toast', { who, project, text }), 'info', t('board.open'), () =>
        setOverlay({ k: 'board', host: u.host, project: u.project, at: u.id }),
      )
      if (prefs().notify.board && !document.hasFocus())
        invoke('notify', { title: `${who} · ${project}`, body: t('notify.board') })
    })
    return () => void off()
  }, [])
  useEffect(() => void (!facLab && setOverlay((o) => (o?.k === 'factory' ? null : o))), [facLab])
  // The Factory closed: its counts for the sidebar row and the phone's tab (factory.counts, in the hosts domain), each
  // host's read as its line changes, every host's every FACTORY_FALLBACK_MS; one that fails counts 0.
  const facClosed = facLab && overlay?.k !== 'factory'
  useEffect(() => {
    if (!facClosed) return
    const one = (h: string) => void readHost(call, h, 'counts').catch(() => {})
    const load = () => connected.forEach(one)
    load()
    const timer = setInterval(load, FACTORY_FALLBACK_MS),
      offs = connected.map((h) => onFactory(client, () => one(h), h))
    return () => void (clearInterval(timer), offs.forEach((off) => off()))
  }, [facClosed, connected.join()])
  const counts = useDomainValue('hosts', (s) =>
    connected.map((h) => {
      const a = s.by[h]?.reads.counts
      return a?.err ? null : (a?.v ?? null)
    }),
  )
  // the sums as numbers: the selection is a new array each render, the effect runs only as a sum changes
  const ns = counts.map((r, i) =>
      r ? factoryCounts(r, state.hosts.find((x) => x.name === connected[i])?.sessions) : { needs: 0, gate: 0 },
    ),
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
      if (q.has('needs')) setOverlay({ k: 'factory' })
      else if (chat) {
        setOverlay(null)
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
