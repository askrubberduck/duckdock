/** @jsxImportSource react */
import { expect, test } from 'bun:test'

import { testRender } from '@opentui/react/test-utils'
import { act, useState, type ReactNode } from 'react'

import { createMockClient } from '../client/mock.ts'
import { ago } from '../client/store.ts'
import { t } from '../i18n/index.ts'
import { TYPESAFE_KEY } from '../protocol.ts'
import { Providers } from './agent-providers.tsx'
import { AgentBody } from './agents-body.tsx'
import { HostsTable } from './agents-hosts.tsx'
import { TypeSafeRow } from './agents-typesafe.tsx'
import { all, html, settle } from './factory-harness.tsx'
import { Over } from './settings-kit.tsx'
import { Chip, MenuButton } from './ui/menu.tsx'
import { ConfirmDialog, Switch } from './ui/ui.tsx'

// A host's row and its open body (TypeSafe), both rendered by hand: all() walks props, not components.
function rowAndBody(client: never, h: never): ReactNode {
  const row = TypeSafeRow({ client, h })
  const body = all(row).find((e) => typeof e.type === 'function' && e.type.name === 'TypeSafe')!
  return [row, (body.type as (p: unknown) => ReactNode)(body.props)]
}

// The TypeSafe tab's host row: its chip no key, then key set once the key is saved as the host secret; model and URL
// saved to HostSettings.decision.typesafe.
test('TypeSafe tab: key set by secret.set, model and base URL by setHost typesafe', async () => {
  const mock = createMockClient(),
    patches: unknown[] = []
  const client = {
      call: (host: string, m: string, p: any) => (
        m === 'settings.setHost' && patches.push(p.patch),
        mock.call(host, m as never, p as never)
      ),
    } as never,
    h = { name: 'local', connected: true } as never
  let el: ReactNode
  function Host() {
    el = rowAndBody(client, h)
    return <text>typesafe</text>
  }
  const r = await testRender(<Host />, { width: 20, height: 2 })
  const find = (f: (e: any) => boolean) => all(el).find(f)!
  await settle(r, 30)
  const chip = () => find((e) => String(e.props.className).startsWith('badge')).props.children
  expect([chip(), all(el).some((e) => e.props.children === 'jev-latest')]).toEqual([t('agents.chip.noKey'), true])
  await act(async () => void (await find((e) => e.props.name === TYPESAFE_KEY).props.save('sk-1', true, false)))
  await settle(r, 30)
  expect(chip()).toBe(t('agents.chip.keySet'))
  expect((await mock.call('local', 'secret.list', {})).map((x) => x.name)).toContain(TYPESAFE_KEY)
  // the model: a pick of what typesafe.models lists (the mock's), blank the default
  const pick = find((e) => e.type === Chip && e.props.name === 'typesafe-model').props
  expect(pick.options.map((o: { value: string }) => o.value)).toEqual(['', 'jev-latest', 'jev-2', 'jev-mini'])
  await act(async () => void pick.onChange('jev-2'))
  await act(async () => void (await find((e) => e.props.name === 'typesafe-url').props.save('')))
  // a host with no decision key yet takes the old shape (typesafeOf), and hostd reads it as decision.typesafe
  expect(patches).toEqual([{ typesafe: { model: 'jev-2' } }, { typesafe: { url: null } }])
  expect((await mock.call('local', 'settings.get', {})).host.decision).toEqual({ typesafe: { model: 'jev-2' } })
  r.renderer.destroy()
})

