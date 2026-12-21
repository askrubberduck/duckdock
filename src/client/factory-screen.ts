// The Factory screen's model, the app's and the TUI's alike (the human, 2026-11-29): from each connected host's
// factory.list, the projects shown (a picked one alone), their tickets with their words (fmt.ts), the YOU strip and its
// questions, the board's cells, the queue, the week's KEPT and FAILED, the projects whose settings do not read, and
// the sidebar's counts. The frontends only render it.
import { t } from '../i18n/index.ts'
import {
  type FactoryDecision,
  type FactoryItem,
  type FactoryLesson,
  type Project,
  type ProjectId,
  type Result,
  type Session,
  needOf,
  needsHuman,
  perKind,
  waitOf,
  placeOf,
  takesWip,
} from '../protocol.ts'
import { board, fmt, type Fmt, type FmtCtx } from './fmt.ts'
import {
  askText,
  factoryCounts,
  lineProjects,
  owedOf,
  needText,
  queueIn,
  short,
  titleOf,
  whyLine,
  wipMax,
  defectText,
} from './lane.ts'

type Lists = Record<string, Result<'factory.list'>> // by host
export type ScreenChat = Pick<Session, 'id' | 'status' | 'workspace' | 'title'>
// What the screen knows of the hosts: the connected ones, each one's projects and chats (Needs you counts a chat
// awaiting an approval), and the views a project shows.
export type ScreenHosts = {
  connected: readonly string[]
  projectsOf: (host: string) => readonly Project[]
  sessionsOf: (host: string) => readonly ScreenChat[]
  viewsOf?: (host: string, id: ProjectId) => string[]
}

// A project on the line: set up, with items, halted or paused (lineProjects); r: its host's list.
const projectOf = (host: string, r: Result<'factory.list'>, id: ProjectId, h: ScreenHosts) => ({
  host,
  id,
  r,
  name: h.projectsOf(host).find((p) => p.id === id)?.name ?? id,
  views: h.viewsOf?.(host, id) ?? [],
  week: 0,
  ...r.projects[id],
  items: r.items.filter((i) => i.project === id),
  log: r.log.filter((l) => l.project === id),
  events: r.events.filter((e) => e.project === id),
  decisions: r.decisions.filter((d) => d.project === id),
})
export type ScreenProject = ReturnType<typeof projectOf>
// A ticket on the screen: its project, its item and its words; k: host/project/key.
export type ScreenTok = { p: ScreenProject; i: FactoryItem; f: Fmt; k: string }

const ctxOf = (p: ScreenProject, now: number): FmtCtx => ({
  items: p.items,
  config: p.config,
  decisions: p.decisions,
  halted: !!p.halted,
  mergeQueue: p.mergeQueue,
  providers: p.r.providers,
  release: p.releases,
  now,
})

// A YOU entry waits for you on a failure: a failed review, a dispute, a run back from its limits.
export const failing = (i: FactoryItem) =>
  (!!i.verdict && !i.verdict.pass) || ['dispute', 'hold'].includes(needOf(i)?.kind ?? '')

// The question a YOU entry asks, in a line: its need's.
export function questionOf({ p, i }: ScreenTok) {
  const n = needOf(i)
  if (!n) return titleOf(i)
  return perKind(
    {
      question: (n) => n.text,
      dispute: (n) => `${n.criterion}: ${n.text}`,
      approval: (n) => n.questions[0]?.text ?? needText(n),
      ruling: (n) => {
        const d = p.decisions.find((d) => d.id === n.decision)
        return d ? askText(d) : needText(n)
      },
      step: (n) => n.question ?? t('factory.q.accept', { title: titleOf(i) }),
      report: needText,
      hold: needText,
      go: () => t('factory.q.gate', { title: titleOf(i) }),
      watch: needText,
      defect: defectText,
      merge: (n) => t('factory.q.merge', { sha: short(n.id), wait: whyLine(n.why) }),
    },
    n,
  )
}
// A project's release that waits for the human's sign-off, as its one YOU entry asks it.
export const signoffText = (p: Pick<ScreenProject, 'releases' | 'signoff'>) =>
  t('factory.q.signoff', { tag: p.releases?.next ?? '', sha: short(p.signoff ?? '') })

// What waits for you on no item and no release (lane.ts owedOf), an entry of the YOU strip; what: its word there; key:
// its name; q: its question.
export type ScreenOther = { k: string; host: string; project: ProjectId; name: string; key: string; q: string } & (
  | { what: 'admission' | 'settings' }
  | { what: 'lesson'; lesson: FactoryLesson }
  | { what: 'decision'; decision: FactoryDecision }
  | { what: 'approval'; chat: ScreenChat }
)

// A host's list cut to one project, as owedOf takes it.
const cut = (r: Result<'factory.list'>, id: ProjectId) => ({
  items: r.items.filter((i) => i.project === id),
  decisions: r.decisions.filter((d) => d.project === id),
  lessons: r.lessons.filter((l) => l.project === id),
  projects: r.projects[id] ? { [id]: r.projects[id] } : {},
})

