// The terminals' spaces (spaces.ts): each change goes through the real store, and the app's own view (applyShelf) agrees.
import { expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { applyShelf, validOp, type Op } from './journal.ts'
import { panesOf, split } from './layout.ts'
import { NO_SHELF } from './sidebar.ts'
import { allById, apart, ended, joined, ordered, rowOf, rowsOf, shellPane, type SpaceRow } from './spaces.ts'
import { openState } from './state.ts'

test('spaces keep each terminal in one place: split, moved, ordered; an offline host loses none, a reused number takes none', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dd-spaces-')),
    store = openState(dir)
  try {
    const [a, b, c, d] = ['a', 'b', 'c', 'd'].map((id, i) => shellPane(i < 3 ? 'mac' : 'srv', { id, n: 1 })) as string[]
    let shelf = NO_SHELF,
      seq = 1,
      id = 0
    const newId = () => `s${++id}`
    const rows = (listed = [a!, b!, c!, d!], away = false) => rowsOf(shelf.spaces, listed, (h) => away && h === 'srv')
    const write = (ops: Op[]) => {
      expect(ops.every(validOp)).toBe(true)
      shelf = ops.reduce(applyShelf, shelf)
      store.apply({ client: 'f'.repeat(32), from: seq, ops })
      seq += ops.length
      expect(store.snapshot().shelf).toEqual(shelf)
    }
    const shown = (rs: SpaceRow[] = rows()) => rs.map((r) => panesOf(r.tree).join(' '))
    const at = (p: string) => rowOf(rows(), p)!
    const all = (...ps: string[][]) => ps.map((x) => x.join(' '))

    write(joined(rows(), b!, at(a!), { to: a!, side: 'right' }, newId))
    expect(shown()).toEqual(all([a!, b!], [c!], [d!]))
    write(joined(rows(), d!, at(a!), { to: a!, after: false }, newId)) // another host's, before a's tab
    expect(shown()).toEqual(all([d!, a!, b!], [c!]))
    write(ordered(rows(), at(c!), 0, newId))
    expect(shown()).toEqual(all([c!], [d!, a!, b!]))
    write(apart(rows(), a!, 1, newId)) // between the two
    expect(shown()).toEqual(all([c!], [a!], [d!, b!]))
    write(ordered(rows(), at(c!), 2, newId))
    expect(shown()).toEqual(all([a!], [d!, b!], [c!]))
    write(joined(rows(), a!, at(b!), null, newId)) // the last one out takes its space with it
    expect([shown(), shelf.spaces.length]).toEqual([all([d!, a!, b!], [c!]), 2])

    expect(shown(rows([a!, b!, c!], true))).toEqual(all([d!, a!, b!], [c!]))
    const e = shellPane('mac', { id: 'e', n: 1 })
    expect(shown(rows([b!, c!, e]))).toEqual(all([b!], [c!], [e]))
    // two windows at once: one splits a tab off, the other had it moved
    const stale = at(d!)
    write(apart(rows(), a!, 0, newId))
    write([{ t: 'space.put', id: stale.id, name: '', tree: split(stale.tree, a!, 'row') }])
    expect(shown().filter((x) => x.includes(a!))).toHaveLength(1)
    // the host's update: a pane kept by its number is the terminal's with the id, and one that has both stays once
    const f = shellPane('mac', { n: 7 }),
      g = shellPane('mac', { id: 'g', n: 7 })
    const mac = [{ n: 7, id: 'g', name: '', busy: false, at: 0 }]
    write(joined(rows([a!, b!, c!, d!, f]), f, at(c!), null, newId))
    expect(allById(shelf.spaces, { mac: [{ ...mac[0]!, id: undefined }], srv: null })).toEqual([])
    write(allById(shelf.spaces, { mac }))
    expect(shown(rows([a!, b!, c!, d!, g]))).toContain(`${c!} ${g}`)
    write(joined(rows([a!, b!, c!, d!, f, g]), f, at(b!), null, newId))
    write(allById(shelf.spaces, { mac }))
    expect(shelf.spaces.flatMap((s) => panesOf(s.tree)).filter((p) => p === f || p === g)).toEqual([g])
    // a number whose terminal ended leaves with the update: the next one to get it is not that one
    write(joined(rows([a!, b!, c!, d!, f]), f, at(b!), null, newId))
    write(allById(shelf.spaces, { mac: [{ ...mac[0]!, n: 1 }] }))
    expect(allById(shelf.spaces, { mac: [{ ...mac[0]!, id: 'h' }] })).toEqual([])
    expect(shelf.spaces.flatMap((s) => panesOf(s.tree))).not.toContain(f)
    write(ended(shelf.spaces, rows([c!])))
    expect(shelf.spaces).toHaveLength(1)
  } finally {
    store.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
