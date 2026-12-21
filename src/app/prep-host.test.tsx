/** @jsxImportSource react */
import { expect, test } from 'bun:test'

import { testRender } from '@opentui/react/test-utils'
import { act, type ReactElement, type ReactNode } from 'react'

import type { CheckStep } from '../client/deploy.ts'
import { createMockClient, mockLimits } from '../client/mock.ts'
import { state } from '../client/store.ts'
import { t } from '../i18n/index.ts'
import { asGroupId } from '../ids.ts'
import { encodeKit, readKit } from '../kit.ts'
import { all, settle } from './factory-harness.tsx'
import type { Checks } from './hostform-check.tsx'
import { text } from './phone-harness.tsx'
import { PrepHost } from './prep-host.tsx'
import { Term } from './term.tsx'
import { Seg } from './ui/menu.tsx'
import { Dialog } from './ui/ui.tsx'

const G = asGroupId('00000000-0000-4000-8000-000000000000'),
  R = asGroupId('00000000-0000-4000-8000-000000000001')
const GL = {
  main: G,
  groups: { [G]: { name: 'Main', env: {}, mcp: {}, at: 1 }, [R]: { name: 'Review', env: {}, mcp: {}, at: 2 } },
}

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

// "From ~/.ssh/config, packages and a group": the system session installs the packages picked (git with them), the
// host is added as it is, then it goes into the group picked, and a library kit ticked goes to that group (beside its
// own groups). The setup kit is gone (host groups): no kit is put.
test('Prepare server, packages and a group: the packages, add, the host into the group picked, a kit ticked into that group', async () => {
  state.hosts = [{ name: 'local', connected: true, projects: [], workspaces: [], sessions: [] }]
  const sent: unknown[][] = [],
    added: (string | undefined)[] = []
  const notes = { name: 'notes', version: 'v1', groups: [G] }
  const client = {
    call: async (host: string, m: string, p: unknown) => {
      sent.push([host, m, p])
      if (m === 'kit.list') return { dir: '/k', kits: [notes] }
      if (m === 'group.list') return GL
      return {}
    },
    prepArgv: async (...a: unknown[]) => (sent.push(['prep', ...a]), { argv: ['ssh', '-tt', 'staging', 'cmd'] }),
    sshHost: async () => ({ raw: 'Host staging', own: false }),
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
  await act(async () => find((e) => e.type === Seg && e.props.name === 'prep-group')!.props.onChange(R))
  await act(async () =>
    all(find((e) => e.type === 'label' && e.key === 'notes')!.props.children)
      .find((e) => e.type === 'input')!
      .props.onChange(),
  )
  await act(async () => find((e) => e.type === 'button' && e.props.className === 'btn solid')!.props.onClick())
  await settle(r)
  expect(sent.find((x) => x[0] === 'prep')).toEqual([
    'prep',
    { alias: 'staging' },
    { steps: [], kit: { items: ['tmux'], sudo: false } },
  ])
  const locked = () => !!find((e) => e.type === Dialog)!.props['aria-busy'] // Esc and the backdrop would cut the install
  expect(locked()).toBe(true)
  await act(async () => find((e) => e.type === Term)!.props.onExit(0))
  await settle(r, 50)
  expect(locked()).toBe(false)
  expect(added).toEqual([undefined])
  expect(sent.some((x) => typeof x[1] === 'string' && ['kit.put', 'kit.approve'].includes(x[1]))).toBe(false)
  expect(sent.filter((x) => x[1] === 'settings.setHost' || x[1] === 'kit.assign')).toEqual([
    ['staging', 'settings.setHost', { patch: { group: R } }],
    ['local', 'kit.assign', { name: 'notes', groups: [G, R] }],
  ])
  await act(async () => r.renderer.destroy())
})

// "Tailscale and installation from Settings": Stop cuts the session with ^C and runs nothing after it; Retry opens a new
// session and goes on; a tailnet route that fails keeps the HostName, and Check again moves it once the route passes.
// The end shows the Host block as written and opens the host's page.
test('Prepare server, Tailscale: Stop, Retry, then a route that fails and passes on Check again', async () => {
  state.hosts = ['local', 'staging'].map((name) => ({
    name,
    connected: true,
    projects: [],
    workspaces: [],
    sessions: [],
  }))
  const sent: unknown[][] = [],
    typed: string[] = [],
    moved: string[] = [],
    opened: string[] = []
  let routes = 0
  const client = {
    call: async (host: string, m: string, p: unknown) => {
      sent.push([host, m, p])
      if (m === 'kit.list') return { dir: '/k', kits: [] }
      if (m === 'group.list') return GL
      if (m === 'kit.status') return { kits: [] }
      return {}
    },
    prepArgv: async () => ({ argv: ['ssh', '-tt', 'staging', 'cmd'] }),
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
  const grouped = () => sent.filter((x) => x[1] === 'settings.setHost').length
  await act(async () =>
    find((e) => e.props['aria-label'] === t('prep.part.tailscale'))!.props.onChange({ target: { checked: true } }),
  )
  await act(async () => find((e) => e.type === 'button' && e.props.className === 'btn solid')!.props.onClick())
  await settle(r)
  // Stop: ^C to the session, which exits 130; the run ends stopped, with no group step after it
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
  expect(grouped()).toBe(0)
  // Retry: a new session; the group step goes on, the first route check fails and keeps the HostName
  await act(async () => button(t('prep.retry'))!.props.onClick())
  await settle(r)
  const second = find((e) => e.type === Term)!
  expect(second.key).not.toBe(first.key)
  await act(async () => second.props.onExit(0))
  await settle(r, 50)
  expect(grouped()).toBe(1)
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
})

// "A new server as root": the wizard makes a work user. Its own new key is made on this machine first, goes to the
// script for the user's authorized_keys, and to Add host for the Host block; a root login that stays is not fixed then.
test('Prepare server as root: a work user with a new key of its own, the key made first and passed on', async () => {
  state.hosts = [{ name: 'local', connected: true, projects: [], workspaces: [], sessions: [] }]
  const made: string[] = [],
    preps: unknown[] = [],
    added: unknown[] = []
  const client = {
    call: async (_: string, m: string) => (m === 'kit.list' ? { dir: '/k', kits: [] } : {}),
    sshKeys: async () => [{ path: '~/.ssh/id_ed25519', agent: false }],
    newSshKey: async (name: string) => (made.push(name), { path: `~/.ssh/${name}` }),
    prepArgv: async (_: unknown, o: unknown) => (preps.push(o), { argv: ['ssh', '-tt', 'box', 'cmd'] }),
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
  // root: the user part opens on Create; pick a new key, drop the group part
  await act(async () => find((e) => e.props.id === 'prep-wkey')!.props.onChange('new'))
  await act(async () =>
    find((e) => e.props['aria-label'] === t('prep.part.group'))!.props.onChange({ target: { checked: false } }),
  )
  await act(async () => find((e) => e.type === 'button' && e.props.className === 'btn solid')!.props.onClick())
  await settle(r)
  expect(made).toEqual(['box-duck_ed25519'])
  // the new user needs sudo: the packages take it too
  expect(preps).toEqual([
    {
      steps: ['user', 'sudo'],
      user: 'duck',
      key: '~/.ssh/box-duck_ed25519',
      sudo: 'nopass',
      kit: { items: ['tmux'], sudo: true },
    },
  ])
  await act(async () => find((e) => e.type === Term)!.props.onExit(0))
  await settle(r, 50)
  expect(added).toEqual([{ user: 'duck', key: '~/.ssh/box-duck_ed25519' }])
  await act(async () => r.renderer.destroy())
})

// The group part on the mock, with the library's dev-tools and held ticked: each kit's rows come from the host's kits
// (the hosts domain). Each tool waits, runs, then ends with its time, one after the other; a rerun asked while a tool
// runs goes after the run (no row back to queued). Each kit step ends once its rows are ok, and the run with them.
test('Prepare server on the mock: the kit rows go in order to done, then the kit steps and the run end', async () => {
  const had = mockLimits.speed
  mockLimits.speed = 8 // a step each 100 ms: a rerun lands while a tool runs
  const c = createMockClient()
  state.hosts = structuredClone(c.db()) // the domain freezes what it takes; the mock changes its own rows
  const enc = (s: string) => ({ data: new TextEncoder().encode(s), x: false })
  // kit-sync: a library kit's ready version from the source to the host, if it has one
  const place = async (name: string) => {
    const lib = (await c.call('local', 'kit.list', { groups: true })).kits.find((k) => k.name === name)!
    if (!lib.ready) return // none approved: nothing to place
    const got = await c.call('local', 'kit.get', { name })
    const { data } = await c.call('local', 'blob.read', { token: got.token, offset: 0 })
    const { token } = await c.call('server-1', 'blob.write', { offset: 0, data })
    await c.call('server-1', 'kit.apply', { name, version: lib.ready.version, exec: lib.ready.exec, token })
  }
  // dev-tools again with one more skill: the same exec, so ready at once, a new version
  const bump = async () => {
    const got = await c.call('local', 'kit.get', { name: 'dev-tools', current: true })
    const { data } = await c.call('local', 'blob.read', { token: got.token, offset: 0 })
    const files = new Map(readKit(Buffer.from(data, 'base64')).files)
    files.set('skills/more/SKILL.md', enc('---\nname: more\n---\n'))
    const up = await c.call('local', 'blob.write', {
      offset: 0,
      data: Buffer.from(encodeKit(files)).toString('base64'),
    })
    await c.call('local', 'kit.put', { token: up.token })
  }
  const client = {
    // kit-sync's placement on the host as the mock's kit.apply
    call: async (host: string, m: string, p: never) => {
      const out = await c.call(host, m as never, p)
      const name = (p as { name?: string }).name
      // dev-tools gets a new ready version after its assign and before kit-sync places it: only that one goes there
      if (m === 'kit.assign' && name === 'dev-tools') setTimeout(() => void bump().then(() => place(name)), 100)
      else if (m === 'kit.assign') setTimeout(() => void place(name!), 100)
      return out
    },
    on: c.on.bind(c),
    prepArgv: async () => ({ argv: ['ssh', '-tt', 'server-1', 'cmd'] }),
    sshHost: async () => ({ raw: 'Host server-1', own: false }),
    sshKeys: async () => [],
  } as never
  let el: ReactNode
  function Host() {
    el = PrepHost({
      client,
      alias: 'server-1',
      target: { alias: 'server-1' },
      base: async () => 'Host server-1',
      check,
      login: 'deploy',
      add: async () => {},
      close: () => {},
      toHost: () => {},
      toAgents: () => {},
    })
    return <text>prep</text>
  }
  // a library kit whose version waits for approval: its step is skipped, it stays assigned, the run goes on
  const held = encodeKit(new Map([['kit.toml', enc('name = "held"\n[tools]\npkg = [{ name = "htop" }]\n')]]))
  const up = await c.call('local', 'blob.write', { offset: 0, data: Buffer.from(held).toString('base64') })
  await c.call('local', 'kit.put', { token: up.token })
  const r = await testRender(<Host />, { width: 20, height: 2 })
  await settle(r)
  const find = (f: (e: ReactElement<any>) => boolean) => all(el).find(f)
  // no system packages here: the session is another test's
  await act(async () =>
    find((e) => e.props['aria-label'] === t('prep.part.pkg'))!.props.onChange({ target: { checked: false } }),
  )
  // the group part: main, with the library's dev-tools and held ticked
  await act(async () =>
    find(
      (e) => e.type === 'button' && e.props['aria-label'] === `${t('prep.details')}: ${t('prep.part.group')}`,
    )!.props.onClick(),
  )
  await settle(r)
  for (const name of ['dev-tools', 'held']) {
    const row = find((e) => e.type === 'label' && e.key === name)!
    await act(async () =>
      all(row.props.children)
        .find((e) => e.type === 'input')!
        .props.onChange(),
    )
  }
  await act(async () => find((e) => e.type === 'button' && e.props.className === 'btn solid')!.props.onClick())
  await settle(r)
  // each kit row's states as they show, by its key
  const seen: Record<string, string[]> = {}
  const order: string[] = [] // a row's key each time it shows running
  const toHost = () => find((e) => e.type === 'button' && text(e.props.children) === t('prep.toHost'))
  const sample = () => {
    for (const e of all(el).filter((x) => x.props?.['data-sub'])) {
      const st = e.props['data-st'],
        s = (seen[e.key!] ??= [])
      if (s.at(-1) !== st) (s.push(st), st === 'run' && order.push(e.key!))
    }
  }
  // a rerun while dev-tools' first tool runs on the host
  let rerun = false
  const off = c.on((u) => {
    if (rerun || u.type !== 'kits' || u.host !== 'server-1') return
    void c.call('server-1', 'kit.status', {}).then((x) => {
      const k = x.kits.find((y) => y.name === 'dev-tools')
      if (!rerun && k?.tools[0]?.state === 'running')
        ((rerun = true), void c.call('server-1', 'kit.rerun', { name: 'dev-tools', script: false }))
    })
  })
  for (let i = 0; i < 2000 && !toHost(); i++) (await settle(r, 5), sample())
  off()
  expect(rerun).toBe(true)
  expect(toHost()).toBeTruthy()
  const done = ['q', 'run', 'ok']
  expect(seen).toEqual({
    'pkg:fd-find': done,
    'pkg:jq': done,
    'npm:@colbymchenry/codegraph': done,
    'bin:rg': done,
  })
  expect(order).toEqual(['pkg:fd-find', 'pkg:jq', 'npm:@colbymchenry/codegraph', 'bin:rg'])
  const heldStep = find(
    (e) =>
      e.props?.['data-st'] === 'skip'
      && !e.props['data-sub']
      && all(e.props.children).some((x) => x.props?.title === t('kits.state.approve')),
  )
  expect(heldStep).toBeTruthy()
  expect((await c.call('local', 'kit.list', { groups: true })).kits.find((k) => k.name === 'held')?.groups).toEqual([
    (await c.call('local', 'group.list', {})).main,
  ])
  await act(async () => r.renderer.destroy())
  mockLimits.speed = had
})

// Stop while the host's group is on its way: the run ends stopped after its answer, and puts no kit in the group.
test('Prepare server: Stop during the group step ends the run stopped, never done', async () => {
  state.hosts = ['local', 'staging'].map((name) => ({
    name,
    connected: true,
    projects: [],
    workspaces: [],
    sessions: [],
  }))
  let grouped = () => {}
  const sent: string[] = []
  const client = {
    call: async (_: string, m: string) => {
      sent.push(m)
      if (m === 'kit.list') return { dir: '/k', kits: [{ name: 'notes', version: 'v1', groups: [R] }] }
      if (m === 'group.list') return GL
      if (m === 'kit.status') return { kits: [] }
      if (m === 'settings.setHost') return new Promise<object>((res) => (grouped = () => res({})))
      return {}
    },
    prepArgv: async () => ({ argv: ['ssh', '-tt', 'staging', 'cmd'] }),
    sshHost: async () => ({ raw: 'Host staging', own: false }),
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
      add: async () => {},
      close: () => {},
      toHost: () => {},
      toAgents: () => {},
    })
    return <text>prep</text>
  }
  const r = await testRender(<Host />, { width: 20, height: 2 })
  await settle(r)
  const find = (f: (e: ReactElement<any>) => boolean) => all(el).find(f)
  // no system packages here: the session is another test's
  await act(async () =>
    find((e) => e.props['aria-label'] === t('prep.part.pkg'))!.props.onChange({ target: { checked: false } }),
  )
  const button = (label: string) => find((e) => e.type === 'button' && text(e.props.children) === label)
  await act(async () =>
    all(find((e) => e.type === 'label' && e.key === 'notes')!.props.children)
      .find((e) => e.type === 'input')!
      .props.onChange(),
  )
  await act(async () => find((e) => e.type === 'button' && e.props.className === 'btn solid')!.props.onClick())
  await settle(r)
  await settle(r, 50)
  await act(async () => button(t('prep.stop'))!.props.onClick())
  await act(async () => grouped())
  await settle(r, 50)
  expect(all(el).some((e) => text(e.props?.children) === t('prep.stopped'))).toBe(true)
  expect(sent).not.toContain('kit.assign')
  expect(button(t('prep.toHost'))).toBeUndefined()
  expect(button(t('prep.retry'))).toBeTruthy()
  await act(async () => r.renderer.destroy())
})
