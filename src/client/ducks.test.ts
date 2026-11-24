import { expect, test } from 'bun:test'

import { asSessionId } from '../ids.ts'
import { renameParams, renameValue } from './ducks.ts'

// A chat's rename is one line in both frontends: its title, then @handle; an @name at its end sets the handle.
test('renameValue shows the handle after the title; renameParams sends what changed, nothing when nothing did', () => {
  const s = { id: asSessionId('s1'), title: 'Fix login', handle: 'teal' }
  expect(renameValue(s)).toBe('Fix login @teal')
  expect(renameValue({ title: 'Fix login' })).toBe('Fix login')
  expect(renameParams(s, 'Fix login @teal')).toBeNull()
  expect(renameParams(s, 'Fix the login @teal')).toEqual({ session: s.id, title: 'Fix the login' })
  expect(renameParams(s, 'Fix login @zloy')).toEqual({ session: s.id, handle: 'zloy' })
  expect(renameParams(s, 'New @zloy')).toEqual({ session: s.id, title: 'New', handle: 'zloy' })
  expect(renameParams(s, '@zloy')).toEqual({ session: s.id, handle: 'zloy' }) // the title kept
  expect(renameParams(s, 'Ask @Bad')).toEqual({ session: s.id, title: 'Ask', handle: 'Bad' }) // hostd refuses it, saying why
  expect(renameParams(s, 'mail bob@x.io')).toEqual({ session: s.id, title: 'mail bob@x.io' }) // an address is no handle
  expect(renameParams(s, 'Fix login')).toBeNull() // the handle dropped from the line: it stays
})
