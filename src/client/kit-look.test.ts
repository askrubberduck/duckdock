import { expect, test } from 'bun:test'

import type { LibraryKit } from '../protocol.ts'
import { kitRow, type KitHostLook } from './kit-look.ts'

const kit = { name: 'k', version: 'abcd', hosts: 'all' } as LibraryKit
const at = (host: string, l: KitHostLook) => ({ host, l })

// A kit's row names what waits for the human first: its file gone, a version to approve, a host's conflict, a host's
// other trouble; else where it is.
test('kitRow: missing, approve, conflict, trouble, nowhere, placed, in that order', () => {
  const conflict = at('vps', { k: 'conflicts', n: 2 }),
    failed = at('gpu', { k: 'failed' }),
    ok = at('local', { k: 'ok' })
  expect(kitRow({ ...kit, missing: true, approve: true } as never, [conflict]).state).toBe('missing')
  expect(kitRow({ ...kit, approve: true } as never, [conflict]).state).toBe('approve')
  expect(kitRow(kit, [failed, conflict, ok])).toMatchObject({ state: 'conflict', host: 'vps', role: 'warn' })
  expect(kitRow(kit, [failed, ok])).toMatchObject({ state: 'trouble', host: 'gpu', role: 'err' })
  expect(kitRow({ ...kit, hosts: null }, [at('vps', { k: 'none' })])).toMatchObject({ state: 'nowhere', role: 'dim' })
  expect(kitRow(kit, [ok, at('vps', { k: 'pending' }), at('x', { k: 'none' })])).toMatchObject({
    state: 'placed',
    role: 'text',
  })
  expect(kitRow(kit, [ok, at('x', { k: 'none' })])).toMatchObject({ state: 'placed', role: 'ok' })
})
