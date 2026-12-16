import { expect, test } from 'bun:test'

import { t } from '../../i18n/index.ts'
import type { MenuItems } from '../ui/menu.tsx'
import { panelItems } from './panel.ts'
import { activityItems, prNoteItems, prPageItems, stackRowItems } from './pr.ts'

// A menu's labels, null its separators: never one first, last or doubled (a group that is empty).
const labels = (xs: MenuItems) => {
  const ls = xs.map((x) => x && x.label)
  expect(ls.filter((l, i) => l === null && !(ls[i - 1] && ls[i + 1]))).toEqual([])
  return ls
}

// Catches: a stack row that switches to or adds a workspace for a PR that a workspace already has. No fork case:
// stackOf never puts a fork PR in a stack.
test('a stack row offers a new workspace and a switch only for an open PR that no workspace has', () => {
  const did: string[] = []
  const acts = {
    openTab: () => void did.push('tab'),
    newWs: () => void did.push('new'),
    switchTo: () => void did.push('switch'),
    openGh: () => void did.push('gh'),
  }
  const merge = () => void did.push('merge')
  const tab = t('pr.openPr'),
    gh = t('pr.openOnGh', { forge: 'GitHub' }),
    free = [tab, gh, null, t('pr.newWs', { n: 7 }), t('pr.switchTo', { n: 7 })]
  const cases = [
    { name: 'held', held: true, merged: false, want: [tab, gh] },
    { name: 'no workspace', held: false, merged: false, want: free },
    { name: 'merged, no workspace', held: false, merged: true, want: [tab, gh] },
    {
      name: 'held, mergeable',
      held: true,
      merged: false,
      merge,
      want: [tab, gh, null, `${t('pr.mergeUpTo', { n: 7 })}…`],
    },
  ]
  for (const { name, want, merge: m, ...c } of cases)
    expect([name, labels(stackRowItems({ n: 7, forge: 'GitHub', ...c }, { ...acts, merge: m }))]).toEqual([name, want])
  for (const x of stackRowItems({ n: 7, merged: false, held: false, forge: 'GitHub' }, acts)) x?.act?.()
  expect(did).toEqual(['tab', 'gh', 'new', 'switch'])
  for (const x of panelItems('DD-1', () => void did.push('work'))) x?.act?.()
  expect(did.at(-1)).toBe('work')
})

// Catches: Close on a PR that is merged or closed, Edit or Delete offered on a comment that is not the viewer's, Delete
// not marked as a danger, a filter or an order that sets another one or checks the wrong row.
test("the PR tab's ⋯, a comment's ⋯ and the activity's filter menu", () => {
  const did: string[] = []
  const run = (xs: MenuItems) => {
    did.length = 0
    for (const x of xs) x?.act?.()
    return [...did]
  }
  const page = {
    openGh: () => void did.push('gh'),
    refresh: () => void did.push('refresh'),
    close: () => void did.push('close'),
  }
  for (const [state, want] of [
    ['open', ['gh', 'refresh', 'close']],
    ['draft', ['gh', 'refresh', 'close']],
    ['merged', ['gh', 'refresh']],
    ['closed', ['gh', 'refresh']],
  ] as const) {
    const xs = prPageItems({ state, forge: 'GitLab' }, page)
    expect([state, run(xs)]).toEqual([state, [...want]])
    expect(labels(xs)).toEqual([
      t('pr.openOnGh', { forge: 'GitLab' }),
      t('pr.refresh'),
      ...(want.length > 2 ? [null, `${t('pr.close')}…`] : []),
    ])
    expect(xs.filter((x) => x?.danger).length).toBe(want.length - 2)
  }

  const note = {
    quote: () => void did.push('quote'),
    edit: () => void did.push('edit'),
    remove: () => void did.push('rm'),
  }
  for (const mine of [true, false]) {
    const xs = prNoteItems(mine, note)
    expect(run(xs)).toEqual(mine ? ['quote', 'edit', 'rm'] : ['quote'])
    expect(labels(xs)).toEqual([t('pr.quote'), ...(mine ? [t('pr.editNote'), null, `${t('pr.deleteNote')}…`] : [])])
    expect(xs.flatMap((x) => (x?.danger ? [x.label] : []))).toEqual(mine ? [`${t('pr.deleteNote')}…`] : [])
  }

  const acts = {
    show: (f: string) => void did.push(f),
    order: (oldest: boolean) => void did.push(oldest ? 'oldest' : 'newest'),
  }
  for (const filter of ['all', 'open', 'mine'] as const)
    for (const oldest of [false, true])
      for (const open of [0, 2]) {
        const xs = activityItems({ filter, open, oldest }, acts)
        expect(run(xs)).toEqual(['all', 'open', 'mine', 'newest', 'oldest'])
        expect(run(xs.filter((x) => x?.checked))).toEqual([filter, oldest ? 'oldest' : 'newest'])
        expect(xs.flatMap((x) => x?.aside ?? [])).toEqual(open ? ['2'] : [])
        expect(xs.indexOf(null)).toBe(3)
      }
})
