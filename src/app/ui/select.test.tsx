/** @jsxImportSource react */
import { expect, test } from 'bun:test'

import { testRender } from '@opentui/react/test-utils'
import { act, type ReactElement, type ReactNode } from 'react'

import { all } from '../factory-harness.tsx'
import { Menu, PickList, Popover, Select } from './menu.tsx'
import { InBody } from './ui.tsx'

// Select's hooks in OpenTUI's test renderer, its tree read and pressed without a DOM (as factory-harness).
async function mount(n: number, onChange: (v: string) => void) {
  const options = Array.from({ length: n }, (_, i) => ({ value: `v${i}`, label: `Option ${i}` }))
  const v: { el: ReactNode } = { el: null }
  function Host() {
    v.el = (
      <label>
        Pick
        {Select({ value: 'v0', options, onChange, label: 'Pick' })}
      </label>
    )
    return <text>select</text>
  }
  const s = await testRender(<Host />, { width: 20, height: 2 })
  const settle = () => act(async () => void (await s.renderOnce()))
  const find = (f: (e: ReactElement<any>) => boolean) => all(v.el).find(f)
  const trigger = () => find((e) => e.type === 'button')!
  const click = async () => (
    await act(async () => trigger().props.onClick({ currentTarget: { getBoundingClientRect: () => ({}) } })),
    await settle()
  )
  return { find, trigger, click, settle, done: () => s.renderer.destroy() }
}

// The searchable Select (8+ options) inside a <label>: its list is portaled, as Menu's, or a click on an option
// clicked the trigger again through the label and reopened it.
test('a Select opens, closes on Esc, and with 8+ options searches, picks once and closes outside its label', async () => {
  const picked: string[] = []
  const m = await mount(9, (x) => picked.push(x))
  expect(m.trigger().props['aria-label']).toBe('Pick: Option 0')
  expect(m.trigger().props['aria-expanded']).toBe(false)

  await m.click()
  expect(m.trigger().props['aria-expanded']).toBe(true)
  expect(m.find((e) => e.type === Menu)).toBeUndefined()
  const body = m.find((e) => e.type === InBody)!
  expect(all(body.props.children).some((e) => e.type === Popover)).toBe(true)
  await act(async () => m.find((e) => e.type === Popover)!.props.close()) // Esc and a press outside call it
  await m.settle()
  expect(m.trigger().props['aria-expanded']).toBe(false)

  await m.click()
  const list = m.find((e) => e.type === PickList)!
  await act(async () => list.props.onPick(list.props.items[3]))
  await m.settle()
  expect(picked).toEqual(['v3'])
  expect(m.find((e) => e.type === Popover)).toBeUndefined()
  m.done()

  const few = await mount(3, () => {})
  await few.click()
  expect(few.find((e) => e.type === Menu)).toBeDefined()
  expect(few.find((e) => e.type === PickList)).toBeUndefined()
  few.done()
})
