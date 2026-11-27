/** @jsxImportSource react */
import { expect, test } from 'bun:test'

import { testRender } from '@opentui/react/test-utils'
import { act, type ReactElement, type ReactNode } from 'react'

import { state } from '../client/store.ts'
import { all, settle } from './factory-harness.tsx'
import type { Checks } from './hostform.tsx'
import { PrepHost } from './prep-host.tsx'
import { Term } from './term.tsx'

const ok = (step: keyof Checks, detail = '') => ({ step, state: 'ok' as const, detail })
const check: Checks = {
  resolve: ok('resolve', 'deploy@10.0.9.40:22'),
  connect: ok('connect', '1000'),
  platform: ok('platform', 'Linux x86_64'),
  hostd: ok('hostd'),
  admin: ok('admin', 'pass'),
}

// "From ~/.ssh/config, installation only": the system session installs the kit's packages alone (no user, sudo or
// Tailscale step), the host is added as it is, and the setup kit goes to the library assigned to this host only,
// approved with the exec its review showed.
test('Prepare server, installation only: packages, add, then the kit put for this host and approved', async () => {
  const had = state.hosts
  state.hosts = [{ name: 'local', connected: true, projects: [], workspaces: [], sessions: [] }]
  const sent: unknown[][] = [],
    added: (string | undefined)[] = []
  const client = {
    call: async (host: string, m: string, p: unknown) => {
      sent.push([host, m, p])
      if (m === 'kit.list') return { dir: '/k', kits: [] }
      if (m === 'blob.write') return { token: 'tk' }
      if (m === 'kit.put') return { name: 'staging-setup' }
      if (m === 'kit.review') return { name: 'staging-setup', from: null, to: { exec: 'e'.repeat(64) } }
      return {}
    },
    prepArgv: async (...a: unknown[]) => (sent.push(['prep', ...a]), { argv: ['ssh', '-tt', 'staging', 'cmd'] }),
    setupKit: async () => ({ toml: 'name = "staging-setup"', install: null, data: 'AAAA' }),
    on: () => () => {},
  } as never
  let el: ReactNode
  function Host() {
    el = PrepHost({
      client,
      alias: 'staging',
      target: { alias: 'staging' },
      base: async () => 'Host staging',
      check,
      login: 'deploy',
      identity: '~/.ssh/deploy_ed25519',
      add: async (u) => void added.push(u),
      close: () => {},
    })
    return <text>prep</text>
  }
  const r = await testRender(<Host />, { width: 20, height: 2 })
  await settle(r)
  const find = (f: (e: ReactElement<any>) => boolean) => all(el).find(f)
  await act(async () => find((e) => e.type === 'button' && e.props.className === 'primary')!.props.onClick())
  await settle(r)
  expect(sent.find((x) => x[0] === 'prep')).toEqual([
    'prep',
    { alias: 'staging' },
    { steps: [], kit: { items: ['claude', 'gh', 'tmux'], sudo: false } },
  ])
  const term = find((e) => e.type === Term)!
  expect(term.props.argv).toEqual(['ssh', '-tt', 'staging', 'cmd'])
  await act(async () => term.props.onExit(0))
  await settle(r, 50)
  expect(added).toEqual([undefined])
  const kitCalls = sent.filter(
    (x) => typeof x[1] === 'string' && (x[1] as string).startsWith('kit.') && x[1] !== 'kit.list',
  )
  expect(kitCalls).toEqual([
    ['local', 'kit.put', { token: 'tk', from: 'pack', hosts: ['staging'] }],
    ['local', 'kit.review', { name: 'staging-setup' }],
    ['local', 'kit.approve', { name: 'staging-setup', exec: 'e'.repeat(64) }],
  ])
  await act(async () => r.renderer.destroy())
  state.hosts = had
})
