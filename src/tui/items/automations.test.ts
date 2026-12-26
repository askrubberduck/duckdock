import { expect, test } from 'bun:test'

import type { AutoRow, HostRun } from '../../client/automations.ts'
import { key } from '../../client/store.ts'
import type { HostState } from '../../client/types.ts'
import { t } from '../../i18n/index.ts'
import { asAutomationId, asSessionId } from '../../ids.ts'
import type { Automation } from '../../protocol.ts'
import { automationsItems } from './automations.ts'
import type { Pop } from './pop.ts'

// A draft is an agent's: the human turns it on only where its task is shown. A source that is down changes nothing.
test('/automations: what each row offers, and where a key goes', async () => {
  const chat = asSessionId('c1'),
    name = 'h'
  const a = (n: string, x: Partial<Automation> = {}): Automation => ({
    ...{ id: asAutomationId(n), name: n, on: true, hosts: { kind: 'all' }, places: [{ kind: 'own' }] },
    sources: [{ kind: 'schedule', cron: '0 9 * * *', tz: 'UTC' }],
    action: { kind: 'chat', prompt: 'line one\nline two', agent: 'claude', permission: 'auto' },
    ...x,
  })
  const run: HostRun = {
    ...{ id: 1, automation: asAutomationId('on'), source: 'schedule', key: 'k', at: 1, place: { kind: 'own' } },
    ...{ state: 'ok', look: 'ok', host: name, session: chat },
  }
  const rows: AutoRow[] = [
    { a: a('on'), state: 'ok', hosts: [name], runs: [run] },
    { a: a('draft', { on: false, draft: chat }), state: 'draft', hosts: [name], runs: [] },
  ]
  const hosts = [{ name, projects: [], sessions: [{ id: chat }] }] as unknown as HostState[]
  const did: unknown[] = []
  let top: Pop | null = null
  const items = (open?: string, live = true) =>
    automationsItems(
      {
        autos: { rows, live, err: '', machines: [], groups: null, bots: {} },
        ...{ source: 's', hosts, runs: [], wide: 60 },
        open: open ? asAutomationId(open) : undefined,
      },
      {
        start: async (r) => void did.push(['run', r.a.name]),
        turn: async (x) => void did.push(['turn', x.name]),
        remove: async (id) => void did.push(['remove', id]),
        openChat: (k) => did.push(['chat', k]),
        clock: () => 0,
        run: (p) => p,
        setPop: (p) => void (top = typeof p === 'function' ? p(top) : p),
      },
    )
  const keys = (open?: string, live?: boolean) =>
    items(open, live)
      .filter((x) => x.keys)
      .map((x) => Object.keys(x.keys!).join(''))
  expect(items().map((x) => x.left.replace(/[─ ]/g, ''))).toEqual([
    t('auto.group.needs').replaceAll(' ', ''),
    'draft',
    t('auto.group.on'),
    'on',
  ])
  expect([keys(), keys(undefined, false)]).toEqual([
    ['d', 'rod'],
    ['', 'r'],
  ])
  expect([new Set(keys('draft')), new Set(keys('draft', false))]).toEqual([new Set(['od']), new Set([''])])
  expect(items('draft').map((x) => x.left)).toContain('line two')

  items('draft')[0]!.keys!.o!()
  items('on').findLast((x) => x.run)!.run!()
  const list: Pop = { k: 'menu', kind: 'automations', q: '', idx: 0 }
  top = { ...list, auto: asAutomationId('on'), up: list }
  items('on')[0]!.keys!.d!()
  const ask = top as Pop
  expect(ask).toMatchObject({ k: 'choose', up: { auto: 'on' } }) // no: back to the one shown
  if (ask.k === 'choose') await ask.opts.y!()
  expect(top as Pop).toEqual(list)
  top = list
  items()[3]!.keys!.r!()
  expect(top as Pop).toMatchObject({ sel: 'on' })
  expect(did).toEqual([
    ['turn', 'draft'],
    ['chat', key(name, chat)],
    ['remove', 'on'],
    ['run', 'on'],
  ])
})
