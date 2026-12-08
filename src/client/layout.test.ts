// The main area's split tree (layout.ts): one table over its operations, each case the bug it catches.
import { expect, test } from 'bun:test'

import { focusIn, lastChatOf, sideIn, type WsLayout } from './layout-domain.ts'
import {
  close,
  columnOf,
  dockGroups,
  fit,
  fold,
  folded,
  isLayout,
  move,
  moveAt,
  open,
  place,
  prune,
  refocus,
  rename,
  resizeIn,
  showListed,
  sideGroups,
  sized,
  split,
  strands,
  unfold,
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
  // moveAt (a tab dropped on a tab row)
  [
    'moveAt before a tab of its own group: reordered, shown',
    moveAt(two, 't1', 'chat', false),
    row([0.5, 0.5], g('t1', 't1', 'chat'), g('t2', 't2')),
  ],
  [
    'moveAt after a tab of its own group: back in place',
    moveAt(row([0.5, 0.5], g('t1', 't1', 'chat'), g('t2', 't2')), 't1', 'chat', true),
    row([0.5, 0.5], g('t1', 'chat', 't1'), g('t2', 't2')),
  ],
  [
    'moveAt between the tabs of another group: the emptied group closes',
    moveAt(two, 't2', 'chat', true),
    g('t2', 'chat', 't2', 't1'),
  ],
  ['moveAt onto itself: nothing', moveAt(two, 't1', 't1', true), two],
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
    resizeIn(row([0.5, 0.5], g('a', 'a'), col([0.5, 0.5], g('b', 'b'), g('c', 'c'))), 0, Infinity, [1], [3, 1]),
    row([0.5, 0.5], g('a', 'a'), col([0.75, 0.25], g('b', 'b'), g('c', 'c'))),
  ],
  [
    'rename: a restored tab keeps its place and its shown state',
    rename(two, 't2', 't9'),
    row([0.5, 0.5], g('chat', 'chat', 't1'), g('t9', 't9')),
  ],
]

