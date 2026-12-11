import { expect, test } from 'bun:test'

import { testRender } from '@opentui/react/test-utils'

import { createMockClient } from '../client/mock.ts'
import { state } from '../client/store.ts'
import type { Client, HostState } from '../client/types.ts'
import { settle } from './factory-harness.tsx'
import { host, text } from './phone-harness.tsx'
import { Over } from './settings-kit.tsx'
import { PermissionsPage, RuleEditor, usePermSummaries } from './settings-permissions.tsx'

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
  await settle(r, 10)
  expect(replies.length).toBe(1) // the connected host alone
  dispatchEvent(new Event('focus'))
  expect(replies.length).toBe(2)
  replies[1]!(2) // the newer read answers first
  await settle(r, 10)
  replies[0]!(1) // the older one late: dropped
  await settle(r, 10)
  expect(of(hosts[0]!)).toStartWith('2 own rules')
  r.renderer.destroy()
})

test('a host changes a common deny, is warned that its own is weaker, and goes back; its reviewer too', async () => {
  const mock = createMockClient()
  state.hosts = mock.hosts()
  const h = state.hosts.find((x) => x.name === 'local')!
  const deny = { decision: 'deny' as const, prefix: [['git'], ['push']] }
  await mock.call('local', 'settings.dock', {
    dock: { permissions: { rules: { push: deny }, review: { model: { agent: 'claude', model: 'haiku' } } } },
  })
  const s = await host(() => PermissionsPage({ client: mock as never, h }))
  const until = async (what: string, f: () => unknown) => {
    for (let i = 0; i < 60 && !f(); i++) await s.settle()
    expect([what, !!f()]).toEqual([what, true])
  }
  const link = (label: string) =>
    s.find((e) => e.type === 'button' && e.props['aria-label'] === `${label}: git push`)[0]
  const page = () =>
    s
      .find((e) => e.props.className === 'table perm-rules')
      .map((e) => text(e))
      .join()
  const own = async () => (await mock.call('local', 'settings.get', {})).host.permissions
  const answer = async () =>
    Object.values((await mock.call('local', 'settings.get', {})).effective.permissions?.rules ?? {})
  await until('the common rule', () => link('Change'))
  expect(link('Same as all hosts')).toBeUndefined()
  link('Change')!.props.onClick()
  await until('its editor', () => s.find((e) => e.type === RuleEditor)[0])
  const ed = () => s.find((e) => e.type === RuleEditor)[0]!
  ed().props.set({ ...ed().props.d, decision: 'allow' })
  await until('the draft', () => ed().props.d.decision === 'allow')
  ed().props.save()
  await until('the warning', () => page().includes('weaker'))
  expect((await answer()).map((r) => r.decision)).toEqual(['allow']) // in the common one's place
  link('Same as all hosts')!.props.onClick()
  await until('the common rule back', () => !link('Same as all hosts'))
  expect((await answer()).map((r) => r.decision)).toEqual(['deny'])
  // the reviewer: the common one, then its own, then back
  const over = () => s.find((e) => e.type === Over && e.props.label === 'Reviewer')[0]!
  expect([over().props.own, over().props.inherited.includes('haiku')]).toEqual([false, true])
  over().props.onOwn()
  await until('its own reviewer', () => over().props.own)
  expect((await own())?.review?.model).toEqual({ agent: 'claude', model: 'haiku' })
  over().props.onInherit()
  await until('the common reviewer', () => !over().props.own)
  s.done()
})
