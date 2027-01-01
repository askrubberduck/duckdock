import { expect, test } from 'bun:test'

import { factoryItem, type LineItem, lineProject } from '../../client/factory/lane-fixture.ts'
import { because, type FactoryItem, type Result } from '../../protocol.ts'
import { asProjectId } from '../../protocol/ids.ts'
import { type FactoryActions, factoryItems, factoryKeys, factoryLayout, type FactoryModel } from './factory.ts'
import type { Pop } from './pop.ts'

// /factory built from a host's list, without a screen. The presses themselves: app-factory.test.tsx.
const p1 = asProjectId('p1')
const none = () => {}
const model = (items: FactoryItem[], o: Partial<FactoryModel> = {}, halted = false): FactoryModel => ({
  fac: {
    box: {
      ...{ items, log: [], events: [], offers: [], did: [], providers: [] },
      projects: { [p1]: lineProject({ config: {}, ...(halted && { halted: { by: 'human', at: 0 } }) }) },
      host: { wip: 3, next: 'empty' },
    } as Result<'factory.list'>,
  },
  hosts: ['box'],
  sessionsOf: () => [],
  ui: {},
  talk: { v: undefined, err: '', busy: false },
  ...{ cols: 120, lines: 40, now: 0 },
  ...o,
})
const acts = (pops: Pop[] = []): FactoryActions => ({
  setPop: (p) => void ((p = typeof p === 'function' ? p(pops.at(-1) ?? null) : p) && pops.push(p)),
  call: () => Promise.resolve({}) as never,
  run: (p) => p.catch(none),
  ask: async () => true,
  step: async () => true,
  create: async () => 'DD-9',
  ...{ halt: none, tabTo: none, changesOf: none, openLink: none, openSettings: none },
  showTicket: async () => {},
})
const text = (m: FactoryModel) => factoryLayout(m).rows.map((l) => l.map((c) => (c === 'spin' ? '' : c[0])).join(''))

test('the page: each state is in its section, with the keys it takes', () => {
  const sha = 'a'.repeat(40),
    merge = { sha, merges: true, mergeWhy: because('M5', { sha, paths: 'x' }) } as Partial<LineItem>
  const rows: [Parameters<typeof factoryItem>[2], Partial<LineItem>, string, string[]][] = [
    ['merge', merge, 'Needs you 1', ['y', 'b', 'm']],
    ['build', { asking: { question: 'which?', ts: 0 } }, 'Needs you 1', ['a', 'm']],
    ['hold', { why: because('stopped', {}) }, 'Needs you 1', ['y', 'm']],
    ['proposed', {}, 'Needs you 1', ['y', 'm']],
    ['build', {}, 'Working on 1', ['m']],
    ['queued', {}, 'Next in the queue', ['m']],
  ]
  for (const [place, o, section, keys] of rows) {
    const sel = `${section.startsWith('Needs') ? 'need/' : ''}box/p1/DD-1`
    const m = model([factoryItem(p1, 'DD-1', place, 0, o)], { sel })
    const row = factoryItems(m, acts()).find((x) => x.id === sel)!
    expect([place, Object.keys(row.keys!)]).toEqual([place, keys])
    expect(text(m).some((l) => l.includes(section))).toBe(true)
  }
  // put off: folded until its row opens it
  const off = [factoryItem(p1, 'DD-1', 'deferred', 0)]
  expect(factoryItems(model(off), acts()).map((x) => x.id)).toEqual(['off'])
  expect(factoryItems(model(off, { ui: { off: true } }), acts()).map((x) => x.id)).toEqual(['off', 'box/p1/DD-1'])
})

test('the page is never taller or wider than its frame, and the selected row is on it', () => {
  const m = model(
    Array.from({ length: 60 }, (_, n) => factoryItem(p1, `DD-${n + 1}`, 'queued', n)),
    { cols: 60, lines: 20, sel: 'box/p1/DD-60' },
  )
  const rows = text(m)
  expect(rows.length).toBeLessThanOrEqual(16)
  expect(Math.max(...rows.map((l) => Bun.stringWidth(l)))).toBeLessThanOrEqual(56)
  expect(rows.some((l) => l.includes('› '))).toBe(true)
  expect(factoryLayout(model([], {}, true)).stopped).toBe(true)
})

test('the field is open with no task at all, and refuses a question while the foreman is off', async () => {
  const pops: Pop[] = [{ k: 'menu', kind: 'factory', q: '', idx: 0 }]
  const talk = { v: { lines: [], off: true } as never, err: '', busy: false }
  factoryKeys(model([], { talk }), acts(pops))['/']!()
  const field = pops.at(-1) as Extract<Pop, { k: 'rename' }>
  expect(field.up).toBe(pops[0]!)
  await expect(field.save('What goes on?')).rejects.toThrow()
})
