// local's factory line on demo (p1): no agents run, so items move only by the human's calls.

import { classIn, cycleIn, gist, holds, kindsFrom, readOf } from '../../hostd/factory-policy.ts'
import { asProjectId, asSessionId, asWorkspaceId } from '../../ids.ts'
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
  ENDS,
  factoryOf,
  FACTORY_DEFAULTS,
  FACTORY_ROUTE,
  FACTORY_JUDGMENTS,
  FACTORY_KINDS,
  FACTORY_PROTECTED,
  GATE,
  HELD,
  LIVE,
  listed,
  OFF_LINE,
  rankRoute,
  reviewerNames,
  lineBuilder,
  agentOn,
  lineConfig,
  RUNNING,
  SYNCED,
  HostError,
  originKey,
  counted,
  rankable,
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
  FactoryVerdict,
  ProjectId,
  Session,
  SessionId,
  ViewState,
} from '../../protocol.ts'
import { wilson } from '../../stats.ts'
import { draftOf, onLineOf, rankOf, readyRowOf, ticketOpen } from '../../tickets-shared.ts'
import { factoryItem } from '../lane-fixture.ts'
import { escapable, reworkOk } from '../lane.ts'
import type { Ctx, Deps, Handlers } from './index.ts'
import { MOCK_ACCOUNTS, mockOut } from './seed.ts'
import { mockListed, mockView } from './tickets.ts'

const HUMAN = because('by', { by: 'the human' })

