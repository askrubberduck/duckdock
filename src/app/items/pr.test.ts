import { expect, test } from 'bun:test'

import { t } from '../../i18n/index.ts'
import type { MenuItems } from '../ui/menu.tsx'
import { stackRowItems } from './pr.ts'

// Catches: a stack row that switches to or adds a workspace for a PR that a workspace already has. No fork case:
// stackOf never puts a fork PR in a stack.
test('a stack row offers a new workspace and a switch only for a PR that no workspace has', () => {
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
    { name: 'own row', held: 'self' as const, want: [tab, null, gh] },
    { name: 'another workspace has it', held: 'other' as const, want: [tab, null, gh] },
    { name: 'no workspace', held: undefined, want: free },
  ]
  for (const c of cases) expect([c.name, labels(stackRowItems({ n: 7, held: c.held }, acts))]).toEqual([c.name, c.want])
  for (const x of stackRowItems({ n: 7, held: undefined }, acts)) x?.act?.()
  expect(did).toEqual(['tab', 'new', 'switch', 'gh'])
})
