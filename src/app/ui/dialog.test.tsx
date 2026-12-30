/** @jsxImportSource react */
// Dialog (ui.tsx), which owns its close: its hooks in OpenTUI's test renderer, its panel a stub (no DOM).
import { afterEach, expect, test } from 'bun:test'

import { testRender } from '@opentui/react/test-utils'
import { act, type ComponentProps, type ReactNode } from 'react'

import { all, settle } from '../factory/harness.tsx'
import { TextDialog } from '../kits/edit.tsx'
import { ConfirmDialog, Dialog } from './ui.tsx'

const had = (globalThis as any).document
afterEach(() => void ((globalThis as any).document = had))

async function open(render: () => ReactNode) {
  const doc = new EventTarget()
  ;(globalThis as any).document = Object.assign(doc, { activeElement: null, body: {}, querySelectorAll: () => [panel] })
  const panel = { contains: () => true }
  let outer: ReactNode, tree: ReactNode
  function Open(p: ComponentProps<typeof Dialog>) {
    tree = Dialog(p)
    all(tree).find((e) => e.props.role === 'dialog')!.props.ref.current = panel
    return <text>dialog</text>
  }
  function Host() {
    outer = render()
    return <Open {...all(outer).find((e) => e.type === Dialog)!.props} />
  }
  const r = await testRender(<Host />, { width: 20, height: 2 })
  const find = (f: (e: any) => boolean) => all([outer, tree]).find(f)
  return {
    find,
    asks: () => find((e) => e.type === ConfirmDialog),
    // Esc with the focus on the body (a disabled control dropped it there), as the panel's own
    esc: async () => {
      const e = Object.assign(new Event('keydown', { cancelable: true, bubbles: true }), { key: 'Escape' })
      await act(async () => void doc.dispatchEvent(e))
      await settle(r)
      return e
    },
    backdrop: () =>
      act(async () =>
        find((e) => e.props.className === 'modal-bg')!.props.onMouseDown({ target: 1, currentTarget: 1 }),
      ),
    done: () => act(async () => r.renderer.destroy()),
  }
}

// Esc in the kit editor's text dropped the whole edit without a question, or went on to close Settings under it.
test('Esc on a changed text asks before it drops it, and goes no further; an unchanged one closes', async () => {
  let closed = 0
  const d = await open(() =>
    TextDialog({ title: 'x', value: 'old', close: () => void closed++, save: async () => {} } as never),
  )
  await act(async () => d.find((e) => e.type === 'textarea')!.props.onChange({ target: { value: 'new' } }))
  expect((await d.esc()).defaultPrevented).toBe(true)
  expect([!!d.asks(), closed]).toEqual([true, 0])
  await act(async () => d.asks()!.props.act())
  expect(closed).toBe(1)
  await d.done()
})

// Esc or a click beside Prepare server cut its run: the wizard was gone while the host installed on.
test('a busy dialog stays on Esc and on a backdrop click', async () => {
  let busy = true,
    closed = 0
  const d = await open(() => (
    <Dialog
      aria-busy={busy}
      onClose={() => void closed++}
    >
      x
    </Dialog>
  ))
  await d.esc()
  await d.backdrop()
  expect([closed, !!d.asks()]).toEqual([0, false])
  await d.done()
})
