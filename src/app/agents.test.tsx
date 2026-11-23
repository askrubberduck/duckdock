/** @jsxImportSource react */
import { expect, test } from 'bun:test'

import { testRender } from '@opentui/react/test-utils'
import { act, type ReactNode } from 'react'

import { createMockClient } from '../client/mock.ts'
import { t } from '../i18n/index.ts'
import { TYPESAFE_KEY } from '../protocol.ts'
import { AgentBody, HostsTable, TypeSafe } from './agents.tsx'
import { all, html } from './factory-harness.tsx'
import { Chip } from './ui/menu.tsx'

// The TypeSafe tab: its chip no key, then key set once the key is saved as the host secret; model and URL saved to HostSettings.typesafe.
test('TypeSafe tab: key set by secret.set, model and base URL by setHost typesafe', async () => {
  const mock = createMockClient(),
    patches: unknown[] = []
  const client = { call: mock.call } as never,
    h = { name: 'local', connected: true } as never
  let el: ReactNode
  function Host() {
    el = TypeSafe({ client, h, hs: {}, setHost: async (p) => void patches.push(p) })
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
  const chip = () => find((e) => String(e.props.className).startsWith('badge')).props.children
  expect([chip(), all(el).some((e) => e.props.children === 'jev-latest')]).toEqual([t('agents.chip.noKey'), true])
  await act(async () => void (await find((e) => e.props.name === TYPESAFE_KEY).props.save('sk-1', true)))
  await settle()
  expect(chip()).toBe(t('agents.chip.keySet'))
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
test('TypeSafe tab: a failed typesafe.models keeps the text field and shows the error', async () => {
  const mock = createMockClient()
  await mock.call('local', 'secret.set', { name: TYPESAFE_KEY, value: 'k' }) // no key, no listing asked
  const client = {
      call: (host: string, m: string, p: never) =>
        m === 'typesafe.models' ? Promise.resolve({ models: [], error: 'HTTP 403' }) : mock.call(host, m as never, p),
    } as never,
    h = { name: 'local', connected: true } as never
  let el: ReactNode
  function Host() {
    el = TypeSafe({ client, h, hs: { typesafe: { model: 'jev-9' } }, setHost: async () => {} })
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

// An agent's hosts table: one row per host, connected or not, from the page's statuses. A host missing claude offers
// Install and Refresh; a signed-in one shows its email, the CLI's rows in the tooltip, and Log out only in its menu; a
// failed status shows its error; an offline row has no actions.
test('hosts table: a row per host; Install where missing, the error where failed, no actions offline', () => {
  const hosts = [
    { name: 'local', connected: true },
    { name: 'box1', connected: false },
    { name: 'box2', connected: true },
    { name: 'box3', connected: true },
  ] as never[]
  const st = { tools: {}, agents: { claude: { auth: 'missing' } }, gh: {} } as never
  const ok = {
    tools: { claude: { version: '2.1.0' } },
    agents: {
      claude: {
        auth: 'ok',
        detail: 'claude.ai (max)',
        info: [
          ['provider', 'firstParty'],
          ['email', 'a@b.c'],
        ],
      },
    },
    gh: {},
  } as never
  const out = html(
    <HostsTable
      id="claude"
      hosts={hosts}
      sts={{ local: { st, err: '' }, box2: { st: null, err: 'ssh: timeout' }, box3: { st: ok, err: '' } }}
      recheck={() => {}}
      login={() => {}}
      logout={() => {}}
      install={() => {}}
    />,
  )
  const rows = [...out.matchAll(/<tr[^>]*data-host="([^"]+)"[^>]*>(.*?)<\/tr>/gs)].map((m) => [m[1], m[2]!])
  expect(rows.map(([n]) => n)).toEqual(['local', 'box1', 'box2', 'box3'])
  const [local, box1, box2, box3] = rows.map(([, r]) => r!)
  expect(local).toContain(t('install.tip', { tool: 'claude', host: 'local' }))
  expect(local).toContain(t('common.refresh'))
  expect(box3).toContain(`>a@b.c</td>`)
  expect(box3).toContain(`${t('agents.info.provider')}: firstParty`)
  expect(box3).not.toContain(t('agents.logout'))
  expect(out).toContain('<tr class="off" data-host="box1">')
  expect(box1).not.toContain('<button')
  expect(box1).toContain(t('agents.offline', { host: 'box1' }))
  expect(box2).toContain('ssh: timeout')
  expect(box2).not.toContain(t('common.loading'))
})

// opencode's sign-in is its providers alone: no CLI-login card to pick, which would drop their keys. A key saved there
// asks the host's status again, so its row stops saying "not signed in".
test('opencode sign-in: providers without the CLI card; a key save rechecks the host', async () => {
  const mock = createMockClient(),
    patches: unknown[] = []
  let rechecks = 0
  const client = { call: mock.call } as never,
    h = { name: 'local', connected: true } as never
  let el: ReactNode
  function Host() {
    el = AgentBody({
      client,
      h,
      a: 'opencode',
      hs: {},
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
