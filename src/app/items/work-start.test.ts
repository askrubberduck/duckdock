import { expect, test } from 'bun:test'

import type { Group } from '../../client/sidebar.ts'
import type { HostState } from '../../client/types.ts'
import type { Card } from '../../client/work.ts'
import { t } from '../../i18n/index.ts'
import type { Project } from '../../protocol.ts'
import type { Ticket } from '../../trackers/shared.ts'
import type { MenuItems } from '../ui/menu.tsx'
import { startItems } from './work-start.ts'

const h = { name: 'local', connected: true } as HostState
const group = (name: string): Group => ({
  key: `o:github.com/me/${name}`,
  name,
  on: [{ h, p: { id: name, name, git: true } as Project }],
})
const [api, web, notes] = [group('api'), group('web'), group('notes')]
const ticket = { key: 'ENG-1', tracker: 'linear' } as Ticket
const card = (c: Partial<Card>) => ({ key: 'ENG-1', ticket, rule: 'none', projects: [], ...c }) as Card
const trackersOf = (g: Group) => (g === notes ? [] : g === web ? (['jira'] as const) : (['linear'] as const))
const labels = (xs: MenuItems): unknown[] => xs.map((x) => (x ? [x.label, ...(x.sub ? [labels(x.sub)] : [])] : null))

test("Start work offers the ticket's tracker's projects; the others only under Any project", () => {
  const did: string[] = []
  const all = [api, web, notes]
  const go = { start: (_: string, p: Project) => void did.push(p.id) }
  const none = startItems({ card: card({}), all, trackersOf }, go) as MenuItems
  expect(labels(none)).toEqual([['api'], null, [t('work.anyProject'), [['web'], ['notes']]]])
  none.at(-1)!.sub![0]!.act!()
  expect(did).toEqual(['web'])
  // ambiguous: its mapped candidates first, then the other mapped ones; an unmapped candidate only under Any project
  const api2 = group('api2')
  const amb = startItems(
    { card: card({ rule: 'ambiguous', projects: [web, api2] }), all: [...all, api2], trackersOf },
    go,
  ) as MenuItems
  expect(labels(amb)).toEqual([['api2'], null, ['api'], null, [t('work.anyProject'), [['web'], ['notes']]]])
  // settled on one mapped project: that one, no menu
  expect(startItems({ card: card({ rule: 'suggested', projects: [api] }), all, trackersOf }, go)).toMatchObject({
    label: 'api',
  })
  // fixed on an unmapped project (a workspace's): no shortcut, it waits under Any project
  const fixed = startItems({ card: card({ rule: 'fixed', projects: [notes] }), all, trackersOf }, go) as MenuItems
  expect(labels(fixed)).toEqual([['api'], null, [t('work.anyProject'), [['web'], ['notes']]]])
  expect(startItems({ card: card({ ticket: undefined }), all, trackersOf }, go)).toBeUndefined()
})
