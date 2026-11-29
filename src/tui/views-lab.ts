import { readLabs } from '../client/prefs.ts'
import { notify } from '../client/store.ts'
import { type Client } from '../client/types.ts'
import { lastLine, mineOf, track } from '../client/views.ts'
import { t } from '../i18n/index.ts'
import { type Params, type ViewState } from '../protocol.ts'
import type { Links } from './hooks/use-links.ts'
import { type Nav } from './hooks/use-nav.ts'
import { findProject, run } from './nav.ts'

type ViewsLabModel = Pick<Nav, 'cur' | 'setPop'> & { call: Client['call']; openLink: Links['openLink'] }
// The views lab: a view's open and rebuild, its chooser, and the open chat's workspace's views.
export function viewsLab(m: ViewsLabModel) {
  const { call, cur, setPop, openLink } = m
  // A view (ViewSettings): view.open builds it unless ready, then its port opens as a host link (Open links).
  // The "views" lab: off, no view shows anywhere (glyphs, v, /views, the palette's).
  const viewsOn = () => readLabs().includes('views')
  const viewsOf = (host: string, project: string) => (viewsOn() ? (findProject(host, project)?.views ?? []) : [])
  const openP = (host: string, p: Params<'view.open'>) =>
    call(host, 'view.open', p).then(({ port }) => void openLink(`http://localhost:${port}`, 'host', host))
  const openView = (host: string, p: Params<'view.open'>) => run(openP(host, p))
  // view.run: its end said as the app's toast is (ready, or failed with its log's last line).
  const viewSaid = (name: string, key: string, s: { state: string; log?: string }) =>
    notify(
      s.state === 'failed'
        ? `✕ ${t('view.toastFailed', { name, key, line: lastLine(s.log) })}`
        : `✓ ${t('view.toastReady', { name, key })}`,
    )
  const rebuildP = (host: string, p: Params<'view.run'>, key: string) =>
    call(host, 'view.run', p).then((s) => (viewSaid(p.name, key, s), s))
  const rebuildView = (host: string, p: Params<'view.run'>, key: string) => run(rebuildP(host, p, key))
  // A view each: its name and state, enter opens it, R rebuilds it.
  const viewsPop = (
    title: string,
    rows: { name: string; state?: ViewState['state']; open: () => unknown; rebuild: () => unknown }[],
  ) =>
    setPop({
      k: 'menu',
      kind: 'views',
      q: '',
      idx: 0,
      title,
      rows: rows.map((x) => ({
        left: x.name,
        right: x.state
          ? `${t(`view.${x.state}`).padEnd(10)} ${x.state === 'building' ? t('view.wait') : t('view.open')}`
          : t('view.none'),
        run: x.open,
        add: x.rebuild,
      })),
    })
  // The open chat's workspace's views; this client's own builds give their state (hostd keeps none a client reads).
  const wsViews = () => {
    if (!cur) return false
    const h = cur.host.name,
      ws = cur.session.workspace,
      names = viewsOf(h, ws.projectId)
    if (!names.length) return false
    viewsPop(
      t('view.chooser', { key: ws.name }),
      names.map((name) => ({
        name,
        state: mineOf(h, ws.id, name),
        open: () => void run(track(h, ws.id, name, openP(h, { workspace: ws.id, name }))),
        rebuild: () => void run(track(h, ws.id, name, rebuildP(h, { workspace: ws.id, name }, ws.name))),
      })),
    )
  }
  return { viewsOn, viewsOf, openP, openView, viewSaid, rebuildP, rebuildView, viewsPop, wsViews }
}
export type ViewsLab = ReturnType<typeof viewsLab>
