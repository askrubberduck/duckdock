// The Factory screen's model, the app's and the TUI's alike (the human, 2026-11-29): from each connected host's
// factory.list, the projects shown (a picked one alone), their tickets with their words (fmt.ts), the YOU strip and its
// questions, the board's cells, the queue, the week's KEPT and FAILED, the projects whose settings do not read, and
// the sidebar's counts. The frontends only render it.
import { t } from '../i18n/index.ts'
import {
  GATE,
  RUNNING,
  type FactoryItem,
  type Project,
  type ProjectId,
  type Result,
  type Session,
} from '../protocol.ts'
import { board, fmt, oneSignoff, type Fmt, type FmtCtx } from './fmt.ts'
import { acceptable, factoryCounts, lineProjects, needsYou, queueIn, short, titleOf, whyLine, wipMax } from './lane.ts'

type Lists = Record<string, Result<'factory.list'>> // by host
// What the screen knows of the hosts: the connected ones, each one's projects and chats (Needs you counts a chat
// awaiting an approval), and the views a project shows.
export type ScreenHosts = {
  connected: readonly string[]
  projectsOf: (host: string) => readonly Project[]
  sessionsOf: (host: string) => readonly Pick<Session, 'id' | 'status' | 'workspace'>[]
  viewsOf?: (host: string, id: ProjectId) => string[]
}

// A project on the line: set up, with items, halted or paused (lineProjects); r: its host's list.
const projectOf = (host: string, r: Result<'factory.list'>, id: ProjectId, h: ScreenHosts) => ({
  host,
  id,
  r,
  name: h.projectsOf(host).find((p) => p.id === id)?.name ?? id,
  views: h.viewsOf?.(host, id) ?? [],
  halted: r.halted[id],
  paused: r.paused.includes(id),
  config: r.configured[id],
  items: r.items.filter((i) => i.project === id),
  log: r.log.filter((l) => l.project === id),
  events: r.events.filter((e) => e.project === id),
  decisions: r.decisions.filter((d) => d.project === id),
  admission: r.admission[id],
  signoff: r.signoff?.[id],
  releases: r.releases?.[id],
  week: r.week[id] ?? 0,
  mergeQueue: r.mergeQueue[id],
})
export type ScreenProject = ReturnType<typeof projectOf>
// A ticket on the screen: its project, its item and its words; k: host/project/key.
export type ScreenTok = { p: ScreenProject; i: FactoryItem; f: Fmt; k: string }

export const ctxOf = (p: ScreenProject, now: number): FmtCtx => ({
  items: p.items,
  config: p.config,
  decisions: p.decisions,
  halted: !!p.halted,
  mergeQueue: p.mergeQueue,
  providers: p.r.providers,
  release: p.releases,
  signoff: p.signoff,
  now,
})

// A YOU entry waits for you on a failure: a failed review, a dispute, a run back from its limits.
export const failing = (i: FactoryItem) =>
  (!!i.verdict && !i.verdict.pass) || !!i.dispute || i.state === 'waiting-human'

// The question a YOU entry asks, in a line; why: its form's own words (factory-needs), else the item's reason or title.
export function questionOf({ p, i, f }: ScreenTok, why?: string) {
  return GATE.includes(i.state)
    ? t('factory.q.gate', { title: titleOf(i) })
    : i.state === 'pr' && acceptable(i, p.config)
      ? t('factory.q.merge', { sha: short(i.sha!), wait: whyLine(i.mergeWhy) })
      : f.phase === 'RELEASE' && p.signoff
        ? t('factory.q.signoff', { tag: p.releases?.next ?? '', sha: short(p.signoff) })
        : i.asking?.to === 'human'
          ? i.asking.question
          : i.dispute
            ? `${i.dispute.criterion}: ${i.dispute.text}`
            : i.state === 'delivered'
              ? t('factory.q.accept', { title: titleOf(i) })
              : (why ?? (whyLine(i.why) || titleOf(i)))
}

