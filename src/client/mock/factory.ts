// local's factory line on demo (p1): no agents run, so items move only by the human's calls.

import { lineView, pathView, ticketReads, waysView } from '../../hostd/factory/path.ts'
import { retryLeft } from '../../hostd/factory/policy/line.ts'
import { classIn, cycleIn, gist, holds, kindsFrom, readOf } from '../../hostd/factory/policy/policy.ts'
import { wentSo } from '../../hostd/factory/policy/verdict.ts'
import { Duration } from '../../lib/time.ts'
import {
  didUndo,
  FOREMAN_KINDS,
  FOREMAN_USD,
  type ForemanDid,
  type ForemanKind,
  type ForemanPast,
  advisesOn,
  because,
  LINE,
  lineOf,
  nextOf,
  standsFast,
  talkMove,
  reaches,
  actsOf,
  inWindow,
  refusalOf,
  queueOf,
  whyText,
  loggedAs,
  type FactoryLogWhy,
  mergeQueueOf,
  type PlaceNote,
  type Result,
  rerank,
  classLimits,
  seatsFor,
  FACTORY_DEFAULTS,
  FACTORY_KINDS,
  FACTORY_PROTECTED,
  reviewerPool,
  linePick,
  noBuilder,
  spawnBounds,
  agentOn,
  lineConfig,
  HostError,
  originKey,
  counted,
  rankable,
  waitOf,
  needOf,
  titleOf,
  foremanKind,
  callsBots,
  shelved,
  placeOf,
  atGate,
  notStarted,
  isBegun,
  isLive,
  isEnd,
  isOffLine,
  hasWindow,
  takesWip,
  nameOf,
  actOfAnswer,
  askedBy,
  wordsIn,
  HUMAN_BY,
} from '../../protocol.ts'
import type {
  ActId,
  FactoryAct,
  FactoryWhy,
  FactoryCause,
  FactoryLineTalk,
  FactoryOffer,
  FactoryCauseSeen,
  FactoryCounted,
  FactoryDecision,
  FactoryEvent,
  FactoryHalt,
  FactoryItem,
  FactoryLog,
  Place,
  LineProject,
  ProjectId,
  Session,
  SessionId,
  Talk,
  TalkBody,
  TalkSaid,
} from '../../protocol.ts'
import { draftOf, onLineOf, rankOf, readyRowOf, ticketOpen } from '../../trackers/shared.ts'
import { factsIn, lineItem, type LineItem, shownItem, stand } from '../factory/lane-fixture.ts'
import { createMetrics } from './factory-metrics.ts'
import { createRelease } from './factory-release.ts'
import { seedFactory } from './factory-seed.ts'
import type { Ctx, Deps, Handlers } from './index.ts'
import { MOCK_ACCOUNTS, mockOut } from './seed.ts'
import { mockListed, mockView } from './tickets.ts'

