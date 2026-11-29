/** @jsxImportSource react */
import { expect, test } from 'bun:test'

import { testRender } from '@opentui/react/test-utils'
import { act, type ReactElement, type ReactNode } from 'react'

import type { CheckStep } from '../client/deploy.ts'
import { state } from '../client/store.ts'
import { t } from '../i18n/index.ts'
import { all, settle } from './factory-harness.tsx'
import type { Checks } from './hostform.tsx'
import { text } from './phone-harness.tsx'
import { PrepHost } from './prep-host.tsx'
import { Term } from './term.tsx'

const ok = (step: keyof Checks, detail = '', more?: Partial<CheckStep>) => ({
  step,
  state: 'ok' as const,
  detail,
  ...more,
})
const check: Checks = {
  resolve: ok('resolve', 'deploy@10.0.9.40:22', { user: 'deploy', hostname: '10.0.9.40' }),
  connect: ok('connect', '1000', { root: false }),
  platform: ok('platform', 'Linux x86_64'),
  hostd: ok('hostd'),
  admin: ok('admin', 'pass', { admin: 'pass' }),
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
    sshHost: async () => ({ raw: 'Host staging', own: false }),
    setupKit: async () => ({ toml: 'name = "staging-setup"', install: null, data: 'AAAA' }),
    sshKeys: async () => [],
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
      add: async (o) => void added.push(o.user),
      close: () => {},
      toHost: () => {},
      toAgents: () => {},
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
    ['local', 'kit.put', { token: 'tk', from: 'pack', hosts: ['staging'], own: true }],
    ['local', 'kit.review', { name: 'staging-setup' }],
    ['local', 'kit.approve', { name: 'staging-setup', exec: 'e'.repeat(64) }],
  ])
  await act(async () => r.renderer.destroy())
  state.hosts = had
})

// "Tailscale and installation from Settings": Stop cuts the session with ^C and runs nothing after it; Retry opens a new
// session and goes on; a tailnet route that fails keeps the HostName, and Check again moves it once the route passes.
// The end shows the Host block as written and opens the host's page.
test('Prepare server, Tailscale: Stop, Retry, then a route that fails and passes on Check again', async () => {
  const had = state.hosts
  state.hosts = [{ name: 'local', connected: true, projects: [], workspaces: [], sessions: [] }]
  const sent: unknown[][] = [],
    typed: string[] = [],
    moved: string[] = [],
    opened: string[] = []
  let routes = 0
  const client = {
    call: async (host: string, m: string, p: unknown) => {
      sent.push([host, m, p])
      if (m === 'kit.list') return { dir: '/k', kits: [] }
      if (m === 'blob.write') return { token: 'tk' }
      if (m === 'kit.put') return { name: 'staging-setup' }
      if (m === 'kit.review') return { name: 'staging-setup', from: null, to: { exec: 'e'.repeat(64) } }
      return {}
    },
    prepArgv: async () => ({ argv: ['ssh', '-tt', 'staging', 'cmd'] }),
    setupKit: async () => ({ toml: 'name = "staging-setup"', install: null, data: 'AAAA' }),
    sshKeys: async () => [],
    tailnetName: async () => ({ name: 'staging.tail.ts.net' }),
    checkSsh: async () => ++routes > 1, // the first route check fails
    setSshHost: async (_: string, raw: string) => void moved.push(raw),
    sshHost: async () => ({ raw: moved.at(-1) ?? 'Host staging', own: true }),
    on: () => () => {},
  } as never
  let el: ReactNode,
    renders = 0
  function Host() {
    renders++
    el = PrepHost({
      client,
      alias: 'staging',
      target: { alias: 'staging' },
      base: async () => 'Host staging\n  HostName 10.0.9.40',
      check,
      login: 'deploy',
      identity: '~/.ssh/deploy_ed25519',
      close: () => {},
      toHost: () => void opened.push('host'),
      toAgents: () => {},
    })
    return <text>prep</text>
  }
  const r = await testRender(<Host />, { width: 20, height: 2 })
  await settle(r)
  const find = (f: (e: ReactElement<any>) => boolean) => all(el).find(f)
  const button = (label: string) => find((e) => e.type === 'button' && text(e.props.children) === label)
  const kitPuts = () => sent.filter((x) => x[1] === 'kit.put').length
  await act(async () =>
    find((e) => e.props['aria-label'] === t('prep.part.tailscale'))!.props.onChange({ target: { checked: true } }),
  )
  await act(async () => find((e) => e.type === 'button' && e.props.className === 'primary')!.props.onClick())
  await settle(r)
  // Stop: ^C to the session, which exits 130; the run ends stopped, with no kit after it
  const first = find((e) => e.type === Term)!
  // a progress line that only rewrites the open line renders nothing (the split's review: 3 renders for 3 chunks)
  const before = renders
  for (const c of ['Downloading 1%\r', 'Downloading 2%\r', 'Downloading 3%\r'])
    await act(async () => first.props.onText(c))
  expect(renders).toBe(before)
  first.props.keys.current = (d: string) => void typed.push(d)
  await act(async () => button(t('prep.stop'))!.props.onClick())
  expect(typed).toEqual(['\x03'])
  await act(async () => first.props.onExit(130))
  await settle(r, 50)
  expect(all(el).some((e) => text(e.props?.children) === t('prep.stopped'))).toBe(true)
  expect(kitPuts()).toBe(0)
  // Retry: a new session; the kit goes on, the first route check fails and keeps the HostName
  await act(async () => button(t('prep.retry'))!.props.onClick())
  await settle(r)
  const second = find((e) => e.type === Term)!
  expect(second.key).not.toBe(first.key)
  await act(async () => second.props.onExit(0))
  await settle(r, 50)
  expect(kitPuts()).toBe(1)
  expect(moved).toEqual([])
  // Check again: the route passes, the HostName moves to the tailnet name
  await act(async () => button(t('prep.recheck'))!.props.onClick())
  await settle(r, 50)
  expect(moved).toEqual(['Host staging\n  HostName staging.tail.ts.net'])
  // the end: the Host block as written, and Open host
  expect(find((e) => e.type === 'pre' && e.props.children === moved[0])).toBeTruthy()
  await act(async () => button(t('prep.toHost'))!.props.onClick())
  expect(opened).toEqual(['host'])
  await act(async () => r.renderer.destroy())
  state.hosts = had
})

