import { expect, test } from 'bun:test'

import { isValidElement, type ReactElement, type ReactNode } from 'react'

import { childList, type ChildRow } from '../../client/chat/child-list.ts'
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
// buttons (open in a tab; a chat child archives; a subagent shows in the chat, continues in a subchat, hides, a background
// one stops), then a new subchat. A subagent whose call is not loaded is off: it has no pane. Archive finished leads
// while a child is done or failed, not one the human wrote to; it takes those, and shows its progress while it runs. A
// hidden subagent is not listed. A subchat has no subchat of its own.
test('the children list: Archive finished, groups, a row per child with its acts, and a new subchat', () => {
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
      { id: 't3', kind: 'agent', description: 'ended', status: 'completed', startedAt: 2 },
      { id: 't4', kind: 'agent', description: 'hid', status: 'completed', startedAt: 3 },
    ],
  })
  const sub = chat('s', { parent: 'a', title: 'why step 2', status: 'working' }),
    mine = chat('m', { parent: 'a', title: 'mine', child: { own: true, from: 0, costUsd: 0 } })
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
    archiveDone: (rows: ChildRow[]) => void calls.push(`done ${rows.map(id).join(',')}`),
    hide: (x: string) => void calls.push(`hide ${x}`),
  }
  const list = childList({ sessions: [parent, sub, mine] }, parent, [], { hidden: ['t4'] })
  const items = childMenu({ chat: parent, list }, acts)
  expect(items.map((x) => x && [x.label, !!x.disabled, buttons(x.end).map((b) => b.props.label)])).toEqual([
    ['Archive finished', false, []],
    null,
    ['Subchats', true, []],
    ['↳ why step 2', false, ['Open in a tab', 'Archive']],
    ['↳ mine', false, ['Open in a tab', 'Archive']],
    null,
    ['Subagents', true, []],
    ['⚙ lost', true, ['Continue in a subchat', 'Stop', 'Hide']],
    ['⚙ Explore · find tests', false, ['Open in a tab', 'Show in chat', 'Continue in a subchat', 'Stop', 'Hide']],
    ['⚙ ended', true, ['Continue in a subchat', 'Hide']],
    null,
    ['+ New subchat', false, []],
  ])
  for (const x of items) if (x && !x.disabled) (x.act?.(), x.alt?.(), buttons(x.end).forEach((b) => b.props.onClick()))
  expect(calls).toEqual([
    'done t3',
    'open s',
    'tab s',
    'tab s',
    'archive s',
    'open m',
    'tab m',
    'tab m',
    'archive m',
    'open c1',
    'tab c1',
    'tab c1',
    'show c1',
    'cont t1',
    'stop t1',
    'hide c1',
    'new',
  ])
  expect(childMenu({ chat: parent, list, archiving: { n: 1, all: 3 } }, acts)[0]).toMatchObject({
    label: 'Archiving 1/3',
    disabled: true,
  })
  // a subchat has none of its own
  expect(childMenu({ chat: sub, list: childList({ sessions: [sub] }, sub, []) }, acts).at(-1)!.disabled).toBe(true)
})