// A cause as hostd's list has it, past its proposal.
const seenOf = (
  { id, project, name, fails, trail }: FactoryCause,
  x: Pick<FactoryCauseSeen, 'state' | 'form' | 'landed'> & { item?: string },
): FactoryCauseSeen => ({ id, project, name, fails, trail, item: null, ...x })
const HUMAN = because('by', { by: HUMAN_BY })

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
    fDecisions: FactoryDecision[] = [],
    fCauses: FactoryCause[] = [],
    fOffers: FactoryOffer[] = [],
    fChat = new Map<string, FactoryLineTalk[]>(), // by host
    fDid: ForemanDid[] = [], // what the foreman did without the human
    fTaken: FactoryOffer[] = [], // the rules that the human took
    fSeen: FactoryCauseSeen[] = [], // the causes that wait for no answer
    fTalk = new Map<string, Talk[]>() // by key
  // hostd's weekSpent (goesSince), roughly: what an agent, a chat or the tracker put in and left the gate this week
  const weekOf = (p: ProjectId) =>
    fItems
      .filter((i) => i.project === p && i.source !== 'human' && !atGate(placeOf(i)))
      .filter((i) => Date.now() - i.updatedAt < Duration.Week)
      .reduce((n, i) => n + i.costUsd, 0)
  const release = createRelease(cx, fItems, fEvents)
  const originAt = (host: string, id: string) => H(host).projects.find((x) => x.id === id)?.origin ?? undefined
  const hostOf = (i: LineItem) => cx.hosts.find((h) => h.projects.some((p) => p.id === i.project))!.name // a project is on one host
  const settingsOf = (host: string, i: LineItem) => cx.call(host, 'settings.get', { project: i.project }).effective
  const stepsIn = (i: LineItem) => lineOf(settingsOf(hostOf(i), i)).line ?? LINE
  const rulesOf = (i: LineItem) => {
    const c = settingsOf(hostOf(i), i).factory
    return { check: !!c?.check?.length, merge: !!c?.merge }
  }
  const factsOf = (i: LineItem) => ({ ...factsIn(i, rulesOf(i)), retryLeft: retryLeft(i) })
  const fMove = (i: LineItem, to: Place, why: FactoryWhy | null, by: string | null = null) => {
    if (!reaches(stepsIn(i), placeOf(i), to, factsOf(i)))
      throw new Error(`factory item ${i.key} cannot go from ${placeOf(i)} to ${to}`)
    fLog.push({
      project: i.project,
      key: i.key,
      run: i.run,
      ts: Date.now(),
      from: placeOf(i),
      to,
      ...loggedAs(why),
      by,
    })
    const fast = to === 'hold' && standsFast(placeOf(i)) // its why stays its PR's, or its merge's
    Object.assign(i, {
      ...(to === 'hold' ? { hold: 1 } : stand(to)),
      ...(fast ? { holdWhy: why } : { why, holdWhy: null }),
      ver: i.ver + 1,
      asked: null,
      updatedAt: Date.now(),
    })
    if (to !== 'review') delete i.review // hostd's view has it only while its round is open
  }
  // hostd's toLine: the human's go queues it; its reason then its blockers', if any
  const toLine = (i: LineItem) => {
    fMove(i, 'queued', HUMAN, HUMAN_BY)
    i.why = i.blocked ? because('blockers', { keys: i.blockedBy.join(', '), off: '' }) : null
  }
  const openPr = (i: LineItem) => {
    if (fHalted.has(i.project)) throw new Error(`the line of ${i.project} is halted: no PR is made`)
    fMove(i, 'pr', because('pr', { url: 'https://github.com/me/demo/pull/49', n: '49' }))
  }
  // those whose foreman answers
  const linesOf = (host: string) =>
    H(host)
      .projects.map((x) => x.id)
      .filter((project) => {
        const { factory } = cx.call(host, 'settings.get', { project }).effective
        return !!factory && factory.foreman?.model !== false
      })
  const queueIn = (project: string) =>
    queueOf(
      fItems.filter((x) => x.project === project),
      (x) => x.createdAt,
    )
  const putRanks = (project: string, ranks: NonNullable<ReturnType<typeof rerank>>) => {
    const queue = queueIn(project)
    for (const x of ranks) queue.find((y) => y.key === x.key)!.rank = x.rank
  }
  // hostd's view: the item with its waits.
  const shown = (i: LineItem) => {
    const { check, merge: merges } = rulesOf(i)
    return shownItem(i, {
      merges,
      check,
      line: stepsIn(i),
    })
  }
  // hostd's putMade: a task that the human said yes to, queued
  const putMade = (project: ProjectId, prompt: string, from: string) => {
    const key = fpNext()
    fItems.push(
      lineItem(project, key, 'queued', Date.now(), {
        prompt,
        source: 'agent',
        spawnedFrom: from,
        why: HUMAN,
      }),
    )
    fLog.push({
      project: project,
      key,
      run: 1,
      ts: Date.now(),
      from: 'proposed',
      to: 'queued',
      reason: whyText(HUMAN),
      by: HUMAN_BY,
    })
    return key
  }
  seedFactory(fItems, fLog, fEvents, fDecisions, fCauses, fSeen, fTalk, fOffers, fDid)

  const talk = <K extends TalkSaid>(i: LineItem, kind: K, body: TalkBody<K>) =>
    fTalk.set(i.key, [...(fTalk.get(i.key) ?? []), { kind, run: i.run, ts: Date.now(), ...body } as Talk])
  // hostd's talkOf: what was said, the human's own messages in the item's chats, its verdicts and moves.
  const threadOf = (host: string, i: LineItem): Talk[] => {
    const kept = fTalk.get(i.key) ?? []
    const said = shown(i).chats.flatMap((c) =>
      (c.session ? mods().events(c.session) : []).flatMap((e): Talk[] =>
        e.type === 'user' && !e.relay && !e.origin
          ? [{ kind: 'said', run: i.run, ts: e.ts, to: c.role, seat: c.seat, text: e.text }]
          : [],
      ),
    )
    const v = i.verdict
    const verdict: Talk[] =
      v && !kept.some((x) => x.kind === 'verdict')
        ? [{ kind: 'verdict', ...v, seat: 0, agent: i.reviewerAgent ?? 'codex', model: null }]
        : []
    const moves = fLog
      .filter((l) => l.project === i.project && l.key === i.key && talkMove(l))
      .map((log): Talk => ({ kind: 'move', run: log.run, ts: log.ts, log }))
    return [...verdict, ...kept, ...said, ...moves].sort((a, b) => a.ts - b.ts)
  }
  // A step of the human's that leaves the item where it is, in its journal.
  const said = (i: LineItem, why: FactoryLogWhy, by: string | null = HUMAN_BY) =>
    fLog.push({
      project: i.project,
      key: i.key,
      run: i.run,
      ts: Date.now(),
      from: placeOf(i),
      to: placeOf(i),
      ...loggedAs(why),
      by,
    })
  const setClass = (host: string, i: LineItem, cls: string) => {
    classIn(cls)
    const l = classLimits(cls, settingsOf(host, i).factory)
    // as hostd's view: a document's at least one
    Object.assign(i, { class: cls, classBy: 'human', limits: { ...l, reviewers: seatsFor(l.reviewers, !!i.doc) } })
  }
  // The verdict on the dispute: its builder told, the verdict on its user event (hostd's disputeBy).
  const ruled = (host: string, i: LineItem, verdict: 'keep' | 'drop', text?: string) => {
    const d = i.dispute!,
      note = text?.trim()
    said(i, `dispute ${verdict === 'keep' ? 'kept' : 'dropped'} by the human${note ? `: ${note}` : ''}`)
    if (verdict === 'drop') said(i, `criterion dropped: ${d.text}`, null)
    talk(i, 'ruling', { by: HUMAN_BY, criterion: d.criterion, verdict, ...(note && { note }) })
    const s = H(host).sessions.find((x) => x.id === i.session)
    if (s) {
      const body =
        verdict === 'drop'
          ? `the human dropped criterion ${d.criterion} for this task: the next review leaves it out.${note ? ` The human's note: ${note}` : ''} Carry on with your task.`
          : `the human keeps criterion ${d.criterion}: ${note || 'it stays'}. Carry on with your task: meet it.`
      mods().push(host, s.id, {
        type: 'user',
        text: `duckdock factory: ${body}`,
        origin: { kind: 'factory', note: 'answer', ticket: i.key, dispute: { criterion: d.criterion, verdict }, body },
      })
    }
    if (verdict === 'drop' && i.own) i.own = i.own.filter((x) => x.id !== d.criterion)
    Object.assign(i, { dispute: null, updatedAt: Date.now() })
  }
  const fpNext = () => `FP-${fItems.filter((x) => x.key.startsWith('FP-')).length + 1}`
  // The gate's fields that go with a verdict.
  const gateKind = (i: LineItem, a: { kind?: string; blockedBy?: string[] }) => {
    if ((a.kind || a.blockedBy) && !i.key.startsWith('FP-'))
      throw new Error(`${i.key}'s kind and blockers are its ticket's: edit the ticket`)
    if (a.kind) i.kind = a.kind
  }
  const noteText = (note?: string) => (note?.trim() ? `: ${note.trim()}` : '')
  const noteWhy = (note?: string) => (note?.trim() ? because('other', { text: note.trim() }) : HUMAN)
  // A document that a review failed goes as its work goes on (hostd's refusedDoc).
  const refuse = (i: LineItem) => {
    if (i.verdict?.criteria.some((x) => !x.pass)) i.result = null
  }
  // Each of the human's acts, as hostd's (its Effects): the checks hostd's I/O makes are these facts here.
  const effects: {
    [K in ActId]: (host: string, i: LineItem, a: Extract<FactoryAct, { do: K }>) => unknown
  } = {
    answer: (host, i, { text }) => {
      said(i, {
        code: 'humanAnswered',
        text: `answered by human after ${Math.round((Date.now() - i.asking!.ts) / Duration.Minute)}m: ${gist(text)}`,
      })
      talk(i, 'answer', { by: HUMAN_BY, text: text.trim() })
      const s = H(host).sessions.find((x) => x.id === i.session && x.asking?.key === i.key)
      if (s) {
        // its chat's question closed, the answer the builder's next message (hostd's answerIn)
        delete s.asking
        const body = text.trim(),
          msg = `duckdock factory: the human's answer to your question:\n\n---\n${body}\n---\n\nCarry on with your task.`
        mods().push(host, s.id, {
          type: 'user',
          text: msg,
          origin: { kind: 'factory', note: 'answer', ticket: i.key, reply: true, body },
        })
        mods().play(host, s.id, mods().turn(host, s.id, msg, false))
      }
      Object.assign(i, { asking: null, updatedAt: Date.now() })
    },
    keep: (host, i, { note }) => ruled(host, i, 'keep', note),
    dropCriterion: (host, i, { note }) => ruled(host, i, 'drop', note),
    choose: (_, i, a) => {
      if (fHalted.has(i.project)) throw new Error(`the line is halted: ${i.key} waits for it to run again`)
      const note = a.note?.trim() ?? ''
      if (a.outcome === 'accept') {
        fMove(i, 'accepted', note ? because('byNote', { by: HUMAN_BY, note }) : HUMAN, HUMAN_BY)
        i.acceptedBy = 'human'
      } else {
        const { to, spends } = nextOf(stepsIn(i), 'accept', 'reject', factsOf(i))
        fMove(i, to, because(note ? 'rejectedNote' : 'rejected', { by: HUMAN_BY, note }), HUMAN_BY)
        if (spends) i.attempts++
      }
    },
    go: (host, i, a) => {
      gateKind(i, a)
      if (a.class !== undefined) setClass(host, i, a.class)
      fMove(i, 'queued', noteWhy(a.note), HUMAN_BY)
      if (a.blockedBy?.length) Object.assign(i, { blockedBy: a.blockedBy, blocked: true })
    },
    kill: (_, i, { note }) => fMove(i, 'dropped', noteWhy(note), HUMAN_BY),
    defer: (_, i, a) => (gateKind(i, a), fMove(i, 'deferred', noteWhy(a.note), HUMAN_BY)),
    clarify: (_, i, a) => {
      if (placeOf(i) !== 'proposed') throw new Error(`${i.key} is deferred; go it first`)
      const note = a.note?.trim()
      if (!note) throw new Error('clarify needs a note: what to clarify')
      gateKind(i, a)
      i.why = because('clarify', { note })
      i.advice = null // hostd shows none: it was on the text before
      said(i, i.why)
    },
    research: (_, i) => {
      if (i.writes)
        throw new Error(
          `${i.key} is a batch of tracker writes, applied on go and never run: no kind, blockers or research`,
        )
      const key = fpNext()
      fItems.push({
        ...i,
        key,
        ...stand('queued'),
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
        by: HUMAN_BY,
      })
      if (placeOf(i) === 'proposed') fMove(i, 'deferred', because('after', { key }), HUMAN_BY)
    },
    split: (_, i, { note }) => {
      const key = fpNext(),
        now = Date.now(),
        prompt = note.trim(),
        same = fItems.find((x) => x.prompt === prompt && !isOffLine(placeOf(x)))
      if (same) throw new Error(`the same task is ${same.key} (${placeOf(same)})`)
      fItems.push({
        ...i,
        ...{ key, ...stand('proposed'), kind: 'code', doc: undefined, source: 'agent', spawnedFrom: i.key },
        ...{ why: null, advice: null, prompt, url: null, createdAt: now, updatedAt: now },
      })
      const at = { project: i.project, key, run: 1, ts: now, by: null }
      fLog.push({ ...at, from: null, to: 'proposed', reason: `from ${i.key}` })
      fMove(i, 'deferred', because('split', { keys: key }), HUMAN_BY)
    },
    sign: (_, i, { note }) => {
      said(i, `accepted by the human at ${i.sha!.slice(0, 12)}${noteText(note)}`)
      Object.assign(i, { signed: i.sha, mergeWhy: null })
    },
    rerun: (_, i) => fMove(i, i.step!, i.why, HUMAN_BY),
    skip: (_, i) => {
      // hostd's: its first outcome that goes forward
      const line = stepsIn(i),
        n = line.findIndex((s) => s.id === i.step)
      const to = wordsIn(line[n]!)
        .map((w) => nextOf(line, i.step!, w, factsOf(i)).to)
        .find((x) => line.findIndex((s) => s.id === x) > n)
      if (!to) throw new Error(`no outcome of the step ${nameOf(i.step!)} goes on`)
      fMove(i, to, i.why, HUMAN_BY)
    },
    rework: (_, i) => {
      if (!offers(i, 'rework')) throw new Error(`${i.key}'s builder chat is gone: queue it again`)
      refuse(i)
      fMove(i, 'build', HUMAN, HUMAN_BY)
    },
    swap: (_, i) => (refuse(i), fMove(i, 'build', HUMAN, HUMAN_BY), (i.attempts = 0)),
    already: (_, i) => {
      if (i.why?.code !== 'already') throw new Error(`${i.key} claims nothing done already`)
      fMove(i, 'already', HUMAN, HUMAN_BY)
    },
    reviewAgain: (_, i) => {
      if (i.doc && !i.result) throw new Error(`${i.key} has no document handed in: queue it again`)
      if (!i.workspace) throw new Error(`${i.key}'s workspace is gone: queue it again`)
      if (!offers(i, 'reviewAgain')) throw new Error(`${i.key} has no commits ahead of the base branch`)
      const { to } = nextOf(stepsIn(i), 'build', 'pass', factsOf(i)) // judged as its builder's claim is
      if (to === 'pr') return openPr(i)
      fMove(i, to, HUMAN, HUMAN_BY)
      if (to === 'review') i.review = { round: (i.verdict?.round ?? 0) + 1, seat: 0, seats: 1 }
    },
    amend: (host, i, a) => {
      const to = a.to.trim().replace(/\s+/g, ' '),
        own = i.own!,
        { id, text: from } = own.find((x) => x.id === a.criterion)!,
        was = i.amended?.find((x) => x.id === id)
      const kinds = (i.verdict?.criteria ?? []).filter((x) => !own.some((y) => y.id === x.id))
      if ([...own, ...kinds].some((x) => x.text === to)) throw new Error(`${i.key} has this criterion already`)
      effects.reviewAgain(host, i, { do: 'reviewAgain' })
      i.own = own.map((x) => (x.id === id ? { id, text: to } : x))
      i.amended = [
        ...(i.amended ?? []).filter((x) => x !== was),
        ...(was?.from === to ? [] : [{ id, from: was?.from ?? from, to }]),
      ]
      said(i, `criterion ${id} changed: ${to}`)
      talk(i, 'amend', { criterion: id, from, to })
    },
    requeue: (_, i) => (refuse(i), fMove(i, 'queued', HUMAN, HUMAN_BY), (i.attempts = 0)),
    toPr: (_, i) => {
      if (i.doc) throw new Error(`${i.key} is a ${i.kind} item: its document waits for your accept, not for a PR`)
      if (!i.workspace) throw new Error(`${i.key} has no workspace branch`)
      openPr(i)
    },
    drop: (_, i) => fMove(i, 'dropped', HUMAN, HUMAN_BY),
    stop: (_, i) => (fMove(i, 'hold', because('stopped', {}), HUMAN_BY), (i.ask = null)),
    settle: (_, i) => {
      if (placeOf(i) !== 'escaped') throw new Error(`${i.key} has no escaped run to settle`)
      said(i, { code: 'settled', text: 'settled by the human' })
      i.unsettled = undefined
    },
    escape: (_, i, { reason }) => {
      if (!inWindow(i, Date.now()))
        throw new Error(
          `${i.key} is ${hasWindow(placeOf(i)) ? 'past its held window' : placeOf(i)}; only a merged run in its held window escapes`,
        )
      fMove(i, 'escaped', because('other', { text: reason }), HUMAN_BY)
    },
    class: (host, i, a) => setClass(host, i, a.class),
    rank: (_, i, { before }) => {
      const ranks = rerank(queueIn(i.project), i.key, before?.toUpperCase() ?? null)
      if (!ranks) throw new Error(`${before} is not queued in this project`)
      putRanks(i.project, ranks)
    },
  }
  const offers = (i: LineItem, act: ActId) => actsOf(shown(i), Date.now()).includes(act)
  const run = <K extends ActId>(host: string, i: LineItem, a: Extract<FactoryAct, { do: K }>, id: K) =>
    effects[id](host, i, a)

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
            : mine.some((i) => placeOf(i) === 'queued')
              ? 'full'
              : 'empty',
        },
        causes: fCauses.filter((c) => ids.includes(c.project)),
        offers: fOffers.filter((o) => ids.includes(o.project)),
        did: fDid
          .filter((d) => ids.includes(d.project))
          .map(({ undo, ...d }) => {
            const i = undo && fItems.find((x) => x.project === d.project && x.key === d.key)
            return { ...d, ...(i && undo === didUndo(d.kind, placeOf(i)) && { undo }) }
          }),
        providers: mockOut.filter((x) => x.host === host).map((x) => x.out), // none in the demo; a test's
        projects: Object.fromEntries(
          all.map((id): [ProjectId, LineProject] => {
            const its = mine.filter((i) => i.project === id),
              e = cx.call(host, 'settings.get', { project: id }).effective,
              halted = fHalted.get(id)
            return [
              id,
              {
                ...(e.factory && {
                  config: lineConfig({ ...FACTORY_DEFAULTS, ...e.factory }, e.tasks),
                  foreman: e.factory.foreman?.model !== false,
                }),
                ...(halted && { halted }),
                // hostd's tick states (store toTick), its holds: an empty busy, no start under way here
                held: its.filter((i) => (takesWip(placeOf(i)) || i.hold) && holds(i, new Set())).length,
                week: weekOf(id),
                // hostd's mergeQueue: with a [factory.merge] rule
                mergeQueue: (e.factory?.merge && mergeQueueOf(its, (x) => x.createdAt)[id]) || [],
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
          by: HUMAN_BY,
        })
      if (p.on) fHalted.set(p.project, { at: Date.now(), by: HUMAN_BY })
      else fHalted.delete(p.project)
      return {}
    },
    'factory.line': (host, p) => {
      const s = cx.call(host, 'settings.get', { project: p.project }),
        v = lineView(s),
        f = s.effective.factory,
        c = lineConfig({ ...FACTORY_DEFAULTS, ...f }, s.effective.tasks)
      // an item as hostd's engine reads its row
      const readsOf = (i: LineItem) => ({
        ...i,
        hold: Number(i.hold),
        done: i.doc ? ('document' as const) : ('commits' as const),
        labels: null,
        priority: null,
        class_by: i.classBy,
        risk: 0,
        diff: null,
        went: null,
      })
      // it keeps no check's result, and one verdict a run
      const went = (i: LineItem) =>
        wentSo(
          {
            ...readsOf(i),
            sha: i.sha ?? null,
            round: i.verdict?.round ?? 0,
            check_out: null,
            why: JSON.stringify(i.why),
          },
          c,
          () => i.verdict ?? undefined,
        )
      if (!p.key) {
        const on = fItems.filter((i) => i.project === p.project && !isEnd(placeOf(i)))
        return {
          ...v,
          ways: waysView(
            on.map((i) => ({ r: readsOf(i), line: stepsIn(i), went: went(i) })),
            c,
          ),
        }
      }
      if (!v.steps.length || !f) return v
      const key = p.key.toUpperCase(),
        old = fItems.find((x) => x.project === p.project && x.key === key),
        i = old && !isEnd(placeOf(old)) ? old : undefined
      const r = i
        ? readsOf(i)
        : {
            ...ticketReads(mockView(key, originAt(host, p.project)), kindsFrom(c), c),
            ...(old && { class: old.class, class_by: old.classBy }),
          }
      return { ...v, item: pathView(key, r, !!i, c, lineOf(s.effective).line, i && went(i)) }
    },
    'factory.ready': (host, p) => {
      const f = cx.call(host, 'settings.get', { project: p.project }).effective.factory ?? {},
        no = cx.call(host, 'settings.get', { project: p.project }).effective.factory
          ? ''
          : 'this project has no factory settings ([factory] in its settings)'
      const v = mockView(p.key, originAt(host, p.project)),
        kinds = [...FACTORY_KINDS, ...Object.keys(f.kinds ?? {})]
      const rowOf = (key: string) => ({
        ...readyRowOf(
          mockView(key, originAt(host, p.project)),
          kinds,
          onLineOf(fItems.find((i) => i.project === p.project && i.key === key)),
          no,
          f.foreman?.model !== false,
        ),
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
        line: {
          agent,
          model: model ?? null,
          route: false,
          reviewers: reviewerPool(own, agent),
          maxTurns: f.maxTurns ?? FACTORY_DEFAULTS.maxTurns,
          maxUsd: f.maxUsd ?? FACTORY_DEFAULTS.maxUsd,
          wip: f.wip ?? FACTORY_DEFAULTS.wip,
          queued: fItems.filter((i) => i.project === p.project && placeOf(i) === 'queued').length,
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
        queue = () => queueIn(p.project)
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
        putRanks(p.project, rerank(queue(), i.key, here ? before : null) ?? [])
        return {
          items: [shown(i)],
          skipped: [],
          ...(!here && before && { notes: [{ key: i.key, why: 'gone' as const, before }] }),
        }
      }
      const v = mockView(p.key, originAt(host, p.project))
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
      // hostd's claim before the put (hostd/factory/gate.ts claim): a member with a hub asks it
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
        const row = (i: LineItem) => ({ project: p.project, key: p.key, run: i.run, ts: Date.now() })
        // at the gate (hostd's put, gated): its ticket read again; a fact failed, it stays, its why journaled once a
        // change; else the human's go
        if (old && atGate(placeOf(old))) {
          if (!why) return (Object.assign(old, facts(t)), toLine(old), place(old))
          const text = whyText(why)
          if (text !== (old.why && whyText(old.why))) {
            fLog.push({ ...row(old), from: placeOf(old), to: placeOf(old), ...loggedAs(why), by: null })
            Object.assign(old, { why, updatedAt: Date.now() })
          }
          if (placeOf(old) === 'deferred') fMove(old, 'proposed', why)
          return place(old)
        }
        if (old && !isOffLine(placeOf(old))) throw new Error(`${p.key} is on the line already`)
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
        if (why) fLog.push({ ...row(i), from: 'proposed', to: 'proposed', ...loggedAs(why), by: null })
        else toLine(i)
        return place(i)
      } catch (e) {
        // hostd's drop: no item on the line, the claim freed
        const r = fItems.find((x) => x.project === p.project && x.key === p.key)
        if (asked && !(r && !isOffLine(placeOf(r)))) mods().hubDrop(host, asked.hub, asked.origin, p.key.toUpperCase())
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
            queued: mine.filter((i) => placeOf(i) === 'queued').length,
            halted: fHalted.has(x.id),
            keys: mine.filter((i) => !isOffLine(placeOf(i))).map((i) => i.key),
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
      if (placeOf(i) === 'dropped' && i.why?.code === 'moved') return shown(i)
      // hostd's startedRun: this run began once (isBegun) (queued again after it started); the seed's items carry
      // no full log: a run with a worktree started.
      const started =
        !!i.workspace
        || fLog.some((l) => l.project === i.project && l.key === i.key && l.run === i.run && isBegun(l.to))
      if (!notStarted(placeOf(i)) || started)
        throw new HostError(
          'started',
          `${i.key} is at ${placeOf(i)}${started ? ', started' : ''}: only one not started moves`,
        )
      fMove(i, 'dropped', because('moved', { to: p.to }))
      return shown(i)
    },
    'factory.act': (host, p) => {
      const key = p.key.toUpperCase(),
        i = fItems.find((x) => x.project === p.project && x.key === key)
      if (!i) throw new Error(`no factory item ${key} in project ${p.project}`)
      const no = refusalOf(shown(i), p.act, p.wait, p.advice)
      if (no) throw new HostError(no.kind, no.text)
      run(host, i, p.act, p.act.do)
      return shown(i)
    },
    // hostd's foreman_ask; its model's answer is canned: a question keeps the advice, and so does any word on
    // another wait than a park; else To PR.
    'factory.foreman_ask': (host, p) => {
      const i = fItems.find((x) => x.project === p.project && x.key === p.key.toUpperCase()),
        was = i?.advice,
        need = i && needOf(shown(i)),
        kind = foremanKind(need)
      if (!i) throw new Error(`no factory item ${p.key} in project ${p.project}`)
      if (!was || was.wait !== p.wait || need?.id !== p.wait || was.id !== p.advice)
        throw new HostError('stale', `${i.key} is at ${placeOf(i)}: what this asks about is closed or has changed`)
      if (was.state === 'asked') throw new HostError('busy', `${i.key}: the foreman still answers`)
      const q = askedBy(was),
        one = p.pick === undefined ? undefined : q?.answers?.[p.pick]
      if (p.pick !== undefined && one?.label !== p.text) throw new Error(`${i.key}: the question has no such answer`)
      if (q && one?.act) {
        const act = actOfAnswer(q.question, { label: one.label, act: one.act })
        run(host, i, act, act.do)
        return shown(i)
      }
      const c = settingsOf(host, i).factory
      if (!c || !kind || !advisesOn(c.foreman, kind))
        throw new Error('the foreman does not advise on this in this project')
      if (fHalted.has(i.project)) throw new Error('the line is halted: the foreman answers once it runs')
      const ask = p.text.trim(),
        id = was.id + 1
      const say = (by: 'human' | 'foreman', text: string) =>
        fTalk.set(i.key, [
          ...(fTalk.get(i.key) ?? []),
          { kind: 'foreman', run: i.run, ts: Date.now(), by, text, advice: id },
        ])
      say('human', ask)
      i.advice = { id, wait: was.wait, state: 'asked', act: null, reason: '', quotes: [], ask }
      setTimeout(() => {
        if (i.advice?.id !== id) return
        const { answer: _, say: put, ...kept } = was
        const keeps = ask.endsWith('?') || need?.kind !== 'hold'
        const answer = keeps
          ? 'The review measured 1.8 s after the last commit. That commit does not touch the query.'
          : 'I advise to accept this commit. The export stays slow until a later task.'
        i.advice = {
          ...kept,
          id,
          at: Date.now(),
          ask,
          answer,
          ...(keeps
            ? put && { say: put }
            : {
                act: 'toPr',
                reason: 'You take the slow export on yourself.',
                say: { question: 'Ship the slow export?', label: 'Yes, ship it slow' },
              }),
        }
        say('foreman', answer)
        cx.emit({ type: 'factory', host, project: i.project })
      }, 600)
      return shown(i)
    },
    'factory.foreman_past': (_host, p) => {
      const mine = fDid.filter((d) => d.project === p.project),
        // the demo's choices on its advice; what it did is counted from its acts
        advised: Partial<Record<ForemanKind, [number, number]>> = mine.length
          ? { question: [5, 7], fault: [6, 6], gate: [8, 9], dispute: [2, 2] }
          : {}
      const kinds = Object.fromEntries(
        FOREMAN_KINDS.map((kind) => {
          const ds = mine.filter((d) => d.kind === kind),
            [agreed, of] = advised[kind] ?? [0, 0]
          return [
            kind,
            {
              agreed,
              of,
              did: ds.length,
              helped: ds.filter((d) => d.result === 'good').length,
              undone: ds.filter((d) => d.undone).length,
            },
          ]
        }),
      ) as Record<ForemanKind, ForemanPast>
      const alone = {
        small: { n: mine.length && 21, undone: 0 },
        usual: {
          n: mine.length && 9,
          undone: mine.length && 2,
          ...(mine.length && { rests: Date.now() + 6 * Duration.Day }),
        },
      }
      return { kinds, alone, week: weekOf(p.project), fails: [] }
    },
    'factory.foreman_undo': (host, p) => {
      const n = fDid.findIndex((x) => x.id === p.id && x.project === p.project),
        d = fDid[n],
        i = d && fItems.find((x) => x.project === d.project && x.key === d.key)
      if (!d) throw new Error(`the foreman did nothing ${p.id} in project ${p.project}`)
      if (!i || !d.undo || d.undo !== didUndo(d.kind, placeOf(i)))
        throw new HostError('stale', `${d.key} has gone on: this cannot be taken back now`)
      if (d.undo === 'answer') {
        if (!p.text?.trim()) throw new Error('text is empty: it is the right answer')
        talk(i, 'answer', { by: HUMAN_BY, text: p.text.trim() })
      } else if (d.undo === 'return') fMove(i, 'proposed', HUMAN)
      else run(host, i, { do: 'stop' }, 'stop')
      const { undo: _, ...kept } = d
      fDid[n] = { ...kept, result: 'bad', undone: true }
      cx.emit({ type: 'factory', host, project: p.project })
      return {}
    },
    'factory.talk': (host, p) => {
      const i = fItems.find((x) => x.project === p.project && x.key === p.key.toUpperCase())
      return i ? threadOf(host, i) : []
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
              ts: Date.now() - 30 * Duration.Minute,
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
              ts: Date.now() - 10 * Duration.Minute,
              changed: ['src/export.ts', 'src/export.test.ts'],
              url: 'https://github.com/me/demo/pull/48#pullrequestreview-2',
              findings: [],
            },
          ],
    ...release.api,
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
    'factory.dispute_open': () => {
      throw new Error('no line agents in the demo')
    },
    'factory.decisions': (host, p) => {
      const q = p.query?.trim().toLowerCase() ?? '',
        ids = H(host).projects.map((x) => x.id)
      return fDecisions
        .filter(
          (d) =>
            ids.includes(d.project)
            && (!p.project || d.project === p.project)
            && (!q || [d.key, d.verdict, d.reason, d.matter, d.by].some((x) => x?.toLowerCase().includes(q))),
        )
        .reverse()
    },
    'factory.providerResume': (host, p) => {
      const n = mockOut.findIndex((x) => x.host === host && x.out.key === p.key)
      if (n < 0) throw new Error(`no provider ${p.key.slice(0, 100)} out`) // as hostd: none of that key is
      mockOut.splice(n, 1)
      return {}
    },
    'factory.causes': (_, p) =>
      [...fCauses.map((c) => seenOf(c, { state: 'asks', form: c.was, landed: c.landed })), ...fSeen].filter(
        (c) => c.project === p.project,
      ),
    'factory.cause': (_, p) => {
      const n = fCauses.findIndex((x) => x.id === p.id && x.project === p.project),
        c = fCauses[n]
      if (!c || c.updatedAt !== p.at) throw new HostError('stale', 'this proposal is answered or has changed')
      if (p.do === 'ask') {
        // hostd's model words it again; the demo has none and shows the human's words
        if (!p.text?.trim()) throw new Error('say what to change')
        fCauses[n] = { ...c, change: p.text.trim(), updatedAt: Math.max(Date.now(), c.updatedAt + 1) }
        return {}
      }
      fCauses.splice(n, 1)
      // a no leaves an earlier change as it stands
      if (p.do === 'decline') {
        fSeen.unshift(seenOf(c, { state: c.was ? 'landed' : 'declined', form: c.was, landed: c.landed }))
        return {}
      }
      const key = putMade(c.project, c.task, c.fails.at(-1)!.key)
      fSeen.unshift(seenOf(c, { state: 'going', form: c.was, landed: c.landed, item: key }))
      return { key }
    },
    'factory.chat': (host) => {
      const n = linesOf(host).length
      return { lines: fChat.get(host) ?? [], off: !n, spent: false, usd: 0.9, maxUsd: n * FOREMAN_USD }
    },
    'factory.chat_facts': (host) => {
      const ids = linesOf(host)
      return {
        lines: ids.map((id) => ({
          ...{ id, name: cx.H(host).projects.find((p) => p.id === id)?.name ?? '', queued: queueIn(id).length },
          ...{ landed: [], money: '', halted: false, notes: [], offers: [] },
        })),
        tasks: fItems
          .filter((i) => ids.includes(i.project) && !isOffLine(placeOf(i)))
          .map((i) => ({
            ...{ project: i.project, key: i.key, at: queueIn(i.project).indexOf(i), place: placeOf(i), waits: '' },
            ...{
              title: titleOf(i.prompt).replace(/^[A-Z]+-\d+: /, ''),
              human: !!needOf(shown(i)),
              blockedBy: [],
              can: queueIn(i.project).indexOf(i) > 0 ? (['first'] as const) : [],
              seen: '',
              usd: 0,
            },
          })),
        talk: [],
      }
    },
    // hostd's model answers from the line; the demo counts it, and offers the last of the queue
    'factory.chat_ask': (host, p) => {
      const text = p.text.trim(),
        at = p.session && mods().find(host, p.session).s,
        ids = linesOf(host),
        tasks = [...api['factory.chat_facts'](host).tasks, ...(p.also?.tasks ?? [])],
        queue = tasks.filter((x) => x.at >= 0),
        waits = tasks.find((x) => x.human),
        last = queue.length > 1 ? queue.at(-1) : undefined,
        lines = (fChat.get(host) ?? []).filter((x) => x.id !== p.again),
        id = Math.max(0, ...[...fChat.values()].flat().map((x) => x.id)) + 1
      if (!text) throw new Error('say something to the foreman')
      if (at && shelved(at)) throw new HostError('absent', `no session ${at.id}`)
      if (at && !callsBots(at)) throw new HostError('refused', 'the foreman is called in a chat of yours')
      if (at ? !ids.includes(at.workspace.projectId) : !ids.length) throw new Error('the foreman is off')
      const x: FactoryLineTalk = {
        id,
        ts: Date.now(),
        ask: text,
        say: `${queue.length} tasks wait in the queue.${waits ? ` "${waits.title}" waits for you.` : ''}`,
        state: 'ready',
        acts: [
          ...(waits ? [{ do: 'open' as const, project: waits.project, key: waits.key, title: waits.title }] : []),
          ...(last ? [{ do: 'first' as const, project: last.project, key: last.key, title: last.title }] : []),
        ],
        did: null,
        order: /remember|запомни/i.test(text)
          ? { ...(ids.length === 1 && !p.also?.lines.length && { project: ids[0]! }), text, state: 'open' }
          : null,
      }
      fChat.set(host, [...lines, x])
      if (at) {
        const by = { id: `foreman:${id}`, name: 'foreman' }
        mods().push(host, at.id, { type: 'bot_call', ...by, text })
        mods().push(host, at.id, { type: 'bot_said', ...by, text: x.say })
      }
      return { id }
    },
    'factory.chat_do': (host, p) => {
      const x = fChat.get(host)?.find((y) => y.id === p.id)
      const put = (project: ProjectId, key: string) => {
        const queue = queueIn(project),
          ranks = queue.some((y) => y.key === key) && rerank(queue, key, queue[0]!.key)
        if (!ranks) throw new HostError('stale', `${key} is not queued now`)
        putRanks(project, ranks)
      }
      const here = (id: ProjectId) => cx.H(host).projects.some((y) => y.id === id)
      if (p.id === undefined) {
        if (p.do !== 'first' || !p.project || !p.key) throw new Error('a step without its answer is first alone')
        put(p.project, p.key)
        return {}
      }
      if (p.do === 'first') {
        const a = x?.acts.find((y) => y.do === 'first' && y.project === p.project && y.key === p.key)
        if (!x || !a) throw new HostError('stale', 'this step is done or has changed')
        if (here(a.project)) put(a.project, a.key)
        x.acts = x.acts.filter((y) => y !== a)
        x.did = { project: a.project, key: a.key, title: a.title, done: true }
        return {}
      }
      if (p.do !== 'keep' && p.do !== 'leave') throw new HostError('stale', `${p.key} is not open to it now`)
      if (x?.order?.state !== 'open') throw new HostError('stale', 'this is answered or has changed')
      if (p.do === 'keep')
        for (const id of x.order.project ? [x.order.project].filter(here) : linesOf(host))
          cx.call(host, 'notes.put', {
            owner: { kind: 'foreman', id },
            note: { kind: 'order', text: x.order.text },
          })
      x.order = { ...x.order, state: p.do === 'keep' ? 'kept' : 'left' }
      return {}
    },
    'factory.offer': (host, p) => {
      const rules = cx.call(host, 'settings.get', { project: p.project }).local?.agentRules ?? [],
        setRules = (xs: string[]) =>
          cx.call(host, 'settings.setLocal', { project: p.project, patch: { agentRules: xs.length ? xs : null } })
      if (p.do === 'undo') {
        const o = fTaken.find((x) => x.id === p.id && x.project === p.project)
        if (o?.kind !== 'rule') throw new Error(`no taken rule ${p.id} in project ${p.project}`)
        fTaken.splice(fTaken.indexOf(o), 1)
        setRules(rules.filter((x) => x !== o.rule))
        return { did: 'undo' }
      }
      const n = fOffers.findIndex((x) => x.id === p.id && x.project === p.project),
        o = fOffers[n]
      if (!o || o.updatedAt !== p.at) throw new HostError('stale', 'this proposal is answered or has changed')
      if (p.do === 'ask') {
        // hostd's model reads the words; the demo has none and shows them
        const text = p.text?.trim(),
          updatedAt = Math.max(Date.now(), o.updatedAt + 1)
        if (!text) throw new Error('say what to change')
        if (o.kind !== 'first')
          fOffers[n] = o.kind === 'rule' ? { ...o, rule: text, updatedAt } : { ...o, why: text, updatedAt }
        return { did: 'ask' }
      }
      fOffers.splice(n, 1)
      if (p.do === 'decline') return { did: 'decline' }
      if (o.kind === 'rule') {
        fTaken.push(o)
        setRules([...rules, o.rule])
      }
      return { did: 'take', ...(o.kind === 'task' && { key: putMade(o.project, o.task, 'ENG-151') }) }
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
        asking = { question, ...(options && { options }), ts: Date.now() }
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
        if (ps.some((p) => p.id === i.project) && notStarted(placeOf(i)) && !i.workspace)
          fMove(i, 'dropped', because('moved', { to }))
    },
    answered: (session: string, ask: string) => {
      for (const i of fItems) if (i.session === session && i.ask?.id === ask) i.ask = null
    },
    // As hostd's busy: an item still on the line works in the workspace.
    worksIn: (workspace: string) => fItems.some((i) => i.workspace === workspace && !isOffLine(placeOf(i))),
    // As hostd's: an item on the line works or reviews with the chat.
    onLine: (session: string) =>
      fItems.some(
        (i) => (i.session === session && isLive(placeOf(i))) || (i.reviewer === session && placeOf(i) === 'review'),
      ),
  }
}
