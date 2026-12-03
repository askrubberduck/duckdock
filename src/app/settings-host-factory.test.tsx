/** @jsxImportSource react */
import { expect, test } from 'bun:test'

import { testRender } from '@opentui/react/test-utils'
import { act, type ReactElement, type ReactNode } from 'react'

import { t } from '../i18n/index.ts'
import { all, html, label, settle } from './factory-harness.tsx'
import { ModelMenu } from './models.tsx'
import { FactoryPage } from './settings-host-factory.tsx'
import { IconButton, Switch } from './ui/ui.tsx'

const view = {
  host: {
    factory: { maxTurns: 40, reviewers: { pool: [{ agent: 'codex' }, { agent: 'claude', model: 'opus' }] } },
    roles: { architect: { agent: 'claude', brief: 'owns hostd' } },
  },
  local: { factory: { maxUsd: 12 }, roles: { qa: { agent: 'claude', brief: 'tests' } } },
  file: { factory: { stallTurns: 6 } },
  from: {
    'factory.maxTurns': 'host',
    'factory.maxUsd': 'local',
    'factory.stallTurns': 'file',
    'factory.reviewers.pool': 'host',
    'roles.architect': 'host',
    'roles.qa': 'local',
  },
  effective: { factory: { maxTurns: 40, maxUsd: 12, stallTurns: 6 } },
  trust: { state: 'trusted' },
  source: 'file',
}
const h = {
  name: 'local',
  connected: true,
  projects: [{ id: 'p1', name: 'duck', path: '/r/duck', trustMode: 'ask', trustColor: 'green' }],
  workspaces: [],
  sessions: [],
}

