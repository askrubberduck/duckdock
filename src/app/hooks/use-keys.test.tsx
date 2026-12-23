/** @jsxImportSource react */
// App's window keys (use-keys.ts): which of them a dialog or a form keeps for itself. No DOM: bun's global takes the
// listener, document answers for the dialog.
import { afterEach, expect, test } from 'bun:test'

import { testRender } from '@opentui/react/test-utils'
import { act } from 'react'

import { useKeys } from './use-keys.ts'

const g = globalThis as any,
  had = { window: g.window, document: g.document }
afterEach(() => void Object.assign(g, had))

async function keys(o: { modal?: boolean; screen?: object; dialog?: object }) {
  g.window = new EventTarget()
  g.document = {
    querySelector: (q: string) => (q === '.modal, .lightbox' && o.modal ? {} : null),
    querySelectorAll: () => [],
  }
  const did: unknown[] = []
  const chat = () => ({
    input: { current: null },
    cur: undefined,
    compose: false,
    composing: false,
    text: '',
    pending: { always: false },
    hostDown: false,
    approve: async (a: string) => void did.push(a),
  })
  function Host() {
    useKeys(
      {
        view: 'chat',
        onChanges: false,
        screen: o.screen ?? null,
        dialog: o.dialog ?? null,
        wsOrder: [],
        cmds: [],
      } as never,
      {
        setScreen: (x: unknown) => void did.push(x),
        setDialog: (x: unknown) => void did.push(['dialog', x]),
        cmd: () => ({ off: true }),
      } as never,
      chat as never,
    )
    return <text>keys</text>
  }
  const r = await testRender(<Host />, { width: 20, height: 2 })
  return {
    did,
    press: (key: string, inside?: string) =>
      act(async () => {
        const e = Object.assign(new Event('keydown', { cancelable: true }), { key, code: `Key${key.toUpperCase()}` })
        const target = { closest: (q: string) => (q === inside ? {} : null), matches: () => false }
        Object.defineProperty(e, 'target', { value: target })
        g.window.dispatchEvent(e)
      }),
    done: () => act(async () => r.renderer.destroy()),
  }
}

// y in a confirm dialog (Remove, Drop…) also approved the command that waited in the chat under it.
test('y with a dialog open never answers the chat under it', async () => {
  const under = await keys({ modal: true })
  await under.press('y')
  expect(under.did).toEqual([])
  await under.done()
  const bare = await keys({})
  await bare.press('y')
  expect(bare.did).toEqual(['allow'])
  await bare.done()
})

// Esc on a ticket's page goes back to the board: in a dialog or the ticket's form it threw away what was typed there.
test("Esc in a dialog or the ticket's form leaves the ticket's page open", async () => {
  const screen = { k: 'work', item: 'DD-1' }
  const modal = await keys({ screen, modal: true })
  await modal.press('Escape')
  expect(modal.did).toEqual([])
  await modal.done()
  const k = await keys({ screen })
  await k.press('Escape', '.wi-edit')
  expect(k.did).toEqual([])
  await k.press('Escape')
  expect(k.did).toEqual([{ k: 'work' }])
  await k.done()
  // the usage popover, no modal: its Esc closes it alone
  const over = await keys({ screen, dialog: { k: 'usage' } })
  await over.press('Escape')
  expect(over.did).toEqual([['dialog', null]])
  await over.done()
})
