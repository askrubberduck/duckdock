// local's factory line on demo (p1): no agents run, so items move only by the human's calls.

import { classIn, cycleIn, gist, holds, kindsFrom, readOf } from '../../hostd/factory-policy.ts'
import {
  because,
  canMove,
  resolveRefusal,
  queueOf,
  whyText,
  mergeQueueOf,
  type PlaceNote,
  type Result,
  rerank,
  classLimits,
  seatsFor,
  factoryOf,
  FACTORY_DEFAULTS,
  FACTORY_JUDGMENTS,
  FACTORY_KINDS,
  FACTORY_PROTECTED,
  GATE,
  HELD,
  LIVE,
  listed,
  OFF_LINE,
  reviewerPool,
  linePick,
  noBuilder,
  spawnBounds,
  agentOn,
  lineConfig,
  BEGUN,
  RUNNING,
  SYNCED,
  HostError,
  originKey,
  counted,
  rankable,
  waitOf,
} from '../../protocol.ts'
import type {
  FactoryWhy,
  FactoryAdmission,
  FactoryCounted,
  FactoryDecision,
  FactoryEvent,
  FactoryHalt,
  FactoryItem,
  FactoryLesson,
  FactoryLog,
  FactoryState,
  LineProject,
  ProjectId,
  Session,
  SessionId,
  ViewState,
} from '../../protocol.ts'
import { draftOf, onLineOf, rankOf, readyRowOf, ticketOpen } from '../../tickets-shared.ts'
import { lineItem, type LineItem, shownItem } from '../lane-fixture.ts'
import { escapable, reviewAgainOk, reworkOk } from '../lane.ts'
import { createMetrics } from './factory-metrics.ts'
import { createRelease } from './factory-release.ts'
import { seedFactory } from './factory-seed.ts'
import type { Ctx, Deps, Handlers } from './index.ts'
import { MOCK_ACCOUNTS, mockOut } from './seed.ts'
import { mockListed, mockView } from './tickets.ts'

const HUMAN = because('by', { by: 'the human' })

