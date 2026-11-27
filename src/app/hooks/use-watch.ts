// The view builds' ends as toasts and the Factory's sidebar counts while it is closed, by every host's line as it
// changes; a board post tagging the human while its board is closed; a push tapped on a paired device opens Needs you.
import { useEffect, useRef, type Dispatch, type SetStateAction } from 'react'

import { mutedPost, toastable, who as whoOf } from '../../client/board.ts'
import { factoryCounts } from '../../client/lane.ts'
import { notifyAct, state } from '../../client/store.ts'
import { FACTORY_FALLBACK_MS, onFactory } from '../../client/ticket-lane.ts'
import { buildingIn, feed, onViewEnd } from '../../client/views.ts'
import { t } from '../../i18n/index.ts'
import type { ProjectId } from '../../protocol.ts'
import type { FactoryCounts } from '../factory.tsx'
import { links } from '../markdown.tsx'
import type { Client, Overlay } from '../modals.tsx'
import { lab } from '../models.tsx'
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
  client: Client
  overlay: Overlay | null
  setOverlay: Dispatch<SetStateAction<Overlay | null>>
  setFacN: Dispatch<SetStateAction<FactoryCounts>>
  call: Client['call']
  connected: string[]
  facLab: boolean
  viewsOn: boolean
  viewFailed: (host: string, name: string, key: string, log: string) => void
}) {
  // Every list read (the Factory, the Work board) says where builds stand; while one is under way as last seen, its
  // project's line is read again as it changes till it ends, nothing more.
  useEffect(() => {
    if (!viewsOn) return
    onViewEnd((host, item, v) =>
      v.state === 'failed'
        ? viewFailed(host, v.name, item.key, v.log ?? '')
        : notifyAct(t('view.toastReady', { name: v.name, key: item.key }), 'ok', t('view.open'), () =>
            links.view({
              host,
              name: v.name,
              target: item.key,
              at: { project: item.project, key: item.key },
              ws: item.workspace,
            }),
          ),
    )
    const read = (only?: { host: string; project: ProjectId }) =>
      buildingIn().forEach(
        ({ host, project }) =>
          (!only || (only.host === host && only.project === project))
          && void call(host, 'factory.list', { project }).then(
            (r) => feed(host, r.items, project),
            () => {},
          ),
      )
    const timer = setInterval(read, FACTORY_FALLBACK_MS),
      off = client.on((u) => void (u.type === 'factory' && read(u)))
    return () => void (onViewEnd(null), clearInterval(timer), off())
  }, [viewsOn])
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
  // The Factory closed: its counts for the sidebar row and the phone's tab (factory.counts), each host's read as its
  // line changes, every host's every FACTORY_FALLBACK_MS; one that fails counts 0.
  const facClosed = facLab && overlay?.k !== 'factory'
  useEffect(() => {
    if (!facClosed) return
    let live = true
    // by: this connected set's hosts only (a change of it is a new run); none left counts 0, as no answer would set it
    const by = new Map<string, { needs: number; gate: number }>()
    if (!connected.length) setFacN((f) => ({ ...f, needs: 0, gate: 0 }))
    const one = (h: string) =>
      void call(h, 'factory.counts', {})
        .then(
          (r) => (feed(h, r.items), factoryCounts(r, state.hosts.find((x) => x.name === h)?.sessions)),
          () => ({ needs: 0, gate: 0 }),
        )
        .then((n) => {
          if (!live) return
          by.set(h, n)
          const ns = [...by.values()]
          setFacN((f) => ({
            ...f,
            needs: ns.reduce((s, n) => s + n.needs, 0),
            gate: ns.reduce((s, n) => s + n.gate, 0),
          }))
        })
    const load = () => connected.forEach(one)
    load()
    const timer = setInterval(load, FACTORY_FALLBACK_MS),
      offs = connected.map((h) => onFactory(client, () => one(h), h))
    return () => void ((live = false), clearInterval(timer), offs.forEach((off) => off()))
  }, [facClosed, connected.join()])
  // A push tapped (serve --remote's sw.js): Factory, by /?needs on a page it opened, else its message to this one.
  useEffect(() => {
    if (!isRemote) return
    const needs = () => setOverlay({ k: 'factory' })
    if (new URLSearchParams(location.search).has('needs')) (history.replaceState(null, '', '/'), needs())
    const on = (e: MessageEvent) => e.data === 'needs' && needs()
    navigator.serviceWorker?.addEventListener('message', on)
    return () => navigator.serviceWorker?.removeEventListener('message', on)
  }, [])
}
