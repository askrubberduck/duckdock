import { expect, test } from 'bun:test'

import type { AutoRow, HostRun } from '../../client/automations.ts'
import type { Notes } from '../../client/notes.ts'
import { key } from '../../client/store.ts'
import type { HostState } from '../../client/types.ts'
import { t } from '../../i18n/index.ts'
import { asAutomationId, asSessionId } from '../../ids.ts'
import type { Automation, Note } from '../../protocol.ts'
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
  const notes: Note[] = [
    { id: 2, line: 1, kind: 'fact', text: 'new', by: 'agent', at: 2, uses: 0 },
    { id: 1, line: 1, kind: 'fact', text: 'old', by: 'agent', at: 1, uses: 0, gone: 2 },
  ]
  const kept = {
    ...{ up: true, err: undefined, v: { notes, chars: 3 } },
    forget: async (id: number) => void did.push(['forget', id]),
    restore: async (id: number) => void did.push(['restore', id]),
  } as unknown as Notes
  const rows: AutoRow[] = [
    { a: a('memo', { memory: true, on: false }), state: 'off', hosts: [name], runs: [] },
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
        ...(open === 'memo' && { memory: { host: name, notes: kept } }),
        open: open ? asAutomationId(open) : undefined,
      },
      {
        start: async (r) => void did.push(['run', r.a.name]),
        turn: async (x) => void did.push(['turn', x.name]),
        put: async (x) => void did.push(['put', x.name]),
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
    t('auto.group.off'),
    'memo',
  ])
  expect([keys(), keys(undefined, false)]).toEqual([
    ['d', 'rod', 'rod'],
    ['', 'r', 'r'],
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
  // on a note, d is the note's: the automation stays
  const on = (left: string) => items('memo').find((x) => x.left === left)!.keys!
  on('new').d!()
  const drop = top as Pop | null
  if (drop?.k === 'choose') await drop.opts.y!()
  on('old').u!()
  const before = top as Pop | null
  on('old').d!()
  expect(top as Pop | null).toBe(before)
  expect(did).toEqual([
    ['turn', 'draft'],
    ['chat', key(name, chat)],
    ['remove', 'on'],
    ['run', 'on'],
    ['forget', 2],
    ['restore', 1],
  ])
})
