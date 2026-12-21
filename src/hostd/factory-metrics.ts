import {
  FACTORY_ROUTE,
  counted,
  DECIDE_QUESTIONS,
  originKey,
  type FactoryCounted,
  type LineProject,
  type FactoryRoom,
  type FactoryRoute,
  type FactoryKind,
  type FactoryMetrics,
  type Params,
  type Result,
  type ProjectId,
  linePick,
  placeOf,
  baseOf,
  isEnd,
  isOffLine,
  isJudging,
} from '../protocol.ts'
import { wilson } from '../stats.ts'
import { nextTag } from './factory-policy-release.ts'
import { byKind, routeFrom } from './factory-policy-router.ts'
import { OVER } from './factory-policy-rules.ts'
import { leadOf, staysOf } from './factory-policy-time.ts'
import { askingOf, type LogRow } from './factory-store.ts'
import type { Ctx, Deps } from './factory.ts'

// What the line shows: its list, metrics and router.
export function createMetrics(cx: Deps, mods: () => Ctx) {
  const { config, db, halted, paused, settings, store, switches } = cx
  // The router (protocol.ts FactoryRoute), from the project's moves, runs and items as stored now.
  const routeOf = (project: ProjectId) =>
    routeFrom(
      project,
      store.movesIn(project),
      [...store.runsIn(project), ...store.itemsIn(project)],
      Date.now(),
      repairedIn(project),
    )
  // The runs (key, run) whose landed work a later commit repaired, by the human's word (factory-late.ts).
  const repairedIn = (project: ProjectId) => new Set(store.defectsSince(project, 0).map((d) => `${d.key}\n${d.run}`))
  // factory.list's and factory.counts': the open matters' decisions.
  const decisionsOf = (project?: ProjectId) => store.listDecisions(project).filter(mods().openOf).map(mods().decisionOf)
  // A project whose settings do not read (a broken trusted file): its error as it leaves hostd. The line runs without
  // them, and the human sees why (O4). Without strict's "project settings: ": the row names the file already.
  const settingsErrorOf = (id: ProjectId) => {
    try {
      const s = settings.effective(id)
      return s.factory && cx.lineOf(id).error
    } catch (e) {
      return settings.errorText(id, e).replace(/^project settings: /, '')
    }
  }
  // Each project's facts that factory.counts reads too (CountedProject); signoff: the release candidate waiting for the human's (R5).
  const owedIn = (id: ProjectId): Pick<LineProject, 'settingsError' | 'admission' | 'signoff'> => {
    const settingsError = settingsErrorOf(id),
      admission = mods().admissionOf(id),
      signoff = mods().signoffOf(id)
    return {
      ...(settingsError !== undefined && { settingsError }),
      ...(admission && { admission }),
      ...(signoff && { signoff }),
    }
  }
  const byProject = <T>(f: (id: ProjectId) => T): Record<ProjectId, T> =>
    Object.fromEntries(db.projects().map((x) => [x.id, f(x.id)]))
  const projectsNow = () => {
    const held = mods().held(),
      queues = mods().mergeQueue()
    return byProject((id): LineProject => {
      const c = config(id),
        { halted: halt, rel } = switches(id)
      return {
        ...(c && { config: c }),
        ...(halt && { halted: halt }),
        ...(paused(id) && { paused: true }),
        held: held[id] ?? 0,
        week: c ? mods().weekSpent(id) : 0,
        mergeQueue: queues[id] ?? [],
        ...owedIn(id),
        ...(rel
          && c?.release && {
            releases: {
              next: nextTag(rel.tags[0]?.tag ?? null),
              sha: rel.cand,
              tags: rel.tags.map((t) => ({ ...t, n: store.releasedIn(id, t.tag) })),
            },
          }),
      }
    })
  }
  return {
    api: {
      // What a hub places by (protocol.ts FactoryRoom): the git projects with an origin, as the line holds them now.
      async room(): Promise<FactoryRoom> {
        const held = mods().held()
        const projects = await Promise.all(
          db.projects().map(async (x) => {
            const o = x.git ? settings.approvedOrigin(x) : null, // which origin's tickets a hub places here: tracker scope
              origin = o && originKey(o)
            if (!origin) return []
            const c = config(x.id),
              // as a start would pick it: none, the line takes nothing
              b =
                c
                && linePick(c, null, {
                  bounds: settings.spawnOf(x.id),
                  on: settings.agentOn,
                  out: await mods().outsOf(c, x.id),
                }),
              items = store.itemsIn(x.id),
              agent = b?.agent ?? 'claude',
              account = c ? (await mods().accountOf(agent, x.id)).id : 'unknown'
            return [
              {
                project: x.id,
                origin,
                factory: !!b,
                intake: c?.intake?.status ?? null,
                wip: c?.wip ?? 0,
                held: held[x.id] ?? 0,
                queued: items.filter((r) => placeOf(r) === 'queued').length,
                halted: halted(x.id),
                keys: items.filter((r) => !isOffLine(placeOf(r)) && !r.race).map((r) => r.key), // a twin's is no ticket
                builder: { agent, account: account === 'unknown' ? null : account },
              },
            ]
          }),
        )
        const ps = projects.flat()
        return {
          hub: ((h) => (h?.name ? { name: h.name, epoch: h.epoch } : null))(db.settings('host').hub),
          wip: db.settings('host').factory?.wip ?? null,
          held: Object.values(held).reduce((a, b) => a + b, 0),
          queued: ps.reduce((a, x) => a + x.queued, 0),
          out: store.providersOut().map((x) => ({ agent: x.agent, account: x.account })),
          projects: ps,
        }
      },
      list(p: Params<'factory.list'>): Result<'factory.list'> {
        const decisions = decisionsOf(p.project)
        const items = mods().listView(
          store.listItems(p.project).filter((r) => !r.race), // a race's twin is no work of the human's: its item's log tells the race
          decisions,
          p.project,
        )
        const log = store.listLog(p.project).map((r) => ({
          project: r.project,
          key: r.key,
          ts: r.ts,
          from: r.from_state,
          to: r.to_state,
          reason: r.reason && settings.redactStored(r.reason),
          code: r.code,
          run: r.run,
          by: r.by,
          p: r.p,
        })) // a question's or answer's gist: an agent's
        return {
          items,
          projects: projectsNow(),
          host: { wip: db.settings('host').factory?.wip ?? null, next: mods().next() },
          log,
          events: store.listEvents(p.project).map((e) => ({ ...e, text: e.text && settings.redactStored(e.text) })),
          decisions,
          lessons: store.listLessons(p.project).map(mods().lessonOf),
          providers: store.providersOut().map(({ project: _, ...x }) => x),
        }
      },
      // The list's items cut to what the counts read (CountedItem), each without its verdict's and result's queries.
      counts: (): FactoryCounted => {
        const decisions = decisionsOf()
        return counted({
          items: mods().listView(
            store.listItems(undefined).filter((r) => !r.race),
            decisions,
            undefined,
            true,
          ),
          decisions,
          lessons: store.listLessons(undefined),
          projects: byProject(owedIn),
        })
      },
      // From the log, by each run's moves; a run's dollars from its row, or its snapshot once its key ran again.
      metrics(p: Params<'factory.metrics'>): FactoryMetrics[] {
        const days = p.days ?? 7
        const now = Date.now(),
          since = now - days * 86_400_000
        return (p.project === undefined ? db.projects().map((x) => x.id) : [p.project]).map((project) => {
          const runs = new Map<string, LogRow[]>()
          for (const l of store.logOf(project)) {
            const k = `${l.key}\n${l.run}`
            runs.set(k, [...(runs.get(k) ?? []), l])
          }
          const rows = new Map(
            [...store.runsIn(project), ...store.itemsIn(project)].map((r) => [`${r.key}\n${r.run}`, r]),
          )
          // Moves only, for what a state count says: a note (from = to: a watch, a provider wait, a held check) is none.
          // A proposal is a run from its go on (queued): before it, it never was on the line.
          // A run's outcomes by its kind: code's below, a document kind's in kinds. A batch of tracker writes is no run.
          const runsOf = [...runs].flatMap(([k, ls]) => {
            const moves = ls.filter((l) => l.from_state !== l.to_state),
              go = moves[0]?.to_state === 'proposed' ? moves.findIndex((l) => l.to_state === 'queued') : 0
            const real = moves.slice(go),
              row = rows.get(k)
            return go < 0 || row?.writes || (row && 'race' in row && row.race) // a twin: its item's run is the one
              ? []
              : [
                  {
                    k,
                    ls,
                    moves,
                    real,
                    kind: (rows.get(k)?.kind ?? 'code') as FactoryKind,
                    doc: rows.get(k)?.done === 'document',
                    end: real.findLast((l) => isEnd(l.to_state)),
                  },
                ]
          })
          const all = runsOf.filter((x) => !x.doc)
          const ended = all.filter((x) => x.end && x.end.ts >= since),
            n = (s: string) => ended.filter((x) => x.end!.to_state === s)
          const kept = n('kept'),
            escaped = n('escaped')
          // Its commits taken to its review, one a round; a run that no one reviews has none.
          const inspections = (x: (typeof all)[number]) => x.real.filter((l) => l.to_state === 'review')
          const repaired = repairedIn(project)
          const clean = (x: (typeof all)[number]) =>
            !repaired.has(x.k)
            && !x.ls.some((l) => l.code === 'retry') // a defect sent back: a note
            && !x.real.some(
              (l) =>
                l.to_state === 'hold'
                || l.to_state === 'escaped'
                || (!!l.from_state && isJudging(l.from_state) && l.to_state === 'build'),
            )
            && inspections(x).length <= 1
          const merged = all.filter((x) => x.real.some((l) => baseOf(l.to_state) === 'window' && l.ts >= since)),
            moved = all.filter((x) => x.real.some((l) => l.ts >= since))
          // The minutes runs waited for the human within [from, until), pending ones up to now.
          const humanIn = (from: number, until: number) => {
            const within = (a: number, b: number) => Math.max(0, Math.min(b, until) - Math.max(a, from)) / 60_000
            let humanMin = 0
            for (const { k, ls, real } of all) {
              const asked: number[] = [],
                current = rows.get(k)
              let human: number | null = null // a factory.ask's wait for the human, as a question's
              for (const l of ls) {
                if (l.code === 'toHuman') human = l.ts
                else if ((l.code === 'humanAnswered' || l.code === 'askClosed') && human !== null)
                  ((humanMin += within(human, l.ts)), (human = null))
                else if (l.code === 'questionAsked') asked.push(l.ts)
                else if (l.code === 'questionOver' && asked.length) humanMin += within(asked.shift()!, l.ts)
                else if (l.code === 'questionDropped') for (const t of asked.splice(0)) humanMin += within(t, l.ts)
              }
              real.forEach(
                (l, i) =>
                  void (
                    l.to_state === 'hold'
                    && (humanMin += within(
                      l.ts,
                      real[i + 1]?.ts ?? ((current && placeOf(current)) === 'hold' ? now : l.ts),
                    ))
                  ),
              )
              if (current?.ask) for (const t of asked) humanMin += within(t, now) // still asking: up to now
              if (human !== null && askingOf(current?.asking)?.to === 'human') humanMin += within(human, now)
            }
            return humanMin
          }
          const humanMin = humanIn(since, now)
          const spent = (x: (typeof all)[number]) => rows.get(x.k)?.spent ?? 0
          // A day each of the period, oldest first (the sparks): runs that ended then, their dollars, first pass of
          // the runs merged then, the human's minutes then.
          const daily = Array.from({ length: Math.ceil(days) }, (_, d) => {
            const a = since + d * 86_400_000,
              b = d === Math.ceil(days) - 1 ? Infinity : a + 86_400_000,
              at = (ts: number) => ts >= a && ts < b
            const end = all.filter((x) => x.end && at(x.end.ts)),
              merged = all.filter((x) => x.real.some((l) => baseOf(l.to_state) === 'window' && at(l.ts)))
            return {
              kept: end.filter((x) => x.end!.to_state === 'kept').length,
              usd: end.reduce((t, x) => t + spent(x), 0),
              fpy: { k: merged.filter((x) => x.end?.to_state === 'kept' && clean(x)).length, n: merged.length },
              humanMin: Math.round(humanIn(a, b)),
            }
          })
          const [lo, hi] = wilson(kept.length, kept.length + escaped.length)
          // A reject: any move out of accept but to accepted.
          const kinds = [...new Set(runsOf.filter((x) => x.doc).map((x) => x.kind))].sort(byKind).flatMap((kind) => {
            const of = runsOf.filter((x) => x.doc && x.kind === kind),
              done = of.filter((x) => x.end && x.end.ts >= since)
            if (!of.some((x) => x.real.some((l) => l.ts >= since))) return []
            const accepted = done.filter((x) => x.end!.to_state === 'accepted').length,
              escaped = done.filter((x) => x.end!.to_state === 'escaped').length
            return [
              {
                kind,
                accepted,
                escaped,
                rejected: of.reduce(
                  (t, x) =>
                    t
                    + x.real.filter((l) => l.from_state === 'accept' && l.to_state !== 'accepted' && l.ts >= since)
                      .length,
                  0,
                ),
                usdPerAccepted: accepted ? done.reduce((t, x) => t + spent(x), 0) / accepted : null,
              },
            ]
          })
          const watchUsd = store.watchUsd(project, since)
          const at = (x: (typeof all)[number], to: string) => x.real.filter((l) => l.to_state === to),
            prs = all.filter((x) => at(x, 'pr').some((l) => l.ts >= since)),
            dc = mods().decideOf(project)
          return {
            project,
            days,
            closed: {
              kept: kept.length,
              escaped: escaped.length,
              closed: n('closed').length,
              dropped: n('dropped').length,
            },
            held: kept.length + escaped.length ? { k: kept.length, n: kept.length + escaped.length, lo, hi } : null,
            usdPerKept: kept.length ? ended.reduce((t, x) => t + spent(x), 0) / kept.length : null,
            fpy: { k: merged.filter((x) => x.end?.to_state === 'kept' && clean(x)).length, n: merged.length },
            defects: { k: merged.filter((x) => repaired.has(x.k)).length, n: merged.length },
            lead: leadOf(
              all.map((x) => x.moves),
              since,
            ),
            stays: staysOf(
              all.map((x) => x.moves),
              since,
            ),
            limited: {
              k: moved.filter((x) => x.real.some((l) => l.to_state === 'hold' && OVER.has(l.code))).length,
              n: moved.length,
            },
            humanMin: Math.round(humanMin),
            inWindow: [...rows.values()].filter((r) => baseOf(placeOf(r)) === 'window').length,
            daily,
            ...(kinds.length && { kinds }),
            ...(watchUsd > 0 && { watchUsd }),
            released: all.filter((x) => x.ls.some((l) => l.ts >= since && l.code === 'released')).length,
            reinspects: all.reduce((t, x) => t + inspections(x).filter((l, i) => i > 0 && l.ts >= since).length, 0),
            rounds: { prs: prs.length, n: prs.reduce((t, x) => t + inspections(x).length, 0) },
            decisions: store.journalSince(project, since),
            ...(dc && {
              decide: {
                model: dc.spec,
                questions: DECIDE_QUESTIONS.flatMap((q) => {
                  const e = store.decideEval(project, q)
                  return e ? [{ q, k: e.agree, n: e.n, admitted: mods().admitted(project, q, dc) }] : []
                }),
              },
            }),
          }
        })
      },
      route: (p: Params<'factory.route'>): FactoryRoute[] =>
        (p.project === undefined ? db.projects().map((x) => x.id) : [p.project]).map((id) => ({
          ...routeOf(id),
          reviewers: store.reviewersSince(id, Date.now() - FACTORY_ROUTE.days * 86_400_000),
        })),
    },
    routeOf,
  }
}
