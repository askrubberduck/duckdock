// The demo factory line's seed (p1): its items, journal, events, decisions and proposal as it starts.
import { Duration } from '../../lib/time.ts'
import { because, loggedAs, atGate, hasPr, placeOf, titleOf, HUMAN_BY } from '../../protocol.ts'
import type {
  FactoryDecision,
  FactoryEvent,
  FactoryLog,
  Place,
  FactoryVerdict,
  FactoryOffer,
  ForemanDid,
  Talk,
} from '../../protocol.ts'
import { asProjectId, asSessionId, asWorkspaceId } from '../../protocol/ids.ts'
import { lineItem, type LineItem } from '../factory/lane-fixture.ts'
import { CANDIDATE } from './factory-release.ts'
import { PRODUCT, SECURITY } from './helpers.ts'

export function seedFactory(
  fItems: LineItem[],
  fLog: FactoryLog[],
  fEvents: FactoryEvent[],
  fDecisions: FactoryDecision[],
  fTalk: Map<string, Talk[]>,
  fOffers: FactoryOffer[],
  fDid: ForemanDid[],
) {
  const titleIn = (key: string) => titleOf(fItems.find((x) => x.key === key)!.prompt)
  const at = Date.now() - 40 * Duration.Minute,
    item = (key: string, state: Place, o: Partial<LineItem> = {}): LineItem =>
      lineItem(asProjectId('p1'), key, state, at, {
        url: key.startsWith('FP-') ? null : `https://linear.app/acme/issue/${key.toLowerCase()}`,
        ...(!atGate(state) && state !== 'queued' && { agent: 'claude' }), // built: its builder chat's, as hostd's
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
    item('ENG-160', 'merge', {
      turns: 6,
      costUsd: 1.84,
      why: because('pr', { url: 'https://github.com/me/demo/pull/48', n: '48' }),
      sha: '7c41d0e2a9b85f3361c0e4d7a2b9f8e1c5d3a604',
      verdict: { ...verdict(1, true), sha: '7c41d0e2a9b85f3361c0e4d7a2b9f8e1c5d3a604' }, // it waits for M6: M1 holds
      signed: null,
      mergeWhy: because('M6', { sha: '7c41d0e2a9b8' }),
    }),
    item('ENG-161', 'review', {
      hold: 1, // its second round failed
      workspace: asWorkspaceId('w-eng-161'),
      turns: 12,
      costUsd: 3.1,
      attempts: 2,
      why: because('reviewRepeat', { ids: 'c2', id: 'c2', n: 2 }),
      sha: '9e1c2b7a',
      own: verdict(2, false)
        .criteria.slice(0, 3)
        .map(({ id, text }) => ({ id, text })), // the last two always hold
      session: asSessionId('b161'), // its builder's, not listed here
      advice: {
        id: 1,
        wait: '1-9e1c2b7a',
        state: 'ready',
        act: 'rework',
        reason: 'The export of a large list takes almost two seconds. The task asks for one.',
        note: 'Read the rows in one query, then time the export on the 10k fixture.',
        say: {
          question: 'Is a slow export good enough for now?',
          label: 'No, make it fast',
          other: { act: 'toPr', label: 'Yes, ship it slow' },
        },
        opinions: [
          {
            ...{ helper: PRODUCT, name: 'Product', act: 'toPr', usd: 0.01 },
            text: 'Clients wait for the export. Two seconds do not stop them.',
          },
          {
            ...{ helper: SECURITY, name: 'Security', act: 'rework', usd: 0.01 },
            text: 'A slow export holds the database, and anyone can start many.',
          },
        ],
        quotes: [
          { from: 'review', round: 2, id: 'c2', text: 'timed 1.8 s on the fixture' },
          { from: 'builder', text: 'The header is fixed. I did not measure the time.' },
          { from: 'script', id: 'stats', text: 'Sign-in failed for 212 people this week.' },
        ],
      },
      reviewer: asSessionId('b004'),
      reviewerAgent: 'codex',
      verdict: verdict(2, false),
    }),
    item('ENG-162', 'queued', { blockedBy: ['ENG-157'], class: 'standard', classBy: 'default' }),
    item('ENG-158', 'window', {
      turns: 9,
      costUsd: 2.4,
      run: 2,
      why: because('landed', { sha: '3f2a9c1e7b5d4f60a8c2e9d1b3f5a7c9e0d2b4f6' }),
      heldUntil: at + Duration.Week,
      releaseWhy: because('R5', { sha: CANDIDATE.slice(0, 12) }),
    }),
    item('ENG-163', 'build', {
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
    item('ENG-157', 'kept', {
      turns: 5,
      costUsd: 1.2,
      release: 'v0.4.12',
    }),
    // reverted in its window: it blocks the release (R2) till settled
    item('ENG-159', 'escaped', {
      turns: 4,
      costUsd: 0.9,
      why: because('revert', { sha: '5d1e0a9c' }),
      unsettled: true,
    }),
    // the gate: a builder's proposal, untrusted text for the human to read
    item('FP-1', 'proposed', {
      source: 'agent',
      spawnedFrom: 'ENG-163',
      advice: {
        id: 4,
        wait: '1',
        state: 'ready',
        act: 'clarify',
        reason: 'The ticket does not say where the store goes. An agent would have to guess.',
        note: 'Which module owns the session store after the change?',
        say: { question: 'Where does the session store go?', label: 'Ask the author' },
        opinions: [
          {
            ...{ helper: SECURITY, name: 'Security', act: 'clarify', usd: 0.01 },
            text: 'Nobody says who may read the sessions there.',
          },
        ],
        quotes: [{ from: 'ticket', text: 'The /login fix needs the session store out of the router first.' }],
      },
      prompt:
        'Extract the session store\n\nThe /login fix needs the session store out of the router first.\n\nAcceptance criteria:\n- the router no longer reads cookies',
    }),
    // a research item's document, waiting for the human's acceptance
    item('ENG-164', 'accept', {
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
      why: because('blockers', { keys: 'ENG-160 (pr)', off: '' }),
    }),
    // a builder's question to the human (factory.ask); its builder: chat f00e (the
    // chat's ticket lane: pin, task card, the answer)
    item('ENG-166', 'build', {
      turns: 4,
      costUsd: 0.8,
      session: asSessionId('f00e'),
      asking: {
        question: 'Should the export keep the v1 CSV columns, or may it drop `legacy_id`?',
        ts: at + 30 * Duration.Minute,
      },
      advice: {
        id: 3,
        wait: String(at + 30 * Duration.Minute),
        state: 'ready',
        act: 'answer',
        reason: 'The ticket says that old importers must read the file.',
        note: 'Keep the v1 columns. Put `legacy_id` last.',
        say: { question: 'Must old importers still read the export?', label: 'Yes, keep the old columns' },
        quotes: [{ from: 'builder', text: 'Two importers still read legacy_id.' }],
      },
    }),
    // a builder's dispute of a criterion its review failed (factory_dispute), which its next review
    // weighs; its builder: chat f00f
    item('ENG-167', 'build', {
      turns: 5,
      costUsd: 1.1,
      attempts: 1,
      session: asSessionId('f00f'),
      waitUntil: at + Duration.Hour, // its last turn failed at the provider
      dispute: {
        criterion: 'c2',
        text: 'the export runs under 1 s for 10k rows',
        why: 'The task fixes the CSV columns; speed is another ticket (ENG-150).',
        evidence: [
          'timed 1.8 s on the fixture',
          ...Array.from({ length: 40 }, (_, i) => `run ${i + 1}: ${(1.7 + (i % 3) / 10).toFixed(1)} s`),
          'median 1.8 s over 40 runs',
        ].join('\n'),
        ts: at + 35 * Duration.Minute,
      },
    }),
    // a document that the human accepted
    item('ENG-168', 'accepted', {
      kind: 'plan',
      doc: true,
      turns: 3,
      costUsd: 0.7,
      acceptedBy: 'human',
      why: because('byNote', { by: HUMAN_BY, note: 'covers the migration' }),
      prompt: 'ENG-168: plan the v2 export',
      result: '## Plan\n\n1. Add the v2 writer beside v1.\n2. Switch the default after a release.',
    }),
    // two proposals that wait for the human's go
    item('FP-2', 'proposed', {
      source: 'agent',
      spawnedFrom: 'ENG-163',
      prompt: 'Extract the cookie parser\n\nThe store needs it as a module.',
    }),
    item('FP-3', 'proposed', {
      source: 'agent',
      spawnedFrom: 'ENG-166',
      prompt: 'Cache the session lookup\n\nLogins look up the session twice.',
    }),
    // its second review under way; the first one's verdict stands meanwhile
    item('ENG-169', 'review', {
      review: { round: 2, seat: 1, seats: 2 }, // reviewer 1 passed, reviewer 2 at it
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
      to: hasPr(placeOf(i)) ? 'pr' : placeOf(i),
      ...loggedAs(i.why),
      by: null,
    })
  // hostd's journal of what the demo starts with: its merge waits (setWait's notes), the candidate and its wait (cut)
  for (const i of fItems)
    if (i.mergeWhy)
      fLog.push(
        ...[null, i.mergeWhy].map((why) => ({
          project: i.project,
          key: i.key,
          run: i.run,
          ts: at,
          from: why ? ('merge' as const) : ('pr' as const),
          to: 'merge' as const,
          ...loggedAs(why),
          by: null,
        })),
      )
  fEvents.push(
    { project: asProjectId('p1'), ts: at, what: 'candidate', text: CANDIDATE.slice(0, 12), by: null },
    {
      project: asProjectId('p1'),
      ts: at,
      what: 'wait',
      text: `waits for R5 (the human's sign-off on ${CANDIDATE.slice(0, 12)})`,
      by: null,
    },
  )
  const dec = (o: Partial<FactoryDecision> & Pick<FactoryDecision, 'key' | 'subject'>): FactoryDecision => ({
    id: 0,
    project: asProjectId('p1'),
    run: 1,
    matter: '',
    verdict: null,
    reason: null,
    text: null,
    by: 'human',
    ts: at,
    ...o,
  })
  fDecisions.push(
    ...[
      dec({
        key: 'FP-0',
        subject: 'gate',
        matter: 'Cache the session lookup',
        verdict: 'kill',
        reason: "the same as ENG-164's recommendation, done there",
      }),
      dec({
        key: 'ENG-150',
        subject: 'dispute',
        matter: 'c3: the export streams rows',
        verdict: 'keep',
      }),
    ].map((d, n) => ({ ...d, id: n + 1, ts: at + n * Duration.Minute })),
  )
  // what the foreman did by the levels that the human set: an answer by their own words, a twin put off, a step again
  const p1 = asProjectId('p1')
  fItems.push(
    item('ENG-170', 'deferred', {
      prompt: 'Letters go out two times\n\nThe second run of the mail step sends the letter again.',
      why: because('deferredNote', { by: 'foreman', note: 'the same as ENG-165' }),
    }),
  )
  fDid.push(
    {
      id: 3,
      project: p1,
      key: 'ENG-163',
      title: titleIn('ENG-163'),
      kind: 'question',
      act: 'answer',
      ts: at + 28 * Duration.Minute,
      result: null,
      words: 'CSV only.',
      proof: { from: 'memory', note: 'decision', text: 'We export to CSV alone. Nobody asked for PDF.' },
      undo: 'answer',
    },
    {
      id: 2,
      project: p1,
      key: 'ENG-170',
      title: titleIn('ENG-170'),
      kind: 'twin',
      act: 'defer',
      ts: at - 2 * Duration.Hour,
      result: 'good',
      proof: { from: 'line', id: 'ENG-165', text: `open task: ${titleIn('ENG-165')}` },
      of: titleIn('ENG-165'),
      undo: 'return',
    },
    {
      id: 1,
      project: p1,
      key: 'ENG-160',
      title: titleIn('ENG-160'),
      kind: 'fault',
      act: 'reviewAgain',
      ts: at - 5 * Duration.Hour,
      result: 'good',
      stop: because('noVerdict', {}),
    },
  )
  // the foreman's own proposal: what the human keeps asking the agents
  fOffers.push({
    id: 1,
    project: asProjectId('p1'),
    question: 'Merge a PR on a green CI without asking you?',
    rule: 'Agents in the chats of the project merge their own PRs when all checks pass.',
    quotes: [
      { text: 'merge on green', ts: at - 9 * Duration.Day },
      { text: 'PR, merge on green', ts: at - 6 * Duration.Day },
      { text: 'merge it when the CI is green', ts: at - 2 * Duration.Day },
    ],
    usd: 0.01,
    ts: at,
    updatedAt: at,
  })
  fLog.push(
    ...[
      'asked human: Keep the old /login route as a redirect, or drop it?',
      'answered by human after 3m: Keep it one release as a 301; clients cache the old URL.',
    ].map((reason, n) => ({
      project: asProjectId('p1'),
      key: 'ENG-163',
      run: 1,
      ts: at + (n + 1) * 3 * Duration.Minute,
      from: 'build' as const,
      to: 'build' as const,
      reason,
      by: n ? HUMAN_BY : null,
    })),
    {
      project: asProjectId('p1'),
      key: 'ENG-166',
      run: 1,
      ts: at + 30 * Duration.Minute,
      from: 'build',
      to: 'build',
      reason: 'asked human: Should the export keep the v1 CSV columns?',
      code: 'toHuman',
      by: null,
    },
  )
  // ENG-167's thread: a plan, a question that the human answered, three rounds of two reviewers, the open dispute last
  const m = (n: number) => at + (n - 60) * Duration.Minute
  const round = (n: number, seat: number, ts: number, fails: Record<string, string>, notes = ''): Talk => ({
    kind: 'verdict',
    run: 1,
    ts,
    round: n,
    seat,
    agent: seat === 0 ? 'codex' : 'claude',
    model: seat === 0 ? 'gpt-6.1-codex' : 'claude-opus-5-5',
    pass: !Object.keys(fails).length,
    criteria: verdict(n, true).criteria.map((c) => ({
      ...c,
      ...(fails[c.id] && { pass: false, evidence: fails[c.id]! }),
    })),
    notes,
  })
  const done = (ts: number, text: string): Talk => ({
    kind: 'done',
    run: 1,
    ts,
    text,
    agent: 'claude',
    model: 'claude-sonnet-5-5',
  })
  fTalk.set('ENG-167', [
    {
      kind: 'ask',
      run: 1,
      ts: m(4),
      text: 'May the export drop `legacy_id`?',
    },
    { kind: 'answer', run: 1, ts: m(6), by: HUMAN_BY, text: 'No. Two customers still import it.' },
    done(m(18), 'The v2 writer is in. It keeps the v1 columns.'),
    round(1, 0, m(23), { c2: 'timed 2.4 s on the fixture', c3: 'legacy_id is missing from src/export.ts:41' }),
    round(1, 1, m(26), { c3: 'the header test does not cover legacy_id' }),
    done(m(37), 'legacy_id is back in the header, and a test covers it.'),
    round(2, 0, m(43), { c2: 'timed 1.9 s on the fixture' }),
    round(2, 1, m(45), {}, 'The writer opens the file twice. It is not part of this task.'),
    done(m(58), 'The writer now sends rows in batches.'),
    round(3, 0, m(66), { c2: 'timed 1.8 s on the fixture' }),
    round(3, 1, m(68), {}),
    {
      kind: 'dispute',
      run: 1,
      ts: at + 35 * Duration.Minute,
      criterion: 'c2',
      text: 'the export runs under 1 s for 10k rows',
      why: 'The task fixes the CSV columns; speed is another ticket (ENG-150).',
    },
  ])
}
