/** @jsxImportSource react */
import { expect, test } from 'bun:test'

import { testRender } from '@opentui/react/test-utils'
import { act } from 'react'

import { bump } from '../client/store.ts'
import { COLD, useSelect, useSlice } from './hooks/use-slice.ts'

// App's reads of the open chat (held, the last turn's end, retry, Stop) are useSelect values: a chat's bump wakes
// App only when the value read changes. COLD hears no chat, row or streamed-chunk bump at all: a chunk re-rendered
// the whole app before.
test('useSelect re-renders on a change of its value only; COLD on no chat, row or live bump', async () => {
  let value = 1,
    selects = 0,
    colds = 0
  function Select() {
    useSelect('chat:sl/x', () => value)
    selects++
    return <text>s</text>
  }
  function Cold() {
    useSlice(COLD)
    colds++
    return <text>c</text>
  }
  const s = await testRender(
    <>
      <Select />
      <Cold />
    </>,
    { width: 10, height: 2 },
  )
  const flush = () =>
    act(async () => {
      await Bun.sleep(40) // past the store's 16 ms frame
      await s.renderOnce()
    })
  await flush()
  const was = { selects, colds }
  for (let i = 0; i < 5; i++) bump('chat:sl/x', 'row:sl/x', 'live:sl/x')
  await flush()
  expect({ selects, colds }).toEqual(was) // the value is the same: neither renders
  value = 2
  bump('chat:sl/x')
  await flush()
  expect({ selects, colds }).toEqual({ selects: was.selects + 1, colds: was.colds })
  bump('tree')
  await flush()
  expect(colds).toBe(was.colds + 1)
  s.renderer.destroy()
})
