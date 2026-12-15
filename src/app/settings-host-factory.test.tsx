/** @jsxImportSource react */
import { expect, test } from 'bun:test'

import { testRender } from '@opentui/react/test-utils'
import { act, type ReactElement, type ReactNode } from 'react'

import { createMockClient } from '../client/mock.ts'
import { state } from '../client/store.ts'
import { t } from '../i18n/index.ts'
import { all, settle } from './factory-harness.tsx'
import { ModelMenu } from './models.tsx'
import { FactoryPage } from './settings-host-factory.tsx'
import { Seg } from './ui/menu.tsx'
import { Switch } from './ui/ui.tsx'

// The Factory page (the human's, 2026-12-15): each policy row writes its one patch to the app layer; on and the slots
// are each host's own, written to each connected host of a group (its Enabled).
test('Factory page: each row writes its one call; a group switch writes on to each host of the group', async () => {
  const mock = createMockClient(),
    was = state.hosts
  state.hosts = mock.hosts()
  const up = state.hosts.filter((h) => h.connected).map((h) => h.name)
  const sent: unknown[] = []
  const client = {
    call: (h: string, m: string, p: unknown) => (
      m.startsWith('settings.set') && sent.push([h, m, p]),
      mock.call(h, m as never, p as never)
    ),
    on: () => () => {},
  } as never
  let el: ReactNode
  function Host() {
    el = FactoryPage({ client, h: state.hosts[0]!, app: async (p) => void sent.push(p), dock: {} })
    return <text>page</text>
  }
  const r = await testRender(<Host />, { width: 20, height: 2 })
  const find = (f: (e: ReactElement<any>) => boolean) => all(el).find(f)!
  const aria = (type: unknown, label: string) => find((e) => e.type === type && e.props['aria-label'] === label)
  const writes = async (f: () => void) => {
    sent.length = 0
    await act(async () => f())
    await settle(r, 40)
    return [...sent]
  }
  try {
    await settle(r, 40)
    const builder = find((e) => e.type === ModelMenu && e.props.note === t('factorySettings.row.builder'))
    expect(await writes(() => builder.props.set({ agent: 'codex', model: '' }))).toEqual([
      { tasks: { code: { models: [{ agent: 'codex' }] } } }, // no list of the line's own: the matrix's row
    ])
    const rounds = find((e) => e.type === Seg && e.props.name === 'factory-retries')
    expect(await writes(() => rounds.props.onChange('3'))).toEqual([{ factory: { retries: 3 } }])
    // checks are each project's: a hint, no control
    expect(all(find((e) => e.props.id === 'factory-check')).some((e) => e.type === Switch)).toBe(false)
    // off: every reviewer off (an empty list would fall back to the default ones); on: the same reviewers on again
    const review = aria(Switch, t('factorySettings.row.review'))
    expect(review.props.checked).toBe(true)
    const [off] = (await writes(() => review.props.onChange({ target: { checked: false } }))) as any[]
    expect(off.factory.tasks.review.length).toBeGreaterThan(0)
    expect(off.factory.tasks.review.every((e: { off?: boolean }) => e.off)).toBe(true)
    const [on] = (await writes(() => review.props.onChange({ target: { checked: true } }))) as any[]
    expect(on.factory.tasks.review.map((e: { agent: string }) => e.agent)).toEqual(
      off.factory.tasks.review.map((e: { agent: string }) => e.agent),
    )
    expect(on.factory.tasks.review.some((e: { off?: boolean }) => e.off)).toBe(false)
    // the capacity table, its hooks under a host of its own
    const slots = find((e) => typeof e.type === 'function' && 's' in e.props && 'toHosts' in e.props)
    let table: ReactNode
    function Table() {
      table = (slots.type as (p: object) => ReactNode)(slots.props)
      return <text>slots</text>
    }
    const r2 = await testRender(<Table />, { width: 20, height: 2 })
    await settle(r2, 40)
    const group = all(table).find(
      (e) => e.type === Seg && e.props.label?.endsWith(`: ${t('factorySettings.slots.enabled')}`),
    )!
    const row = (await writes(() => group.props.onChange('off'))) as any[]
    r2.renderer.destroy()
    expect(row.length).toBeGreaterThan(0)
    expect(row.every((x) => up.includes(x[0]) && x[1] === 'settings.setHost' && x[2].patch.factory.on === false)).toBe(
      true,
    )
  } finally {
    r.renderer.destroy()
    state.hosts = was
  }
})
