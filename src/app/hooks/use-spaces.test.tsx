/** @jsxImportSource @opentui/react */
import { expect, test } from 'bun:test'

import { testRender } from '@opentui/react/test-utils'
import { act, useState } from 'react'

import type { Batch } from '../../client/journal.ts'
import { panesOf } from '../../client/layout.ts'
import { scope } from '../../client/scope.ts'
import { NO_SHELF } from '../../client/sidebar.ts'
import type { ClientUpdate } from '../../client/types.ts'
import type { HostTerm } from '../../protocol.ts'
import { HostError } from '../../protocol/rpc/rpc.ts'
import type { Screen } from '../overlay.ts'
import { shelf, startShared } from '../shared.ts'
import { useSpaces, type Spaces } from './use-spaces.ts'

test("a terminal's page stays while its host is away, while a busy program is asked about and till its attach says how it ended", async () => {
  let m!: Spaces
  let up = (_: string[]) => {}
  let answer: (v: unknown) => void = () => {}
  const asked: unknown[] = []
  const calls: unknown[] = []
  const call = (...a: unknown[]) => (
    calls.push(a),
    new Promise((ok, no) => (answer = (v) => (v instanceof Error ? no(v) : ok(v))))
  )
  function Probe() {
    const [names, set] = useState(['a'])
    const [screen, setScreen] = useState<Screen | null>(null)
    up = set
    m = useSpaces({
      client: { call },
      hosts: ['a', 'b'].map((name) => ({ name, connected: names.includes(name) })),
      curHost: 'a',
      tabs: [],
      screen,
      setScreen,
      leaveScreen: (when: (s: Screen) => boolean) => setScreen((s) => (s && when(s) ? null : s)),
      setDialog: (d: unknown) => void asked.push(d),
      arrived: (...a: unknown[]) => void asked.push(a),
    } as never)
    return <text>x</text>
  }
  const s = await testRender(<Probe />, { width: 10, height: 1 })
  const step = async (f: () => unknown) => {
    await act(async () => void (await f()))
    await act(async () => void (await s.renderOnce()))
    return m.on
  }
  const row: HostTerm = { n: 1, id: 'x', name: '', busy: true, at: 0 }
  const list = (terms: HostTerm[]) => scope.emit('hosts.terms', { host: 'a', terms })
  const link = (connected: boolean) =>
    scope.emit('hosts.snapshot', { host: { name: 'a', connected } as never, at: Date.now() })
  const sent: Batch[] = []
  const stored = ['n1', 'n2'].map((x) => `shell:a/${x}`) // n2 ended before the host's update
  const spaces = [{ id: 's', name: '', tree: { panes: stored, active: stored[0]! } }]
  void startShared({
    on: (f: (u: ClientUpdate) => void) =>
      f({
        type: 'state',
        state: 1,
        dbId: 'd',
        snapshot: { dbId: 'd', seen: {}, drafts: {}, lost: [], shelf: { ...NO_SHELF, spaces } },
      }),
    connected: () => true,
    stateApply: (b) => (sent.push(b), new Promise(() => {})),
  })
  await step(() => link(true))
  await step(() => list([{ ...row, id: undefined }])) // a hostd before 0.18.0
  const pane = 'shell:a/x'
  await step(() => (m.acts.open('shell:a/n1'), m.opened.add('shell:a/n1')))
  expect(await step(() => list([row]))).toBe(pane) // the host updated: the same terminal, not one more
  expect([m.rows.map((r) => r.id), sent.map((b) => b.ops.length)]).toEqual([['s'], [1]])
  expect(shelf().spaces.map((x) => panesOf(x.tree))).toEqual([[pane]])
  m.opened.add(pane) // its page attached it

  expect(await step(() => up(['a', 'b']))).toBe(pane)
  expect(scope.read('hosts').by.a?.terms).toEqual([row]) // no blink as b came
  expect(await step(() => (up([]), link(false)))).toBe(pane)
  await step(() => (up(['a']), link(true)))
  await step(() => list([row]))

  await step(() => m.acts.close(pane))
  expect(await step(() => answer(new HostError('busy', 'sleep')))).toBe(pane)
  expect(asked).toHaveLength(1)

  expect(await step(() => list([]))).toBe(pane) // the list knows first
  expect(await step(() => m.acts.exit(pane, 3))).toBe(pane)
  expect(m.ended(pane)).toBe(true)
  expect(await step(() => m.acts.close(pane))).toBeNull()

  // dragged beside a chat of a workspace: its host's alone, the place it was dropped at
  await step(() => list([{ ...row, id: 'y', n: 2 }]))
  await step(() => m.drag.drag('shell:a/y'))
  expect(['a', 'b'].map(m.drag.canSend)).toEqual([true, false])
  const at = { to: 'chat:a/c', after: true },
    ws = { id: 'w' } as never
  await step(() => m.drag.send(ws, at))
  expect(calls.at(-1)).toEqual(['a', 'term.move', { n: 2, to: 'w' }])
  await step(() => answer({ n: 5 }))
  expect(asked.at(-1)).toEqual(['a', ws, 5, at])
  s.renderer.destroy()
  await scope.emit('hosts.reset')
})
