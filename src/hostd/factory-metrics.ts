import {
  counted,
  DECIDE_QUESTIONS,
  ENDS,
  OFF_LINE,
  originKey,
  type FactoryCounted,
  type FactoryRoom,
  type FactoryRoute,
  type FactoryKind,
  type FactoryMetrics,
  type Params,
  type Result,
  type ProjectId,
  linePick,
} from '../protocol.ts'
import { wilson } from '../stats.ts'
import { byKind, nextTag, overReason, routeFrom } from './factory-policy.ts'
import { askingOf, type LogRow } from './factory-store.ts'
import type { Ctx, Deps } from './factory.ts'

// What the line shows: its list, metrics and router.
export function createMetrics(cx: Deps, mods: () => Ctx) {
  const { config, db, halted, paused, settings, store, switches } = cx
  // The router (protocol.ts FactoryRoute), from the project's moves, runs and items as stored now.
  const routeOf = (project: ProjectId): FactoryRoute =>
    routeFrom(
      project,
      config(project),
      store.movesIn(project),
      [...store.runsIn(project), ...store.itemsIn(project)],
      Date.now(),
    )
  // factory.list's and factory.counts': the open matters' decisions, the proposed lessons, admission by project.
  const decisionsOf = (project?: ProjectId) => store.listDecisions(project).filter(mods().openOf).map(mods().decisionOf)
  const admissionOf = (ps: { id: ProjectId }[]) =>
    Object.fromEntries(ps.map((x) => [x.id, mods().admissionOf(x.id)]).filter(([, a]) => a))
  // By project, the release candidate waiting for the human's sign-off (R5).
  const signoffOf = (ps: { id: ProjectId }[]): Record<string, string> =>
    Object.fromEntries(
      ps.flatMap((x) => ((a) => (a && config(x.id)?.release?.signoff ? [[x.id, a]] : []))(switches(x.id).awaiting)),
    )
  // By project whose settings do not read (a broken trusted file), its error as it leaves hostd: the line runs
  // without them, and the human sees why (O4). Without strict's "project settings: ": the row names the file already.
  const settingsErrorOf = (ps: { id: ProjectId }[]): Record<ProjectId, string> =>
    Object.fromEntries(
      ps.flatMap((x) => {
        try {
          settings.effective(x.id)
          return []
        } catch (e) {
          return [[x.id, settings.errorText(x.id, e).replace(/^project settings: /, '')]]
        }
      }),
    )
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
                queued: items.filter((r) => r.state === 'queued').length,
                halted: halted(x.id),
                keys: items.filter((r) => !OFF_LINE.includes(r.state) && !r.race).map((r) => r.key), // a twin's is no ticket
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
        const items = store
          .listItems(p.project)
          .filter((r) => !r.race) // a race's twin is no work of the human's: its item's log tells the race
          .map(mods().view)
        const log = store.listLog(p.project).map((r) => ({
          project: r.project,
          key: r.key,
          ts: r.ts,
          from: r.from_state,
          to: r.to_state,
          reason: r.reason && settings.redactStored(r.reason),
          run: r.run,
          by: r.by,
          p: r.p,
        })) // a question's or answer's gist: an agent's
        const ps = db.projects()
        const decisions = decisionsOf(p.project)
        const lessons = store.listLessons(p.project).map(mods().lessonOf)
        return {
          items,
          log,
          events: store.listEvents(p.project).map((e) => ({ ...e, text: e.text && settings.redactStored(e.text) })),
          halted: Object.fromEntries(ps.flatMap((x) => ((h) => (h ? [[x.id, h]] : []))(switches(x.id).halted))),
          next: mods().next(),
          paused: ps.filter((x) => paused(x.id)).map((x) => x.id),
          decisions,
          configured: Object.fromEntries(ps.map((x) => [x.id, config(x.id)]).filter(([, c]) => c)),
          mergeQueue: mods().mergeQueue(),
          week: Object.fromEntries(ps.filter((x) => config(x.id)).map((x) => [x.id, mods().weekSpent(x.id)])),
          admission: admissionOf(ps),
          lessons,
          signoff: signoffOf(ps),
          settingsError: settingsErrorOf(ps),
          releases: Object.fromEntries(
            ps.flatMap((x) =>
              ((r) =>
                r && config(x.id)?.release
                  ? [
                      [
                        x.id,
                        {
                          next: nextTag(r.tags[0]?.tag ?? null),
                          sha: r.cand,
                          tags: r.tags.map((t) => ({ ...t, n: store.releasedIn(x.id, t.tag) })),
                        },
                      ],
                    ]
                  : [])(switches(x.id).rel),
            ),
          ),
          providers: store.providersOut().map(({ project: _, ...x }) => x),
          slots: { wip: db.settings('host').factory?.wip ?? null, held: mods().held() },
        }
      },
      // The list's items cut to what the counts read (CountedItem), each without its verdict's and result's queries.
      counts: (): FactoryCounted =>
        counted({
          items: store
            .listItems(undefined)
            .filter((r) => !r.race)
            .map(mods().lightView),
          decisions: decisionsOf(),
          lessons: store.listLessons(undefined),
          admission: admissionOf(db.projects()),
          signoff: signoffOf(db.projects()),
          settingsError: settingsErrorOf(db.projects()),
        }),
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
                    real,
                    kind: (rows.get(k)?.kind ?? 'code') as FactoryKind,
                    doc: rows.get(k)?.done === 'document',
                    end: real.findLast((l) => ENDS.includes(l.to_state)),
                  },
                ]
          })
          const all = runsOf.filter((x) => !x.doc)
          const ended = all.filter((x) => x.end && x.end.ts >= since),
            n = (s: string) => ended.filter((x) => x.end!.to_state === s)
          const kept = n('kept'),
            escaped = n('escaped')
          const clean = (x: (typeof all)[number]) =>
            !x.ls.some((l) => l.reason?.startsWith('retry:')) // a defect sent back: a note
            && !x.real.some(
              (l) =>
                l.to_state === 'waiting-human'
                || l.to_state === 'escaped'
                || (l.from_state === 'reviewing' && l.to_state === 'working'),
            )
            && x.real.filter((l) => l.to_state === 'reviewing').length <= 1
          const merged = all.filter((x) => x.real.some((l) => l.to_state === 'merged' && l.ts >= since)),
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
                if (/^asked human\b|^to human: /.test(l.reason ?? '')) human = l.ts
                else if (/^answered by human |^ask closed /.test(l.reason ?? '') && human !== null)
                  ((humanMin += within(human, l.ts)), (human = null))
                else if (l.reason === 'question asked') asked.push(l.ts)
                else if (/^question (?:answered|declined|withdrawn) after/.test(l.reason ?? '') && asked.length)
                  humanMin += within(asked.shift()!, l.ts)
                else if (l.reason?.startsWith('question dropped'))
                  for (const t of asked.splice(0)) humanMin += within(t, l.ts)
              }
              real.forEach(
                (l, i) =>
                  void (
                    l.to_state === 'waiting-human'
                    && (humanMin += within(l.ts, real[i + 1]?.ts ?? (current?.state === 'waiting-human' ? now : l.ts)))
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
              merged = all.filter((x) => x.real.some((l) => l.to_state === 'merged' && at(l.ts)))
            return {
              kept: end.filter((x) => x.end!.to_state === 'kept').length,
              usd: end.reduce((t, x) => t + spent(x), 0),
              fpy: { k: merged.filter((x) => x.end?.to_state === 'kept' && clean(x)).length, n: merged.length },
              humanMin: Math.round(humanIn(a, b)),
            }
          })
          const [lo, hi] = wilson(kept.length, kept.length + escaped.length)
          // A reject: any move out of delivered but to accepted.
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
                    + x.real.filter((l) => l.from_state === 'delivered' && l.to_state !== 'accepted' && l.ts >= since)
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
            limited: {
              k: moved.filter((x) => x.real.some((l) => l.to_state === 'waiting-human' && overReason(l.reason ?? '')))
                .length,
              n: moved.length,
            },
            humanMin: Math.round(humanMin),
            inWindow: [...rows.values()].filter((r) => r.state === 'merged').length,
            daily,
            ...(kinds.length && { kinds }),
            ...(watchUsd > 0 && { watchUsd }),
            released: all.filter((x) => x.ls.some((l) => l.ts >= since && l.reason?.startsWith('released in '))).length,
            reinspects: all.reduce((t, x) => t + at(x, 'reviewing').filter((l, i) => i > 0 && l.ts >= since).length, 0),
            rounds: { prs: prs.length, n: prs.reduce((t, x) => t + at(x, 'reviewing').length, 0) },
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
        (p.project === undefined ? db.projects().map((x) => x.id) : [p.project]).map(routeOf),
    },
    routeOf,
  }
}
