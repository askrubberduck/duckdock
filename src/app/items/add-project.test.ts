import { expect, test } from 'bun:test'

import type { Group } from '../../client/sidebar.ts'
import type { HostState } from '../../client/types.ts'
import { t } from '../../i18n/index.ts'
import type { Project } from '../../protocol.ts'
import { fromRows } from './add-project.ts'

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
