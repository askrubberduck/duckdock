// The Factory page's facts, the app's and the TUI's alike (the human, 2026-11-29): from each connected host's
// factory.list, the projects shown (a picked one alone), their tickets and what waits for the human. page.ts makes the
// sections and the words of it.
import { t } from '../../i18n/index.ts'
import {
  type FactoryItem,
  type FactoryOffer,
  type Project,
  type ProjectId,
  type Result,
  type Session,
  needsHuman,
  placeOf,
} from '../../protocol.ts'
import { lineProjects, owedOf, queueIn } from './lane.ts'
import { offerText } from './offer.ts'

type Lists = Record<string, Result<'factory.list'>> // by host
type ScreenChat = Pick<Session, 'id' | 'status' | 'workspace' | 'title'>
// What the screen knows of the hosts: the connected ones, each one's projects and chats (Needs you counts a chat
// awaiting an approval).
export type ScreenHosts = {
  connected: readonly string[]
  projectsOf: (host: string) => readonly Project[]
  sessionsOf: (host: string) => readonly ScreenChat[]
}

// A project on the line: set up, with items or halted (lineProjects); r: its host's list.
const projectOf = (host: string, r: Result<'factory.list'>, id: ProjectId, h: ScreenHosts) => ({
  host,
  id,
  r,
  name: h.projectsOf(host).find((p) => p.id === id)?.name ?? id,
  origin: h.projectsOf(host).find((p) => p.id === id)?.approvedOrigin ?? null,
  week: 0,
  ...r.projects[id],
  items: r.items.filter((i) => i.project === id),
  log: r.log.filter((l) => l.project === id),
})
export type ScreenProject = ReturnType<typeof projectOf>
// p among the projects of a page over all the hosts: with its host where two have its name.
export const projectName = (
  projects: readonly Pick<ScreenProject, 'name'>[],
  p: Pick<ScreenProject, 'name' | 'host'>,
) => (projects.filter((x) => x.name === p.name).length > 1 ? `${p.name} · ${p.host}` : p.name)
// A ticket on the page: its project and its item; k: host/project/key.
export type ScreenTok = { p: ScreenProject; i: FactoryItem; k: string }

// What waits for you on no item and no release (factory/lane.ts owedOf), its project's name and its question.
export type ScreenOther = { k: string; host: string; project: ProjectId; name: string; q: string } & (
  | { what: 'settings' }
  | { what: 'offer'; offer: FactoryOffer }
  | { what: 'approval'; chat: ScreenChat }
)

// A host's list cut to one project, as owedOf takes it.
const cut = (r: Result<'factory.list'>, id: ProjectId) => ({
  items: r.items.filter((i) => i.project === id),
  offers: r.offers.filter((o) => o.project === id),
  projects: r.projects[id] ? { [id]: r.projects[id] } : {},
})

// The page over lists: project, the one picked (host/id; none: all).
export function factoryScreen(lists: Lists, h: ScreenHosts, o: { project?: string } = {}) {
  const shown = Object.entries(lists).filter(([host]) => h.connected.includes(host))
  const every = shown.flatMap(([host, r]) => lineProjects(r).map((id) => projectOf(host, r, id, h))),
    projects = every.filter((p) => !o.project || `${p.host}/${p.id}` === o.project)
  // every ticket on the line (a dropped one off it, but one that waits for the human), a project's queue in its order
  // (queueIn), as hostd starts it
  const toks: ScreenTok[] = projects.flatMap((p) => {
    const q = queueIn(p.items, p.id),
      at = (i: FactoryItem) => (q.includes(i) ? q.indexOf(i) : q.length)
    return p.items
      .filter((i) => placeOf(i) !== 'dropped' || needsHuman(i))
      .toSorted((a, b) => at(a) - at(b))
      .map((i) => ({ p, i, k: `${p.host}/${p.id}/${i.key}` }))
  })
  const signoffs = projects.filter((p) => p.signoff)
  const yous = toks.filter((x) => needsHuman(x.i)).toSorted((a, b) => a.i.updatedAt - b.i.updatedAt)
  const owed = o.project
    ? projects.map((p) => ({
        host: p.host,
        r: p.r,
        ...owedOf(
          cut(p.r, p.id),
          h.sessionsOf(p.host).filter((s) => s.workspace.projectId === p.id),
        ),
      }))
    : shown.map(([host, r]) => ({ host, r, ...owedOf(r, h.sessionsOf(host)) }))
  // what waits on no item: with yous and signoffs, as many as the badge counts
  const others = owed.flatMap((x): ScreenOther[] => {
    const { host, r } = x
    const at = (project: ProjectId) => ({
      host,
      project,
      name: h.projectsOf(host).find((p) => p.id === project)?.name ?? project,
    })
    return [
      ...x.chats.map((c): ScreenOther => {
        const id = c.workspace.projectId
        return { ...at(id), what: 'approval', k: `${host}/${id}/chat/${c.id}`, q: c.title, chat: c }
      }),
      ...x.offers.map((o): ScreenOther => {
        const k = `${host}/${o.project}/offer/${o.id}`
        return { ...at(o.project), what: 'offer', k, q: offerText(o).question, offer: o }
      }),
      ...x.settings.map((id): ScreenOther => {
        const q = t('factory.settingsBroken', { error: r.projects[id]!.settingsError! })
        return { ...at(id), what: 'settings', k: `${host}/${id}/settings`, q }
      }),
    ]
  })
  return {
    every,
    projects,
    toks,
    yous,
    signoffs,
    others,
    stopped: !!projects.length && projects.every((p) => p.halted),
    // every connected host answered and no project is on a line
    none: h.connected.length > 0 && h.connected.every((x) => lists[x]) && !every.length,
  }
}

// The whole line halted (on) or resumed: each of projects not so already.
export const haltLine = (
  call: (host: string, project: ProjectId, on: boolean) => Promise<unknown>,
  projects: readonly Pick<ScreenProject, 'host' | 'id' | 'halted'>[],
  on: boolean,
) => Promise.all(projects.filter((p) => !!p.halted !== on).map((p) => call(p.host, p.id, on)))
