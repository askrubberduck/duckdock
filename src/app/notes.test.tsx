import { afterEach, expect, test } from 'bun:test'

import { createMockClient } from '../client/mock.ts'
import { automationOwner, type Notes, useNotes } from '../client/notes.ts'
import { resetStore, state } from '../client/store.ts'
import { asAutomationId } from '../protocol/ids.ts'
import { all } from './factory/harness.tsx'
import { NotesPanel } from './notes.tsx'
import { host, html } from './phone-harness.tsx'

afterEach(resetStore)

test('the human edits a note: its text outlives the note and a failed read, and an act on one host leaves the other host’s notes shown', async () => {
  const c = createMockClient(),
    owner = automationOwner(asAutomationId('a1'))
  state.hosts = c.hosts()
  const put = (h: string, text: string) => c.call(h, 'notes.put', { owner, note: { kind: 'order', text } })
  const { note } = await put('local', 'first')
  await put('server-1', 'other host')
  let at = 'local',
    again = 0,
    down = false,
    notes: Notes
  const call: typeof c.call = (...x) => (down ? Promise.reject(new Error('connection lost')) : c.call(...x))
  const v = await host(() => {
    notes = useNotes(call, at, owner, String(again))
    return NotesPanel({ notes, host: at, openChat() {} })
  })
  const show = async () => (await v.settle(), await v.settle(), html(v.el())),
    find = (f: (p: any) => unknown) => all(v.el()).find((e) => f(e.props))!.props
  expect(await show()).toContain('first')
  find((p) => p.className === 'icon-btn')
    .items()[0]
    .act()
  await show()
  const form = () => all(v.el()).find((e) => e.props.edit)!.props
  form().set((x: object) => ({ ...x, text: 'my long words' }))
  await show()
  down = true
  again++
  expect(await show()).toContain('my long words')
  down = false
  await c.call('local', 'notes.forget', { owner, id: note.id })
  again++
  expect(await show()).toContain('my long words')
  await form().put()
  form().close()
  expect(await show()).toContain('my long words')

  const late = notes!
  at = 'server-1'
  expect(await show()).toContain('other host')
  await late.restore(note.id)
  expect(await show()).toContain('other host')
  v.done()
})
