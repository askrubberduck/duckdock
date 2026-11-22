import { asProjectId } from '../ids.ts'
// Views (protocol.ts ViewSettings) as clients follow them, for their toasts: an item's build that ended since the
// last list this client saw it in (building, then ready or failed), and the state of the builds this client started in
// a workspace (hostd tells no client of those). Every factory.list or factory.counts a client reads goes through feed;
// onEnd hears the ends (the views lab on).
import type { CountedItem, ProjectId, ViewState } from '../protocol.ts'

const seen = new Map<string, ViewState['state']>() // by host/project/key/name
let onEnd: ((host: string, item: CountedItem, v: ViewState) => void) | null = null
export const onViewEnd = (f: typeof onEnd) => void (onEnd = f)
// project: the list's (factory.list's own), else all of the host's: what it no longer has (an item gone, a view gone
// from it) is forgotten, so nothing waits on it.
export function feed(host: string, items: CountedItem[], project?: ProjectId) {
  const here = new Set<string>()
  for (const i of items)
    for (const v of i.views ?? []) {
      const k = `${host}/${i.project}/${i.key}/${v.name}`,
        was = seen.get(k)
      here.add(k)
      seen.set(k, v.state)
      if (was === 'building' && v.state !== 'building') onEnd?.(host, i, v)
    }
  const scope = `${host}/${project === undefined ? '' : `${project}/`}`
  for (const k of [...seen.keys()]) if (k.startsWith(scope) && !here.has(k)) seen.delete(k)
}
// What to read again while nothing else lists them: each host's projects with a build under way as last seen.
export const buildingIn = () =>
  [...new Set([...seen].filter(([, s]) => s === 'building').map(([k]) => k.split('/').slice(0, 2).join('/')))].map(
    (x) => ({ host: x.slice(0, x.indexOf('/')), project: asProjectId(x.slice(x.indexOf('/') + 1)) }), // its own key's
  )
// A workspace's view, by host/workspace/name: building while this client's call runs, then how it ended (a view.run's
// failed state, or the call failing: failed).
const mine = new Map<string, ViewState['state']>()
export const mineOf = (host: string, ws: string, name: string) => mine.get(`${host}/${ws}/${name}`)
export function track<T>(
  host: string,
  ws: string,
  name: string,
  p: Promise<T>,
  changed: () => void = () => {},
): Promise<T> {
  const k = `${host}/${ws}/${name}`
  mine.set(k, 'building')
  changed()
  return p.then(
    (x) => (mine.set(k, (x as { state?: string } | undefined)?.state === 'failed' ? 'failed' : 'ready'), changed(), x),
    (e) => (mine.set(k, 'failed'), changed(), Promise.reject(e)),
  )
}
// A failure's log, its last line for a toast.
export const lastLine = (log = '') => log.trim().split('\n').at(-1) ?? ''
