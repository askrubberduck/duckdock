// Factory's backlog: the trackers' open tickets not on the line, each dragged into (or put by its menu in) a queue of
// a project its tracker maps (the project's origin): factory.enqueue before a queued key, or last.
import { notify } from '../../client/notices.ts'
import { state } from '../../client/store.ts'
import { t } from '../../i18n/index.ts'
import { placeOf } from '../../protocol.ts'
import type { WsClient } from '../app-types.ts'
import type { FactoryProject } from './parts.tsx'
// A project's tracker, as the screens map it (its origin's tickets in the lists domain).
export const originOf = (p: Pick<FactoryProject, 'host' | 'id'>) =>
  state.hosts.find((h) => h.name === p.host)?.projects.find((x) => x.id === p.id)?.approvedOrigin
// A chip's drag: its tracker and key (the drop targets: queued cards of that tracker's projects).
export const chipDrag = (origin: string, key: string) => `bk:${origin}\n${key}`
export const chipOf = (drag: string) => {
  if (!drag.startsWith('bk:')) return null
  const [origin = '', key = ''] = drag.slice(3).split('\n')
  return { origin, key }
}

// A backlog ticket put in a project's queue (a drop, the chip's menu): before a queued key, null last; the place it did
// not take, said (the result's notes).
export const enqueueAt = (
  client: WsClient,
  act: (host: string | null, p: Promise<unknown>) => Promise<void>,
  p: Pick<FactoryProject, 'host' | 'id'>,
  key: string,
  before: string | null,
) =>
  act(
    p.host,
    client
      .call(p.host, 'factory.enqueue', { project: p.id, key, before })
      .then((r) =>
        r.notes?.forEach((x) => notify(t(`factory.place.${x.why}`, { key: x.key, before: x.before ?? '' }), 'info')),
      ),
  )
// The projects a chip may go to: its tracker's, its ticket not on their line.
export const fitting = (projects: FactoryProject[], origin: string, key: string) =>
  projects.filter((p) => originOf(p) === origin && !p.items.some((x) => x.key === key && placeOf(x) !== 'dropped'))
