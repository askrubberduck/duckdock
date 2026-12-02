import { expect, test } from 'bun:test'

import { t } from '../../i18n/index.ts'
import { asProjectId, asWorkspaceId } from '../../ids.ts'
import type { PullRequest, Workspace } from '../../protocol.ts'
import type { MenuItems } from '../ui/menu.tsx'
import { panelItems } from './panel.ts'
import { stackItems, stackRowItems } from './pr.ts'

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
  const labels = (xs: MenuItems) => xs.map((x) => x?.label ?? null)
  const tab = t('pr.openTab'),
    gh = t('pr.openOnGh'),
    free = [tab, t('pr.newWs', { n: 7 }), t('pr.switchTo', { n: 7 }), null, gh]
  const cases = [
    { name: 'own row', held: 'self' as const, merged: false, want: [tab, null, gh] },
    { name: 'another workspace has it', held: 'other' as const, merged: false, want: [tab, null, gh] },
    { name: 'no workspace', held: undefined, merged: false, want: free },
    { name: 'merged, no workspace', held: undefined, merged: true, want: [tab, null, gh] },
  ]
  for (const { name, want, ...c } of cases)
    expect([name, labels(stackRowItems({ n: 7, ...c }, acts))]).toEqual([name, want])
  for (const x of stackRowItems({ n: 7, merged: false, held: undefined }, acts)) x?.act?.()
  expect(did).toEqual(['tab', 'new', 'switch', 'gh'])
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
    xs.map((x) => x && [x.label, x.aside, x.checked, x.disabled, x.sub ? run(x.sub) : undefined])
  const list = (free: string[]) => [
    ['T3', '#3', false, undefined, ['jump other', 'tab 3', 'gh u3']],
    ['T2', '#2', true, undefined, ['tab 2', 'gh u2']],
    ['T1', '#1', false, undefined, free],
    null,
    ['main', undefined, undefined, true, undefined],
  ]
  expect(rows(menu('open'))).toEqual(list(['tab 1', 'new 1', 'switch 1', 'gh u1']))
  expect(rows(menu('merged'))).toEqual(list(['tab 1', 'gh u1']))

  const more = { refresh: () => void did.push('refresh'), openWork: () => void did.push('work') }
  expect(run(panelItems('DD-1', more))).toEqual(['refresh', 'work'])
  expect(run(panelItems(undefined, more))).toEqual(['refresh'])
})