// The screen over lists: project, the one picked (host/id; none: all).
export function factoryScreen(lists: Lists, h: ScreenHosts, now: number, o: { project?: string } = {}) {
  const shown = Object.entries(lists).filter(([host]) => h.connected.includes(host))
  const every = shown.flatMap(([host, r]) => lineProjects(r).map((id) => projectOf(host, r, id, h))),
    projects = every.filter((p) => !o.project || `${p.host}/${p.id}` === o.project)
  // Every ticket on the line (a dropped one off it, but one sent back to its author and
  // one that waits for you: a kill that the product takes back), with its words; a project's
  // queue in its order (queueIn), as hostd starts it.
  const toks: ScreenTok[] = projects.flatMap((p) => {
    const x = ctxOf(p, now),
      q = queueIn(p.items, p.id),
      rank = (y: ScreenTok) => (q.includes(y.i) ? q.indexOf(y.i) : q.length)
    const ts = p.items
      .filter((i) => placeOf(i) !== 'dropped' || waitOf(i, 'go')?.by === 'ticket' || needsHuman(i))
      .map((i): ScreenTok => ({ p, i, f: fmt(i, x), k: `${p.host}/${p.id}/${i.key}` }))
    return [
      ...ts.filter((y) => y.f.phase !== 'QUEUE'),
      ...ts.filter((y) => y.f.phase === 'QUEUE').toSorted((a, b) => rank(a) - rank(b)),
    ]
  })
  const at = (phase: string) => toks.filter((x) => x.f.phase === phase)
  // the YOU strip: its items, a failure's first, then the oldest; a release to sign off, one a project
  const signoffs = projects.filter((p) => p.signoff)
  const yous = toks
    .filter((x) => needsHuman(x.i))
    .toSorted((a, b) => +failing(b.i) - +failing(a.i) || a.i.updatedAt - b.i.updatedAt)
  // Needs you as the badge and serve's push count it (needsYou): over the hosts shown, the picked project's cut alone.
  const counts = shown.reduce(
    (n, [host, r]) => {
      const c = factoryCounts(r, h.sessionsOf(host))
      return { needs: n.needs + c.needs, gate: n.gate + c.gate }
    },
    { needs: 0, gate: 0 },
  )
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
  // the strip's entries on no item: with yous and signoffs, as many as Needs you counts
  const others = owed.flatMap((x): ScreenOther[] => {
    const { host, r } = x
    const at = (project: ProjectId) => {
      const name = h.projectsOf(host).find((p) => p.id === project)?.name ?? project
      return { host, project, name, key: name }
    }
    return [
      ...x.admissions.map((id): ScreenOther => {
        const { eval: e, model } = r.projects[id]!.admission!
        const q = t('factory.admissionLost', { agree: e?.agree ?? 0, n: e?.n ?? 0, model })
        return { ...at(id), what: 'admission', k: `${host}/${id}/admission`, q }
      }),
      ...x.decisions.map((d): ScreenOther => {
        return { ...at(d.project), what: 'decision', k: `${host}/${d.id}`, key: d.key, q: askText(d), decision: d }
      }),
      ...x.chats.map((c): ScreenOther => {
        const id = c.workspace.projectId
        return { ...at(id), what: 'approval', k: `${host}/${id}/chat/${c.id}`, q: c.title, chat: c }
      }),
      ...x.lessons.map((l): ScreenOther => {
        const q = t('factory.lessonFrom', { key: l.source.key })
        return { ...at(l.project), what: 'lesson', k: `${host}/L${l.id}`, key: `L${l.id}`, q, lesson: l }
      }),
      ...x.settings.map((id): ScreenOther => {
        const q = t('factory.settingsBroken', { error: r.projects[id]!.settingsError! })
        return { ...at(id), what: 'settings', k: `${host}/${id}/settings`, q }
      }),
    ]
  })
  // the hosts of the projects shown, each once: their wip caps and their providers out
  const hostsShown = [...new Set(projects.map((p) => p.host))]
  const outs = hostsShown.flatMap((host) => lists[host]!.providers.map((x) => ({ ...x, host })))
  const stopped = !!projects.length && projects.every((p) => p.halted)
  const slots = {
    work: toks.filter((x) => takesWip(placeOf(x.i))).length,
    wip: wipMax(hostsShown.map((host) => lists[host]!)),
  }
  const cells = board(
    toks.map((x) => x.f),
    {
      ...slots,
      stopped,
      providers: outs,
      you: signoffs.length + others.length,
    },
  )
  // A project whose settings do not read (hostd's settingsError), of those its host knows: the picked one's alone.
  const broken = shown.flatMap(([host, r]) =>
    h.projectsOf(host).flatMap(({ id, name }) => {
      const error = r.projects[id]?.settingsError
      return error && (!o.project || o.project === `${host}/${id}`) ? [{ host, id, name, error }] : []
    }),
  )
  const first = every.find((p) => p.config)
  return {
    every,
    projects,
    toks,
    yous,
    signoffs,
    others,
    cells,
    slots, // the builds running and the hosts' cap (null: none)
    stopped,
    outs,
    broken,
    queue: at('QUEUE'),
    kept: at('KEPT').length,
    failed: at('FAILED'),
    // every connected host answered and no project is on a line
    none: h.connected.length > 0 && h.connected.every((x) => lists[x]) && !every.length,
    counts: { ...counts, ...(first && { first: { host: first.host, id: first.id } }) },
  }
}

// The whole line halted (on) or resumed: each of projects not so already.
export const haltLine = (
  call: (host: string, project: ProjectId, on: boolean) => Promise<unknown>,
  projects: readonly Pick<ScreenProject, 'host' | 'id' | 'halted'>[],
  on: boolean,
) => Promise.all(projects.filter((p) => !!p.halted !== on).map((p) => call(p.host, p.id, on)))
