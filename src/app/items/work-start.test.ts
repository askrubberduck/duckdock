import { expect, test } from 'bun:test'

import type { Group } from '../../client/sidebar.ts'
import type { HostState } from '../../client/types.ts'
import type { Card } from '../../client/work.ts'
import { t } from '../../i18n/index.ts'
import type { Project } from '../../protocol.ts'
import type { Ticket } from '../../tickets-shared.ts'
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
const trackerOf = (g: Group) => (g === notes ? undefined : g === web ? 'jira' : 'linear')
const labels = (xs: MenuItems): unknown[] => xs.map((x) => (x ? [x.label, ...(x.sub ? [labels(x.sub)] : [])] : null))

test("Start work offers the ticket's tracker's projects; the others only under Any project", () => {
  const did: string[] = []
  const all = [api, web, notes]
  const go = { start: (_: string, p: Project) => void did.push(p.id) }
  const none = startItems({ card: card({}), all, trackerOf }, go) as MenuItems
  expect(labels(none)).toEqual([['api'], null, [t('work.anyProject'), [['web'], ['notes']]]])
  none.at(-1)!.sub![0]!.act!()
  expect(did).toEqual(['web'])
  // ambiguous: its candidates first, then the other mapped ones
  const amb = startItems({ card: card({ rule: 'ambiguous', projects: [web] }), all, trackerOf }, go) as MenuItems
  expect(labels(amb)).toEqual([['web'], null, ['api'], null, [t('work.anyProject'), [['notes']]]])
  // settled on one: that one, no menu
  expect(startItems({ card: card({ rule: 'suggested', projects: [api] }), all, trackerOf }, go)).toMatchObject({
    label: 'api',
  })
  expect(startItems({ card: card({ ticket: undefined }), all, trackerOf }, go)).toBeUndefined()
})
