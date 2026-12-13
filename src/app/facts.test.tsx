/** @jsxImportSource react */
// One component per fact, the same markup in the chat timeline and on the Factory's screens (DD-55): the reviewer's
// verdict, a dispute, an approval request (AskCard). Their Factory side: factory.test's YOU strip walk. The question
// is line-ask.test's.
import { expect, test } from 'bun:test'

import { createElement } from 'react'
import { renderToString } from 'react-dom/server'

import { t } from '../i18n/index.ts'
import type { AgentEvent, SessionEvent } from '../protocol.ts'
import { SaveRule } from './chat-cards.tsx'
import { ApprovalStrip } from './chat-composer.tsx'
import { Chat } from './chat.tsx'

const evs = (...es: AgentEvent[]) =>
  es.map((e, i) => ({ ...e, session: 's', seq: i + 1, ts: 1000 * (i + 1) }) as SessionEvent)
const call = (id: string, name: string, input: unknown, isError = false): AgentEvent[] => [
  { type: 'user', text: 'go' },
  { type: 'turn_start', turn: 1 },
  { type: 'tool_call', id, name, input },
  { type: 'tool_result', id, output: isError ? 'refused' : '{}', isError },
  { type: 'turn_end', turn: 1 },
]
const chat = (events: SessionEvent[], status: 'idle' | 'needs-approval' = 'idle') =>
  renderToString(
    createElement(Chat, {
      k: 'h/s',
      agent: 'claude',
      status,
      ws: 'w',
      dir: '/w',
      approve: () => {},
      changes: () => {},
      link: () => ({ title: '' }),
      image: () => new Promise<never>(() => {}),
      events,
    }),
  ).replaceAll('<!-- -->', '') // React's text separators

test("the verdict in the reviewer's chat (its factory_verdict): criteria marked; none while refused, empty or awaiting its approval", () => {
  const c = chat(
    evs(
      ...call('v1', 'mcp__duckdock__factory_verdict', {
        criteria: [
          { id: 'c1', pass: true, evidence: '12 pass' },
          { id: 'c2', pass: false, evidence: '1.8 s' },
        ],
        notes: 'slow',
      }),
    ),
  )
  expect(c).toContain('class="fac-verdict" data-verdict="1/2" data-pass="false" open=""')
  expect(c).toContain('<b class="ok">✓</b> c1<pre>12 pass</pre>')
  expect(c).toContain('<b class="err">✕</b> c2<pre>1.8 s</pre>')
  expect(c).not.toContain('factory_verdict (MCP)')
  // refused by hostd: its tool row, no verdict
  expect(
    chat(evs(...call('v1', 'mcp__duckdock__factory_verdict', { criteria: [{ id: 'c1', pass: true }] }, true))),
  ).not.toContain('fac-verdict')
  // no criteria: no verdict to show, its tool row
  expect(chat(evs(...call('v1', 'mcp__duckdock__factory_verdict', { criteria: [] })))).not.toContain('fac-verdict')
  // awaiting its approval: the approval card, not the verdict
  const asking = chat(
    evs(
      { type: 'user', text: 'go' },
      { type: 'turn_start', turn: 1 },
      {
        type: 'tool_call',
        id: 'v1',
        name: 'mcp__duckdock__factory_verdict',
        input: { criteria: [{ id: 'c1', pass: true, evidence: 'x' }] },
      },
      { type: 'approval_request', id: 'v1', tool: 'mcp__duckdock__factory_verdict', input: { criteria: [] } },
    ),
    'needs-approval',
  )
  expect(asking).not.toContain('fac-verdict')
  expect(asking).toContain('<div class="decision" role="region"')
})

test("the dispute in the builder's chat: its words to the factory (DD-172), not a card", () => {
  const c = chat(
    evs(...call('d1', 'mcp__duckdock__factory_dispute', { criterion: 'c2', why: 'speed is another ticket' })),
  )
  expect(c).not.toContain('fac-dispute')
  expect(c).toContain('msg-out fac')
  expect(c).toContain('<b>disputes c2</b>')
  expect(c).toContain('speed is another ticket')
})

test('an approval request in the chat: the decision strip, a long command under the fold', () => {
  const ask = {
    type: 'approval_request',
    id: 'a1',
    tool: 'Bash',
    input: { command: 'ls' },
    session: 's',
    seq: 1,
    ts: 1,
  } as Extract<SessionEvent, { type: 'approval_request' }>
  const strip = renderToString(createElement(ApprovalStrip, { ask, approve: () => {} })).replaceAll('<!-- -->', '')
  expect(strip).toMatch(
    /^<div class="decision strip" role="region" aria-label="[^"]+"><div class="decision-head"><span class="decision-title">/,
  )
  expect(strip).toContain('<div class="decision-actions">')
  // a long command or diff stays under the fold's cap until a click opens it (Fold)
  expect(strip).toContain('<div class="fold-box shut"><div class="output"><pre>')
})

// One "Always" (deny-and-stop.html): the agent's grant till its session ends and a rule for the host share one menu
// button, which the a key clicks (data-always); with only one of them, that one is the button.
test('an approval strip has one Always: a menu with both, a plain button with one', () => {
  const ask = (always?: string) =>
    ({
      type: 'approval_request',
      id: 'a1',
      tool: 'Bash',
      input: { command: 'rm -rf build' },
      ...(always && { always }),
      session: 's',
      seq: 1,
      ts: 1,
    }) as Extract<SessionEvent, { type: 'approval_request' }>
  const strip = (a: ReturnType<typeof ask>, rule: boolean) =>
    renderToString(
      createElement(
        SaveRule.Provider,
        { value: rule ? async () => {} : undefined },
        createElement(ApprovalStrip, { ask: a, approve: () => {} }),
      ),
    ).replaceAll('<!-- -->', '')
  const both = strip(ask('rm -rf build'), true)
  expect(both).toContain('data-always="a1"><button type="button" class="btn sm"')
  expect(both).toContain('aria-haspopup="menu"')
  expect(both).toContain(`>${t('ap.always')}<kbd>a</kbd> ▾</button>`)
  expect(both).not.toContain(t('perm.always')) // no second Always
  expect(both).toContain(t('ev.neverBtn'))
  const rule = strip(ask(), true)
  expect(rule).toContain(`data-always="a1">${t('perm.always')}<kbd>a</kbd></button>`)
  expect(rule).not.toContain(t('ev.neverBtn'))
  const session = strip(ask('rm -rf build'), false)
  expect(session).toMatch(
    new RegExp(`data-always="a1"[^>]*>${t('ap.alwaysScope', { scope: 'rm -rf build' })}<kbd>a</kbd></button>`),
  )
  expect(session).not.toContain('aria-haspopup="menu"')
  // each key the strip answers to is a chip on its button: a only where an Always shows
  const keys = (html: string) => [...html.matchAll(/<kbd>(\w)<\/kbd>/g)].map((m) => m[1])
  expect(keys(both)).toEqual(['y', 'a', 'n', 's'])
  const edit = renderToString(
    createElement(
      SaveRule.Provider,
      { value: async () => {} },
      createElement(ApprovalStrip, { ask: { ...ask(), tool: 'mcp__duckdock__ticket_edit' }, approve: () => {} }),
    ),
  )
  expect(keys(edit)).toEqual(['y', 'n', 's']) // a ticket_edit has no Always
})