// A host's list cut to one project, as needsYou counts it.
const cut = (r: Result<'factory.list'>, id: ProjectId) => ({
  items: r.items.filter((i) => i.project === id),
  decisions: r.decisions.filter((d) => d.project === id),
  lessons: r.lessons.filter((l) => l.project === id),
  admission: r.admission[id] ? { [id]: r.admission[id] } : {},
  ...(r.signoff?.[id] && { signoff: { [id]: r.signoff[id] } }),
  ...(r.settingsError?.[id] && { settingsError: { [id]: r.settingsError[id] } }),
})

// The screen over lists: project, the one picked (host/id; none: all).
export function factoryScreen(lists: Lists, h: ScreenHosts, now: number, o: { project?: string } = {}) {
  const shown = Object.entries(lists).filter(([host]) => h.connected.includes(host))
  const every = shown.flatMap(([host, r]) => lineProjects(r).map((id) => projectOf(host, r, id, h))),
    projects = every.filter((p) => !o.project || `${p.host}/${p.id}` === o.project)
  // Every ticket on the line (a dropped one off it, but one sent back to its author), with its words; a project's
  // queue in its order (queueIn), as hostd starts it.
  const toks: ScreenTok[] = projects.flatMap((p) => {
    const x = ctxOf(p, now),
      q = queueIn(p.items, p.id),
      rank = (y: ScreenTok) => (q.includes(y.i) ? q.indexOf(y.i) : q.length)
    const ts = p.items
      .filter((i) => i.state !== 'dropped' || i.notReady)
      .map((i): ScreenTok => ({ p, i, f: fmt(i, x), k: `${p.host}/${p.id}/${i.key}` }))
    return [
      ...ts.filter((y) => y.f.phase !== 'QUEUE'),
      ...ts.filter((y) => y.f.phase === 'QUEUE').toSorted((a, b) => rank(a) - rank(b)),
    ]
  })
  const at = (phase: string) => toks.filter((x) => x.f.phase === phase)
  // the YOU strip's items: one sign-off a project, a failure's first, then the oldest
  const yous = oneSignoff(
    toks.filter((x) => x.f.cond === 'YOU'),
    (x) => x.p.signoff,
  ).toSorted((a, b) => +failing(b.i) - +failing(a.i) || a.i.updatedAt - b.i.updatedAt)
  // Needs you as the badge and serve's push count it (needsYou): over the hosts shown, the picked project's cut alone.
  const counts = shown.reduce(
    (n, [host, r]) => {
      const c = factoryCounts(r, h.sessionsOf(host))
      return { needs: n.needs + c.needs, gate: n.gate + c.gate }
    },
    { needs: 0, gate: 0 },
  )
  const needs = o.project
    ? projects.reduce(
        (n, p) =>
          n
          + needsYou(
            cut(p.r, p.id),
            h.sessionsOf(p.host).filter((s) => s.workspace.projectId === p.id),
          ),
        0,
      )
    : counts.needs
  // the hosts of the projects shown, each once: their wip caps and their providers out
  const hostsShown = [...new Set(projects.map((p) => p.host))]
  const outs = hostsShown.flatMap((host) => lists[host]!.providers.map((x) => ({ ...x, host })))
  const stopped = !!projects.length && projects.every((p) => p.halted)
  const slots = {
    work: toks.filter((x) => RUNNING.includes(x.i.state)).length,
    wip: wipMax(hostsShown.map((host) => lists[host]!)),
  }
  const cells = board(
    toks.filter((x) => x.f.cond !== 'YOU' || yous.includes(x)).map((x) => x.f), // YOU as the strip counts it
    {
      ...slots,
      stopped,
      providers: outs,
      you: Math.max(0, needs - yous.length),
    },
  )
  // A project whose settings do not read (hostd's settingsError), of those its host knows: the picked one's alone.
  const broken = shown.flatMap(([host, r]) =>
    h.projectsOf(host).flatMap(({ id, name }) => {
      const error = r.settingsError?.[id]
      return error && (!o.project || o.project === `${host}/${id}`) ? [{ host, id, name, error }] : []
    }),
  )
  const first = every.find((p) => p.config)
  return {
    every,
    projects,
    toks,
    yous,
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