// "A new server as root": the wizard makes a work user. Its own new key is made on this machine first, goes to the
// script for the user's authorized_keys, and to Add host for the Host block; a root login that stays is not fixed then.
test('Prepare server as root: a work user with a new key of its own, the key made first and passed on', async () => {
  const had = state.hosts
  state.hosts = [{ name: 'local', connected: true, projects: [], workspaces: [], sessions: [] }]
  const made: string[] = [],
    preps: unknown[] = [],
    added: unknown[] = []
  const client = {
    call: async (_: string, m: string) => (m === 'kit.list' ? { dir: '/k', kits: [] } : {}),
    sshKeys: async () => [{ path: '~/.ssh/id_ed25519', agent: false }],
    newSshKey: async (name: string) => (made.push(name), { path: `~/.ssh/${name}` }),
    prepArgv: async (_: unknown, o: unknown) => (preps.push(o), { argv: ['ssh', '-tt', 'box', 'cmd'] }),
    setupKit: async () => ({ toml: '', install: null, data: 'AAAA' }),
    sshHost: async () => ({ raw: 'Host box', own: true }),
    on: () => () => {},
  } as never
  let el: ReactNode
  function Host() {
    el = PrepHost({
      client,
      alias: 'box',
      target: { alias: 'box' },
      base: async () => 'Host box',
      check: { ...check, connect: ok('connect', '0', { root: true }), admin: ok('admin', 'root', { admin: 'root' }) },
      login: 'root',
      identity: '~/.ssh/id_ed25519',
      add: async (o) => void added.push(o),
      close: () => {},
      toHost: () => {},
      toAgents: () => {},
    })
    return <text>prep</text>
  }
  const r = await testRender(<Host />, { width: 20, height: 2 })
  await settle(r)
  const find = (f: (e: ReactElement<any>) => boolean) => all(el).find(f)
  // root: the user part opens on Create; pick a new key, drop the kit part
  await act(async () => find((e) => e.props.id === 'prep-wkey')!.props.onChange({ target: { value: 'new' } }))
  await act(async () =>
    find((e) => e.props['aria-label'] === t('prep.part.kit'))!.props.onChange({ target: { checked: false } }),
  )
  await act(async () => find((e) => e.type === 'button' && e.props.className === 'primary')!.props.onClick())
  await settle(r)
  expect(made).toEqual(['box-duck_ed25519'])
  expect(preps).toEqual([{ steps: ['user', 'sudo'], user: 'duck', key: '~/.ssh/box-duck_ed25519', sudo: 'nopass' }])
  await act(async () => find((e) => e.type === Term)!.props.onExit(0))
  await settle(r, 50)
  expect(added).toEqual([{ user: 'duck', key: '~/.ssh/box-duck_ed25519' }])
  await act(async () => r.renderer.destroy())
  state.hosts = had
})