test('host Factory page: chips per layer; edits, ↺, the pool, roles and Resume each write their one call', async () => {
  const calls: [string, unknown][] = []
  const client = {
    call: async (_: string, m: string, p: unknown) => (
      calls.push([m, p]),
      m === 'settings.get'
        ? view
        : m === 'factory.list'
          ? {
              items: [],
              providers: [{ key: 'codex:a', agent: 'codex', account: 'a', until: 0, reason: 'x', waits: 1 }],
            }
          : {}
    ),
    on: () => () => {},
  } as never
  let el: ReactNode
  function Host() {
    el = FactoryPage({ client, h: h as never, init: 'p1' })
    return <text>page</text>
  }
  const r = await testRender(<Host />, { width: 20, height: 2 })
  const find = (f: (e: ReactElement<any>) => boolean, scope: ReactNode = el) => all(scope).find(f)!
  const row = (k: string) => find((e) => e.props['data-row'] === k)
  const btn = (scope: ReactNode, text: string) =>
    find((e) => (e.type === 'button' && label(e) === text) || (e.type === IconButton && e.props.label === text), scope)
  const sent = async (f: () => void) => {
    calls.length = 0
    await act(async () => f())
    await settle(r)
    return calls.filter(([m]) => m.startsWith('settings.set') || m === 'factory.providerResume')
  }
  await settle(r)
  expect(calls[0]).toEqual(['settings.get', { project: 'p1' }])

  expect(['maxUsd', 'maxTurns', 'stallTurns', 'retries'].map((k) => row(k).props['data-from'])).toEqual([
    'local',
    'host',
    'file',
    'default',
  ])
  expect(html(row('stallTurns'))).toContain(t('factorySettings.editFile'))
  expect(all(row('stallTurns')).filter((e) => e.type === 'input').length).toBe(1) // the host's; the file's is read-only

  // no layer merges: the merge rows are text with the reason, no editor
  for (const k of ['merge.signoff@project', 'merge.admin@project']) {
    expect(html(row(k))).toContain(t('factorySettings.mergeOff'))
    expect(all(row(k)).some((e) => e.type === Switch || e.type === 'select' || e.type === 'button')).toBe(false)
  }

  expect(await sent(() => btn(row('maxUsd'), t('factorySettings.reset')).props.onClick())).toEqual([
    ['settings.setLocal', { project: 'p1', patch: { factory: { maxUsd: null } } }],
  ])
  const hostIn = find((e) => e.type === 'input' && e.props['aria-label']?.endsWith('host'), row('maxTurns'))
  expect(await sent(() => hostIn.props.onBlur({ currentTarget: { value: '50' } }))).toEqual([
    ['settings.setHost', { patch: { factory: { maxTurns: 50 } } }],
  ])
  const [, onHere] = all(row('on')).filter((e) => e.type === Switch) // host, project
  expect(onHere!.props.checked).toBe(true)
  expect(await sent(() => onHere!.props.onChange({ target: { checked: false } }))).toEqual([
    ['settings.setLocal', { project: 'p1', patch: { factory: { on: false } } }],
  ])

  const codex = find((e) => e.props['data-entry'] === 'codex')
  expect(find((e) => e.props['data-provider'] === 'codex:a', codex)).toBeDefined() // out: its Resume on its entry
  expect(await sent(() => btn(codex, t('factorySettings.pool.down')).props.onClick())).toEqual([
    [
      'settings.setLocal',
      {
        project: 'p1',
        patch: { factory: { reviewers: { pool: [{ agent: 'claude', model: 'opus' }, { agent: 'codex' }] } } },
      },
    ],
  ])
  expect(await sent(() => btn(codex, t('factory.providerResume')).props.onClick())).toEqual([
    ['factory.providerResume', { key: 'codex:a' }],
  ])

  // Every agent pick is the chat's ModelMenu, its value one AgentConfig: a pool entry's, the add row's, the builder's.
  const menu = (note: string, scope: ReactNode = el) =>
    find((e) => e.type === ModelMenu && e.props.note === note, scope)
  expect(
    await sent(() => menu(`2 · ${t('factorySettings.pool.model')}`).props.set({ agent: 'claude', model: '' })),
  ).toEqual([
    [
      'settings.setLocal',
      { project: 'p1', patch: { factory: { reviewers: { pool: [{ agent: 'codex' }, { agent: 'claude' }] } } } },
    ],
  ])
  await act(async () => menu(t('factorySettings.pool.model')).props.set({ agent: 'codex', model: 'gpt-5', fast: true }))
  await settle(r)
  expect(await sent(() => btn(el, t('factorySettings.pool.add')).props.onClick())).toEqual([
    [
      'settings.setLocal',
      {
        project: 'p1',
        patch: {
          factory: {
            reviewers: {
              pool: [
                { agent: 'codex' },
                { agent: 'claude', model: 'opus' },
                { agent: 'codex', model: 'gpt-5', fast: true },
              ],
            },
          },
        },
      },
    ],
  ])
  const [hostBuilder] = all(row('builder')).filter((e) => e.type === ModelMenu)
  expect(hostBuilder!.props.value).toEqual({ agent: 'claude', model: '' })
  // whole: agent, model, effort and fast in one value (settings.ts merge replaces it)
  expect(
    await sent(() => hostBuilder!.props.set({ agent: 'claude', model: 'sonnet', effort: 'high', fast: true })),
  ).toEqual([
    [
      'settings.setHost',
      { patch: { factory: { builder: { agent: 'claude', model: 'sonnet', effort: 'high', fast: true } } } },
    ],
  ])

  // A gate: claude's models only, Off and TypeSafe above them. Off writes false in the project and on the host (over the
  // layers under it); only the app layer's off removes it.
  const [hostDecide, hereDecide] = all(row('decide.model')).filter((e) => e.type === ModelMenu)
  expect(hereDecide!.props.agents).toEqual(['claude'])
  const head = (m: ReactElement<any>, id: string) => m.props.head.find((x: { id: string }) => x.id === id)
  expect(await sent(() => head(hereDecide!, 'off').pick())).toEqual([
    ['settings.setLocal', { project: 'p1', patch: { factory: { decide: { model: false } } } }],
  ])
  expect(await sent(() => head(hostDecide!, 'off').pick())).toEqual([
    ['settings.setHost', { patch: { factory: { decide: { model: false } } } }],
  ])
  expect(await sent(() => head(hereDecide!, 'typesafe').pick())).toEqual([
    ['settings.setLocal', { project: 'p1', patch: { factory: { decide: { model: { agent: 'typesafe' } } } } }],
  ])
  expect(await sent(() => hereDecide!.props.set({ agent: 'claude', model: 'haiku', fast: true }))).toEqual([
    [
      'settings.setLocal',
      { project: 'p1', patch: { factory: { decide: { model: { agent: 'claude', model: 'haiku', fast: true } } } } },
    ],
  ])

  const input = (name: string) => find((e) => e.type === 'input' && e.props['aria-label'] === name)
  await act(async () => input(t('factorySettings.role.name')).props.onChange({ target: { value: 'sec' } }))
  await settle(r)
  await act(async () => input(t('factorySettings.role.brief')).props.onChange({ target: { value: 'auth' } }))
  await settle(r)
  expect(await sent(() => btn(el, t('factorySettings.role.add')).props.onClick())).toEqual([
    ['settings.setLocal', { project: 'p1', patch: { roles: { sec: { agent: 'claude', brief: 'auth' } } } }],
  ])
  const qa = find((e) => e.props['data-role'] === 'qa')
  expect(await sent(() => btn(qa, t('factorySettings.role.remove')).props.onClick())).toEqual([
    ['settings.setLocal', { project: 'p1', patch: { roles: { qa: null } } }],
  ])
  r.renderer.destroy()
})

test('a merge row of the local layer says, by its reset, that the reset turns automatic merging off', async () => {
  const merging = { on: true, merge: { signoff: 'always' } }
  const v = {
    host: {},
    local: { factory: merging },
    from: { 'factory.merge': 'local', 'factory.merge.signoff': 'local' },
    effective: { factory: merging },
    source: null,
  }
  let el: ReactNode
  function Host() {
    const client = {
      call: async (_: string, m: string) => (m === 'settings.get' ? v : {}),
      on: () => () => {},
    } as never
    el = FactoryPage({ client, h: { ...h, name: 'merging' } as never, init: 'p1' })
    return <text>page</text>
  }
  const r = await testRender(<Host />, { width: 20, height: 2 })
  await settle(r)
  const row = (k: string) => all(el).find((e) => e.props['data-row'] === k)
  expect(html(row('merge.signoff@project'))).toContain(t('factorySettings.resetStops'))
  expect(html(row('merge.signoff@project'))).toContain(t('factorySettings.reset'))
  expect(html(row('merge.admin@project'))).not.toContain(t('factorySettings.resetStops'))
  r.renderer.destroy()
})
