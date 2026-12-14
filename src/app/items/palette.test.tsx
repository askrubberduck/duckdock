import { afterEach, expect, test } from 'bun:test'

import { createMockClient } from '../../client/mock.ts'
import { state } from '../../client/store.ts'
import { t } from '../../i18n/index.ts'
import { asProjectId } from '../../ids.ts'
import type { Project } from '../../protocol.ts'
import { paletteItems, type PaletteActions } from './palette.tsx'

const p: Project = {
  id: asProjectId('p1'),
  path: '/src/app',
  name: 'app',
  git: true,
  createdAt: 0,
  trustMode: 'ask',
  trustColor: 'grey',
  origin: null,
  approvedOrigin: null,
  layout: 'workspaces',
}
const none = () => {}
const acts = (did: string[]): PaletteActions => ({
  addProject: (h, q) => void did.push(`add ${h} ${q}`),
  pickWs: none,
  pickChat: none,
  switchPr: async () => {},
  createWs: async () => {},
  newWsIn: (h, x) => void did.push(`newWs ${h} ${x.id}`),
  projectSettings: (h, x) => void did.push(`settings ${h} ${x.id}`),
  settings: (tab, x) => void did.push(`${tab} ${x.host}`),
  login: none,
  hostBrowser: (h) => void did.push(`browse ${h}`),
  prsOf: () => [],
})
const model = { curHost: 'box', wsRow: undefined, curStack: null, cmds: [] }
afterEach(() => void (state.hosts = []))

test("the palette's project and host rows run their actions; a path adds a project there", () => {
  state.hosts = [{ name: 'box', connected: true, projects: [p], workspaces: [], sessions: [] }]
  const did: string[] = []
  const items = paletteItems('', model, acts(did))
  for (const x of items.slice(0, 4)) x.run()
  expect(did).toEqual(['newWs box p1', 'settings box p1', 'add box undefined', 'host box'])
  paletteItems('~/w', model, acts(did))[0]!.run()
  expect(did.at(-1)).toBe('add box ~/w')
})

test('a host down offers its settings only', () => {
  state.hosts = [{ name: 'box', connected: false, projects: [p], workspaces: [], sessions: [] }]
  const did: string[] = []
  for (const x of paletteItems('', model, acts(did))) x.run()
  expect(did).toEqual(['settings box p1', 'host box'])
})

test("the palette on the mock: each chat row's context names its project and host; a branch finds its workspace", () => {
  state.hosts = createMockClient().hosts()
  const items = paletteItems('', model, acts([]))
  const chats = items.filter((x) => x.group === t('pal.chats'))
  expect(chats.length).toBeGreaterThan(1)
  for (const x of chats) {
    const s = state.hosts
      .flatMap((h) => h.sessions.map((s) => ({ h, s })))
      .find(({ h, s }) => x.id.endsWith(`${h.name}/${s.id}`))!
    expect([x.title, x.context?.endsWith(` · ${s.h.name}`)]).toEqual([s.s.title, true])
  }
  const ws = paletteItems('eng-142', model, acts([])).find((x) => x.group === t('pal.workspaces'))
  expect(ws?.context).toContain('eng-142')
})
