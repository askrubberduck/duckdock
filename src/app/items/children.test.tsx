import { expect, test } from 'bun:test'

import { isValidElement, type ReactElement, type ReactNode } from 'react'

import { childList, type ChildRow } from '../../client/child-list.ts'
import type { BgTask, Session } from '../../protocol.ts'
import { childMenu } from './children.tsx'

const chat = (id: string, o: Record<string, unknown> = {}) =>
  ({ id, agent: 'claude', kind: 'chat', status: 'idle', title: id, createdAt: 0, ...o }) as unknown as Session
// the row's own buttons (its end), by name
const buttons = (n: ReactNode): ReactElement<any>[] =>
  !isValidElement(n)
    ? Array.isArray(n)
      ? n.flatMap(buttons)
      : []
    : (n.props as any).icon
      ? [n as ReactElement<any>]
      : buttons((n.props as any).children)

// The children chip's list: its groups' headings, a row a child (a click opens it beside, ⌘-click in a tab), its own
// buttons (↗ a tab; a chat child archives; a subagent shows in the chat and continues in a subchat, a background one
// stops), then a new subchat.
// A subagent whose call is not loaded is off: it has no pane. A subchat has no subchat of its own.
test('the children list: groups, a row per child with its acts, and a new subchat', () => {
  const parent = chat('a', {
    tasks: [
      {
        id: 't1',
        kind: 'agent',
        description: 'find tests',
        agentType: 'Explore',
        status: 'running',
        startedAt: 0,
        tool: 'c1',
      },
      { id: 't2', kind: 'agent', description: 'lost', status: 'running', startedAt: 1 },
    ],
  })
  const sub = chat('s', { parent: 'a', title: 'why step 2', status: 'working' })
  const calls: string[] = []
  const id = (r: ChildRow) => (r.kind === 'agent' ? r.id : r.s.id)
  const acts = {
    open: (r: ChildRow) => void calls.push(`open ${id(r)}`),
    tab: (r: ChildRow) => void calls.push(`tab ${id(r)}`),
    archive: (s: Session) => void calls.push(`archive ${s.id}`),
    show: (c: string) => void calls.push(`show ${c}`),
    cont: (a: BgTask) => void calls.push(`cont ${a.id}`),
    stop: (a: BgTask) => void calls.push(`stop ${a.id}`),
    create: () => void calls.push('new'),
  }
  const items = childMenu({ chat: parent, list: childList({ sessions: [parent, sub] }, parent, []) }, acts)
  expect(items.map((x) => x && [x.label, !!x.disabled, buttons(x.end).map((b) => b.props.label)])).toEqual([
    ['Subchats', true, []],
    ['↳ why step 2', false, ['Open in a tab', 'Archive']],
    null,
    ['Subagents', true, []],
    ['⚙ Explore · find tests', false, ['Open in a tab', 'Show in chat', 'Continue in a subchat', 'Stop']],
    ['⚙ lost', true, ['Continue in a subchat', 'Stop']],
    null,
    ['+ New subchat', false, []],
  ])
  for (const x of items) if (x && !x.disabled) (x.act?.(), x.alt?.(), buttons(x.end).forEach((b) => b.props.onClick()))
  expect(calls).toEqual([
    'open s',
    'tab s',
    'tab s',
    'archive s',
    'open t1',
    'tab t1',
    'tab t1',
    'show c1',
    'cont t1',
    'stop t1',
    'new',
  ])
  // a subchat has none of its own
  expect(childMenu({ chat: sub, list: childList({ sessions: [sub] }, sub, []) }, acts).at(-1)!.disabled).toBe(true)
})