// The API refuses the listing: the model stays a text field, the error beside it.
test('TypeSafe tab: a failed typesafe.models keeps the text field and shows the error', async () => {
  const mock = createMockClient()
  await mock.call('local', 'secret.set', { name: TYPESAFE_KEY, value: 'k' }) // no key, no listing asked
  const client = {
      call: (host: string, m: string, p: never) =>
        m === 'typesafe.models' ? Promise.resolve({ models: [], error: 'HTTP 403' }) : mock.call(host, m as never, p),
    } as never,
    h = { name: 'local', connected: true } as never
  await mock.call('local', 'settings.setHost', { patch: { typesafe: { model: 'jev-9' } } })
  let el: ReactNode
  function Host() {
    el = rowAndBody(client, h)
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

test('agent hosts list keeps actions in the open body and hides them on an offline host', async () => {
  const mock = createMockClient()
  const base = await mock.call('local', 'host.status', {})
  const local = mock.hosts()[0]!
  const down = {
    ...local,
    name: 'box1',
    connected: false,
    error: 'ssh: connection refused',
    downSince: Date.now() - 7_200_000,
  }
  const hosts = [local, down, { ...local, name: 'box2' }, { ...local, name: 'box3' }, { ...local, name: 'box4' }]
  const missing = { ...base, tools: { ...base.tools, claude: null } }
  const noLogin = { ...base, agents: { ...base.agents, claude: { auth: 'missing' as const, detail: 'Not logged in' } } }
  const disabled = { ...base, agents: { ...base.agents, claude: { ...noLogin.agents.claude, off: true as const } } }
  const at = Date.now() - 60_000
  const view = (open?: string) =>
    html(
      <HostsTable
        id="claude"
        hosts={hosts}
        sts={{
          local: { st: base, err: '', at },
          box1: { st: base, err: '' },
          box2: { st: missing, err: '' },
          box3: { st: noLogin, err: '' },
          box4: { st: disabled, err: '' },
        }}
        login={() => {}}
        logout={() => {}}
        install={() => {}}
        recheck={() => {}}
        setOn={async () => {}}
        setOpen={() => {}}
        open={open}
        detail={() => <div>Agent settings</div>}
      />,
    )
  const closed = view()
  expect([...closed.matchAll(/data-id="([^"]+)"/g)].map((m) => m[1])).toEqual(hosts.map((h) => h.name))
  expect(closed).toContain('>Max</span>')
  expect(closed).toContain('me@example.com')
  expect(closed).toContain(t('install.tip', { tool: 'claude', host: 'box2' }))
  expect(closed).toContain(t('agents.hostOfflineSince', { ago: ago(Date.now() - down.downSince) }))
  expect(closed).toContain(t('agents.loginOn', { host: 'box3' }))
  expect(closed).not.toContain(t('agents.loginOn', { host: 'box4' }))
  expect(closed).toContain(t('agents.off'))
  expect(closed).not.toContain(t('agents.disableOn', { host: 'local' }))
  expect(closed).not.toContain('role="switch"')

  const online = view('local')
  expect(online).toContain(t('agents.checkedAt', { ago: ago(Date.now() - at) }))
  expect(online).toContain(t('agents.disableOn', { host: 'local' }))
  expect(online).toContain('Agent settings')
  expect(view('box4')).toContain(t('agents.enableOn', { host: 'box4' }))

  const offline = view('box1').match(/class="ls-body"[^>]*>(.*?)<\/div>/s)?.[1]
  expect(offline).toContain('ssh: connection refused')
  expect(offline).not.toContain('<button')
  expect(offline).toContain('<div hidden=""><div>Agent settings')

  // gh's hosts are the same list: Sign in in the slot only when it needs one, no on/off in the body.
  const out = { auth: 'missing' as const, detail: 'Not logged in' }
  const ghOut = { ...base, forges: { ...base.forges, github: { ...out, logins: [] } } }
  const gh = (open?: string) =>
    html(
      <HostsTable
        id="gh"
        hosts={[local, { ...local, name: 'box3' }]}
        sts={{ local: { st: base, err: '' }, box3: { st: ghOut, err: '' } }}
        login={() => {}}
        logout={() => {}}
        install={() => {}}
        recheck={() => {}}
        setOpen={() => {}}
        open={open}
      />,
    )
  expect(gh()).not.toContain('<table')
  expect(gh()).toContain(t('agents.loginOn', { host: 'box3' }))
  expect(gh()).not.toContain(t('agents.loginOn', { host: 'local' }))
  expect(gh()).toContain('gh auth setup-git') // agents.cliNote.gh
  expect(gh('local')).toContain(t('host.check'))
  expect(gh('local')).not.toContain(t('agents.disableOn', { host: 'local' }))
})

// opencode's sign-in is its providers alone: no CLI-login card to pick, which would drop their keys. A key saved there
// asks the host's status again, so its row stops saying "not signed in".
test('opencode sign-in: providers without the CLI card; a key save rechecks the host', async () => {
  const mock = createMockClient(),
    patches: unknown[] = []
  let rechecks = 0
  const client = mock,
    h = mock.hosts()[0]!
  let el: ReactNode
  function Host() {
    el = AgentBody({
      client,
      h,
      a: 'opencode',
      hs: {},
      app: {},
      st: null,
      setHost: async (p) => void patches.push(p),
      reloadSettings: () => {},
      login: () => {},
      logout: () => {},
      recheck: () => void rechecks++,
    })
    return <text>opencode</text>
  }
  const r = await testRender(<Host />, { width: 20, height: 2 })
  await act(async () => {
    await Bun.sleep(30)
    await r.renderOnce()
  })
  expect(all(el).some((e) => e.props.children === t('agents.cli'))).toBe(false)
  const providers = all(el).find((e) => typeof e.props.save === 'function' && e.props.a === 'opencode')!
  await act(async () => {
    await providers.props.save('OPENAI_API_KEY', 'OPENCODE_OPENAI_API_KEY')('sk-1', true)
    await Bun.sleep(30) // the secrets' reload lands here
  })
  expect(patches).toEqual([{ agents: { opencode: { env: { OPENAI_API_KEY: '${secret:OPENCODE_OPENAI_API_KEY}' } } } }])
  expect(rechecks).toBe(1)
  r.renderer.destroy()
})

// Disconnect in a provider's menu dropped its key at once.
test('a provider is disconnected only after the confirm', async () => {
  const saved: unknown[] = []
  const list = [{ id: 'openai', name: 'OpenAI', env: ['OPENAI_API_KEY'] }]
  let el: ReactNode
  function Host() {
    el = Providers({
      client: { call: async () => list } as never,
      host: 'local',
      a: 'opencode',
      env: { OPENAI_API_KEY: '${secret:OPENCODE_OPENAI_API_KEY}' },
      secrets: null,
      save: (name) => async (v) => (saved.push([name, v]), true),
      login() {},
      logout() {},
    })
    return <text>providers</text>
  }
  const r = await testRender(<Host />, { width: 20, height: 2 })
  await settle(r)
  const menu = all(el).find((e) => e.type === MenuButton)!
  await act(async () =>
    menu.props
      .items()
      .find((x: { label: string }) => x.label === t('providers.disconnect'))
      .act(),
  )
  expect(saved).toEqual([])
  await act(async () =>
    all(el)
      .find((e) => e.type === ConfirmDialog)!
      .props.act(),
  )
  expect(saved).toEqual([['OPENAI_API_KEY', null]])
  r.renderer.destroy()
})

// codex's config may force one sign-in (forced_login_method, AgentAuth.policy from host.status): the agents page offers
// only that way and says why; the API key card and the advanced OPENAI_API_KEY go.
test('codex sign-in: only the way its config allows, with the reason', async () => {
  const mock = createMockClient(),
    h = mock.hosts()[0]!
  expect((await mock.call('local', 'host.status', {})).agents.codex?.policy).toBeUndefined() // its env's secrets unset: unread
  for (const name of ['GITHUB_TOKEN', 'CODEX_API_KEY']) await mock.call('local', 'secret.set', { name, value: 'x' })
  const st = await mock.call('local', 'host.status', {})
  const apiOnly = { ...st, agents: { ...st.agents, codex: { ...st.agents.codex, policy: { only: 'key' as const } } } }
  const shown = async (cur: typeof st) => {
    let el: ReactNode
    function Host() {
      el = AgentBody({
        client: mock,
        h,
        a: 'codex',
        hs: {},
        app: {},
        st: cur,
        setHost: async () => {},
        reloadSettings: () => {},
        login: () => {},
        logout: () => {},
        recheck: () => {},
      })
      return <text>codex</text>
    }
    const r = await testRender(<Host />, { width: 20, height: 2 })
    await act(async () => {
      await Bun.sleep(30)
      await r.renderOnce()
    })
    const xs = all(el)
    r.renderer.destroy()
    return {
      cli: xs.some((e) => e.props.children === t('agents.cli')),
      api: xs.some((e) => e.props.children === t('agents.api')),
      advKey: xs.some((e) => e.props.envVar === 'OPENAI_API_KEY'),
      note: xs.find((e) => e.type === 'p' && e.props.className === 'muted')?.props.children,
    }
  }
  expect(await shown(st)).toEqual({
    cli: true,
    api: false,
    advKey: false,
    note: `${t('agents.policy.login', { agent: 'Codex' })} ${t('agents.policy.workspace', { agent: 'Codex', ws: 'ws-example' })}`,
  })
  expect(await shown(apiOnly)).toEqual({
    cli: false,
    api: true,
    advKey: true,
    note: t('agents.policy.key', { agent: 'Codex' }),
  })
})

// An agent's usage limit on a host follows every host's: Change writes the value in force, a pick its own, Same as all
// drops it. Codex's shared server is set here, in no other agent's body.
test("a host's usage limit over every host's, and codex's shared server in its own body", async () => {
  const mock = createMockClient(),
    h = mock.hosts()[0]!
  const { host: was } = await mock.call('local', 'settings.get', {})
  let el: ReactNode,
    a: 'codex' | 'claude' = 'codex',
    hs = was,
    saved: Promise<unknown> = Promise.resolve()
  const reread = async () => void (hs = (await mock.call('local', 'settings.get', {})).host)
  const setHost = (patch: unknown) => mock.call('local', 'settings.setHost', { patch } as never).then(reread)
  function Host() {
    const [, bump] = useState(0)
    el = AgentBody({
      client: mock,
      h,
      a,
      hs,
      app: { limitMode: 'auto' },
      st: null,
      setHost: (p) => (saved = setHost(p).then(() => bump((n) => n + 1))),
      reloadSettings: () => (saved = reread().then(() => bump((n) => n + 1))),
      login: () => {},
      logout: () => {},
      recheck: () => {},
    })
    return <text>{a}</text>
  }
  const draw = async () => {
    const r = await testRender(<Host key={a} />, { width: 20, height: 2 })
    await settle(r, 30)
    return r
  }
  const find = (f: (e: any) => boolean) => all(el).find(f)
  const over = () => find((e) => e.type === Over)!.props
  const server = () => find((e) => e.type === Switch && e.props['aria-label'] === t('perm.codexServer'))
  let r = await draw()
  expect([over().own, over().inherited]).toEqual([false, t('usageLimit.mode.auto')])
  await act(async () => (over().onOwn(), await saved))
  await settle(r)
  expect([over().own, hs.agents?.codex?.limitMode]).toEqual([true, 'auto'])
  await act(async () => (find((e) => e.props.name === 'codex-usage-limit')!.props.onChange('manual'), await saved))
  await settle(r)
  expect(hs.agents?.codex?.limitMode).toBe('manual')
  await act(async () => (over().onInherit(), await saved))
  await settle(r)
  expect([over().own, hs.agents?.codex?.limitMode]).toEqual([false, undefined])
  await act(async () => {
    server()!.props.onChange({ target: { checked: true } })
    for (const end = Date.now() + 2000; !hs.permissions?.codexServer && Date.now() < end;) await Bun.sleep(5)
    await saved
  })
  await settle(r)
  expect([server()!.props.checked, hs.permissions?.codexServer]).toEqual([true, true])
  r.renderer.destroy()
  a = 'claude'
  r = await draw()
  expect(server()).toBeUndefined()
  r.renderer.destroy()
})

// hostd refuses a delete of the vault's secret: Remove drops the agent's reference alone, its reloads run.
test("a key from the vault: Remove on an agent's drops its reference only; TypeSafe's has no Remove", async () => {
  const mock = createMockClient(),
    h = mock.hosts()[0]!,
    sent: unknown[] = []
  await mock.call(h.name, 'vault.secrets', { values: { CLAUDE_API_KEY: 'v', [TYPESAFE_KEY]: 'v' } })
  const st = await mock.call(h.name, 'host.status', {})
  const client = {
    call: (host: string, m: string, p: never) => (
      m === 'secret.delete' && sent.push(m),
      mock.call(host, m as never, p)
    ),
  } as never
  let el: ReactNode,
    rechecks = 0
  const body = (on: boolean) => {
    function Host() {
      el = on
        ? AgentBody({
            client,
            h,
            a: 'claude',
            hs: { agents: { claude: { env: { ANTHROPIC_API_KEY: '${secret:CLAUDE_API_KEY}' } } } },
            app: {},
            st,
            setHost: async (p) => void sent.push(p),
            reloadSettings: () => {},
            login: () => {},
            logout: () => {},
            recheck: () => void rechecks++,
          })
        : rowAndBody(client, h as never)
      return <text>page</text>
    }
    return Host
  }
  // the page's key row, as it shows
  const row = async (on: boolean) => {
    const Page = body(on)
    const r = await testRender(<Page />, { width: 20, height: 2 })
    await settle(r, 30)
    const field = all(el).find((e) => typeof e.type === 'function' && e.type.name === 'KeyField')!
    let shown: ReactNode
    function Key() {
      shown = (field.type as (p: unknown) => ReactNode)(field.props)
      return <text>key</text>
    }
    const k = await testRender(<Key />, { width: 20, height: 2 })
    await settle(k)
    const remove = all(shown).find((e) => e.type === 'button' && e.props.children === t('common.remove'))
    return { remove, field, end: () => (k.renderer.destroy(), r.renderer.destroy()) }
  }
  const key = await row(true)
  await act(async () => {
    key.remove!.props.onClick()
    await Bun.sleep(30) // the secrets' reload lands here
  })
  expect(sent).toEqual([{ agents: { claude: { env: { ANTHROPIC_API_KEY: null } } } }])
  expect(rechecks).toBe(1)
  // a provider's Disconnect saves null by the same path
  await act(async () => void expect(await key.field.props.save(null, false)).toBe(true))
  expect([sent.includes('secret.delete'), rechecks]).toEqual([false, 2])
  key.end()
  const ts = await row(false)
  expect([ts.field.props.name, ts.remove]).toEqual([TYPESAFE_KEY, undefined])
  ts.end()
})
