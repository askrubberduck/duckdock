import { expect, test } from 'bun:test'

import { project } from '../../client/mock/seed.ts'
import { t } from '../../i18n/index.ts'
import { cloneItems } from './clone.ts'
import { dirItems } from './dirs.ts'
import { newProjectItems } from './new-project.ts'
import type { Pop } from './pop.ts'

// The add popup's three tabs (items/dirs.ts, clone.ts, new-project.ts) with fake actions.
type Menu = Extract<Pop, { k: 'menu' }>
const menu = (o: Partial<Menu>): Menu => ({ k: 'menu', kind: 'add', q: '', idx: 0, host: 'local', ...o })
const REPOS = {
  owners: ['me', 'acme'],
  repos: [
    { name: 'me/demo', private: false, updatedAt: '', description: '' },
    { name: 'me/web', private: true, updatedAt: '', description: '' },
  ],
}
const loaded = { for: '', r: REPOS }
const demos = {
  for: '',
  r: {
    owners: ['me'],
    repos: ['me/demo2', 'me/demo'].map((name) => ({ name, private: false, updatedAt: '', description: '' })),
  },
}
const noGh = { for: '', err: 'gh is not logged in', gh: true as const }

test('folder: "+ new folder" sits under "+ add" and runs newFolder on the menu', () => {
  const m = menu({ q: '~/code/' }),
    ran: Menu[] = []
  const rows = dirItems(
    {
      m,
      dirs: {
        for: 'local\0~/code/',
        r: { path: '/Users/me/code', home: '/Users/me', git: false, dirs: [], truncated: false },
      },
    },
    { setPop() {}, addProject() {}, newFolder: (x) => void ran.push(x) },
  )
  expect(rows.map((x) => x.left).slice(0, 2)).toEqual([
    t('tui.addHere', { path: '~/code/' }),
    t('tui.add.newFolderRow'),
  ])
  rows[1]!.run!()
  expect(ran).toEqual([m])
})

test('clone: the owner repos filtered by the source, here and private marked, the typed source last', () => {
  const picked: string[] = []
  const here = { ...project('p1', '/Users/me/code/demo'), approvedOrigin: 'git@github.com:me/demo.git' }
  const rows = cloneItems(
    { m: menu({ mode: 'clone', q: 'me/' }), repos: loaded, projects: [here] },
    { pick: (_m, s) => void picked.push(s) },
  )
  expect(rows.map((x) => [x.left, x.right])).toEqual([
    [`${t('tui.add.owner')} [me]  acme`, ''],
    ['me/demo', t('tui.add.here')],
    ['me/web', t('tui.add.private')],
    [t('tui.add.cloneSrc', { src: 'me/' }), ''],
  ])
  expect(rows[0]!.run).toBeUndefined()
  rows[2]!.run!()
  rows[3]!.run!()
  expect(picked).toEqual(['me/web', 'me/'])
})

test('clone without gh: its error is a note, a URL still clones', () => {
  const picked: string[] = []
  const url = 'git@gitlab.com:x/y.git'
  const rows = cloneItems(
    { m: menu({ mode: 'clone', q: url }), repos: noGh, projects: [] },
    { pick: (_m, s) => void picked.push(s) },
  )
  expect(rows.map((x) => x.left)).toEqual(['gh is not logged in', t('tui.add.cloneSrc', { src: url })])
  rows[1]!.run!()
  expect(picked).toEqual([url])
})

test('new: create runs only on a folder name, with the owner when github is on; no gh turns github off', () => {
  const made: (string | undefined)[] = [],
    pops: Pop[] = []
  const a = {
    create: (_m: Menu, owner?: string) => void made.push(owner),
    editRoot() {},
    setPop: (p: unknown) => void pops.push(p as Pop),
  }
  expect(newProjectItems({ m: menu({ mode: 'new', q: '../x' }), repos: loaded }, a)[0]!.run).toBeUndefined()
  const m = menu({ mode: 'new', q: 'play', root: '~/code/' })
  const off = newProjectItems({ m, repos: loaded }, a)
  expect(off[0]!.left).toBe(t('tui.add.create', { path: '~/code/play' }))
  off[0]!.run!()
  off[2]!.run!() // github toggled on
  expect(pops).toEqual([{ ...m, github: true }])
  newProjectItems({ m: { ...m, github: true, owner: 'acme' }, repos: loaded }, a)[0]!.run!()
  const without = newProjectItems({ m: { ...m, github: true }, repos: noGh }, a)
  without[0]!.run!()
  expect(made).toEqual([undefined, 'acme', undefined])
  expect(without[2]!.run).toBeUndefined()
})

test('clone: the repo named exactly comes first, enter picks it', () => {
  const rows = cloneItems({ m: menu({ mode: 'clone', q: 'me/demo' }), repos: demos, projects: [] }, { pick() {} })
  expect(rows.map((x) => x.left)).toEqual([`${t('tui.add.owner')} [me]`, 'me/demo', 'me/demo2'])
})

test('new: github on with gh.repos not in yet waits; a root of ~ joins with a /', () => {
  const a = { create() {}, editRoot() {}, setPop() {} }
  const m = menu({ mode: 'new', q: 'play', root: '~', github: true })
  const wait = newProjectItems({ m, repos: null }, a)[0]!
  expect([wait.left, wait.run]).toEqual([t('common.loading'), undefined])
  expect(newProjectItems({ m, repos: loaded }, a)[0]!.left).toBe(t('tui.add.create', { path: '~/play' }))
})
