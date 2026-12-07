// The main area's split tree (layout.ts): one table over its operations, each case the bug it catches.
import { expect, test } from 'bun:test'

import { focusIn, lastChatOf, type WsLayout } from './layout-domain.ts'
import {
  close,
  fit,
  isLayout,
  move,
  open,
  place,
  prune,
  refocus,
  rename,
  resize,
  split,
  type Group,
  type Layout,
} from './layout.ts'

const g = (active: string, ...panes: string[]): Group => ({ panes, active })
const row = (at: number[], ...kids: Layout[]): Layout => ({ dir: 'row', at, kids })
const col = (at: number[], ...kids: Layout[]): Layout => ({ dir: 'col', at, kids })

const two = row([0.5, 0.5], g('chat', 'chat', 't1'), g('t2', 't2'))
const cases: [string, Layout, Layout][] = [
  // open
  [
    'a new pane joins the focused group and shows',
    open(two, 't3', 't2'),
    row([0.5, 0.5], g('chat', 'chat', 't1'), g('t3', 't2', 't3')),
  ],
  [
    'an open pane is shown in its own group, not added again',
    open(two, 't1', 't2'),
    row([0.5, 0.5], g('t1', 'chat', 't1'), g('t2', 't2')),
  ],
  [
    'an adopted pane (show off) keeps the shown one',
    open(two, 't3', 'chat', false),
    row([0.5, 0.5], g('chat', 'chat', 't1', 't3'), g('t2', 't2')),
  ],
  [
    'near unknown: the first group',
    open(two, 't3', 'gone'),
    row([0.5, 0.5], g('t3', 'chat', 't1', 't3'), g('t2', 't2')),
  ],
  // split
  [
    'split right: a node of the group and the new one',
    split(g('t1', 'chat', 't1'), 't1', 'row'),
    row([0.5, 0.5], g('chat', 'chat'), g('t1', 't1')),
  ],
  [
    'split the same way as the parent: a sibling, not a nested node',
    split(two, 't1', 'row'),
    row([0.25, 0.25, 0.5], g('chat', 'chat'), g('t1', 't1'), g('t2', 't2')),
  ],
  [
    'split down inside a row: a column in place of the group',
    split(two, 't1', 'col'),
    row([0.5, 0.5], col([0.5, 0.5], g('chat', 'chat'), g('t1', 't1')), g('t2', 't2')),
  ],
  ['a group of one pane does not split into an empty one', split(two, 't2', 'row'), two],
  // place (a tab dropped on a group's edge)
  [
    'place left of another group: its old group keeps the rest',
    place(two, 't1', 't2', 'left'),
    row([0.5, 0.25, 0.25], g('chat', 'chat'), g('t1', 't1'), g('t2', 't2')),
  ],
  [
    'place on top of another group: a column there; the emptied group closes',
    place(two, 't2', 'chat', 'top'),
    col([0.5, 0.5], g('t2', 't2'), g('chat', 'chat', 't1')),
  ],
  [
    'place a pane not in the tree (a dock terminal) below a group',
    place(two, 'term:1', 't2', 'bottom'),
    row([0.5, 0.5], g('chat', 'chat', 't1'), col([0.5, 0.5], g('t2', 't2'), g('term:1', 'term:1'))),
  ],
  ['place on the edge of its own group of one pane: nothing', place(two, 't2', 't2', 'right'), two],
  // move
  [
    'move: the emptied group closes, its neighbour takes the room',
    move(two, 't2', 'chat'),
    g('t2', 'chat', 't1', 't2'),
  ],
  ['move into its own group: nothing', move(two, 't1', 'chat'), two],
  // close
  ['close the shown pane: the next one shows', close(g('t1', 'chat', 't1', 't2'), 't1'), g('t2', 'chat', 't2')],
  ['close the last shown pane: the one before it', close(g('t2', 'chat', 't1', 't2'), 't2'), g('t1', 'chat', 't1')],
  // prune
  [
    'prune: gone panes, the empty group, the node of one kid',
    prune(two, new Set(['chat', 't1'])),
    g('chat', 'chat', 't1'),
  ],
  [
    'prune: a nested split of the same way merges, its shares scaled',
    prune(
      row([0.5, 0.5], g('a', 'a'), col([0.5, 0.5], g('x', 'x'), row([0.5, 0.5], g('b', 'b'), g('c', 'c')))),
      new Set(['a', 'b', 'c']),
    ),
    row([0.5, 0.25, 0.25], g('a', 'a'), g('b', 'b'), g('c', 'c')),
  ],
  ['prune all: one empty group', prune(two, new Set()), g('')],
  // resize, rename
  [
    'resize: the shares of the node at the path, summing to 1',
    resize(row([0.5, 0.5], g('a', 'a'), col([0.5, 0.5], g('b', 'b'), g('c', 'c'))), [1], [3, 1]),
    row([0.5, 0.5], g('a', 'a'), col([0.75, 0.25], g('b', 'b'), g('c', 'c'))),
  ],
  ['resize with the wrong count: unchanged', resize(two, [], [1, 1, 1]), two],
  [
    'rename: a restored tab keeps its place and its shown state',
    rename(two, 't2', 't9'),
    row([0.5, 0.5], g('chat', 'chat', 't1'), g('t9', 't9')),
  ],
]