export function createFactory(cx: Deps, mods: () => Ctx) {
  const { H } = cx
  // hostd's settings.spawnOf: the human's layers (app, host, the repo's when it applies, local). The mock's repo files
  // set no spawn, so no file narrows them.
  const boundsOf = (host: string, project: ProjectId) => {
    const s = cx.call(host, 'settings.get', { project })
    return spawnBounds([s.app?.spawn, s.host.spawn, s.repoHeld ? undefined : s.repo?.spawn, s.local?.spawn])
  }
  const fItems: LineItem[] = [],
    fLog: FactoryLog[] = [],
    fEvents: FactoryEvent[] = [],
    fHalted = new Map<ProjectId, FactoryHalt>(),
    fPaused = new Set<ProjectId>(),
    fDecisions: FactoryDecision[] = [],
    fAdmission: Record<string, FactoryAdmission> = {},
    fLessons: FactoryLesson[] = []
  const release = createRelease(cx, fItems, fEvents)
  const fMove = (i: LineItem, to: FactoryState, why: FactoryWhy | null, by: string | null = null) => {
    if (!canMove(i.state, to)) throw new Error(`factory item ${i.key} cannot go from ${i.state} to ${to}`)
    const reason = why && whyText(why)
    fLog.push({
      project: i.project,
      key: i.key,
      run: i.run,
      ts: Date.now(),
      from: i.state,
      to,
      reason,
      by,
      p: null,
    })
    Object.assign(i, { state: to, why, ver: i.ver + 1, updatedAt: Date.now() })
    if (to !== 'reviewing') delete i.review // hostd's view has it only while reviewing
  }
  // hostd's toLine: the human's go queues it; its reason then its blockers', if any
  const toLine = (i: LineItem) => {
    fMove(i, 'queued', HUMAN, 'the human')
    i.why = i.blocked ? because('blockers', { keys: i.blockedBy.join(', ') }) : null
  }
  // hostd's view: the item with its waits.
  const shown = (i: LineItem) =>
    shownItem(i, {
      signoff: release.of(i.project).signoff ?? null,
      decision:
        fDecisions
          .filter((d) => listed(d) && !d.question && d.project === i.project && d.key === i.key && d.run === i.run)
          .sort((a, b) => b.id - a.id)[0] ?? null,
    })
  seedFactory(fItems, fLog, fEvents, fDecisions, fAdmission, fLessons)

  const api = {
    'factory.counts': (host): FactoryCounted => counted(api['factory.list'](host, {})),
    'factory.submit': () => {
      throw new Error('no agents in mock mode')
    },
    'factory.list': (host, p) => {
      // As hostd's: a project filters the rows alone; the records and the next start are of all the host's projects.
      const all = H(host).projects.map((x) => x.id),
        ids = all.filter((id) => !p.project || id === p.project) // ids are unique across hosts
      const mine = fItems.filter((i) => all.includes(i.project))
      // hostd's next start, its turns between projects aside: the first queued of a running line
      const first = queueOf(mine, (x) => x.createdAt).find((i) => !fHalted.has(i.project))
      return {
        items: mine.filter((i) => ids.includes(i.project)).map(shown),
        log: fLog.filter((l) => ids.includes(l.project)),
        events: fEvents.filter((e) => ids.includes(e.project)),
        host: {
          wip: mods().hostOf(host)?.factory?.wip ?? null, // hostd's: the host settings'
          next: first
            ? { project: first.project, key: first.key }
            : mine.some((i) => i.state === 'queued')
              ? 'full'
              : 'empty',
        },
        decisions: fDecisions.filter(
          (d) =>
            ids.includes(d.project)
            && listed(d)
            // decide's answers of a gate matter still open (hostd's openOf)
            && (!d.question
              || fItems.some(
                (i) => i.project === d.project && i.key === d.key && i.run === d.run && GATE.includes(i.state),
              )),
        ),
        lessons: fLessons.filter((l) => ids.includes(l.project) && l.state === 'proposed'),
        providers: mockOut.filter((x) => x.host === host).map((x) => x.out), // none in the demo; a test's
        projects: Object.fromEntries(
          all.map((id): [ProjectId, LineProject] => {
            const its = mine.filter((i) => i.project === id),
              e = cx.call(host, 'settings.get', { project: id }).effective,
              halted = fHalted.get(id)
            return [
              id,
              {
                ...(e.factory && { config: factoryOf(lineConfig({ ...FACTORY_DEFAULTS, ...e.factory }, e.tasks)) }),
                ...(halted && { halted }),
                ...(fPaused.has(id) && { paused: true }),
                // hostd's tick states (store toTick), its holds: an empty busy, no start under way here
                held: its.filter((i) => [...RUNNING, 'waiting-human'].includes(i.state) && holds(i, new Set())).length,
                // hostd's weekSpent (goesSince), roughly: what an agent, a chat or the tracker put in and left the gate this week
                week: its
                  .filter((i) => i.source !== 'human' && !GATE.includes(i.state))
                  .filter((i) => Date.now() - i.updatedAt < 7 * 86_400_000)
                  .reduce((n, i) => n + i.costUsd, 0),
                // hostd's mergeQueue: with a [factory.merge] rule
                mergeQueue: (e.factory?.merge && mergeQueueOf(its, (x) => x.createdAt)[id]) || [],
                ...(fAdmission[id] && { admission: fAdmission[id] }),
                ...release.of(id),
              },
            ]
          }),
        ),
      }
    },
    'factory.halt': (host, p) => {
      if (p.on !== fHalted.has(p.project))
        fEvents.push({
          project: p.project,
          ts: Date.now(),
          what: p.on ? 'halt' : 'resume',
          text: null,
          by: 'the human',
        })
      if (p.on) fHalted.set(p.project, { at: Date.now(), by: 'the human' })
      else fHalted.delete(p.project)
      return {}
    },
    'factory.ready': (host, p) => {
      const f = cx.call(host, 'settings.get', { project: p.project }).effective.factory ?? {},
        no = cx.call(host, 'settings.get', { project: p.project }).effective.factory
          ? ''
          : 'this project has no factory settings ([factory] in its settings)'
      const v = mockView(p.key),
        kinds = [...FACTORY_KINDS, ...Object.keys(f.kinds ?? {})]
      const rowOf = (key: string) => ({
        ...readyRowOf(mockView(key), kinds, onLineOf(fItems.find((i) => i.project === p.project && i.key === key)), no),
        blocks: [
          {
            id: 'instruction' as const,
            text: 'duckdock factory: do the task below in this worktree. Commit your work on this branch with a clear message, leave no uncommitted changes, then stop.',
          },
        ],
      })
      const rows = v.children
        ? v.children.filter((x) => x.category === 'todo' || x.category === 'started').map((x) => rowOf(x.key))
        : [rowOf(p.key)]
      const e = cx.call(host, 'settings.get', { project: p.project }).effective,
        own = lineConfig(f, e.tasks),
        { agent, model } = linePick(
          own,
          fItems.find((i) => i.project === p.project && i.key === p.key)?.class ?? null,
          { bounds: boundsOf(host, p.project), on: (a) => agentOn(mods().hostOf(host), a) },
        ) ?? { agent: 'claude' as const }
      return {
        key: p.key,
        title: v.ticket.title,
        epic: !!v.children,
        rows,
        judgments: FACTORY_JUDGMENTS.map((id) => ({ id, answer: null, reason: null, shadow: true })),
        line: {
          agent,
          model: model ?? null,
          route: false,
          reviewers: reviewerPool(own, agent),
          maxTurns: f.maxTurns ?? FACTORY_DEFAULTS.maxTurns,
          maxUsd: f.maxUsd ?? FACTORY_DEFAULTS.maxUsd,
          wip: f.wip ?? FACTORY_DEFAULTS.wip,
          queued: fItems.filter((i) => i.project === p.project && i.state === 'queued').length,
          gate: f.product?.role ?? null,
          halted: fHalted.has(p.project),
          protected: f.protected ?? FACTORY_PROTECTED,
        },
      }
    },
    'factory.enqueue': (host, p) => {
      const joined = mods().hostOf(host)?.hub
      if (!cx.call(host, 'settings.get', { project: p.project }).effective.factory)
        throw new Error('this project has no factory settings')
      // hostd's builderAgent: a model with no agent takes the line's pick, none in the bounds refused
      if (p.agent === undefined && p.model !== undefined) {
        const e = cx.call(host, 'settings.get', { project: p.project }).effective,
          c = lineConfig(e.factory!, e.tasks)
        if (!linePick(c, null, { bounds: boundsOf(host, p.project), on: (a) => agentOn(mods().hostOf(host), a) }))
          throw new HostError('refused', whyText(noBuilder(c, null)))
      }
      // before: hostd's, a queued key of this project checked first; each one queued goes before it (rerank)
      const before = p.before === null ? null : p.before?.toUpperCase(),
        queue = () =>
          queueOf(
            fItems.filter((x) => x.project === p.project),
            (x) => x.createdAt,
          )
      if (before && !queue().some((x) => x.key === before)) throw new Error(`${before} is not queued in this project`)
      // hostd's: at its place, before checked again; gone, last; one at the gate or blocked keeps none (notes)
      const place = (i: LineItem): Result<'factory.enqueue'> => {
        if (before === undefined) return { items: [shown(i)], skipped: [] }
        if (!rankable(i))
          return {
            items: [shown(i)],
            skipped: [],
            notes: [{ key: i.key, why: i.blocked ? 'blocked' : 'gate' }],
          }
        if (i.key === before) return { items: [shown(i)], skipped: [] }
        const here = before === null || queue().some((x) => x.key === before)
        for (const x of rerank(queue(), i.key, here ? before : null) ?? [])
          queue().find((y) => y.key === x.key)!.rank = x.rank
        return {
          items: [shown(i)],
          skipped: [],
          ...(!here && before && { notes: [{ key: i.key, why: 'gone' as const, before }] }),
        }
      }
      const v = mockView(p.key)
      if (v.children?.length) {
        // an epic: its open children, each as its own enqueue
        const open = v.children.filter(ticketOpen),
          items: FactoryItem[] = [],
          skipped: { key: string; reason: string }[] = [],
          notes: PlaceNote[] = []
        if (!open.length) throw new Error(`${p.key.toUpperCase()} is an epic with no open tickets`)
        for (const x of open)
          try {
            const r = cx.call(host, 'factory.enqueue', { ...p, key: x.key })
            for (const { key, parent } of r.items) {
              const i = fItems.find((y) => y.project === p.project && y.key === key)!
              i.parent = parent ?? p.key
              items.push(shown(i))
            }
            notes.push(...(r.notes ?? []))
          } catch (e) {
            skipped.push({ key: x.key, reason: (e as Error).message })
          }
        return { items, skipped, ...(notes.length && { notes }) }
      }
      // hostd's claim before the put (factory-gate.ts claim): a member with a hub asks it
      const origin = ((o) => o && originKey(o))(cx.proj(host, p.project).approvedOrigin) // hostd's claim: the approved one
      const asked = joined?.name && origin ? { hub: joined.name, epoch: joined.epoch, origin } : null
      if (asked) mods().hubAsk(host, asked.epoch, asked.hub, asked.origin, p.key.toUpperCase(), p.hub !== undefined)
      try {
        const old = fItems.find((i) => i.project === p.project && i.key === p.key)
        // hostd's read of the ticket (readOf): open, its kind one of the project's, its criteria; a fact failed: its
        // why (regate's), a blockers cycle's too (hostd's cycleOf).
        const read = (): { t: ReturnType<typeof readOf>; why?: never } | { t?: never; why: FactoryWhy } => {
          try {
            const t = readOf(kindsFrom(cx.call(host, 'settings.get', { project: p.project }).effective.factory), v)
            try {
              cycleIn(p.key.toUpperCase(), t.blockers, (k) => {
                const b = fItems.find((i) => i.project === p.project && i.key === k)
                return b?.blocked ? b.blockedBy : []
              })
            } catch (e) {
              throw Object.assign(e as Error, { fact: 'blockers' })
            }
            return { t }
          } catch (e) {
            return {
              why: because('notReady', { fact: (e as { fact?: string }).fact ?? 'ticket', text: (e as Error).message }),
            }
          }
        }
        const { t, why } = read()
        const facts = (t: ReturnType<typeof readOf>) => ({
          kind: t.kind,
          ...(t.done === 'document' && { doc: true as const }),
          prompt: t.prompt,
          url: t.url,
          parent: t.parent,
          parentTitle: t.parent_title,
          blockedBy: t.blockers,
          blocked: !!t.blockers.length,
        })
        const row = (i: LineItem) => ({ project: p.project, key: p.key, run: i.run, ts: Date.now(), p: null })
        // at the gate (hostd's put, gated): its ticket read again; a fact failed, it stays, its why journaled once a
        // change; else the human's go
        if (old && GATE.includes(old.state)) {
          if (!why) return (Object.assign(old, facts(t)), toLine(old), place(old))
          const text = whyText(why)
          if (text !== (old.why && whyText(old.why))) {
            fLog.push({ ...row(old), from: old.state, to: old.state, reason: text, by: null })
            Object.assign(old, { why, updatedAt: Date.now() })
          }
          if (old.state === 'deferred') fMove(old, 'proposed', why)
          return place(old)
        }
        if (old && !OFF_LINE.includes(old.state)) throw new Error(`${p.key} is on the line already`)
        if (old?.report)
          throw new Error(
            `${p.key} waits for you to see its acceptance by ${String(old.acceptedBy).replace(/^role:/, '')}`,
          )
        const run = (old?.run ?? 0) + 1,
          rank = old?.rank ?? rankOf(v.ticket) // hostd's atGate
        // hostd's put and regate: at the gate; a fact failed, with why, journaled; else the human's go (toLine)
        const i = why
          ? lineItem(p.project, p.key, 'proposed', Date.now(), {
              prompt: draftOf(v),
              url: v.ticket.url,
              run,
              rank,
              why,
            })
          : lineItem(p.project, p.key, 'proposed', Date.now(), { ...facts(t), run, rank })
        fItems.splice(0, fItems.length, ...fItems.filter((x) => x.project !== p.project || x.key !== p.key), i)
        fLog.push({ ...row(i), from: null, to: 'proposed', reason: null, by: null })
        if (why) fLog.push({ ...row(i), from: 'proposed', to: 'proposed', reason: whyText(why), by: null })
        else toLine(i)
        return place(i)
      } catch (e) {
        // hostd's drop: no item on the line, the claim freed
        const r = fItems.find((x) => x.project === p.project && x.key === p.key)
        if (asked && !(r && !OFF_LINE.includes(r.state)))
          mods().hubDrop(host, asked.hub, asked.origin, p.key.toUpperCase())
        throw e
      }
    },
    // hostd's room: the git projects with an origin, their line as the mock holds it; the builder's account: the
    // mock's of its agent.
    'factory.room': (host) => {
      const line = cx.call(host, 'factory.list', {}).projects
      const projects = H(host).projects.flatMap((x) => {
        const origin = x.approvedOrigin && originKey(x.approvedOrigin) // hostd's room: the approved one
        if (!origin) return []
        const e = cx.call(host, 'settings.get', { project: x.id }).effective,
          c = e.factory,
          mine = fItems.filter((i) => i.project === x.id),
          b =
            c
            && linePick(lineConfig(c, e.tasks), null, {
              bounds: boundsOf(host, x.id),
              on: (a) => agentOn(mods().hostOf(host), a),
            }),
          agent = b?.agent ?? 'claude'
        return [
          {
            project: x.id,
            origin,
            factory: !!b,
            intake: c?.intake?.status ?? null,
            wip: c?.wip ?? FACTORY_DEFAULTS.wip,
            held: line[x.id]?.held ?? 0,
            queued: mine.filter((i) => i.state === 'queued').length,
            halted: fHalted.has(x.id),
            keys: mine.filter((i) => !OFF_LINE.includes(i.state)).map((i) => i.key),
            builder: { agent, account: MOCK_ACCOUNTS.find((a) => a.agent === agent)?.id ?? null },
          },
        ]
      })
      return {
        hub: ((h) => (h?.name ? { name: h.name, epoch: h.epoch } : null))(mods().hostOf(host)?.hub),
        wip: mods().hostOf(host)?.factory?.wip ?? null,
        held: Object.values(line).reduce((n, x) => n + x.held, 0),
        queued: projects.reduce((a, x) => a + x.queued, 0),
        out: mockOut.filter((x) => x.host === host).map((x) => ({ agent: x.out.agent, account: x.out.account })),
        projects,
      }
    },
    // hostd's: the listing's keys in the intake status the line never had.
    'factory.intake': (host, p) => {
      const st = cx.call(host, 'settings.get', { project: p.project }).effective.factory?.intake?.status
      return {
        keys: st
          ? mockListed()
              .filter((t) => t.state.toLowerCase() === st.toLowerCase())
              .map((t) => t.key.toUpperCase())
              .filter((k) => !fItems.some((i) => i.project === p.project && i.key === k))
          : [],
      }
    },
    'factory.release': (host, p) => {
      const i = fItems.find((x) => x.project === p.project && x.key === p.key.toUpperCase())
      if (!i) throw new Error(`no factory item ${p.key}`)
      if (i.state === 'dropped' && i.why?.code === 'moved') return shown(i)
      // hostd's startedRun: this run began once (BEGUN) (queued again after it started); the seed's items carry
      // no full log: a run with a worktree started.
      const started =
        !!i.workspace
        || fLog.some((l) => l.project === i.project && l.key === i.key && l.run === i.run && BEGUN.includes(l.to))
      if (!SYNCED.includes(i.state) || started)
        throw new HostError(
          'started',
          `${i.key} is ${i.state}${started ? ', started' : ''}: only one not started moves`,
        )
      fMove(i, 'dropped', because('moved', { to: p.to }))
      return shown(i)
    },
    'factory.resolve': (host, p) => {
      const i = fItems.find((x) => x.project === p.project && x.key === p.key)
      if (!i) throw new Error(`${p.key} is not waiting for you`)
      const refusal = resolveRefusal(i.key, i.state, p.to)
      if (refusal) throw new Error(refusal)
      if (p.to === 'already' && i.why?.code !== 'already') throw new Error(`${p.key} claims nothing done already`)
      if (p.to === 'rework' && !reworkOk(shown(i))) throw new Error(`${p.key}'s builder chat is gone: queue it again`)
      if (p.to === 'reviewing' && p.note) throw new Error(`${p.key}: a review again takes no note`)
      if (p.to === 'reviewing' && i.doc && !i.result)
        throw new Error(`${p.key} has no document handed in: queue it again`)
      if (p.to === 'reviewing' && !i.workspace) throw new Error(`${p.key}'s workspace is gone: queue it again`)
      if (p.to === 'reviewing' && !reviewAgainOk(i)) throw new Error(`${p.key} has no commits ahead of the base branch`)
      if (p.to === 'pr' && i.doc)
        throw new Error(`${i.key} is a ${i.kind} item: its document goes to its acceptor, not to a PR`)
      if (p.to === 'pr' && !i.workspace) throw new Error(`${i.key} has no workspace branch`)
      if (p.to === 'pr') fMove(i, p.to, because('pr', { url: 'https://github.com/me/demo/pull/49', n: '49' }))
      else if (p.to === 'reviewing') {
        // hostd claims it again, then its step starts a new round
        fMove(i, 'claimed', HUMAN, 'the human')
        const round = (i.verdict?.round ?? 0) + 1
        fMove(i, 'reviewing', null)
        i.review = { round, seat: 0, seats: 1 }
      } else fMove(i, p.to === 'rework' ? 'working' : p.to, HUMAN, 'the human')
      return shown(i)
    },
    'factory.stop': (host, p) => {
      const i = fItems.find((x) => x.project === p.project && x.key === p.key)
      if (!i || !RUNNING.includes(i.state)) throw new Error(`${p.key} is not running`)
      fMove(i, 'waiting-human', because('stopped', {}), 'the human')
      return shown(Object.assign(i, { ask: null }))
    },
    // ENG-160's PR: two review rounds, the first's findings fixed but one; none for the rest (no PR this run)
    'factory.reviews': (host, p) =>
      p.key !== 'ENG-160'
        ? []
        : [
            {
              round: 1,
              reviewer: 'codex-reviewer',
              sha: 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678',
              verdict: 'changes',
              ts: Date.now() - 30 * 60_000,
              changed: null,
              url: 'https://github.com/me/demo/pull/48#pullrequestreview-1',
              findings: [
                {
                  path: 'src/export.ts',
                  line: 41,
                  text: 'legacy_id is dropped from the header',
                  status: 'fixed',
                  url: null,
                },
                { path: 'src/export.test.ts', line: 12, text: 'no test covers 10k rows', status: 'open', url: null },
              ],
            },
            {
              round: 2,
              reviewer: 'codex-reviewer',
              sha: '9c41d02aa1b2c3d4e5f60718293a4b5c6d7e8f90',
              verdict: 'approve',
              ts: Date.now() - 10 * 60_000,
              changed: ['src/export.ts', 'src/export.test.ts'],
              url: 'https://github.com/me/demo/pull/48#pullrequestreview-2',
              findings: [],
            },
          ],
    'factory.escape': (host, p) => {
      const i = fItems.find((x) => x.project === p.project && x.key === p.key)
      if (!i || !escapable(i))
        throw new Error(
          `${p.key} is ${!i ? 'not on the line' : HELD.includes(i.state) ? 'past its held window' : i.state}; only a merged run or a document a role accepted, in its held window, escapes`,
        )
      fMove(i, 'escaped', because('other', { text: p.reason }), 'the human')
      return shown(i)
    },
    ...release.api,
    'factory.settle': (host, p) => {
      const i = fItems.find((x) => x.project === p.project && x.key === p.key)
      if (i?.state !== 'escaped') throw new Error(`${p.key} has no escaped run to settle`)
      fLog.push({
        project: i.project,
        key: i.key,
        run: i.run,
        ts: Date.now(),
        from: i.state,
        to: i.state,
        reason: 'settled by the human',
        by: 'the human',
        p: null,
      })
      return shown(Object.assign(i, { unsettled: undefined }))
    },
    ...createMetrics(cx, fItems, fDecisions),
    'factory.verdict': () => {
      throw new Error('no reviewer chats in the demo')
    },
    'factory.propose': () => {
      throw new Error('no line agents in the demo')
    },
    'factory.result': () => {
      throw new Error('no line agents in the demo')
    },
    'factory.ask': () => {
      throw new Error('no line agents in the demo')
    },
    'factory.already': () => {
      throw new Error('no line agents in the demo')
    },
    'factory.role_answer': () => {
      throw new Error('no line agents in the demo')
    },
    'factory.plan': () => {
      throw new Error('no line agents in the demo')
    },
    'factory.answer': (host, p) => {
      const i = fItems.find((x) => x.project === p.project && x.key === p.key)
      if (i?.state !== 'working' || i.asking?.to !== 'human') throw new Error(`${p.key} asks the human nothing now`)
      fLog.push({
        project: i.project,
        key: i.key,
        run: i.run,
        ts: Date.now(),
        from: i.state,
        to: i.state,
        reason: `answered by human after ${Math.round((Date.now() - i.asking.ts) / 60_000)}m: ${gist(p.text)}`,
        by: 'the human',
        p: null,
      })
      const s = H(host).sessions.find((x) => x.id === i.session && x.asking?.key === i.key)
      if (s) {
        // its chat's question closed, the answer the builder's next message (hostd's reply)
        delete s.asking
        const text = `duckdock factory: the human's answer to your question:\n\n---\n${p.text.trim()}\n---\n\nCarry on with your task.`
        mods().push(host, s.id, {
          type: 'user',
          text,
          origin: { kind: 'factory', note: 'answer', ticket: i.key, reply: { by: 'human' }, body: p.text.trim() },
        })
        mods().play(host, s.id, mods().turn(host, s.id, text, false))
      }
      return shown(Object.assign(i, { asking: null, updatedAt: Date.now() }))
    },
    'factory.dispute_open': () => {
      throw new Error('no line agents in the demo')
    },
    'factory.accept_verdict': () => {
      throw new Error('no line agents in the demo')
    },
    'factory.decide': () => {
      throw new Error('no line agents in the demo')
    },
    'factory.confirm': (host, p) => {
      const d = fDecisions.find((x) => x.id === p.decision && x.project === p.project && x.pending)
      if (!d) throw new Error(`decision ${p.decision} waits for no confirmation`)
      const i = fItems.find((x) => x.project === d.project && x.key === d.key)
      if (p.ok && i && d.subject === 'gate' && d.verdict === 'go' && GATE.includes(i.state))
        fMove(i, 'queued', because('byNote', { by: `the human (${d.by})`, note: d.reason ?? '' }), 'the human')
      return Object.assign(d, { outcome: p.ok ? 'confirmed' : 'rejected', pending: false, updatedAt: Date.now() })
    },
    'factory.decisions': (host, p) => {
      const q = p.query?.trim().toLowerCase() ?? '',
        ids = H(host).projects.map((x) => x.id)
      return fDecisions
        .filter(
          (d) =>
            ids.includes(d.project)
            && (!p.project || d.project === p.project)
            && (!q
              || [d.key, d.verdict, d.reason, d.matter, d.by, d.outcome].some((x) => x?.toLowerCase().includes(q))),
        )
        .reverse()
    },
    'factory.resume': (host, p) => (fPaused.delete(p.project), {}),
    'factory.providerResume': (host, p) => {
      const n = mockOut.findIndex((x) => x.host === host && x.out.key === p.key)
      if (n < 0) throw new Error(`no provider ${p.key.slice(0, 100)} out`) // as hostd: none of that key is
      mockOut.splice(n, 1)
      return {}
    },
    'factory.revise': () => {
      throw new Error('no line agents in the demo')
    },
    'factory.watch_eval': (host, p) => {
      const a = fAdmission[p.project]
      if (!a) throw new Error(`project ${p.project} has no watch ([factory.watch] model)`)
      a.eval = { model: a.model, n: 10, agree: 9, at: Date.now(), weekly: false }
      Object.assign(a, { admitted: true, lost: false })
      return a.eval
    },
    'factory.decide_eval': () => [],
    'factory.lessons': (host, p) => fLessons.filter((l) => l.project === p.project).reverse(),
    'factory.lesson': (host, p) => {
      const l = fLessons.find((x) => x.id === p.id && x.project === p.project)
      if (!l || l.state !== (p.verdict === 'retire' ? 'active' : 'proposed'))
        throw new Error(`no lesson ${p.id} to ${p.verdict}`)
      return Object.assign(l, {
        state: p.verdict === 'approve' ? 'active' : 'retired',
        ...(p.text?.trim() && { text: p.text.trim() }),
        updatedAt: Date.now(),
      })
    },
    'factory.dispute': (host, p) => {
      const i = fItems.find((x) => x.project === p.project && x.key === p.key)
      if (i?.state !== 'working' || !i.dispute) throw new Error(`${p.key} has no open dispute`)
      const note = p.note?.trim()
      fLog.push({
        project: i.project,
        key: i.key,
        run: i.run,
        ts: Date.now(),
        from: i.state,
        to: i.state,
        reason: `dispute ${p.verdict === 'keep' ? 'kept' : 'dropped'} by the human${note ? `: ${note}` : ''}`,
        by: 'the human',
        p: null,
      })
      if (p.verdict === 'drop')
        fLog.push({
          project: i.project,
          key: i.key,
          run: i.run,
          ts: Date.now(),
          from: i.state,
          to: i.state,
          reason: `criterion dropped: ${i.dispute.text}`,
          by: null,
          p: null,
        })
      const s = H(host).sessions.find((x) => x.id === i.session)
      if (s) {
        // the builder told, its verdict on its user event (hostd's disputeReply)
        const body =
          p.verdict === 'drop'
            ? `the human dropped criterion ${i.dispute.criterion} for this task: the next review leaves it out.${note ? ` The human's note: ${note}` : ''} Carry on with your task.`
            : `the human keeps criterion ${i.dispute.criterion}: ${note || 'it stays'}. Carry on with your task: meet it.`
        mods().push(host, s.id, {
          type: 'user',
          text: `duckdock factory: ${body}`,
          origin: {
            kind: 'factory',
            note: 'answer',
            ticket: i.key,
            dispute: { criterion: i.dispute.criterion, verdict: p.verdict },
            body,
          },
        })
      }
      return shown(Object.assign(i, { dispute: null, updatedAt: Date.now() }))
    },
    'factory.accept': (host, p) => {
      const i = fItems.find((x) => x.project === p.project && x.key === p.key)
      if (p.verdict === 'seen') {
        if (i?.state !== 'accepted' || !i.report) throw new Error(`${p.key} has no acceptance by a role to see`)
        fLog.push({
          project: i.project,
          key: i.key,
          run: i.run,
          ts: Date.now(),
          from: i.state,
          to: i.state,
          reason: 'seen by the human',
          by: 'the human',
          p: null,
        })
        return shown(Object.assign(i, { report: false }))
      }
      if (i?.state === 'pr' && p.verdict === 'accept' && i.sha) {
        // [factory.merge]: the human's accept on its sha
        fLog.push({
          project: i.project,
          key: i.key,
          run: i.run,
          ts: Date.now(),
          from: i.state,
          to: i.state,
          reason: `accepted by the human at ${i.sha.slice(0, 12)}`,
          by: 'the human',
          p: null,
        })
        return shown(Object.assign(i, { signed: i.sha, mergeWhy: null }))
      }
      if (i?.state !== 'delivered') throw new Error(`${p.key} is not delivered`)
      const note = p.note?.trim()
      if (p.verdict === 'accept')
        (fMove(i, 'accepted', note ? because('byNote', { by: 'the human', note }) : HUMAN, 'the human'),
          (i.acceptedBy = 'human'))
      else {
        fMove(
          i,
          'working',
          because(note ? 'rejectedNote' : 'rejected', { by: 'the human', note: note ?? '' }),
          'the human',
        )
        i.attempts++
      }
      return shown(i)
    },
    'factory.class': (host, p) => {
      const i = fItems.find((x) => x.project === p.project && x.key === p.key)
      if (!i) throw new Error(`${p.key} is not on the line`)
      if (OFF_LINE.includes(i.state)) throw new Error(`${i.key} is ${i.state}: its class is settled`)
      const f = cx.call(host, 'settings.get', { project: p.project }).effective.factory
      classIn(p.class)
      const l = classLimits(p.class, f)
      return shown(
        Object.assign(i, {
          class: p.class,
          classBy: 'human' as const,
          limits: { ...l, reviewers: seatsFor(l.reviewers, !!i.doc) }, // as hostd's view: a document's at least one
        }),
      )
    },
    'factory.rank': (host, p) => {
      const key = p.key.toUpperCase(),
        i = fItems.find((x) => x.project === p.project && x.key === key)
      if (!i) throw new Error(`no factory item ${key} in project ${p.project}`)
      if (!rankable(i)) throw new Error(`${i.key} is ${i.blocked ? 'blocked' : i.state}: only a queued item is ordered`)
      const queue = queueOf(
        fItems.filter((x) => x.project === p.project),
        (x) => x.createdAt,
      )
      const ranks = rerank(queue, i.key, p.before?.toUpperCase() ?? null)
      if (!ranks) throw new Error(`${p.before} is not queued in this project`)
      for (const x of ranks) queue.find((y) => y.key === x.key)!.rank = x.rank
      return shown(i)
    },
    'factory.gate': (host, p) => {
      const i = fItems.find((x) => x.project === p.project && x.key === p.key)
      if (!i || !GATE.includes(i.state)) throw new Error(`${p.key} is not at the gate`)
      const note = p.note?.trim()
      if (p.verdict === 'clarify') {
        if (!note) throw new Error('clarify needs a note: what to clarify')
        fLog.push({
          project: i.project,
          key: i.key,
          run: i.run,
          ts: Date.now(),
          from: i.state,
          to: i.state,
          reason: `clarify: ${note}`,
          by: 'the human',
          p: null,
        })
        return shown(Object.assign(i, { why: because('clarify', { note }) }))
      }
      if ((p.kind || p.blockedBy) && !i.key.startsWith('FP-'))
        throw new Error(`${i.key}'s kind and blockers are its ticket's: edit the ticket`)
      if (p.kind) i.kind = p.kind
      if (p.class !== undefined && p.verdict !== 'go') throw new Error(`class goes with go, not ${p.verdict}`)
      const f = cx.call(host, 'settings.get', { project: p.project }).effective.factory
      if (p.class !== undefined) classIn(p.class)
      if (p.class) {
        const l = classLimits(p.class, f)
        Object.assign(i, {
          class: p.class,
          classBy: 'human',
          limits: { ...l, reviewers: seatsFor(l.reviewers, !!i.doc) },
        })
      }
      if (p.verdict === 'research') {
        const key = `FP-${fItems.filter((x) => x.key.startsWith('FP-')).length + 1}`
        fItems.push({
          ...i,
          key,
          state: 'queued',
          kind: 'research',
          doc: true,
          limits: { ...i.limits, reviewers: seatsFor(i.limits.reviewers, true) }, // a document's, as hostd's view
          source: 'human',
          spawnedFrom: i.key,
          why: null,
          prompt: `Research: ${i.prompt.split('\n')[0]}\n\n${i.prompt}`,
          url: null,
          createdAt: Date.now(),
          updatedAt: Date.now(),
        })
        fLog.push({
          project: i.project,
          key,
          run: 1,
          ts: Date.now(),
          from: null,
          to: 'queued',
          reason: `research for ${i.key}`,
          by: 'the human',
          p: null,
        })
        if (i.state === 'proposed') fMove(i, 'deferred', because('after', { key }), 'the human')
        return shown(i)
      }
      fMove(
        i,
        p.verdict === 'go' ? 'queued' : p.verdict === 'defer' ? 'deferred' : 'dropped',
        note ? because('other', { text: note }) : HUMAN,
        'the human',
      )
      if (p.verdict === 'go' && p.blockedBy?.length) Object.assign(i, { blockedBy: p.blockedBy, blocked: true })
      return shown(i)
    },
    // A view builds at once here, its end told as hostd's; its serve is the workspace's last port (else 20009).
    'view.run': (host, p) => {
      const i = fItems.find((x) => x.project === p.project && x.key === p.key),
        s = {
          name: p.name,
          state: 'ready' as const,
          stage: i ? (i.state === 'proposed' ? ('gate' as const) : ('accept' as const)) : ('manual' as const),
        }
      const put = (vs: ViewState[] = []) => [...vs.filter((x) => x.name !== p.name), s]
      if (i) i.views = put(i.views)
      // its dir's workspace's views: the workspace's own, or an item's at accept (built in its workspace)
      const wid = p.workspace ?? (s.stage === 'accept' ? i?.workspace : null),
        w = wid ? cx.ws(host, wid) : undefined
      if (w) (Object.assign(w, { views: put(w.views) }), cx.emit({ type: 'hosts', host }))
      cx.emit({
        type: 'view',
        host,
        at: p.workspace ? { workspace: p.workspace } : { project: p.project!, key: p.key! },
        ws: p.workspace ?? i?.workspace ?? null,
        v: s,
      })
      return s
    },
    // Built first unless ready, as hostd's.
    'view.open': (host, p) => {
      const vs = p.workspace
        ? cx.ws(host, p.workspace).views
        : fItems.find((x) => x.project === p.project && x.key === p.key)?.views
      if (vs?.find((x) => x.name === p.name)?.state !== 'ready') cx.call(host, 'view.run', p)
      return { port: (H(host).workspaces.find((w) => w.id === p.workspace)?.port ?? 20000) + 9 }
    },
  } satisfies Partial<Handlers>
  return {
    api,
    // hostd's factory.ask: the item asks, its chat's row says so (one open at a time)
    lineAsk: (s: Session, id: SessionId, input: unknown) => {
      const { question, options } = input as {
          question: string
          options?: { label: string; description?: string }[]
        },
        asking = { to: 'human', question, ...(options && { options }), ts: Date.now() }
      const key = `ENG-${170 + fItems.length}`
      fItems.push({
        ...fItems.find((x) => x.key === 'ENG-166')!,
        key,
        project: s.workspace.projectId,
        session: id,
        asking,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      })
      const q = waitOf(shown(fItems.at(-1)!), 'question')
      if (q) s.asking = { ...q, project: s.workspace.projectId, key }
      s.owes = true
    },
    // As hostd's letGo: the mock's projects are each on one host.
    letGo: (host: string, to: string) => {
      const ps = cx.hosts.find((h) => h.name === host)?.projects ?? []
      for (const i of fItems)
        if (ps.some((p) => p.id === i.project) && SYNCED.includes(i.state) && !i.workspace)
          fMove(i, 'dropped', because('moved', { to }))
    },
    answered: (session: string, ask: string) => {
      for (const i of fItems) if (i.session === session && i.ask?.id === ask) i.ask = null
    },
    // As hostd's: an item on the line works or reviews with the chat.
    onLine: (session: string) =>
      fItems.some(
        (i) => (i.session === session && LIVE.includes(i.state)) || (i.reviewer === session && i.state === 'reviewing'),
      ),
  }
}
