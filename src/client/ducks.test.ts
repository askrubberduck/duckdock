import { expect, test } from 'bun:test'

import { asSessionId } from '../protocol/ids.ts'
import { renameParams } from './ducks.ts'

// A chat's rename is one line in both frontends: its title, then @handle; an @name at its end sets the handle.
test('renameParams sends what changed of title and handle, nothing when nothing did', () => {
  const s = { id: asSessionId('s1'), title: 'Fix login', handle: 'teal' }
  expect(
    [
      'Fix login @teal',
      'Fix the login @teal',
      'Fix login @zloy',
      'New @zloy',
      '@zloy',
      'mail bob@x.io',
      'Fix login',
    ].map((v) => renameParams(s, v)),
  ).toEqual([
    null,
    { session: s.id, title: 'Fix the login' },
    { session: s.id, handle: 'zloy' },
    { session: s.id, title: 'New', handle: 'zloy' },
    { session: s.id, handle: 'zloy' }, // the title kept
    { session: s.id, title: 'mail bob@x.io' }, // an address is no handle
    null, // the handle dropped from the line: it stays
  ])
})