test('layout: open, split, move, close, prune, resize and rename keep one pane in one group', () => {
  for (const [name, got, want] of cases) expect({ name, got }).toEqual({ name, got: want })
})

// fit: a workspace's chats are panes it derives (live: its tabbed chats; kept: what the app keeps live, a disconnected
// host's chat among them). Each case names the bug it catches.
const A = 'chat:h/a',
  B = 'chat:h/b',
  C = 'chat:h/c'
const fits: [string, Layout, Layout][] = [
  ['an empty tree: the first chat shows, the next waits beside it', fit(g(''), new Set(), [A, B]), g(A, A, B)],
  [
    'a chat the tree does not place joins the group of the chat focused last, not shown',
    fit(row([0.5, 0.5], g(A, A, 't1'), g(B, B)), new Set(['t1']), [A, B, C], B),
    row([0.5, 0.5], g(A, A, 't1'), g(B, B, C)),
  ],
  [
    'no chat focused last: the first group that holds a chat, not a group of tabs',
    fit(row([0.5, 0.5], g('t1', 't1'), g(B, B)), new Set(['t1']), [B, C]),
    row([0.5, 0.5], g('t1', 't1'), g(B, B, C)),
  ],
  [
    'a chat no longer tabbed (archived, removed) goes; its group closes once empty',
    fit(row([0.5, 0.5], g(A, A), g(B, B)), new Set(), [A]),
    g(A, A),
  ],
  [
    'a chat of a disconnected host is kept (in live), where it was',
    fit(row([0.5, 0.5], g(A, A), g(B, B)), new Set([B]), [A]),
    row([0.5, 0.5], g(A, A), g(B, B)),
  ],
  [
    'a stored tree of tabs only: the chats come into its first group',
    fit(g('t1', 't1'), new Set(['t1']), [A]),
    g('t1', 't1', A),
  ],
]

test('layout: fit places each tabbed chat once and keeps what is live', () => {
  for (const [name, got, want] of fits) expect({ name, got }).toEqual({ name, got: want })
})

test("layout: a workspace's own chat focused becomes its chat; any other pane keeps the chat focused last", () => {
  const l: WsLayout = { tree: g(A, A, 't1'), focus: A, chat: A }
  const steps: [string, WsLayout, WsLayout, string | undefined][] = [
    ['a tab focused keeps the chat', focusIn(l, 't1', false), { ...l, focus: 't1' }, 'h/a'],
    ['another chat focused is the chat', focusIn(l, B, true), { ...l, focus: B, chat: B }, 'h/b'],
    ['a child focused (not top) is not', focusIn(l, B, false), { ...l, focus: B }, 'h/a'],
    ['none focused yet: no chat', { tree: g(''), focus: '' }, { tree: g(''), focus: '' }, undefined],
  ]
  for (const [name, got, want, last] of steps)
    expect({ name, got, last: lastChatOf(got) }).toEqual({ name, got: want, last })
})

test('layout: the focus follows its group; a stored tree of a wrong shape is refused', () => {
  const after = move(two, 't2', 'chat')
  expect([
    refocus(two, after, 't2'),
    refocus(two, prune(two, new Set(['chat', 't1'])), 't2'),
    refocus(two, two, 't1'),
  ]).toEqual([
    't2', // still there
    'chat', // its group gone: the first group's shown pane
    't1',
  ])
  const stored: [unknown, boolean][] = [
    [two, true],
    [g(''), true], // the empty group of a pruned tree
    [{ dir: 'row', at: [1], kids: [] }, false], // a share without its kid
    [{ panes: [1], active: '' }, false],
    [g('b', 'a'), false], // shown pane not in its group
    [row([0.5, 0.5], g('a', 'a'), g('a', 'a')), false], // one pane in two groups
    [row([0, 1], g('a', 'a'), g('b', 'b')), false], // a share of nothing
    [row([Infinity, 1], g('a', 'a'), g('b', 'b')), false],
    [null, false],
  ]
  expect(stored.map(([v]) => isLayout(v))).toEqual(stored.map(([, ok]) => ok))
})
