// What happens on this host that starts an automation: a chat of the human's came to rest, a script failed, an item of
// the factory waits for the human or is done. Nothing is kept: what happens while hostd is down starts nothing, and the
// first look at a thing is where it starts. What an automation made starts none, else one would go round for ever.
import { realpathSync } from 'node:fs'

import {
  type Automation,
  type AutomationEvent,
  type AutomationPlace,
  type DuckEvent,
  type FactoryItem,
  landed,
  type NeedKind,
  needOf,
  type Notifications,
  originKey,
  placeOf,
  type ProjectId,
  type Rest,
  type Session,
  type SessionId,
  watchRest,
} from '../../protocol.ts'
import type { Db } from '../db.ts'
import { human } from '../sessions/approval-review.ts'
import { expandHome } from '../sessions/projects.ts'
import type { Settings } from '../settings/settings.ts'
import type { AutomationStore } from './store.ts'

export type WatchDeps = {
  db: Db
  settings: Settings
  scriptLog: (p: Pick<Notifications['scriptExit'], 'workspace' | 'name'>) => string
  factoryRev: () => string | number // moves with each write of the line
  factoryItems: () => FactoryItem[]
}
export const TEXT = 4000 // characters of an event's text

export function createWatch(
  o: WatchDeps & {
    store: AutomationStore
    listeners: (e: DuckEvent) => Automation[] // those that wait for it now; none once hostd winds down
    fire: (a: Automation, e: AutomationEvent, places: AutomationPlace[]) => void
  },
) {
  const { db, settings, store } = o

  function takes(place: AutomationPlace, project: ProjectId) {
    const p = db.projects().find((x) => x.id === project)
    if (!p) return false
    switch (place.kind) {
      case 'repo': {
        const origin = p.git && settings.approvedOrigin(p)
        return !!origin && originKey(origin) === originKey(place.origin)
      }
      case 'folder':
        try {
          return realpathSync(expandHome(place.path)) === p.path
        } catch {
          return false // no such folder here
        }
      case 'own': // work without a project: what happens in any of them
        return true
    }
  }
  // text: its first line names the thing in the journal; the rest is for the agent.
  function tell(e: DuckEvent, project: ProjectId, key: string, text: () => (string | undefined)[]) {
    const to = o.listeners(e).flatMap((a) => {
      const places = a.places.filter((p) => takes(p, project))
      return places.length ? [{ a, places }] : []
    })
    if (!to.length) return
    const [head = '', ...rest] = text(),
      name = db.projects().find((p) => p.id === project)?.name ?? ''
    const all = [`${name} · ${head.replace(/\s+/g, ' ').trim()}`, ...rest].filter(Boolean).join('\n')
    const event: AutomationEvent = {
      source: 'duckdock',
      key: `${e}:${key}`,
      at: Date.now(),
      text: settings.redact(all).slice(0, TEXT).toWellFormed(), // redacted first: a cut would leave half a secret
    }
    for (const { a, places } of to) o.fire(a, event, places)
  }

  const rests = watchRest<SessionId>((id, s: Session, to: Rest) => {
    const e = to === 'turn' ? 'chat-ended' : 'chat-failed'
    if (!o.listeners(e).length) return // asked first: hostd may have closed its database since
    const end = db.lastEvent(id, 'turn_end'),
      error = db.lastEvent(id, 'error')
    const { workspace: w } = s
    // an automation's own chat, or a turn that its message began, one that the agent woke for after it too
    // or that a subchat's news or a post of the feed brought since
    let said = db.lastEvent(id, 'user')
    while (said && !human(said)) said = db.lastEvent(id, 'user', said.seq)
    if (db.sessionOpts(id).automation || said?.automation || s.talk) return // a bot's, which would start itself again
    tell(e, w.projectId, `${id}:${Math.max(end?.seq ?? 0, error?.seq ?? 0)}`, () => [
      s.title || w.label || w.name,
      `Chat: ${id}`,
      `Workspace: ${w.label || w.name}`,
      to === 'turn' ? db.lastEvent(id, 'assistant_text')?.text : error?.message,
    ])
  })

  // Each item's need and whether it is done, as last seen; null: nobody listens, so the next look is the first.
  let items: Map<string, { need?: NeedKind; done: boolean }> | null = null,
    rev: string | number | undefined
  return {
    onSession: (s: Session) => rests.see(s.id, s),
    onRemoved: rests.drop,
    onScriptExit(x: Notifications['scriptExit']) {
      if (!x.code || !o.listeners('script-failed').length) return // null: the human stopped it, or it never started
      const w = db.workspace(x.workspace)
      if (!w || store.ownsWorkspace(w)) return
      tell('script-failed', w.projectId, `${w.id}:${x.name}:${x.endedAt ?? Date.now()}`, () => {
        const log = o.scriptLog(x).trimEnd()
        return [`${x.name}: exit ${x.code}`, `Workspace: ${w.label || w.name}`, settings.redact(log).slice(-TEXT / 2)]
      })
    },
    tick() {
      if (!o.listeners('factory-waits').length && !o.listeners('factory-done').length) return void (items = null)
      if (items && rev === o.factoryRev()) return
      rev = o.factoryRev()
      const was = items
      items = new Map()
      for (const i of o.factoryItems()) {
        const id = `${i.project}:${i.key}:${i.run}`,
          before = was?.get(id),
          need = needOf(i),
          done = landed(placeOf(i), !!i.doc)
        items.set(id, { need: need?.kind, done })
        if (!was || store.madeTicket(i.key).some((r) => takes(r.place, i.project))) continue
        const text = () => [i.prompt.split('\n', 1)[0], `Ticket: ${i.key}`, i.url ?? undefined]
        // by its kind: an id moves with each write of the item too
        if (need && need.kind !== before?.need)
          tell('factory-waits', i.project, `${id}:${need.kind}:${need.id}`, () => [
            ...text(),
            `Waits for: ${need.kind}`,
            'text' in need ? need.text : undefined,
          ])
        if (done && before && !before.done) tell('factory-done', i.project, id, text)
      }
    },
  }
}
