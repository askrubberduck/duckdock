/** @jsxImportSource react */
// A PR's checks of one name (two Azure policies, jobs of two workflows) stay apart: opening one opens no other.
import { afterEach, expect, test } from 'bun:test'

import { testRender } from '@opentui/react/test-utils'
import { act, type ReactNode, useState } from 'react'

import { createMockClient } from '../client/mock.ts'
import { asProjectId } from '../ids.ts'
import type { PrCheck } from '../protocol.ts'
import { all } from './factory-harness.tsx'
import { Checks } from './pr-checks.tsx'

const done: (() => void)[] = []
afterEach(() => done.splice(0).forEach((f) => f()))

test('two checks of one name open each on its own, and stay open past a refresh that changes their urls', async () => {
  const client = createMockClient(),
    policies = (run: number): PrCheck[] =>
      ['a', 'b'].map((x) => ({ name: 'Required reviewers', state: 'pass', url: `https://x.io/${x}/${run}` }))
  let el: ReactNode = null
  let show: (cs: PrCheck[]) => void = () => {}
  function Host() {
    const [checks, set] = useState(policies(1))
    show = set
    el = Checks({ client, host: 'local', project: asProjectId('p'), n: 7, checks, acts: { refresh: () => {} } })
    return <text>checks</text>
  }
  const s = await testRender(<Host />, { width: 20, height: 2 })
  done.push(() => s.renderer.destroy())
  const rows = () => all(el).filter((e) => String(e.props.className).includes('list-row'))
  const open = () => rows().map((r) => r.props['aria-expanded'])
  expect(open()).toEqual([false, false])
  await act(async () => void rows()[1]!.props.onClick())
  expect(open()).toEqual([false, true])
  await act(async () => show(policies(2)))
  expect(open()).toEqual([false, true])
})
