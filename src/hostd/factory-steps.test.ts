import { describe, expect, test } from 'bun:test'

// The stages' decides (factory-steps.ts), each on its inputs alone: no hostd, no git, no clock.
import { stand } from '../client/lane-fixture.ts'
import { asSessionId, asWorkspaceId } from '../ids.ts'
import { because, type AgentKind } from '../protocol.ts'
import { stopsPush } from './factory-policy-verdict.ts'
import { askOf, authorOf, claimOf, judgeOf, outOf, reviewOf, tickOf } from './factory-steps.ts'

describe('stage decide', () => {
  test('the builder identity a stage reads: picked for a new chat, wrote for the work under review', () => {
    const none: Parameters<typeof authorOf>[0] = {
      builder_agent: null,
      builder_model: null,
      builder_asked: null,
      pick_agent: null,
      pick_model: null,
    }
    const cases: [
      string,
      Partial<typeof none>,
      'picked' | 'wrote',
      { agent: AgentKind } | null,
      ReturnType<typeof authorOf>,
    ][] = [
      [
        "picked: the run's builder",
        { builder_agent: 'codex', builder_model: 'm1', pick_agent: 'claude' },
        'picked',
        null,
        { agent: 'codex', model: 'm1' },
      ],
      [
        "picked: the human's pick",
        { pick_agent: 'codex', pick_model: 'm2' },
        'picked',
        null,
        { agent: 'codex', model: 'm2' },
      ],
      ["picked: none, the line's", {}, 'picked', null, null],
      ['picked: its chat does not count', {}, 'picked', { agent: 'codex' }, null],
      [
        'wrote: its chat, the model as reported',
        { builder_agent: 'codex', builder_model: 'm3', builder_asked: 'm' },
        'wrote',
        { agent: 'codex' },
        { agent: 'codex', model: 'm3' },
      ],
      [
        'wrote: the model as asked, none reported',
        { builder_agent: 'codex', builder_asked: 'm' },
        'wrote',
        { agent: 'codex' },
        { agent: 'codex', model: 'm' },
      ],
      [
        "wrote: no chat, the run's builder",
        { builder_agent: 'codex', pick_agent: 'claude' },
        'wrote',
        null,
        { agent: 'codex' },
      ],
      ["wrote: no chat, no builder, the human's pick", { pick_agent: 'codex' }, 'wrote', null, { agent: 'codex' }],
      ["wrote: nothing, the line's", {}, 'wrote', null, null],
    ]
    for (const [name, r, rule, chat, want] of cases)
      expect([name, authorOf({ ...none, ...r }, rule, chat)]).toEqual([name, want])
  })
  const NOW = 1_000_000
  test("the scheduler's act on an item at a tick", () => {
    const item: Parameters<typeof tickOf>[0] = {
      ...stand('build'),
      workspace: asWorkspaceId('w1'),
      session: asSessionId('s1'),
      asking: null,
      dispute: null,
      wait_until: null,
      file: 0,
    }
    const cases: [string, Partial<typeof item>, boolean, ReturnType<typeof tickOf>][] = [
      ['its check steps', { ...stand('check') }, false, 'step'],
      ['its review steps', { ...stand('review') }, false, 'step'],
      ["a project's step before its build, with its worktree, steps", { ...stand('build/scan') }, false, 'step'],
      [
        "a project's step before its build, with no worktree, starts",
        { ...stand('build/scan'), workspace: null },
        false,
        'start',
      ],
      ['building with no chat starts (a restart between worktree and chat)', { session: null }, true, 'start'],
      ['building, owed a judgment', {}, true, 'judge'],
      ['building, owed nothing', {}, false, null],
      ['building, asking: its roles', { asking: '{}' }, true, 'role'],
      ['building, disputing: its roles', { dispute: '{}' }, true, 'role'],
      ['building, its outage wait over', { wait_until: NOW }, true, 'resume'],
      ['building, its outage wait on', { wait_until: NOW + 1 }, true, null],
      ['queued write batch files', { ...stand('queued'), file: 1 }, false, 'file'],
      ['queued: picks starts it', { ...stand('queued') }, false, null],
      ['pr: the PR poll', { ...stand('pr') }, false, null],
    ]
    for (const [name, x, owed, want] of cases)
      expect([name, tickOf({ ...item, ...x }, () => owed, NOW)]).toEqual([name, want])
    let read = 0
    tickOf({ ...item, asking: '{}' }, () => !!++read, NOW)
    expect(read).toBe(0) // owed is read only for a building item with nothing else open
  })
  test("the step of a project's agent on its chat", () => {
    const idle = { settled: true, error: false, limited: false }
    const cases: [string, Parameters<typeof askOf>[0], ReturnType<typeof askOf>][] = [
      ['no chat: a new one', { chat: null, answered: false, waitUntil: null }, 'chat'],
      ['a turn under way', { chat: { ...idle, settled: false }, answered: true, waitUntil: null }, 'wait'],
      ['a limit', { chat: { ...idle, limited: true }, answered: false, waitUntil: null }, 'wait'],
      ['its outcome in', { chat: idle, answered: true, waitUntil: null }, 'answered'],
      ['an outage wait on', { chat: idle, answered: false, waitUntil: NOW + 1 }, 'wait'],
      ['a failed chat: a new one', { chat: { ...idle, error: true }, answered: false, waitUntil: null }, 'chat'],
      [
        'a failed chat past its wait: asked again',
        { chat: { ...idle, error: true }, answered: false, waitUntil: NOW },
        'ask',
      ],
      ['an idle chat: asked', { chat: idle, answered: false, waitUntil: null }, 'ask'],
    ]
    for (const [name, x, want] of cases) expect([name, askOf(x, NOW)]).toEqual([name, want])
  })
  test("a builder's idle turn judged", () => {
    const base: Parameters<typeof judgeOf>[0] = {
      defect: 'no commits on the branch',
      bg: false,
      judged: false,
      retryLeft: true,
      halted: false,
    }
    const cases: [string, Partial<typeof base>, ReturnType<typeof judgeOf>][] = [
      ['no defect: claimed', { defect: null }, 'claim'],
      ['no defect, halted, tasks running: claimed', { defect: null, bg: true, halted: true }, 'claim'],
      ['background tasks: their end judges', { bg: true }, 'waitBg'],
      ['a retry', {}, 'retry'],
      ['no retry left: the human', { retryLeft: false }, 'hold'],
      ['halted: the human', { halted: true }, 'hold'],
      ['judged, its message never went: sent again', { judged: true, retryLeft: false }, 'resend'],
      ['judged and halted: nothing', { judged: true, halted: true }, 'none'],
    ]
    for (const [name, x, want] of cases) expect([name, judgeOf({ ...base, ...x })]).toEqual([name, want])
  })
  test("what makes a claim the human's", () => {
    const hit = because('protected', { paths: '.github/x.yml' })
    const base: Parameters<typeof claimOf>[0] = { direct: false, hit: null, already: null, dirty: 0, doc: false }
    const cases: [string, Partial<typeof base>, ReturnType<typeof claimOf>][] = [
      ['reviewed', {}, null],
      ['reviewed, a protected path: its PR or its merge waits for the human', { hit }, null],
      ['a dirty tree: the human', { dirty: 2 }, because('dirty', { n: 2 })],
      ['a dirty document: reviewed', { dirty: 2, doc: true }, null],
      ['unreviewed: its check or its PR', { direct: true }, null],
      ['unreviewed, a protected path: the human', { direct: true, hit }, hit],
      [
        'unreviewed, done already: the human',
        { direct: true, already: { ref: '#1' } },
        because('already', { ref: '#1' }),
      ],
    ]
    for (const [name, x, want] of cases) expect([name, claimOf({ ...base, ...x })]).toEqual([name, want])
    // reviewed: a CI file (its push runs it with the secrets) and an unlisted diff stop the push, the rest only the merge
    const at = (paths: string) => because('protected', { paths })
    expect([hit, at('a.ts, .gitlab-ci.yml'), because('unlisted', {}), at('a.ts, infra/x.tf')].map(stopsPush)).toEqual([
      true,
      true,
      true,
      false,
    ])
  })
  test("a seat's step at its review", () => {
    const idle = { settled: true, error: false, limited: false }
    const base = {
      pool: true,
      out: false,
      chat: idle as typeof idle | null,
      verdict: false,
      waitUntil: null as number | null,
    }
    const cases: [string, Partial<typeof base>, ReturnType<typeof reviewOf>][] = [
      ['no review entry on: the human', { pool: false }, 'poolOff'],
      ['its provider out: another entry', { out: true }, 'replace'],
      ['no chat: a new one', { chat: null }, 'chat'],
      ['a failed chat: a new one', { chat: { ...idle, error: true } }, 'chat'],
      ['a failed chat in an outage wait: wait', { chat: { ...idle, error: true }, waitUntil: NOW + 1 }, 'wait'],
      ['a turn under way: wait', { chat: { ...idle, settled: false }, verdict: true }, 'wait'],
      ['no verdict over a limit: wait', { chat: { ...idle, limited: true } }, 'wait'],
      ['no verdict in an outage wait: wait', { waitUntil: NOW + 1 }, 'wait'],
      ['a verdict in an outage wait: asked (acted on)', { verdict: true, waitUntil: NOW + 1 }, 'ask'],
      ['idle: asked', {}, 'ask'],
    ]
    for (const [name, x, want] of cases) expect([name, reviewOf({ ...base, ...x }, NOW)]).toEqual([name, want])
  })
  test('what a command wrote to $DUCKDOCK_OUT: its lines, or what is wrong with them', () => {
    const words = ['pass', 'fail', 'high']
    const cases: [string, ReturnType<typeof outOf>][] = [
      ['', { facts: {} }],
      [
        'outcome=high\r\n\nfact.score=82\nfact.url=https://x.test/?a=b\n',
        { outcome: 'high', facts: { score: '82', url: 'https://x.test/?a=b' } },
      ],
      ['outcome=merged', { error: 'outcome must be one of pass, fail, high' }],
      ['outcome=high\noutcome=pass', { error: 'outcome is there twice' }],
      ['fact.a=1\nfact.a=2', { error: 'fact.a is there twice' }],
      ['fact.a=1\n risk is high', { error: 'line 2 is not outcome=<word> or fact.<name>=<value>' }],
      ['fact.a=\u001b[31m', { error: 'line 1 is not outcome=<word> or fact.<name>=<value>' }],
      [`fact.a=${'x'.repeat(201)}`, { error: 'line 1 is not outcome=<word> or fact.<name>=<value>' }],
      ['\n'.repeat(5000), { error: 'over 4096 bytes' }],
    ]
    for (const [text, want] of cases) expect([text.slice(0, 40), outOf(text, words)]).toEqual([text.slice(0, 40), want])
  })
})
