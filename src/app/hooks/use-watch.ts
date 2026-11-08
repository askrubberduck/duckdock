// The view builds' ends as toasts and the Factory's sidebar counts while it is closed, by every host's line as it
// changes; a push tapped on a paired device opens Needs you.
import { useEffect, type Dispatch, type SetStateAction } from 'react'

import { factoryCounts } from '../../client/lane.ts'
import { notifyAct } from '../../client/store.ts'
import { FACTORY_FALLBACK_MS, onFactory } from '../../client/ticket-lane.ts'
import { buildingIn, feed, onViewEnd } from '../../client/views.ts'
import { t } from '../../i18n/index.ts'
import type { ProjectId } from '../../protocol.ts'
import type { FactoryCounts } from '../factory.tsx'
import { links } from '../markdown.tsx'
import type { Client, Overlay } from '../modals.tsx'
import { isRemote } from '../tauri.ts'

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
  errText,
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
  errText: (e: unknown, name: string) => string
}) {
  // Every list read (the Factory, the Work board) says where builds stand; while one is under way as last seen, its
  // project's line is read again as it changes till it ends, nothing more.
  useEffect(() => {
    if (!viewsOn) return
    onViewEnd((host, item, v) =>
      v.state === 'failed'
        ? viewFailed(host, v.name, item.key, v.log ?? '')
        : notifyAct(
            t('view.toastReady', { name: v.name, key: item.key }),
            'ok',
            t('view.open'),
            () =>
              void call(host, 'view.open', { project: item.project, key: item.key, name: v.name }).then(
                ({ port }) =>
                  links.view({
                    host,
                    port,
                    name: v.name,
                    target: item.key,
                    at: { project: item.project, key: item.key },
                  }),
                (e) => viewFailed(host, v.name, item.key, errText(e, v.name)),
              ),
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
  useEffect(() => void (!facLab && setOverlay((o) => (o?.k === 'factory' ? null : o))), [facLab])
  // The Factory closed: its counts for the sidebar row and the phone's tab, every host's line read as it changes.
  const facClosed = facLab && overlay?.k !== 'factory'
  useEffect(() => {
    if (!facClosed) return
    let live = true
    const load = () =>
      void Promise.all(
        connected.map((h) =>
          call(h, 'factory.list', {}).then(
            (r) => (feed(h, r.items), factoryCounts(r)),
            () => ({ needs: 0, gate: 0 }),
          ),
        ),
      ).then(
        (ns) =>
          live
          && setFacN((f) => ({
            ...f,
            needs: ns.reduce((s, n) => s + n.needs, 0),
            gate: ns.reduce((s, n) => s + n.gate, 0),
          })),
      )
    load()
    const timer = setInterval(load, FACTORY_FALLBACK_MS),
      off = onFactory(client, load)
    return () => void ((live = false), clearInterval(timer), off())
  }, [facClosed, connected.join()])
  // A push tapped (serve --remote's sw.js): Needs you, by /?needs on a page it opened, else its message to this one.
  useEffect(() => {
    if (!isRemote) return
    const needs = () => setOverlay({ k: 'factory', fv: 'needs' })
    if (new URLSearchParams(location.search).has('needs')) (history.replaceState(null, '', '/'), needs())
    const on = (e: MessageEvent) => e.data === 'needs' && needs()
    navigator.serviceWorker?.addEventListener('message', on)
    return () => navigator.serviceWorker?.removeEventListener('message', on)
  }, [])
}
