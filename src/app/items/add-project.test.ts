import { expect, test } from 'bun:test'

import type { Group } from '../../client/sidebar.ts'
import type { HostState } from '../../client/types.ts'
import { t } from '../../i18n/index.ts'
import type { Project } from '../../protocol.ts'
import { ALL, folderRows, fromRows, NEW_DIR, sourceRows } from './add-project.ts'

const dirs = [{ id: 'duck', label: 'duck/', git: true }]

test('folderRows: New folder first while the path names a folder, never under a typed filter', () => {
  expect(folderRows({ valid: true, tail: '', dirs }).map((x) => x.id)).toEqual([NEW_DIR, 'duck'])
  expect(folderRows({ valid: true, tail: 'du', dirs }).map((x) => x.id)).toEqual(['duck'])
  expect(folderRows({ valid: false, tail: '', dirs }).map((x) => x.id)).toEqual(['duck'])
})

test('sourceRows: a URL is one row; a gh repo added somewhere is badged here or with its host', () => {
  const on = (name: string) => ({ h: { name } as HostState, p: {} as Project })
  const all: Group[] = [{ key: 'o:github.com/me/duck', name: 'duck', on: [on('mac'), on('local')] }]
  const repos = [
    { name: 'me/duck', source: 'me/duck', private: true, updatedAt: '', description: 'the duck' },
    { name: 'me/site', source: 'me/site', private: false, updatedAt: '', description: '' },
  ]
  const m = { host: 'local', source: '', url: false, repos, all, now: 0 }
  expect(sourceRows(m).map((x) => [x.id, x.badge, x.hint, x.sub])).toEqual([
    ['me/duck', t('add.here'), t('add.private'), 'the duck'],
    ['me/site', undefined, undefined, ''],
  ])
  expect(sourceRows({ ...m, host: 'vps' })[0]!.badge).toBe(t('add.onHost', { host: 'mac' }))
  const url = 'git@gitlab.example.org:infra/deploy.git'
  expect(sourceRows({ ...m, source: url, url: true }).map((x) => [x.id, x.label])).toEqual([[url, t('add.cloneUrl')]])
})

test('fromRows: the other host git projects with an approved origin; one here already is off', () => {
  const p = (name: string, o?: string) => ({ name, path: `/m/${name}`, git: true, approvedOrigin: o }) as Project
  const on = (h: string, x: Project) => ({ h: { name: h } as HostState, p: x })
  const all: Group[] = [
    { key: 'o:github.com/me/a', name: 'a', on: [on('mac', p('a', 'git@github.com:me/a.git'))] },
    { key: 'o:github.com/me/duck', name: 'duck', on: [on('local', p('duck')), on('mac', p('duck', 'me/duck'))] },
    { key: 'f:mac:/m/notes', name: 'notes', on: [on('mac', p('notes'))] }, // no origin: nothing to clone
  ]
  const rows = fromRows({ host: 'local', from: 'mac', all, picked: ['o:github.com/me/a'] })
  expect(rows.map((x) => [x.id, x.checked, !!x.disabled])).toEqual([
    [ALL, true, false],
    ['o:github.com/me/a', true, false],
    ['o:github.com/me/duck', false, true],
  ])
  expect(rows[0]!.label).toBe(t('add.allBut', { n: 1 }))
  expect(rows[1]!.clone?.origin).toBe('git@github.com:me/a.git')
})

test('fromRows: two repos of one folder name: a checked one takes it, the other is off; select all takes one', () => {
  const p = (o: string) => ({ name: 'tools', path: '/m/tools', git: true, approvedOrigin: o }) as Project
  const on = (x: Project) => [{ h: { name: 'mac' } as HostState, p: x }]
  const all: Group[] = [
    { key: 'o:github.com/alice/tools', name: 'tools', on: on(p('alice/tools')) },
    { key: 'o:github.com/bob/tools', name: 'tools', on: on(p('bob/tools')) },
  ]
  const none = fromRows({ host: 'local', from: 'mac', all, picked: [] })
  expect(none[0]!.ids).toEqual(['o:github.com/alice/tools'])
  const bob = fromRows({ host: 'local', from: 'mac', all, picked: ['o:github.com/bob/tools'] })
  expect(bob.map((x) => [x.checked, !!x.disabled, x.badge])).toEqual([
    [true, false, undefined],
    [false, true, t('add.dirTaken', { dir: 'tools' })],
    [true, false, undefined],
  ])
})
