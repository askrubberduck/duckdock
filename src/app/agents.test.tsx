/** @jsxImportSource react */
import { expect, test } from 'bun:test'

import { testRender } from '@opentui/react/test-utils'
import { act, type ReactNode } from 'react'

import { createMockClient } from '../client/mock.ts'
import { TYPESAFE_KEY } from '../protocol.ts'
import { defaultModel, TypeSafeRow } from './agents.tsx'
import { all } from './factory-harness.tsx'
import { Chip } from './ui/menu.tsx'

// Settings › Agents' row names an agent's default model: the loadout's slot, else the host's setting, else the CLI's own.
test("defaultModel: loadout slot, then host setting, then the CLI's default", () => {
  const list = {
    models: [
      { id: 'opus', name: 'Opus 5.5', provider: '', efforts: ['low', 'high'], isDefault: true },
      { id: 'sonnet', name: 'Sonnet 5.5', provider: '', efforts: [] },
    ],
    fetchedAt: 0,
  } as never
  expect(defaultModel(list, { agent: 'claude', model: 'sonnet', effort: 'low' }, { model: 'opus' })).toBe('Sonnet 5.5')
  expect(defaultModel(list, undefined, { model: 'sonnet' })).toBe('Sonnet 5.5')
  expect(defaultModel(list, undefined, {})).toBe('Opus 5.5')
  expect(defaultModel(undefined, undefined, { model: 'x' })).toBe('x')
  expect(defaultModel(undefined, undefined, {})).toBeUndefined()
})

// The TypeSafe row: its chip no key, then key set once the key is saved as the host secret; model and URL saved to HostSettings.typesafe.
test('TypeSafe row: key set by secret.set, model and base URL by setHost typesafe', async () => {
  const mock = createMockClient(),
    patches: unknown[] = []
  const client = { call: mock.call } as never,
    h = { name: 'local', connected: true } as never
  let el: ReactNode
  function Host() {
    el = TypeSafeRow({ client, h, hs: {}, setHost: async (p) => void patches.push(p), open: true, toggle() {} })
    return <text>typesafe</text>
  }
  const r = await testRender(<Host />, { width: 20, height: 2 })
  const settle = () =>
    act(async () => {
      await Bun.sleep(30)
      await r.renderOnce()
    })
  const find = (f: (e: any) => boolean) => all(el).find(f)!
  await settle()
  const chip = () => find((e) => e.props.id === 'typesafe' && e.props.chip).props
  expect([chip().chip, chip().model]).toEqual(['noKey', 'jev-latest'])
  await act(async () => void (await find((e) => e.props.name === TYPESAFE_KEY).props.save('sk-1', true)))
  await settle()
  expect(chip().chip).toBe('keySet')
  expect((await mock.call('local', 'secret.list', {})).map((x) => x.name)).toContain(TYPESAFE_KEY)
  // the model: a pick of what typesafe.models lists (the mock's), blank the default
  const pick = find((e) => e.type === Chip && e.props.name === 'typesafe-model').props
  expect(pick.options.map((o: { value: string }) => o.value)).toEqual(['', 'jev-latest', 'jev-2', 'jev-mini'])
  await act(async () => void pick.onChange('jev-2'))
  await act(async () => void (await find((e) => e.props.name === 'typesafe-url').props.save('')))
  expect(patches).toEqual([{ typesafe: { model: 'jev-2' } }, { typesafe: { url: null } }])
  r.renderer.destroy()
})

// The API refuses the listing: the model stays a text field, the error beside it.
test('TypeSafe row: a failed typesafe.models keeps the text field and shows the error', async () => {
  const mock = createMockClient()
  await mock.call('local', 'secret.set', { name: TYPESAFE_KEY, value: 'k' }) // no key, no listing asked
  const client = {
      call: (host: string, m: string, p: never) =>
        m === 'typesafe.models' ? Promise.resolve({ models: [], error: 'HTTP 403' }) : mock.call(host, m as never, p),
    } as never,
    h = { name: 'local', connected: true } as never
  let el: ReactNode
  function Host() {
    el = TypeSafeRow({
      client,
      h,
      hs: { typesafe: { model: 'jev-9' } },
      setHost: async () => {},
      open: true,
      toggle() {},
    })
    return <text>typesafe</text>
  }
  const r = await testRender(<Host />, { width: 20, height: 2 })
  await act(async () => {
    await Bun.sleep(30)
    await r.renderOnce()
  })
  expect(all(el).find((e) => e.props.name === 'typesafe-model')!.props.value).toBe('jev-9')
  expect(all(el).some((e) => e.type === 'small' && String(e.props.children).includes('HTTP 403'))).toBe(true)
  r.renderer.destroy()
})
