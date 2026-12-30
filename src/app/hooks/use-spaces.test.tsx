/** @jsxImportSource @opentui/react */
import { expect, test } from 'bun:test'

import { testRender } from '@opentui/react/test-utils'
import { act, useState } from 'react'

import { scope } from '../../client/scope.ts'
import type { HostTerm } from '../../protocol.ts'
import { HostError } from '../../protocol/rpc/rpc.ts'
import type { Screen } from '../overlay.ts'
import { useSpaces, type Spaces } from './use-spaces.ts'

test("a terminal's page stays while its host is away, while a busy program is asked about and till its attach says how it ended", async () => {
  let m!: Spaces
  let up = (_: string[]) => {}
  let answer: (v: unknown) => void = () => {}
  const asked: unknown[] = []
  const client = { call: () => new Promise((ok, no) => (answer = (v) => (v instanceof Error ? no(v) : ok(v)))) }
  function Probe() {
    const [names, set] = useState(['a'])
    const [screen, setScreen] = useState<Screen | null>(null)
    up = set
    m = useSpaces({
      client: client as never,
      hosts: ['a', 'b'].map((name) => ({ name, connected: names.includes(name) })) as never,
      curHost: 'a',
      curH: undefined,
      tabs: [],
      screen,
      setScreen,
      leaveScreen: (when) => setScreen((s) => (s && when(s) ? null : s)),
      setDialog: (d) => void asked.push(d),
      seen: () => {},
      closeTab: () => {},
      patchTab: () => {},
      guest: undefined,
      endDrag: () => {},
      arrived: () => {},
    })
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
  await step(() => link(true))
  await step(() => list([row]))
  const pane = 'shell:a/x'
  expect(await step(() => m.acts.open(pane))).toBe(pane)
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
  s.renderer.destroy()
  await scope.emit('hosts.reset')
})
