import { expect, test } from 'bun:test'

import { factoryItem } from '../../client/lane-fixture.ts'
import { t } from '../../i18n/index.ts'
import type { FactoryItem, Result } from '../../protocol.ts'
import { factoryItems, type FactoryActions } from './factory.ts'
import type { Pop } from './pop.ts'

const list = (items: FactoryItem[]): Result<'factory.list'> => ({
  items,
  log: [],
  halted: [],
  paused: [],
  decisions: [],
  configured: {},
  admission: {},
  lessons: [],
  providers: [],
})
const none = () => {}
function acts(pops: Pop[], calls: unknown[][]): FactoryActions {
  return {
    clock: () => 0,
    setFac: none,
    setPop: (p) => void (p && typeof p !== 'function' && pops.push(p)),
    call: (...a) => (calls.push(a), Promise.reject(new Error('offline'))),
    run: (p) => p.catch(none),
    tabTo: none,
    connectedHosts: () => ['box'],
    findProject: () => undefined,
    showTicket: async () => {},
    viewsOf: () => [],
    openView: none,
    viewsPop: none,
    rebuildView: none,
  }
}

test("/factory: a project's head row, then its items; a gate item's choice goes or kills it", () => {
  const pops: Pop[] = [],
    calls: unknown[][] = []
  const fac = {
    box: list([factoryItem('p1', 'DD-7', 'proposed', 0)]),
    gone: list([factoryItem('p2', 'DD-8', 'queued', 0)]),
  }
  const rows = factoryItems({ fac, cols: 120, slots: [], now: 0 }, acts(pops, calls))
  expect(rows.map((x) => x.id)).toEqual(['box/p1', 'box/p1/DD-7']) // a host not connected: none of its rows
  rows[1]!.run!()
  const c = pops[0]!
  if (c.k !== 'choose') throw new Error(`a choice, not ${c.k}`)
  expect(Object.keys(c.opts)).toEqual(expect.arrayContaining(['g', 'k']))
  void c.opts.g!()
  expect(calls).toEqual([['box', 'factory.gate', { project: 'p1', key: 'DD-7', verdict: 'go' }]])
})

test('/factory with no line read yet says loading; read and empty, empty', () => {
  expect(factoryItems({ fac: {}, cols: 120, slots: [], now: 0 }, acts([], []))[0]!.left).toBe(t('common.loading'))
  expect(factoryItems({ fac: { box: list([]) }, cols: 120, slots: [], now: 0 }, acts([], []))[0]!.left).toBe(
    t('factory.empty'),
  )
})

test('/factory: an out provider first, with till when; enter brings it back (factory.providerResume)', () => {
  const calls: unknown[][] = []
  const p = {
    key: 'claude:me@x.io',
    agent: 'claude' as const,
    account: 'me',
    label: 'me@x.io',
    until: 0,
    reason: '529',
  }
  const rows = factoryItems(
    { fac: { box: { ...list([]), providers: [p] } }, cols: 120, slots: [], now: 0 },
    acts([], calls),
  )
  expect(rows[0]).toMatchObject({ id: 'box/provider/claude:me@x.io', right: t('factory.providerResume') })
  expect(rows[0]!.left).toStartWith('claude me@x.io out until ')
  expect(rows[1]!.left).toBe(t('factory.empty'))
  rows[0]!.run!()
  expect(calls).toEqual([['box', 'factory.providerResume', { key: 'claude:me@x.io' }]])
})
