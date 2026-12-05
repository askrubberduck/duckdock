/** @jsxImportSource react */
import { expect, test } from 'bun:test'

import { testRender } from '@opentui/react/test-utils'
import { act, type ReactElement, type ReactNode } from 'react'

import type { CheckStep } from '../client/deploy.ts'
import { type KitDraft, toggleHostSkill } from '../client/kit-edit.ts'
import { createMockClient, mockLimits } from '../client/mock.ts'
import { state } from '../client/store.ts'
import { t } from '../i18n/index.ts'
import { asGroupId } from '../ids.ts'
import { encodeKit, readKit } from '../kit.ts'
import { all, settle } from './factory-harness.tsx'
import type { Checks } from './hostform.tsx'
import { KitAsk } from './kit-ask.tsx'
import { KitEditor } from './kit-editor.tsx'
import { text } from './phone-harness.tsx'
import { PrepHost } from './prep-host.tsx'
import { Term } from './term.tsx'

const G = asGroupId('00000000-0000-4000-8000-000000000000')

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
// approved with the exec its review showed. A skill ticked in the kit editor is captured where it was read (here: the
// host is not added yet) and goes into the kit by one edit before the approval.
for (const meanwhile of [false, true])
  test(`Prepare server, installation only: packages, add, then the kit put for this host and ${meanwhile ? 'refused: another version came meanwhile' : 'approved'}`, async () => {
    state.hosts = [{ name: 'local', connected: true, projects: [], workspaces: [], sessions: [] }]
    const sent: unknown[][] = [],
      added: (string | undefined)[] = []
    const client = {
      call: async (host: string, m: string, p: unknown) => {
        sent.push([host, m, p])
        if (m === 'kit.list') return { dir: '/k', kits: [] }
        if (m === 'group.list') return { main: G, groups: {} }
        if (m === 'blob.write') return { token: 'tk' }
        if (m === 'blob.read') return { data: '', eof: true }
        if (m === 'kit.put') return { name: 'staging-setup', version: 'v1' }
        if (m === 'kit.capture') return { token: 'cap' }
        if (m === 'kit.edit') return { name: 'staging-setup', version: 'v2' }
        if (m === 'kit.review')
          return { name: 'staging-setup', from: null, to: { version: meanwhile ? 'v3' : 'v2', exec: 'e'.repeat(64) } }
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
    await act(async () =>
      find((e) => e.type === KitEditor)!.props.set((d: KitDraft) => toggleHostSkill(d, 'claude', 'review')),
    )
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
      (x) =>
        typeof x[1] === 'string' && (x[1] as string).startsWith('kit.') && !['kit.list', 'kit.status'].includes(x[1]),
    )
    expect(kitCalls).toEqual([
      ['local', 'kit.put', { token: 'tk', from: 'pack', groups: [G] }],
      [
        'local',
        'kit.capture',
        { agent: 'claude', name: 'staging-setup', skills: ['review'], subagents: [], commands: [], mcp: [] },
      ],
      ['local', 'kit.edit', { name: 'staging-setup', base: 'v1', merge: ['tk'] }],
      ['local', 'kit.review', { name: 'staging-setup' }],
      ...(meanwhile ? [] : [['local', 'kit.approve', { name: 'staging-setup', exec: 'e'.repeat(64) }]]),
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
  const ons: ((u: unknown) => void)[] = []
  const client = {
    call: async (host: string, m: string, p: unknown) => {
      sent.push([host, m, p])
      if (m === 'kit.list') return { dir: '/k', kits: [] }
      if (m === 'blob.write') return { token: 'tk' }
      if (m === 'kit.put') return { name: 'staging-setup', version: 'v1' }
      if (m === 'kit.review') return { name: 'staging-setup', from: null, to: { version: 'v1', exec: 'e'.repeat(64) } }
      // the kit step waits for the host's install of the version approved
      if (m === 'kit.status' && host === 'staging' && kitPuts())
        return { kits: [{ name: 'staging-setup', version: 'v1', tools: [], conflicts: [], missingSecrets: [] }] }
      if (m === 'kit.status') return { kits: [] }
      // as kit-sync and hostd: the kit placed and installed, then the host's kits event
      if (m === 'kit.approve')
        setTimeout(() => ons.forEach((f) => f({ type: 'kits', host: 'staging', library: false })))
      return {}
    },
    prepArgv: async () => ({ argv: ['ssh', '-tt', 'staging', 'cmd'] }),
    setupKit: async () => ({ toml: 'name = "staging-setup"', install: null, data: 'AAAA' }),
    sshKeys: async () => [],
    tailnetName: async () => ({ name: 'staging.tail.ts.net' }),
    checkSsh: async () => ++routes > 1, // the first route check fails
    setSshHost: async (_: string, raw: string) => void moved.push(raw),
    sshHost: async () => ({ raw: moved.at(-1) ?? 'Host staging', own: true }),
    on: (f: (u: unknown) => void) => (ons.push(f), () => {}),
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
})

// "Installation" on the mock, with the library's dev-tools ticked: each kit's rows come from the host's kits (the hosts
// domain). Each tool waits, runs, then ends with its time, one after the other, then install.sh runs; a rerun asked
// while a tool runs goes after the run (no row back to queued). Each kit step ends once its rows are ok, and the run
// with them.
test('Prepare server on the mock: the kit rows go in order to done, then the kit steps and the run end', async () => {
  const had = mockLimits.speed
  mockLimits.speed = 8 // a step each 100 ms: a rerun lands while a tool runs
  const c = createMockClient()
  state.hosts = structuredClone(c.db()) // the domain freezes what it takes; the mock changes its own rows
  const enc = (s: string) => ({ data: new TextEncoder().encode(s), x: false })
  const bytes = encodeKit(
    new Map([
      [
        'kit.toml',
        enc(
          'name = "server-1-setup"\n[tools]\npkg = [{ name = "git" }, { name = "tmux" }]\n[commands.codegraph]\nsetup = "codegraph install --yes --target claude"\n',
        ),
      ],
      ['install.sh', enc('true\n')],
    ]),
  )
  const kit = readKit(bytes)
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
    // the setup kit's library side as the first test's; kit-sync's placement on the host as the mock's kit.apply
    call: async (host: string, m: string, p: never) => {
      if (m === 'kit.put') return { name: 'server-1-setup', version: kit.version }
      if (m === 'kit.review')
        return { name: 'server-1-setup', from: null, to: { version: kit.version, exec: kit.exec } }
      if (m === 'kit.approve') {
        const { token } = await c.call('server-1', 'blob.write', {
          offset: 0,
          data: Buffer.from(bytes).toString('base64'),
        })
        return c.call('server-1', 'kit.apply', { name: 'server-1-setup', version: kit.version, exec: kit.exec, token })
      }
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
    setupKit: async () => ({ toml: 'name = "server-1-setup"', install: 'true\n', data: 'AAAA' }),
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
  // the kit part: tick the library's dev-tools and held
  await act(async () =>
    find((e) => e.type === 'button' && text(e.props.children) === t('prep.part.kit'))!.props.onClick(),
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
  await act(async () => find((e) => e.type === 'button' && e.props.className === 'primary')!.props.onClick())
  await settle(r)
  await act(async () => find((e) => e.type === Term)!.props.onExit(0))
  // each kit row's states as they show, by its key
  const seen: Record<string, string[]> = {}
  const order: string[] = [] // a row's key each time it shows running
  const toHost = () => find((e) => e.type === 'button' && text(e.props.children) === t('prep.toHost'))
  const sample = () => {
    for (const e of all(el).filter((x) => (x.props?.className ?? '').startsWith('step sub '))) {
      const st = e.props.className.slice('step sub '.length),
        s = (seen[e.key!] ??= [])
      if (s.at(-1) !== st) (s.push(st), st === 'run' && order.push(e.key!))
    }
  }
  // a rerun while the setup kit's first tool runs on the host
  let rerun = false
  const off = c.on((u) => {
    if (rerun || u.type !== 'kits' || u.host !== 'server-1') return
    void c.call('server-1', 'kit.status', {}).then((x) => {
      const k = x.kits.find((y) => y.name === 'server-1-setup')
      if (!rerun && k?.tools[0]?.state === 'running')
        ((rerun = true), void c.call('server-1', 'kit.rerun', { name: 'server-1-setup', script: false }))
    })
  })
  // install.sh's codegraph setup asks (the mock as hostd's pty): its question under the run, a choice answers it
  let asked = ''
  const answer = async () => {
    const q = find((e) => e.type === KitAsk)
    if (!q || asked) return
    asked = q.props.q.ask.text
    await act(async () => q.props.send('global'))
  }
  for (let i = 0; i < 2000 && !toHost(); i++) (await settle(r, 5), sample(), await answer())
  off()
  expect(rerun).toBe(true)
  expect(asked).toContain('(global/local)')
  expect(toHost()).toBeTruthy()
  const done = ['q', 'run', 'ok']
  expect(seen).toEqual({
    'pkg:git': done,
    'pkg:tmux': done,
    'install.sh': ['run', 'skip', 'run', 'ok'], // asks (warn) between
    'pkg:fd-find': done,
    'pkg:jq': done,
    'npm:@colbymchenry/codegraph': done,
    'bin:rg': done,
  })
  expect(order).toEqual([
    'pkg:git',
    'pkg:tmux',
    'install.sh',
    'install.sh',
    'pkg:fd-find',
    'pkg:jq',
    'npm:@colbymchenry/codegraph',
    'bin:rg',
  ])
  const heldStep = find(
    (e) =>
      e.props?.className === 'step skip'
      && all(e.props.children).some((x) => x.props?.title === t('kits.state.approve')),
  )
  expect(heldStep).toBeTruthy()
  expect((await c.call('local', 'kit.list', { groups: true })).kits.find((k) => k.name === 'held')?.groups).toEqual([
    (await c.call('local', 'group.list', {})).main,
  ])
  await act(async () => r.renderer.destroy())
  mockLimits.speed = had
})

// Stop while the kit's approval is on its way: the run ends stopped after its answer, and waits for no install.
test('Prepare server: Stop during the kit step ends the run stopped, never done', async () => {
  state.hosts = ['local', 'staging'].map((name) => ({
    name,
    connected: true,
    projects: [],
    workspaces: [],
    sessions: [],
  }))
  let approved = () => {}
  const client = {
    call: async (_: string, m: string) => {
      if (m === 'kit.list') return { dir: '/k', kits: [] }
      if (m === 'kit.status') return { kits: [] }
      if (m === 'blob.write') return { token: 'tk' }
      if (m === 'kit.put') return { name: 'staging-setup', version: 'v1' }
      if (m === 'kit.review') return { name: 'staging-setup', from: null, to: { version: 'v1', exec: 'e' } }
      if (m === 'kit.approve') return new Promise<object>((res) => (approved = () => res({})))
      return {}
    },
    prepArgv: async () => ({ argv: ['ssh', '-tt', 'staging', 'cmd'] }),
    sshHost: async () => ({ raw: 'Host staging', own: false }),
    setupKit: async () => ({ toml: '', install: null, data: 'AAAA' }),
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
  const button = (label: string) => find((e) => e.type === 'button' && text(e.props.children) === label)
  await act(async () => find((e) => e.type === 'button' && e.props.className === 'primary')!.props.onClick())
  await settle(r)
  await act(async () => find((e) => e.type === Term)!.props.onExit(0))
  await settle(r, 50)
  await act(async () => button(t('prep.stop'))!.props.onClick())
  await act(async () => approved())
  await settle(r, 50)
  expect(all(el).some((e) => text(e.props?.children) === t('prep.stopped'))).toBe(true)
  expect(button(t('prep.toHost'))).toBeUndefined()
  expect(button(t('prep.retry'))).toBeTruthy()
  await act(async () => r.renderer.destroy())
})
