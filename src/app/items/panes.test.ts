import { expect, test } from 'bun:test'

import { agentPane, chatPane, type Layout } from '../../client/layout.ts'
import { ownerOf, SLOT } from '../hooks/use-children.ts'
import { paneMenu } from './panes.ts'

// The one composer that takes the keys and the files (main.tsx owner, focused()). Regression: a moved-out subchat pane
// focused without a click (Move out, a keyboard switch) took the keys, but its files went to App's composer.
test('the keys and the files go to one composer: the focused chat pane, else App', () => {
  const top = chatPane('h/a'),
    sub = chatPane('h/sub')
  const cases: [focus: string | null, composing: boolean, pane: string, owner: string][] = [
    [SLOT, false, top, SLOT], // a child in its slot, clicked into
    [sub, true, top, sub], // a moved-out child, clicked into
    [null, false, top, top], // a workspace chat's pane
    [null, false, sub, sub], // a moved-out subchat, focused without a click
    [null, true, top, 'app'], // the new chat's form in place of the focused chat (no chat open, or New chat)
    [null, false, agentPane('h/a', 'c1'), 'app'], // a subagent has no composer
    [null, false, 't1', 'app'], // All changes or a file
    [null, false, '', 'app'], // no pane
  ]
  expect(cases.map(([f, c, p]) => ownerOf(f, c, p))).toEqual(cases.map((x) => x[3]))
})

// A tab's menu (panes-split.html 3) over the cases: a group's tab, the last tab of a group (a dock terminal), a phone.
test("a tab's menu: keep a preview, split while its group keeps a tab, move in its row and to the other groups, close", () => {
  const two: Layout = {
    dir: 'row',
    at: [0.5, 0.5],
    kids: [
      { panes: ['chat:h/a', 't1'], active: 'chat:h/a' },
      { panes: ['term:1'], active: 'term:1' },
    ],
  }
  const calls: string[] = []
  const acts = {
    split: (p: string, d: string) => void calls.push(`split ${p} ${d}`),
    move: (p: string, to: string) => void calls.push(`move ${p} ${to}`),
    put: (p: string, to: string, after: boolean) => void calls.push(`put ${p} ${after ? 'after' : 'before'} ${to}`),
    keep: (p: string) => void calls.push(`keep ${p}`),
    close: (p: string) => void calls.push(`close ${p}`),
  }
  const menu = (pane: string, o: { phone?: boolean; tree?: Layout; pin?: string; starts?: boolean } = {}) => {
    const items = paneMenu(
      {
        tree: o.tree ?? two,
        phone: !!o.phone,
        title: (p) => p,
        closable: pane === 't1',
        preview: pane === 't1',
        starts: o.starts,
        row: (own) => own,
        pinned: (p) => p === o.pin,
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
    ['Keep open', false, null],
    ['Split right', false, null],
    ['Split down', false, null],
    ['Move left', false, null],
    ['Move right', true, null], // the row's last tab
    [
      'Move to',
      false,
      [
        ['Left', 'chat:h/a', true],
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
        ['Left', 'chat:h/a', false],
        ['Right', 'term:1', true],
      ],
    ],
  ])
  expect(menu('term:1', { starts: true })[0]).toEqual(['Split right', false, null]) // it starts a new one
  expect(menu('t1', { phone: true })).toEqual([
    ['Keep open', false, null],
    ['Close tab', false, null],
  ])
  expect(menu('chat:h/a', { tree: { panes: ['chat:h/a', 't1'], active: 'chat:h/a' }, pin: 'chat:h/a' })).toEqual([
    ['Split right', false, null],
    ['Split down', false, null],
    ['Move left', true, null],
    ['Move right', true, null], // a pinned chat stays before the rest
  ])
  expect(calls).toEqual([
    'keep t1',
    'split t1 row',
    'split t1 col',
    'put t1 before chat:h/a',
    'move t1 term:1',
    'close t1',
    'move term:1 chat:h/a',
    'split term:1 row',
    'split term:1 col',
    'move term:1 chat:h/a',
    'keep t1',
    'close t1',
    'split chat:h/a row',
    'split chat:h/a col',
  ])
})

// It once closed the tabs after this one in the tree: a pinned chat's row shows it first, wherever the tree has it.
test('Close tabs to the right closes the tabs that the row shows there', () => {
  const chat = chatPane('h/a')
  const closed = (pane: string) => {
    const got: string[] = []
    const none = () => {}
    const items = paneMenu(
      {
        tree: { panes: ['t1', chat, 't2'], active: chat },
        phone: false,
        title: (p) => p,
        closable: pane !== chat,
        canClose: (p) => p !== chat,
        preview: false,
        row: () => [chat, 't1', 't2'],
        pinned: (p) => p === chat,
      },
      { split: none, move: none, put: none, keep: none, close: none, closeMany: (ps) => void got.push(...ps) },
      pane,
    )
    items.find((x) => x?.label === 'Close tabs to the right')?.act?.()
    return got
  }
  expect([chat, 't1', 't2'].map(closed)).toEqual([['t1', 't2'], ['t2'], []])
})
