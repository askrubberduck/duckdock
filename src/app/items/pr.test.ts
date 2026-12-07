import { expect, test } from 'bun:test'

import { t } from '../../i18n/index.ts'
import { asProjectId, asWorkspaceId } from '../../ids.ts'
import type { PullRequest, Workspace } from '../../protocol.ts'
import type { MenuItems } from '../ui/menu.tsx'
import { panelItems } from './panel.ts'
import { activityItems, prNoteItems, prPageItems, stackItems, stackRowItems } from './pr.ts'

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
  const tab = t('pr.openPr'),
    gh = t('pr.openOnGh', { forge: 'GitHub' }),
    free = [tab, gh, null, t('pr.newWs', { n: 7 }), t('pr.switchTo', { n: 7 })],
    jump = { name: 'w', act: () => void did.push('jump') }
  const cases = [
    { name: 'held', held: true, merged: false, want: [tab, gh] },
    { name: 'held, jump', held: true, merged: false, jump, want: [tab, gh, null, t('pr.toWs', { name: 'w' })] },
    { name: 'no workspace', held: false, merged: false, want: free },
    { name: 'merged, no workspace', held: false, merged: true, want: [tab, gh] },
  ]
  for (const { name, want, jump, ...c } of cases)
    expect([name, labels(stackRowItems({ n: 7, forge: 'GitHub', ...c }, { ...acts, jump }))]).toEqual([name, want])
  for (const x of stackRowItems({ n: 7, merged: false, held: false, forge: 'GitHub' }, acts)) x?.act?.()
  expect(did).toEqual(['tab', 'gh', 'new', 'switch'])
})

// Catches: a stack menu upside down, a wrong checked layer, a submenu that moves this workspace onto a PR that another
// workspace has or that is merged, an act on the wrong layer.
test("the panel head's stack menu and its ⋯", () => {
  const pr = (number: number, head: string, base: string, state: PullRequest['state']): PullRequest => ({
    number,
    title: `T${number}`,
    url: `u${number}`,
    author: '',
    head,
    base,
    state,
    draft: false,
    crossRepo: false,
    review: null,
    checks: null,
    mergeable: 'unknown',
    updatedAt: '',
  })
  const ws = (id: string, branch: string): Workspace => ({
    id: asWorkspaceId(id),
    dir: '/w',
    projectId: asProjectId('p'),
    name: id,
    mode: 'worktree',
    repoPath: '/w',
    branch,
    baseBranch: null,
  })
  const own = ws('own', 'b'),
    other = ws('other', 'c')
  const did: string[] = []
  const acts = {
    openPr: (n: number) => void did.push(`tab ${n}`),
    newWs: (p: PullRequest) => void did.push(`new ${p.number}`),
    switchTo: (p: PullRequest) => void did.push(`switch ${p.number}`),
    jump: (w: Workspace) => void did.push(`jump ${w.id}`),
    openGh: (p: PullRequest) => void did.push(`gh ${p.url}`),
  }
  const menu = (state: PullRequest['state']) => {
    const stack = [pr(1, 'a', 'main', state), pr(2, 'b', 'a', state), pr(3, 'c', 'b', state)]
    return stackItems({ pr: stack[1]!, stack, ws: own, others: [own, other] }, acts)
  }
  const run = (xs: MenuItems) => {
    did.length = 0
    for (const x of xs) x?.act?.()
    return [...did]
  }
  const rows = (xs: MenuItems) =>
    labels(xs).map((_, i) => {
      const x = xs[i]
      if (!x) return null
      if (x.sub) labels(x.sub)
      return [x.label, x.aside, x.checked, x.disabled, x.sub ? run(x.sub) : x.act && run([x]).join()]
    })
  const list = (free: string[]) => [
    ['T3', '#3', false, undefined, ['tab 3', 'gh u3', 'jump other']],
    ['T2', '#2', true, undefined, 'tab 2'],
    ['T1', '#1', false, undefined, free],
    null,
    ['main', undefined, undefined, true, undefined],
  ]
  expect(rows(menu('open'))).toEqual(list(['tab 1', 'gh u1', 'new 1', 'switch 1']))
  // another workspace has the PR too, and comes first: still this one's, no jump
  const both = pr(2, 'b', 'a', 'open')
  const two = stackItems({ pr: both, stack: [both], ws: own, others: [ws('twin', 'b'), own] }, acts)
  expect([two[0]!.sub, run(two.slice(0, 1))]).toEqual([undefined, ['tab 2']])
  expect(rows(menu('merged'))).toEqual(list(['tab 1', 'gh u1']))

  const more = { refresh: () => void did.push('refresh'), openWork: () => void did.push('work') }
  expect(run(panelItems('DD-1', more))).toEqual(['refresh', 'work'])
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
