import { expect, test } from 'bun:test'

import { testRender } from '@opentui/react/test-utils'
import { act } from 'react'

import type { Client, HostState } from '../client/types.ts'
import { usePermSummaries } from './settings-permissions.tsx'

test("the hosts' permissions summary is read again as the window comes into focus; an older reply is dropped", async () => {
  const replies: ((rules: number) => void)[] = []
  const call = (() =>
    new Promise((ok) =>
      replies.push((n) =>
        ok({
          host: { permissions: { rules: Object.fromEntries(Array.from({ length: n }, (_, i) => [`r${i}`, {}])) } },
        }),
      ),
    )) as unknown as Client['call']
  const hosts = [
    { name: 'local', connected: true },
    { name: 'gpu', connected: false },
  ] as HostState[]
  let of: (h: HostState) => string | null = () => null
  function Host() {
    of = usePermSummaries({ call }, hosts, true).of
    return <text>x</text>
  }
  const r = await testRender(<Host />, { width: 20, height: 2 })
  const settle = () => act(async () => (await Bun.sleep(10), await r.renderOnce()))
  await settle()
  expect(replies.length).toBe(1) // the connected host alone
  dispatchEvent(new Event('focus'))
  expect(replies.length).toBe(2)
  replies[1]!(2) // the newer read answers first
  await settle()
  replies[0]!(1) // the older one late: dropped
  await settle()
  expect(of(hosts[0]!)).toStartWith('2 rules')
  r.renderer.destroy()
})
