import { expect, test } from 'bun:test'

import type { Layout } from '../../client/layout.ts'
import { paneMenu } from './panes.ts'

// A tab's menu (panes-split.html 3) over the cases: a group's tab, the last tab of a group, a terminal moved in, a dock
// terminal, a panel tab, a phone.
test("a tab's menu: split while its group keeps a tab, move to the other groups (a terminal: the dock), close", () => {
  const two: Layout = {
    dir: 'row',
    at: [0.5, 0.5],
    kids: [
      { panes: ['chat', 't1'], active: 'chat' },
      { panes: ['term:1'], active: 'term:1' },
    ],
  }
  const calls: string[] = []
  const acts = {
    split: (p: string, d: string) => void calls.push(`split ${p} ${d}`),
    move: (p: string, to: string) => void calls.push(`move ${p} ${to}`),
    drop: (p: string) => void calls.push(`drop ${p}`),
    close: (p: string) => void calls.push(`close ${p}`),
  }
  const menu = (pane: string, o: { phone?: boolean; tree?: Layout } = {}) => {
    const items = paneMenu(
      {
        tree: o.tree ?? two,
        phone: !!o.phone,
        title: (p) => p,
        home: pane.startsWith('term:') ? 'dock' : pane.startsWith('panel:') ? 'panel' : null,
        closable: pane !== 'chat',
      },
      acts,
      pane,
    )
    for (const x of items) if (x && !x.disabled) (x.act?.(), x.sub?.forEach((y) => y?.act?.()))
    return items.map(
      (x) => x && [x.label, !!x.disabled, x.sub?.map((y) => y && [y.label, y.aside ?? null, !!y.checked]) ?? null],
    )
  }
  expect(menu('t1')).toEqual([
    ['Split right', false, null],
    ['Split down', false, null],
    [
      'Move to',
      false,
      [
        ['Left', 'chat', true],
        ['Right', 'term:1', false],
      ],
    ],
    ['Close tab', false, null],
  ])
  expect(menu('term:1')).toEqual([
    ['Split right', true, null], // the group's last tab
    ['Split down', true, null],
    [
      'Move to',
      false,
      [
        ['Left', 'chat', false],
        ['Right', 'term:1', true],
        ['Dock', null, false],
      ],
    ],
    ['Close tab', false, null], // back to the dock, still running
  ])
  expect(menu('term:2')).toEqual([
    [
      'Move to',
      false,
      [
        ['Left', 'chat', false],
        ['Right', 'term:1', false],
        ['Dock', null, true],
      ],
    ],
  ])
  expect(menu('panel:files')).toEqual([
    [
      'Move to',
      false,
      [
        ['Left', 'chat', false],
        ['Right', 'term:1', false],
        ['Panel', null, true],
      ],
    ],
  ])
  expect(menu('t1', { phone: true })).toEqual([['Close tab', false, null]])
  expect(menu('chat', { tree: { panes: ['chat', 't1'], active: 'chat' } })).toEqual([
    ['Split right', false, null],
    ['Split down', false, null],
  ])
  expect(calls).toEqual([
    'split t1 row',
    'split t1 col',
    'move t1 term:1',
    'close t1',
    'move term:1 chat',
    'drop term:1',
    'drop term:1',
    'move term:2 chat',
    'move term:2 term:1',
    'move panel:files chat',
    'move panel:files term:1',
    'close t1',
    'split chat row',
    'split chat col',
  ])
})
