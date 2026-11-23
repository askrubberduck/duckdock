import { expect, test } from 'bun:test'

import type { Group } from '../../client/sidebar.ts'
import type { HostState } from '../../client/types.ts'
import { t } from '../../i18n/index.ts'
import type { Project } from '../../protocol.ts'
import { folderRows, NEW_DIR, sourceRows } from './add-project.ts'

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
    { name: 'me/duck', private: true, updatedAt: '', description: 'the duck' },
    { name: 'me/site', private: false, updatedAt: '', description: '' },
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