export function createFactory(cx: Deps, mods: () => Ctx) {
  const { H } = cx
  const fItems: FactoryItem[] = [],
    fLog: FactoryLog[] = [],
    fEvents: FactoryEvent[] = [],
    fHalted = new Map<ProjectId, FactoryHalt>(),
    fPaused = new Set<ProjectId>(),
    fDecisions: FactoryDecision[] = [],
    fAdmission: Record<string, FactoryAdmission> = {},
    fLessons: FactoryLesson[] = []
  // [factory.release]: the candidate (origin's main head) waiting for the human's sign-off (R5); signed: no longer offered.
  const fCandidate = 'a81f3c9e5d2b7046c1e8f9a3d5b7c2e40f6a8d19'
  let fSigned = false
  const fMove = (i: FactoryItem, to: FactoryState, why: FactoryWhy | null, by: string | null = null) => {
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
    Object.assign(i, { state: to, reason, why, updatedAt: Date.now() })
    if (to !== 'reviewing') delete i.review // hostd's view has it only while reviewing
  }
  // hostd's toLine: the human's go queues it; its reason then its blockers', if any
  const toLine = (i: FactoryItem) => {
    fMove(i, 'queued', HUMAN, 'the human')
    const why = i.blocked ? because('blockers', { keys: i.blockedBy.join(', ') }) : null
    Object.assign(i, { why, reason: why && whyText(why) })
  }
  {
    const at = Date.now() - 40 * 60_000,
      item = (key: string, state: FactoryState, o: Partial<FactoryItem> = {}): FactoryItem =>
        factoryItem(asProjectId('p1'), key, state, at, {
          url: key.startsWith('FP-') ? null : `https://linear.app/acme/issue/${key.toLowerCase()}`,
          ...(!GATE.includes(state) && state !== 'queued' && { agent: 'claude' }), // built: its builder chat's, as hostd's
          ...o,
        })
    // A review: the task's criteria and the two fixed ones, one failed.
    const verdict = (round: number, pass: boolean): FactoryVerdict => ({
      run: 1,
      round,
      sha: '9e1c2b7a',
      pass,
      notes: pass ? '' : "Fine apart from the export's speed.",
      ts: at,
      criteria: [
        {
          id: 'c1',
          text: 'the export writes the v1 CSV columns',
          pass: true,
          evidence: 'bun test src/export.test.ts: 12 pass',
        },
        {
          id: 'c2',
          text: 'the export runs under 1 s for 10k rows',
          pass,
          evidence: pass ? 'timed 0.6 s on the fixture' : 'timed 1.8 s on the fixture',
        },
        { id: 'c3', text: 'legacy_id stays in the header', pass: true, evidence: 'read src/export.ts:41' },
        {
          id: 'c4',
          text: 'tests and checks are not weakened (no stubs, skips, return true)',
          pass: true,
          evidence: 'git diff: no test removed or skipped',
        },
        {
          id: 'c5',
          text: 'changes stay within the task (Out of scope untouched)',
          pass: true,
          evidence: 'git diff --stat: src/export.ts, src/export.test.ts',
        },
      ],
    })
    fItems.push(
      item('ENG-160', 'pr', {
        views: [
          { name: 'floorplan', state: 'ready', stage: 'accept' },
          { name: 'graphify', state: 'building', stage: 'accept' },
        ],
        turns: 6,
        costUsd: 1.84,
        why: because('pr', { url: 'https://github.com/me/demo/pull/48', n: '48' }),
        sha: '7c41d0e2a9b85f3361c0e4d7a2b9f8e1c5d3a604',
        signed: null,
        mergeWhy: because('M6', { sha: '7c41d0e2a9b8' }),
      }),
      item('ENG-161', 'waiting-human', {
        workspace: asWorkspaceId('w-eng-161'),
        turns: 12,
        costUsd: 3.1,
        attempts: 2,
        why: because('defect', { text: 'no commits on the branch' }),
        reviewer: asSessionId('b004'),
        reviewerAgent: 'codex',
        verdict: verdict(2, false),
      }),
      item('ENG-162', 'queued', { blockedBy: ['ENG-157'], class: 'standard', classBy: 'default' }),
      item('ENG-158', 'merged', {
        turns: 9,
        costUsd: 2.4,
        run: 2,
        why: because('landed', { sha: '3f2a9c1e7b5d4f60a8c2e9d1b3f5a7c9e0d2b4f6' }),
        heldUntil: at + 7 * 86_400_000,
        releaseWhy: because('R5', { sha: fCandidate.slice(0, 12) }),
      }),
      item('ENG-163', 'working', {
        turns: 3,
        costUsd: 0.6,
        session: asSessionId('a3f9'),
        ask: {
          id: 'q1',
          ts: at,
          questions: [
            {
              text: 'Keep the old /login route as a redirect?',
              options: [{ label: 'Yes' }, { label: 'No' }],
              custom: true,
            },
          ],
        },
      }),
      item('ENG-157', 'kept', { turns: 5, costUsd: 1.2, release: 'v0.4.12' }),
      // reverted in its window: it blocks the release (R2) till settled
      item('ENG-159', 'escaped', {
        turns: 4,
        costUsd: 0.9,
        why: because('revert', { sha: '5d1e0a9c' }),
        unsettled: true,
      }),
      // the gate: a builder's proposal, untrusted text for the human to read
      item('FP-1', 'proposed', {
        views: [{ name: 'floorplan', state: 'building', stage: 'gate' }],
        source: 'agent',
        spawnedFrom: 'ENG-163',
        why: because('noRule', {}),
        prompt:
          'Extract the session store\n\nThe /login fix needs the session store out of the router first.\n\nAcceptance criteria:\n- the router no longer reads cookies',
      }),
      // a research item's document, waiting for the human's acceptance
      item('ENG-164', 'delivered', {
        kind: 'research',
        doc: true,
        turns: 2,
        costUsd: 0.9,
        prompt: 'ENG-164: why are logins slow?',
        result:
          '## Findings\n\n- The session lookup runs **twice** per request (`router.ts`).\n- p95 login: 840 ms, of it 610 ms in the lookup.\n\n## Recommendation\n\nCache the lookup per request.',
      }),
      // a dependent: queued till its blocker's commit is in main
      item('ENG-165', 'queued', {
        blockedBy: ['ENG-160'],
        blocked: true,
        why: because('blockers', { keys: 'ENG-160 (pr)' }),
      }),
      // a builder's question to the human (factory.ask), its role having given no answer; its builder: chat f00e (the
      // chat's ticket lane: pin, task card, the answer)
      item('ENG-166', 'working', {
        turns: 4,
        costUsd: 0.8,
        session: asSessionId('f00e'),
        asking: {
          to: 'human',
          question: 'Should the export keep the v1 CSV columns, or may it drop `legacy_id`?',
          ts: at + 30 * 60_000,
          unanswered: 'architect',
        },
      }),
      // a builder's dispute of a criterion its review failed (factory_dispute), for the human's keep or drop; its
      // builder: chat f00f (the chat's ^a gives /factory's dispute block)
      item('ENG-167', 'working', {
        turns: 5,
        costUsd: 1.1,
        attempts: 1,
        session: asSessionId('f00f'),
        waitUntil: at + 60 * 60_000, // its last turn failed at the provider
        dispute: {
          criterion: 'c2',
          text: 'the export runs under 1 s for 10k rows',
          why: 'The task fixes the CSV columns; speed is another ticket (ENG-150).',
          evidence: [
            'timed 1.8 s on the fixture',
            ...Array.from({ length: 40 }, (_, i) => `run ${i + 1}: ${(1.7 + (i % 3) / 10).toFixed(1)} s`),
            'median 1.8 s over 40 runs',
          ].join('\n'),
          ts: at + 35 * 60_000,
        },
      }),
      // a document a role accepted under role+report: the human sees it
      item('ENG-168', 'accepted', {
        kind: 'plan',
        doc: true,
        turns: 3,
        costUsd: 0.7,
        acceptor: 'role+report:architect',
        acceptedBy: 'role:architect',
        report: true,
        heldUntil: at + 7 * 86_400_000,
        why: because('acceptedNote', { by: 'role:architect', note: 'covers the migration' }),
        prompt: 'ENG-168: plan the v2 export',
        result: '## Plan\n\n1. Add the v2 writer beside v1.\n2. Switch the default after a release.',
      }),
      // the product's go, no watch: the human confirms it; its go on a duplicate, blocked by the watch
      item('FP-2', 'proposed', {
        source: 'agent',
        spawnedFrom: 'ENG-163',
        why: because('product', { text: 'suggests go' }),
        prompt: 'Extract the cookie parser\n\nThe store needs it as a module.',
      }),
      item('FP-3', 'proposed', {
        source: 'agent',
        spawnedFrom: 'ENG-166',
        why: because('product', { text: 'go blocked by the watch (journal): a dupe' }),
        prompt: 'Cache the session lookup\n\nLogins look up the session twice.',
      }),
      // its second review under way; the first one's verdict stands meanwhile
      item('ENG-169', 'reviewing', {
        review: { round: 2, seat: 1, seats: 2 }, // reviewer 1 passed, reviewer 2 at it
        views: [
          {
            name: 'floorplan',
            state: 'failed',
            stage: 'accept',
            log: 'floorplan: node: command not found\nserve.mjs exited 127',
          },
        ],
        parent: 'ENG-150',
        parentTitle: 'Webhooks you can trust',
        turns: 7,
        costUsd: 1.6,
        attempts: 1,
        reviewer: asSessionId('b004'),
        // built by codex, so claude's family reviews first; claude was out when its chat (b004, codex's) was made
        agent: 'codex',
        reviewerAgent: 'codex',
        fallback: 'claude',
        verdict: verdict(1, false),
      }),
    )
    for (const i of fItems)
      fLog.push({
        project: asProjectId('p1'),
        key: i.key,
        run: 1,
        ts: at,
        from: null,
        to: i.state,
        reason: i.reason,
        by: null,
        p: null,
      })
    // hostd's journal of what the demo starts with: its merge waits (setWait's notes), the candidate and its wait (cut)
    for (const i of fItems)
      if (i.mergeWhy)
        fLog.push({
          project: i.project,
          key: i.key,
          run: i.run,
          ts: at,
          from: 'pr',
          to: 'pr',
          reason: whyText(i.mergeWhy),
          by: null,
          p: null,
        })
    fEvents.push(
      { project: asProjectId('p1'), ts: at, what: 'candidate', text: fCandidate.slice(0, 12), by: null },
      {
        project: asProjectId('p1'),
        ts: at,
        what: 'wait',
        text: `waits for R5 (the human's sign-off on ${fCandidate.slice(0, 12)})`,
        by: null,
      },
    )
    const dec = (
      o: Partial<FactoryDecision> & Pick<FactoryDecision, 'key' | 'subject' | 'outcome'>,
    ): FactoryDecision => ({
      id: 0,
      project: asProjectId('p1'),
      run: 1,
      matter: '',
      verdict: null,
      reason: null,
      text: null,
      by: 'product:pm',
      watch: null,
      pending: false,
      watchUsd: 0,
      ts: at,
      updatedAt: at,
      revises: null,
      ...o,
    })
    fDecisions.push(
      ...[
        dec({
          key: 'FP-0',
          subject: 'gate',
          outcome: 'applied',
          matter: 'Cache the session lookup',
          verdict: 'kill',
          reason: "the same as ENG-164's recommendation, done there",
          watch: { point: 'loop', answer: 'ok', p: 0.97, reason: 'all in order', model: 'typesafe' },
          watchUsd: 0.004,
        }),
        dec({
          key: 'ENG-150',
          subject: 'dispute',
          outcome: 'applied',
          by: 'human',
          matter: 'c3: the export streams rows',
          verdict: 'keep',
        }),
        dec({
          key: 'FP-2',
          subject: 'gate',
          outcome: 'confirm',
          pending: true,
          matter: 'Extract the cookie parser',
          verdict: 'go',
          reason: 'the store needs it; small and in scope of the goal',
        }),
        dec({
          key: 'FP-3',
          subject: 'gate',
          outcome: 'blocked',
          pending: true,
          matter: 'Cache the session lookup',
          verdict: 'go',
          reason: 'logins are slow',
          watchUsd: 0.006,
          watch: {
            point: 'journal',
            answer: 'no',
            p: 0.96,
            reason: 'FP-0, the same task, was killed as done in ENG-164',
            model: 'typesafe',
          },
        }),
      ].map((d, n) => ({ ...d, id: n + 1, ts: at + n * 60_000, updatedAt: at + n * 60_000 })),
    )
    // the product's revision of its kill, rejected by the human
    fDecisions.push({
      ...dec({
        key: 'FP-0',
        subject: 'gate',
        outcome: 'rejected',
        matter: 'Cache the session lookup',
        verdict: 'go',
        reason: 'ENG-164 left the cache out after all',
        revises: 1,
      }),
      id: 5,
      ts: at + 30_000,
      updatedAt: at + 30_000,
    })
    // decide's answers on FP-3 before the product: one in effect, one unsure, one shadow (not admitted)
    fDecisions.push(
      ...(
        [
          ['one_task', 'yes', 0.96, 'applied'],
          ['clear', 'yes', 0.71, 'unsure'],
          ['duplicate', 'yes', 0.93, 'shadow'],
        ] as const
      ).map(([question, verdict, p, outcome], n) =>
        dec({ id: 6 + n, key: 'FP-3', subject: 'gate', outcome, verdict, question, p, by: 'decide:typesafe' }),
      ),
    )
    const model = 'typesafe'
    // the line's lessons: one active with its counts, two proposed for the human, one retired by its harm
    const lesson = (
      id: number,
      state: FactoryLesson['state'],
      text: string,
      helped = 0,
      harmed = 0,
    ): FactoryLesson => ({
      id,
      project: asProjectId('p1'),
      text,
      state,
      helped,
      harmed,
      source: { key: 'ENG-157', run: 1 },
      ts: at,
      updatedAt: at,
    })
    fLessons.push(
      lesson(
        1,
        'active',
        'Run the login e2e suite before committing a router change: unit tests miss redirects.',
        3,
        0,
      ),
      lesson(2, 'retired', 'Mock the session store in router tests.', 0, 2),
      lesson(
        3,
        'proposed',
        'Keep an old route as a 301 for one release before removing it: clients cache the old URL.',
      ),
      lesson(4, 'proposed', "Never touch the CSV export's columns."),
    )
    fAdmission.p1 = { model, eval: { model, n: 10, agree: 9, at, weekly: false }, admitted: true, lost: false }
    fLog.push(
      ...[
        'asked architect: Keep the old /login route as a redirect, or drop it?',
        'answered by architect after 3m: Keep it one release as a 301; clients cache the old URL.',
      ].map((reason, n) => ({
        project: asProjectId('p1'),
        key: 'ENG-163',
        run: 1,
        ts: at + (n + 1) * 3 * 60_000,
        from: 'working' as const,
        to: 'working' as const,
        reason,
        by: n ? 'role:architect' : null,
        p: null,
      })),
      ...['asked architect: Should the export keep the v1 CSV columns?', 'to human: role gave no answer'].map(
        (reason, n) => ({
          project: asProjectId('p1'),
          key: 'ENG-166',
          run: 1,
          ts: at + (n + 1) * 15 * 60_000,
          from: 'working' as const,
          to: 'working' as const,
          reason,
          by: null,
          p: null,
        }),
      ),
    )
  }

  const api = {
    'factory.counts': (host): FactoryCounted => counted(api['factory.list'](host, {})),
    'factory.submit': () => {
      throw new Error('no agents in mock mode')
    },
    'factory.list': (host, p) => {
      const ids = H(host)
        .projects.map((x) => x.id)
        .filter((id) => !p.project || id === p.project) // ids are unique across hosts
      const named: readonly string[] = ids // fAdmission's keys
      const mine = fItems.filter((i) => ids.includes(i.project))
      // hostd's next start, its turns between projects aside: the first queued of a running line
      const first = queueOf(mine, (x) => x.createdAt).find((i) => !fHalted.has(i.project))
      return {
        items: mine,
        log: fLog.filter((l) => ids.includes(l.project)),
        events: fEvents.filter((e) => ids.includes(e.project)),
        halted: Object.fromEntries([...fHalted].filter(([id]) => ids.includes(id))),
        next: first
          ? { project: first.project, key: first.key }
          : mine.some((i) => i.state === 'queued')
            ? 'full'
            : 'empty',
        paused: [...fPaused].filter((id) => ids.includes(id)),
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
        admission: Object.fromEntries(Object.entries(fAdmission).filter(([id]) => named.includes(id))),
        lessons: fLessons.filter((l) => ids.includes(l.project) && l.state === 'proposed'),
        providers: mockOut.filter((x) => x.host === host).map((x) => x.out), // none in the demo; a test's
        slots: {
          wip: mods().hostOf(host)?.factory?.wip ?? null, // hostd's: the host settings'
          // hostd's tick states (store toTick), its holds: an empty busy, no start under way here
          held: fItems.reduce<Record<ProjectId, number>>(
            (n, i) => (
              [...RUNNING, 'waiting-human'].includes(i.state)
                && holds(i, new Set())
                && (n[i.project] = (n[i.project] ?? 0) + 1),
              n
            ),
            {},
          ),
        },
        // hostd's weekSpent (goesSince), roughly: what an agent, a chat or the tracker put in and left the gate this week
        week: Object.fromEntries(
          ids.map((id) => [
            id,
            mine
              .filter((i) => i.project === id && i.source !== 'human' && !GATE.includes(i.state))
              .filter((i) => Date.now() - i.updatedAt < 7 * 86_400_000)
              .reduce((n, i) => n + i.costUsd, 0),
          ]),
        ),
        ...(!fSigned && ids.includes(asProjectId('p1')) && { signoff: { p1: fCandidate } }),
        // hostd's releases: by project with a [factory.release] rule (p1's), the candidate and its last tags
        releases: ids.includes(asProjectId('p1'))
          ? {
              p1: {
                next: 'v0.4.13',
                sha: fCandidate,
                tags: [
                  { tag: 'v0.4.12', sha: '9c4e2a7f1b3d5e8a0c6f9b2d4e7a1c3f5b8d0e2a' },
                  { tag: 'v0.4.11', sha: '2b7d9f1a3c5e7b9d1f3a5c7e9b1d3f5a7c9e1b3d' },
                ].map((x) => ({
                  ...x,
                  n: new Set(fItems.filter((i) => i.project === 'p1' && i.release === x.tag).map((i) => i.key)).size,
                })),
              },
            }
          : {},
        // hostd's mergeQueue: by project with a [factory.merge] rule
        mergeQueue: Object.fromEntries(
          Object.entries(mergeQueueOf(mine, (x) => x.createdAt)).filter(
            ([id]) => cx.call(host, 'settings.get', { project: asProjectId(id) }).effective.factory?.merge,
          ),
        ),
        configured: Object.fromEntries(
          ids
            .map((id) => [id, cx.call(host, 'settings.get', { project: id }).effective] as const)
            .filter(([, e]) => e.factory)
            .map(([id, e]) => [id, factoryOf(lineConfig({ ...FACTORY_DEFAULTS, ...e.factory }, e.tasks))]),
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
      const own = lineConfig(f, cx.call(host, 'settings.get', { project: p.project }).effective.tasks),
        { agent, model } = lineBuilder(own, (a) => agentOn(mods().hostOf(host), a)) ?? { agent: 'claude' as const }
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
          reviewers: reviewerNames(own, agent),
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
      // before: hostd's, a queued key of this project checked first; each one queued goes before it (rerank)
      const before = p.before === null ? null : p.before?.toUpperCase(),
        queue = () =>
          queueOf(
            fItems.filter((x) => x.project === p.project),
            (x) => x.createdAt,
          )
      if (before && !queue().some((x) => x.key === before)) throw new Error(`${before} is not queued in this project`)
      // hostd's: at its place, before checked again; gone, last; one at the gate or blocked keeps none (notes)
      const place = (i: FactoryItem): Result<'factory.enqueue'> => {
        if (before === undefined) return { items: [i], skipped: [] }
        if (!rankable(i))
          return {
            items: [i],
            skipped: [],
            notes: [{ key: i.key, why: i.blocked ? 'blocked' : 'gate' }],
          }
        if (i.key === before) return { items: [i], skipped: [] }
        const here = before === null || queue().some((x) => x.key === before)
        for (const x of rerank(queue(), i.key, here ? before : null) ?? [])
          queue().find((y) => y.key === x.key)!.rank = x.rank
        return {
          items: [i],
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
            items.push(...r.items.map((i) => Object.assign(i, { parent: i.parent ?? p.key })))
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
        const row = (i: FactoryItem) => ({ project: p.project, key: p.key, run: i.run, ts: Date.now(), p: null })
        // at the gate (hostd's put, gated): its ticket read again; a fact failed, it stays, its why journaled once a
        // change; else the human's go
        if (old && GATE.includes(old.state)) {
          if (!why) return (Object.assign(old, facts(t)), toLine(old), place(old))
          const text = whyText(why)
          if (text !== old.reason) {
            fLog.push({ ...row(old), from: old.state, to: old.state, reason: text, by: null })
            Object.assign(old, { why, reason: text, updatedAt: Date.now() })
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
          ? factoryItem(p.project, p.key, 'proposed', Date.now(), {
              prompt: draftOf(v),
              url: v.ticket.url,
              run,
              rank,
              why,
            })
          : factoryItem(p.project, p.key, 'proposed', Date.now(), { ...facts(t), run, rank })
        fItems.splice(0, fItems.length, ...fItems.filter((x) => x.project !== p.project || x.key !== p.key), i)
        fLog.push({ ...row(i), from: null, to: 'proposed', reason: null, by: null })
        if (why) fLog.push({ ...row(i), from: 'proposed', to: 'proposed', reason: i.reason, by: null })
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
      const held = cx.call(host, 'factory.list', {}).slots.held
      const projects = H(host).projects.flatMap((x) => {
        const origin = x.approvedOrigin && originKey(x.approvedOrigin) // hostd's room: the approved one
        if (!origin) return []
        const e = cx.call(host, 'settings.get', { project: x.id }).effective,
          c = e.factory,
          mine = fItems.filter((i) => i.project === x.id),
          b = c && lineBuilder(lineConfig(c, e.tasks), (a) => agentOn(mods().hostOf(host), a)),
          agent = b?.agent ?? 'claude'
        return [
          {
            project: x.id,
            origin,
            factory: !!b,
            intake: c?.intake?.status ?? null,
            wip: c?.wip ?? FACTORY_DEFAULTS.wip,
            held: held[x.id] ?? 0,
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
        held: Object.values(held).reduce((a, b) => a + b, 0),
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
      if (i.state === 'dropped' && i.why?.code === 'moved') return i
      // hostd's startedRun: this run went to working once (queued again after it started); the seed's items carry
      // no full log: a run with a worktree started.
      const started =
        !!i.workspace
        || fLog.some((l) => l.project === i.project && l.key === i.key && l.run === i.run && l.to === 'working')
      if (!SYNCED.includes(i.state) || started)
        throw new HostError(
          'started',
          `${i.key} is ${i.state}${started ? ', started' : ''}: only one not started moves`,
        )
      fMove(i, 'dropped', because('moved', { to: p.to }))
      return i
    },
    'factory.resolve': (host, p) => {
      const i = fItems.find((x) => x.project === p.project && x.key === p.key)
      if (!i) throw new Error(`${p.key} is not waiting for you`)
      const refusal = resolveRefusal(i.key, i.state, p.to)
      if (refusal) throw new Error(refusal)
      if (p.to === 'already' && i.why?.code !== 'already') throw new Error(`${p.key} claims nothing done already`)
      if (p.to === 'rework' && !reworkOk(i))
        throw new Error(`${p.key} is not parked on a failed review: queue it again`)
      if (p.to === 'pr') fMove(i, p.to, because('pr', { url: 'https://github.com/me/demo/pull/49', n: '49' }))
      else fMove(i, p.to === 'rework' ? 'working' : p.to, HUMAN, 'the human')
      return i
    },
    'factory.stop': (host, p) => {
      const i = fItems.find((x) => x.project === p.project && x.key === p.key)
      if (!i || !RUNNING.includes(i.state)) throw new Error(`${p.key} is not running`)
      fMove(i, 'waiting-human', because('stopped', {}), 'the human')
      return Object.assign(i, { ask: null })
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
      return i
    },
    'factory.release_signoff': (host, p) => {
      if (!H(host).projects.some((x) => x.id === p.project)) throw new Error(`no project ${p.project}`)
      const signed = p.sha.trim().toLowerCase(),
        cand = p.project === 'p1' && fCandidate.startsWith(signed)
      fEvents.push({
        project: p.project,
        ts: Date.now(),
        what: cand ? 'signed' : 'signed-other',
        text: signed,
        by: 'the human',
      })
      if (cand) {
        fSigned = true
        for (const i of fItems)
          if (i.releaseWhy?.code === 'R5') i.releaseWhy = because('releaseReady', { sha: fCandidate.slice(0, 12) })
      }
      return {}
    },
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
      return Object.assign(i, { unsettled: undefined })
    },
    // Only what the items show: the demo has no history to count from.
    'factory.metrics': (host, p) =>
      [...new Set(cx.call(host, 'factory.list', p).items.map((i) => i.project))].map((project) => {
        const its = fItems.filter((i) => i.project === project),
          n = (s: FactoryState) => its.filter((i) => i.state === s).length
        const ds = fDecisions.filter((d) => d.project === project),
          fast = ds.filter((d) => d.question)
        const k = n('kept'),
          all = k + n('escaped'),
          [lo, hi] = wilson(k, all),
          usd = its.filter((i) => i.state === 'kept' || i.state === 'escaped').reduce((t, i) => t + i.costUsd, 0),
          days = p.days ?? 7
        return {
          project,
          days,
          closed: { kept: k, escaped: n('escaped'), closed: n('closed'), dropped: n('dropped') },
          held: all ? { k, n: all, lo, hi } : null,
          usdPerKept: k ? usd / k : null,
          fpy: { k, n: all },
          limited: { k: 0, n: all },
          humanMin: 0,
          inWindow: n('merged'),
          // all of it today, the days before empty
          daily: Array.from({ length: Math.ceil(days) }, (_, d) =>
            d === Math.ceil(days) - 1
              ? { kept: k, usd, fpy: { k, n: all }, humanMin: 0 }
              : { kept: 0, usd: 0, fpy: { k: 0, n: 0 }, humanMin: 0 },
          ),
          released: its.filter((i) => i.release).length,
          reinspects: 0,
          rounds: { prs: n('pr'), n: n('pr') },
          // as hostd's journalSince, the demo's without advice or evals
          decisions: {
            decide: new Set(
              fast.filter((d) => d.outcome === 'applied').map((d) => `${d.key} ${d.run} ${d.subject} ${d.matter}`),
            ).size,
            product: ds.filter((d) => d.by.startsWith('product:') && d.outcome === 'applied').length,
            you: ds.filter((d) => d.by === 'human' || d.outcome === 'confirmed' || d.outcome === 'rejected').length,
            shadow: fast.filter((d) => d.outcome === 'shadow').length,
            usd: fast.reduce((t, d) => t + d.watchUsd, 0),
          },
        }
      }),
    // From the items ended now, by kind and builder agent (the default model): the demo has no history.
    'factory.route': (host, p) =>
      [...new Set(cx.call(host, 'factory.list', p).items.map((i) => i.project))].map((project) => {
        const ended = fItems.filter((i) => i.project === project && i.agent && ENDS.includes(i.state))
        return {
          project,
          days: FACTORY_ROUTE.days,
          minN: FACTORY_ROUTE.minN,
          auto: false,
          kinds: [...new Set(ended.map((i) => i.kind))].map((kind) => ({
            kind,
            ...rankRoute(
              [...new Set(ended.filter((i) => i.kind === kind).map((i) => i.agent!))].map((agent) => {
                const of = ended.filter((i) => i.kind === kind && i.agent === agent)
                return {
                  agent,
                  model: null,
                  k: of.filter((i) => i.state === 'kept' || i.state === 'accepted').length,
                  n: of.length,
                  usd: of.reduce((t, i) => t + i.costUsd, 0),
                }
              }),
              FACTORY_ROUTE.minN,
            ),
          })),
        }
      }),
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
      return Object.assign(i, { asking: null, updatedAt: Date.now() })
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
      return Object.assign(i, { dispute: null, updatedAt: Date.now() })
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
        return Object.assign(i, { report: false })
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
        return Object.assign(i, { signed: i.sha, mergeWhy: null })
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
      return i
    },
    'factory.class': (host, p) => {
      const i = fItems.find((x) => x.project === p.project && x.key === p.key)
      if (!i) throw new Error(`${p.key} is not on the line`)
      if (OFF_LINE.includes(i.state)) throw new Error(`${i.key} is ${i.state}: its class is settled`)
      const f = cx.call(host, 'settings.get', { project: p.project }).effective.factory
      classIn(f, p.class)
      const l = classLimits(p.class, f)
      return Object.assign(i, {
        class: p.class,
        classBy: 'human' as const,
        limits: { ...l, reviewers: seatsFor(l.reviewers, !!i.doc) }, // as hostd's view: a document's at least one
      })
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
      return i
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
        return Object.assign(i, { reason: `clarify: ${note}`, why: because('clarify', { note }) })
      }
      if ((p.kind || p.blockedBy) && !i.key.startsWith('FP-'))
        throw new Error(`${i.key}'s kind and blockers are its ticket's: edit the ticket`)
      if (p.kind) i.kind = p.kind
      if (p.class !== undefined && p.verdict !== 'go') throw new Error(`class goes with go, not ${p.verdict}`)
      const f = cx.call(host, 'settings.get', { project: p.project }).effective.factory
      if (p.class !== undefined) classIn(f, p.class)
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
          reason: null,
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
        return i
      }
      fMove(
        i,
        p.verdict === 'go' ? 'queued' : p.verdict === 'defer' ? 'deferred' : 'dropped',
        note ? because('other', { text: note }) : HUMAN,
        'the human',
      )
      if (p.verdict === 'go' && p.blockedBy?.length) Object.assign(i, { blockedBy: p.blockedBy, blocked: true })
      return i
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
      fItems.push({
        ...fItems.find((x) => x.key === 'ENG-166')!,
        key: `ENG-${170 + fItems.length}`,
        project: s.workspace.projectId,
        session: id,
        asking,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      })
      s.asking = { ...asking, project: s.workspace.projectId, key: fItems.at(-1)!.key }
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
