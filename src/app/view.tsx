/** @jsxImportSource react */
// A view inside the app (factory-views, 06): its page in an iframe, a tab of its workspace's row (acts/tabs.ts). The tab
// opens at once: view.open builds it first unless ready, the tab spinning meanwhile. A remote host's port is forwarded
// here first (url.forward); Open in browser is links.open, the old way and the TUI's.
import { useEffect, useRef, useState } from 'react'

import { msg } from '../client/store.ts'
import { track } from '../client/views.ts'
import { t } from '../i18n/index.ts'
import type { ProjectId, WorkspaceId } from '../protocol.ts'
import { links } from './markdown.tsx'
import type { Client } from './modals.tsx'
import { Empty, IconButton } from './ui/ui.tsx'

// Which view: at is view.open's and view.run's params besides its name; target, the item's key or the workspace's name;
// ws: the workspace whose tab row shows it (null: an item without one, shown in whichever is open).
export type ViewAt = { workspace: WorkspaceId } | { project: ProjectId; key: string }
export type ShownView = { host: string; name: string; target: string; at: ViewAt; ws: WorkspaceId | null }
// Its tab's key, by what the view is (not its label): the same view opened again goes to its tab.
export const viewKey = (v: ShownView) =>
  `view ${v.host} ${v.name} ${'workspace' in v.at ? v.at.workspace : `${v.at.project} ${v.at.key}`}`

// active: its tab shown; a hidden one stays mounted, its page loaded.
export function ViewPane({
  client,
  v,
  active,
}: {
  client: Pick<Client, 'call' | 'forwardPort' | 'unforwardPort'>
  v: ShownView
  active: boolean
}) {
  const [port, setPort] = useState<number | null>(null) // the host's, once view.open answers; a rebuild may move it
  const [local, setLocal] = useState<number | null>(null)
  const [state, setState] = useState<'loading' | 'ready' | 'building' | 'failed'>('building')
  const [err, setErr] = useState('')
  const [n, setN] = useState(0) // a reload: the iframe anew
  const fail = (e: unknown) => (setErr(msg(e)), setState('failed'))
  const params = { ...v.at, name: v.name }
  // A workspace's build is tracked, so its menus spin too (hostd tells no client of those); an item's, hostd lists.
  const open = () => {
    const p = client.call(v.host, 'view.open', params)
    return 'workspace' in v.at ? track(v.host, v.at.workspace, v.name, p) : p
  }
  const opened = (r: { port: number }) => (setErr(''), setState('loading'), setPort(r.port), setN((x) => x + 1))
  // Each open or rebuild a turn: only the last one's answer counts, and none after the tab closed. buildFailed: the last
  // answer was a failed build, so Reload builds again rather than show the old page.
  const turn = useRef(0),
    buildFailed = useRef(false)
  const build = (p: () => Promise<{ port: number }>) => {
    const mine = ++turn.current
    setErr('')
    setState('building')
    void p().then(
      (r) => mine === turn.current && ((buildFailed.current = false), opened(r)),
      (e) => mine === turn.current && ((buildFailed.current = true), fail(e)),
    )
  }
  useEffect(() => (build(open), () => void turn.current++), [])
  // Each forward a ref of serve's, given back on unmount or reload: after the next one is taken (a timer), so a reload
  // keeps the forward up. A forward that failed holds none.
  useEffect(() => {
    if (port === null) return
    let live = true,
      id: number | undefined
    const mine = turn.current // a rebuild since: its outcome, not this forward's, says how it went
    const release = (x?: number) => x !== undefined && void client.unforwardPort(v.host, port, x).catch(() => {})
    setLocal(null)
    client.forwardPort(v.host, port).then(
      (r) => (live ? ((id = r.id), setLocal(r.port)) : release(r.id)),
      (e) => live && mine === turn.current && fail(e),
    )
    return () => void ((live = false), setTimeout(() => release(id)))
  }, [v.host, port, n]) // a reload forwards again: serve reuses a forward that is up
  // No port yet or a failed build: view.open again (it builds), else the forward again.
  const reload = () =>
    port === null || buildFailed.current ? build(open) : (setErr(''), setState('loading'), setN((x) => x + 1))
  const rebuild = () =>
    build(() =>
      client
        .call(v.host, 'view.run', params)
        .then((s) => (s.state === 'failed' ? Promise.reject(new Error(s.log ?? '')) : open())),
    )
  const browser = () => port !== null && links.open(`http://localhost:${port}`, v.host)
  const tag = state === 'building' ? 'building' : state === 'failed' ? 'failed' : 'ready'
  return (
    <section
      className="work view-pane"
      aria-label={v.name}
      style={{ display: active ? 'flex' : 'none' }}
    >
      <div
        className="bar work-bar"
        data-tauri-drag-region
      >
        <span className="crumb">
          <b className="mono">{v.name}</b>{' '}
          <span className="dim">
            {v.target} · {v.host}
          </span>
        </span>
        <span className={`fac-vtag ${tag === 'ready' ? 'ok' : tag === 'failed' ? 'err' : ''}`}>{t(`view.${tag}`)}</span>
        <span className="grow" />
        <button
          className="ghost sm"
          title={t('view.rebuildTip')}
          disabled={state === 'building'}
          onClick={rebuild}
        >
          ↻ {t('view.rebuildBtn')}
        </button>
        <IconButton
          icon="refresh"
          label={t('view.reload')}
          disabled={state === 'building' || (!local && state !== 'failed')}
          onClick={reload}
        />
        <button
          className="sm"
          title={t('view.browserTip')}
          disabled={port === null}
          onClick={browser}
        >
          {t('view.browser')}
        </button>
      </div>
      {err ? (
        <div className="view-err">
          <Empty>{err}</Empty>
          <button
            className="sm"
            disabled={port === null}
            onClick={browser}
          >
            {t('view.browser')}
          </button>
        </div>
      ) : (
        <div className="view-body">
          {(state !== 'ready' || !local) && (
            <span
              className="spin"
              aria-label={t('view.loading')}
            />
          )}
          {local && state !== 'building' && (
            <iframe
              key={n}
              title={v.name}
              className={state === 'ready' ? 'on' : ''}
              src={`http://127.0.0.1:${local}/`}
              onLoad={() => setState('ready')}
              sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-downloads"
            />
          )}
        </div>
      )}
    </section>
  )
}