test('layout: open, split, move, moveAt, close, prune, resize and rename keep one pane in one group', () => {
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

// fit for the panel's tabs (want: the ones the workspace lists; live: the ones not known yet, a disconnected host's),
// and the right column they make (columnOf).
const P1 = 'panel:changes',
  P2 = 'panel:checks',
  P3 = 'panel:files'
const panels: [string, Layout, Layout][] = [
  [
    'no group of panel tabs: a new one right of all, its first tab shown',
    fit(g(A, A), new Set([A]), [P1, P2]),
    row([0.5, 0.5], g(A, A), g(P1, P1, P2)),
  ],
  [
    'a panel tab joins the last group that holds one, not a group a tab of it moved to',
    fit(row([0.5, 0.5], g(A, A, P1), g(P2, P2)), new Set([A]), [P1, P2, P3]),
    row([0.5, 0.5], g(A, A, P1), g(P2, P2, P3)),
  ],
  [
    'a panel tab the workspace no longer has (dead) goes; its group closes once empty',
    fit(row([0.5, 0.5], g(A, A), g(P2, P2)), new Set([A]), [P1]),
    row([0.5, 0.5], g(A, A), g(P1, P1)),
  ],
  [
    'a panel tab not known yet, or of a disconnected host, is kept (in live), where it was',
    fit(row([0.5, 0.5], g(A, A, P2), g(P1, P1)), new Set([A, P2]), [P1]),
    row([0.5, 0.5], g(A, A, P2), g(P1, P1)),
  ],
  [
    'a chat with no group of chats comes left of the column, not into it',
    fit(g(P1, P1), new Set(), [A, P1]),
    row([0.5, 0.5], g(A, A), g(P1, P1)),
  ],
  [
    'a tab opened with no focus goes left of the column, not into it',
    open(g(P1, P1), 't1'),
    row([0.5, 0.5], g('t1', 't1'), g(P1, P1)),
  ],
]
test('layout: fit places each panel tab in the column and keeps what is live', () => {
  for (const [name, got, want] of panels) expect({ name, got }).toEqual({ name, got: want })
})

// fit for the dock's tabs (Run, Ports, terminals): one group under the panel's, as main's dock was.
const R = 'dock:run',
  T1 = 'term:1'
const template = row([0.5, 0.5], g(A, A), col([0.5, 0.5], g(P1, P1, P2), g(R, R, T1)))
const docks: [string, Layout, Layout][] = [
  [
    "the default look: the dock under the panel in the column (their sizes: the stylesheet's)",
    fit(g(''), new Set(), [A, P1, P2, R, T1]),
    template,
  ],
  [
    'a dock tab joins the group that holds dock tabs, wherever it went',
    fit(row([0.5, 0.5], g(A, A), col([0.5, 0.5], g(P1, P1), g(T1, T1))), new Set([A]), [P1, R, T1]),
    row([0.5, 0.5], g(A, A), col([0.5, 0.5], g(P1, P1), g(T1, T1, R))),
  ],
  ['no panel tabs: the dock is the column', fit(g(A, A), new Set([A]), [R]), row([0.5, 0.5], g(A, A), g(R, R))],
  [
    'a panel tab with only a dock: over it, the dock keeps its own height',
    fit(row([0.5, 0.5], g(A, A), { ...g(R, R), px: 300 }), new Set([A]), [P1, R]),
    row([0.5, 0.5], g(A, A), col([0.5, 0.5], g(P1, P1), { ...g(R, R), px: 300 })),
  ],
]
test('layout: fit places each dock tab in the dock group, under the panel', () => {
  for (const [name, got, want] of docks) expect({ name, got }).toEqual({ name, got: want })
  // Catches: the last port gone, the dock showing an empty Ports body under its hidden tab.
  const listed = (p: string) => p !== 'dock:ports'
  expect([
    showListed(g('dock:ports', R, 'dock:ports', T1), listed),
    showListed(g('dock:ports', 'dock:ports'), listed),
  ]).toEqual([g(R, R, 'dock:ports', T1), g('dock:ports', 'dock:ports')])
})

test('layout: a dock group folds and opens alone, its height kept; a chat group never folds', () => {
  const tall = sized(template, R, 300),
    dock = fold(tall, dockGroups(tall), true)
  expect(dock).toEqual(
    row([0.5, 0.5], g(A, A), col([0.5, 0.5], g(P1, P1, P2), { ...g(R, R, T1), px: 300, fold: true })),
  )
  expect([folded(dockGroups(dock)), folded(sideGroups(dock)), folded([])]).toEqual([true, false, false])
  expect([unfold(dock, P1), unfold(dock, T1)]).toEqual([dock, tall]) // only a folded group opens; the fold key goes
  expect(sized(tall, T1)).toEqual(template) // a double click: the stylesheet's height again
  const termed = row([0.5, 0.5], g(A, A, T1), g(P1, P1))
  expect(fold(termed, dockGroups(termed), true)).toEqual(termed) // a chat's group with a terminal
  const mixed = row([0.5, 0.5], g(A, A), col([0.5, 0.5], g(P1, P1), g(B, B)))
  expect(fold(mixed, sideGroups(mixed), true)).toEqual(
    row([0.5, 0.5], g(A, A), col([0.5, 0.5], { ...g(P1, P1), fold: true }, g(B, B))),
  )
})

test('layout: the right column is the root row from its last group of panel tabs on; the main area keeps the first', () => {
  const t3 = row([0.5, 0.25, 0.25], g(A, A), g(B, B), g(P1, P1)),
    cases: [string, Layout, Omit<ReturnType<typeof columnOf>, 'cut'>][] = [
      ['the default look', row([0.5, 0.5], g(A, A), g(P1, P1)), { main: g(A, A), side: g(P1, P1) }],
      [
        'two chats left of it: a node of their own',
        t3,
        { main: row([2 / 3, 1 / 3], g(A, A), g(B, B)), side: g(P1, P1) },
      ],
      [
        'split right in it: both groups of panel tabs stay its, none goes to the main area',
        row([0.5, 0.25, 0.25], g(A, A), g(P1, P1), g(P2, P2)),
        { main: g(A, A), side: row([0.5, 0.5], g(P1, P1), g(P2, P2)) },
      ],
      [
        'a chat dropped on its edge joins it',
        row([0.5, 0.25, 0.25], g(A, A), g(P1, P1), g(B, B)),
        { main: g(A, A), side: row([0.5, 0.5], g(P1, P1), g(B, B)) },
      ],
      [
        'a chat down in it joins it',
        row([0.5, 0.5], g(A, A), col([0.5, 0.5], g(P1, P1), g(B, B))),
        { main: g(A, A), side: col([0.5, 0.5], g(P1, P1), g(B, B)) },
      ],
      ['no chat: all of it, the main area empty', g(P1, P1, P2), { main: g(''), side: g(P1, P1, P2) }],
      [
        'no chat and it split down: still all of it',
        col([0.5, 0.5], g(P1, P1), g(P2, P2)),
        { main: g(''), side: col([0.5, 0.5], g(P1, P1), g(P2, P2)) },
      ],
      [
        'its tabs all moved to the chats: none',
        row([0.5, 0.5], g(A, A, P1), g(B, B)),
        { main: row([0.5, 0.5], g(A, A, P1), g(B, B)) },
      ],
      ['a group of a chat and panel tabs is the main area', g(A, A, P1), { main: g(A, A, P1) }],
      [
        "a chat's group with a terminal is the main area's, not the column's start",
        row([0.5, 0.25, 0.25], g(A, A), g(B, B, T1), g(P1, P1)),
        { main: row([2 / 3, 1 / 3], g(A, A), g(B, B, T1)), side: g(P1, P1) },
      ],
    ]
  for (const [name, l, want] of cases) {
    const { cut: _, ...got } = columnOf(l)
    expect({ name, got }).toEqual({ name, got: want })
  }
  // a resize in the main area keeps the column's share, one in the column the main area's
  const { cut } = columnOf(t3)
  expect([resizeIn(t3, 0, cut, [], [1, 1]), resizeIn(t3, cut, Infinity, [], [1])]).toEqual([
    row([0.375, 0.375, 0.25], g(A, A), g(B, B), g(P1, P1)),
    t3,
  ])
  // the main area's last chat into the column would merge all into one group of the main area: refused; one of two goes
  const one = row([0.5, 0.5], g(A, A), g(P1, P1))
  expect([strands(one, A, P1), strands(t3, A, P1), strands(one, P1, A)]).toEqual([true, false, false])
})

test("layout: a workspace's own chat focused becomes its chat; any other pane keeps the chat focused last", () => {
  const l: WsLayout = { tree: g(A, A, 't1'), focus: A, chat: A }
  const steps: [string, WsLayout, WsLayout, string | undefined][] = [
    ['a tab focused keeps the chat', focusIn(l, 't1', false), { ...l, focus: 't1' }, 'h/a'],
    ['another chat focused is the chat', focusIn(l, B, true), { ...l, focus: B, chat: B }, 'h/b'],
    ['a child focused (not top) is not', focusIn(l, B, false), { ...l, focus: B }, 'h/a'],
    ['none focused yet: no chat', { tree: g(''), focus: '' }, { tree: g(''), focus: '' }, undefined],
    // a column pane marked keeps the main area's focus: a tab, the new chat's form (''); a column pane focused: the chat
    ...(() => {
      const c: WsLayout = { tree: row([0.5, 0.5], g(A, A, 't1'), g(P1, P1)), focus: 't1', chat: A }
      return [
        ['a column pane marked keeps a tab', sideIn(c, P1), { ...c, side: P1 }, 'h/a'],
        ['and the new chat form', sideIn({ ...c, focus: '' }, P1), { ...c, focus: '', side: P1 }, 'h/a'],
        ['not a column pane: the chat', sideIn({ ...c, focus: P1 }, P1), { ...c, focus: A, side: P1 }, 'h/a'],
      ] satisfies [string, WsLayout, WsLayout, string][]
    })(),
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
    [{ ...g('a', 'a'), fold: true, px: 300 }, true],
    [{ ...g('a', 'a'), fold: false }, false],
    [{ ...g('a', 'a'), px: 0 }, false],
  ]
  expect(stored.map(([v]) => isLayout(v))).toEqual(stored.map(([, ok]) => ok))
})
