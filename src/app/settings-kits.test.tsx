/** @jsxImportSource react */
import { expect, test } from 'bun:test'

import { testRender } from '@opentui/react/test-utils'
import { act, type ReactElement, type ReactNode } from 'react'

import {
  draftOf,
  draftParts,
  type KitDraft,
  removePart,
  saveDraft,
  setCmd,
  toggleHostSkill,
  toggleMarketSkill,
  togglePlugin,
} from '../client/kit-edit.ts'
import { state } from '../client/store.ts'
import { t } from '../i18n/index.ts'
import { asGroupId } from '../ids.ts'
import type { HostKit, LibraryKit } from '../protocol.ts'
import { all, label, settle } from './factory-harness.tsx'
import { ChipFold } from './settings-kit.tsx'
import { KitsPage } from './settings-kits.tsx'
import { List, ListRow } from './ui/list.tsx'
import { Toggles } from './ui/menu.tsx'

const G = asGroupId('00000000-0000-4000-8000-000000000000')
const GL = { main: G, groups: { [G]: { name: 'Main', env: {}, mcp: {}, at: 1 } } } // group.list

const kit: LibraryKit = {
  name: 'vk-base',
  version: 'abcd'.repeat(16),
  exec: '',
  agents: ['claude'],
  secrets: [],
  parts: { skills: 1, agents: 0, commands: 0, instructions: 0 },
  groups: [G],
}
const conflict = {
  path: '/h/.claude/agents/r.md',
  reason: 'edited' as const,
  disk: 'a'.repeat(64),
  kit: 'b'.repeat(64),
}
const onVps: HostKit = {
  ...kit,
  files: 1,
  conflicts: [conflict],
  shared: [],
  skipped: [],
  missingSecrets: [],
  instructions: false,
  at: 1,
  tools: [],
}

test('Kits: a conflict resolves with the sha256s shown; its group turned off takes the kit off its hosts', async () => {
  state.hosts = ['local', 'vps'].map((name) => ({ name, connected: true, projects: [], workspaces: [], sessions: [] }))
  const sent: unknown[][] = []
  const client = {
    call: async (host: string, m: string, p: unknown) => {
      if (m === 'kit.list') return { dir: '/u/.duckdock/kits', kits: [kit] }
      if (m === 'kit.status') return { kits: host === 'vps' ? [onVps] : [] }
      if (m === 'library.state') return { id: host }
      if (m === 'group.list') return GL
      sent.push([host, m, p])
      return {}
    },
    on: () => () => {},
  } as never
  let el: ReactNode
  function Host() {
    el = KitsPage({ client, toHub: () => {} })
    return <text>page</text>
  }
  const r = await testRender(<Host />, { width: 20, height: 2 })
  const find = (f: (e: ReactElement<any>) => boolean) => all(el).find(f)!
  await settle(r)
  // The row's one action: a host's conflict opens the kit to resolve it.
  await act(async () => find((e) => e.type === 'button' && label(e) === t('kits.resolveRow')).props.onClick())
  await settle(r)
  await act(async () => find((e) => e.type === 'button' && label(e) === t('kits.keep')).props.onClick())
  expect(sent).toEqual([
    [
      'vps',
      'kit.resolve',
      { name: 'vk-base', path: conflict.path, take: 'keep', disk: conflict.disk, kit: conflict.kit },
    ],
  ])
  sent.length = 0
  await act(async () =>
    find((e) => e.type === Toggles && e.props.label === t('settings.page.groups')).props.onChange(G),
  )
  expect(sent).toEqual([['local', 'kit.assign', { name: 'vk-base', groups: [] }]])
  r.renderer.destroy() // mounted, it reads the hosts of the tests after it with its own client
})

// A kit's hosts are a list: one action in a row's slot. A host without the kit places it there and has no body; a host
// with a conflict opens on it with no action, its body ends with Remove. The body puts a failed tool with its cause
// first, then the files another kit puts, then the installed tools as one line (the human, 2026-11-30).
test('Kits: a host row has one action; a placed one is removed from its open body', async () => {
  state.hosts = ['local', 'vps', 'box', 'far'].map((name) => ({
    name,
    connected: name === 'local' || name === 'vps',
    projects: [],
    workspaces: [],
    sessions: [],
  }))
  const why = 'exit 243: npm error code EACCES: permission denied'
  const placed: HostKit = {
    ...onVps,
    shared: [{ kit: 'other', files: 3 }],
    tools: [
      { kind: 'pkg', name: 'git', state: 'ok' },
      { kind: 'npm', name: 'pyright', state: 'failed', why },
      { kind: 'plugin', name: 'p@m', agent: 'claude', state: 'ok' },
    ],
  }
  const client = {
    call: async (host: string, m: string) =>
      m === 'kit.list'
        ? { dir: '/k', kits: [kit] }
        : m === 'kit.status'
          ? { kits: host === 'vps' || host === 'box' ? [placed] : [] }
          : m === 'group.list'
            ? GL
            : {},
    on: () => () => {},
  } as never
  let el: ReactNode
  function Host() {
    el = KitsPage({ client, toHub: () => {} })
    return <text>page</text>
  }
  const r = await testRender(<Host />, { width: 20, height: 2 })
  await act(async () => {
    await Bun.sleep(20)
    await r.renderOnce()
  })
  const row = (id: string) => all(el).find((e) => e.type === ListRow && e.props.id === id)!.props
  expect(row('local').body).toBeUndefined()
  expect(row('vps').action).toBeUndefined()
  const text = (n: ReactNode): string =>
    typeof n === 'string' || typeof n === 'number'
      ? String(n)
      : Array.isArray(n)
        ? n.map(text).join('')
        : n && typeof n === 'object' && 'props' in n
          ? typeof (n as ReactElement<any>).type === 'function'
            ? text(((n as ReactElement<any>).type as (p: unknown) => ReactNode)((n as ReactElement<any>).props))
            : text((n as ReactElement<any>).props.children)
          : ''
  const shown = text(row('vps').body)
  const at = (s: string) => shown.indexOf(s)
  expect(at('pyright')).toBeGreaterThan(-1)
  expect(at(why)).toBeGreaterThan(at('pyright'))
  expect(at('other already puts 3 files here')).toBeGreaterThan(at(why))
  expect(at('Installed: 1 program, 1 plugin')).toBeGreaterThan(at('other already puts 3 files here'))
  expect(all(el).find((e) => e.type === List && e.props.className === 'kit-host-list')!.props.open).toBe('vps')
  // Off line, the kit there or not: its row says so.
  const st = (id: string) => all(row(id).cells[2]).find((e) => e.props.word)?.props.word ?? row(id).cells[2].props.word
  expect(st('far')).toBe(t('kits.state.off'))
  expect(st('box')).toBe(t('kits.state.off'))
  r.renderer.destroy()
})

// A tool's question on a host (kitAsk): the open row shows its last lines and the choices of its last line; a choice
// goes to kit.answer for install.sh (no tool).
test('Kits: a question opens its host row; Yes sends its answer', async () => {
  state.hosts = ['local', 'ask-box'].map((name) => ({
    name,
    connected: true,
    projects: [],
    workspaces: [],
    sessions: [],
  }))
  const sent: unknown[][] = []
  const text = 'Reading package lists... Done\nDo you want to continue? [Y/n] '
  const asks: HostKit = {
    ...onVps,
    conflicts: [],
    script: { state: 'asks', at: 1, step: 'codegraph', ask: { text, at: 2 } },
  }
  const client = {
    call: async (host: string, m: string, p: unknown) => {
      if (m === 'kit.list') return { dir: '/k', kits: [kit] }
      if (m === 'kit.status') return { kits: host === 'ask-box' ? [asks] : [] }
      if (m === 'library.state') return { id: host }
      if (m === 'group.list') return GL
      sent.push([host, m, p])
      return {}
    },
    on: () => () => {},
  } as never
  let el: ReactNode
  function Host() {
    el = KitsPage({ client, toHub: () => {} })
    return <text>page</text>
  }
  const r = await testRender(<Host />, { width: 20, height: 2 })
  await act(async () => {
    await Bun.sleep(20)
    await r.renderOnce()
  })
  expect(all(el).find((e) => e.type === List && e.props.className === 'kit-host-list')!.props.open).toBe('ask-box')
  const body = all(all(el).find((e) => e.type === ListRow && e.props.id === 'ask-box')!.props.body)
  const ask = body.find((e) => e.props?.q)!
  expect(ask.props.q.name).toBe('codegraph')
  await act(async () => ask.props.send('Y'))
  expect(sent).toEqual([['ask-box', 'kit.answer', { name: 'vk-base', at: 2, text: 'Y' }]])
  r.renderer.destroy()
})

// A kit of an older build: its tools are in an install.sh that duckdock made. A title alone leaves it as it is; a
// tool's change moves them all into kit.toml. One written by hand stays beside the items.
test('Edit: changed tools take an install.sh that duckdock made into kit.toml, and keep one written by hand', async () => {
  const commands = { rtk: { setup: 'rtk init -g --auto-patch </dev/null' }, uv: { install: 'my-uv' } }
  const show = {
    version: kit.version,
    files: ['install.sh', 'kit.toml'].map((path) => ({ path, size: 1 })),
    mcp: [],
    tools: [],
    manifest: { tools: { pkg: [{ name: 'curl' }, { name: 'jq' }] }, commands },
  }
  const k = { ...kit, agents: ['claude' as const] }
  const edit = async (install: string, change: (d: KitDraft) => KitDraft) => {
    let sent: unknown
    const call = async (_: string, __: string, p: unknown) => ((sent = p), k)
    await saveDraft(call as never, 'local', k, show, change(draftOf(k, show, 'local', install)))
    return sent
  }
  const made = '# duckdock setup kit: made by duckdock\n# installs: uv rtk\n'
  const base = { name: kit.name, base: kit.version }
  expect(await edit(made, (d) => ({ ...d, title: 'База' }))).toEqual({ ...base, title: 'База' })
  expect(await edit(made, (d) => ({ ...d, items: [...d.items, 'fd'] }))).toEqual({
    ...base,
    drop: ['install.sh'],
    tools: { items: ['uv', 'fd', 'jq', 'rtk'] },
    commands,
  })
  expect(await edit('echo mine', (d) => ({ ...d, items: [...d.items, 'uv'] }))).toEqual({
    ...base,
    tools: { items: ['curl', 'uv', 'jq'] },
    commands: {},
  })
})

// The library folder sits in the folded Advanced: a failed move opens it, so its error is never hidden.
test('Kits: a failed library move opens Advanced with its error', async () => {
  state.hosts = [{ name: 'local', connected: true, projects: [], workspaces: [], sessions: [] }]
  const client = {
    call: async (_: string, m: string) => {
      if (m === 'kit.list') return { dir: '/k', kits: [kit] }
      if (m === 'group.list') return GL
      if (m === 'settings.setHost') throw new Error('the folder holds a library')
      return {}
    },
    on: () => () => {},
  } as never
  let el: ReactNode
  function Host() {
    el = KitsPage({ client, toHub: () => {} })
    return <text>page</text>
  }
  const r = await testRender(<Host />, { width: 20, height: 2 })
  await settle(r)
  const fold = () => all(el).find((e) => e.type === ChipFold)!.props
  expect(fold().fold[0]).toBe(false)
  await act(async () =>
    all(el)
      .find((e) => e.props?.name === 'kitsDir')!
      .props.onChange({ target: { value: '/x' } }),
  )
  await act(async () =>
    all(el)
      .find((e) => e.type === 'button' && label(e) === t('kits.dirGo'))!
      .props.onClick(),
  )
  await settle(r)
  expect(fold().fold[0]).toBe(true)
  expect(all(fold().children).some((e) => e.props?.e === 'the folder holds a library')).toBe(true)
  r.renderer.destroy()
})

// The one editor's save, by case: each change of the draft goes into one kit.edit from the version shown (a part
// removed and a title, a tool as [tools] beside the kit's own bin, a plugin by reference with its source), and the
// market and host skills as one capture on the reading host, relayed as the edit's merge.
test('Edit: each change of the draft goes into one kit.edit from the version shown', async () => {
  state.hosts = [{ name: 'local', connected: true, projects: [], workspaces: [], sessions: [] }]
  const rg = { name: 'rg', url: 'https://example.com/rg.tar.gz', sha256: { 'linux-x64': '0'.repeat(64) } }
  const show = {
    version: kit.version,
    files: ['agents/r.md', 'kit.toml', 'skills/x/SKILL.md'].map((path) => ({ path, size: 1 })),
    mcp: [],
    tools: ['rg'],
    manifest: { tools: { bin: [rg] } },
  }
  const mp = { name: 'claude-plugins-official', source: 'anthropics/claude-plugins-official' }
  const base = { name: 'vk-base', base: kit.version }
  const { KitEdit } = await import('./kit-new.tsx')
  const { KitEditor } = await import('./kit-editor.tsx')
  const cases: [string, (d: KitDraft) => KitDraft, unknown[][]][] = [
    [
      'a part removed and a title',
      (d) =>
        removePart(
          { ...d, title: 'База' },
          draftParts(d, show).parts.find((x) => x.name === 'r')!,
        ),
      [['local', 'kit.edit', { ...base, title: 'База', drop: ['agents/r.md'] }]],
    ],
    [
      'a tool ticked: [tools] keeps the bin, adds the item',
      (d) => ({ ...d, items: [...d.items, 'jq'] }),
      [['local', 'kit.edit', { ...base, tools: { bin: [rg], items: ['jq'] }, commands: {} }]],
    ],
    [
      "a tool's install changed: its line in [commands]",
      (d) => setCmd({ ...d, items: [...d.items, 'jq'] }, 'jq', 'install', 'brew install jq'),
      [
        [
          'local',
          'kit.edit',
          { ...base, tools: { bin: [rg], items: ['jq'] }, commands: { jq: { install: 'brew install jq' } } },
        ],
      ],
    ],
    [
      "codegraph ticked: its setup for the kit's agents in [commands]",
      (d) => ({ ...d, items: [...d.items, 'codegraph'] }),
      [
        [
          'local',
          'kit.edit',
          {
            ...base,
            tools: { bin: [rg], items: ['codegraph'] },
            commands: { codegraph: { setup: 'codegraph install --yes --target claude' } },
          },
        ],
      ],
    ],
    [
      'a plugin ticked: by reference, its source with it',
      (d) => togglePlugin(d, 'claude', mp, 'superpowers'),
      [
        [
          'local',
          'kit.edit',
          {
            ...base,
            plugins: [{ agent: 'claude', name: 'superpowers', ...{ marketplace: mp.name, source: mp.source } }],
          },
        ],
      ],
    ],
    [
      "a plugin's skill and a host's skill: files, one capture on the reading host",
      (d) => toggleHostSkill(toggleMarketSkill(d, 'claude', mp, 'superpowers', 'brainstorming'), 'claude', 'review'),
      [
        [
          'local',
          'kit.capture',
          {
            agent: 'claude',
            name: 'vk-base',
            skills: ['review'],
            subagents: [],
            commands: [],
            mcp: [],
            market: [{ marketplace: mp.name, source: mp.source, plugin: 'superpowers', skills: ['brainstorming'] }],
          },
        ],
        ['local', 'kit.edit', { ...base, merge: ['up'] }],
      ],
    ],
    [
      "a ticked plugin's skill goes with the plugin, not as a file",
      (d) =>
        togglePlugin(toggleMarketSkill(d, 'claude', mp, 'superpowers', 'brainstorming'), 'claude', mp, 'superpowers'),
      [
        [
          'local',
          'kit.edit',
          {
            ...base,
            plugins: [{ agent: 'claude', name: 'superpowers', ...{ marketplace: mp.name, source: mp.source } }],
          },
        ],
      ],
    ],
  ]
  for (const [name, change, want] of cases) {
    const sent: unknown[][] = []
    const client = {
      call: async (host: string, m: string, p: unknown) => {
        if (m === 'kit.show') return show
        if (m === 'blob.read') return { data: 'AAAA', eof: true }
        if (m === 'blob.write') return { token: 'up' }
        if (m === 'kit.capturable') return { dir: '~/.claude', skills: [], agents: [], commands: [], mcp: [] }
        if (m === 'group.list') return GL
        sent.push([host, m, p])
        return m === 'kit.capture' ? { token: 'cap' } : kit
      },
      setupKit: async () => ({ toml: '' }),
    } as never
    let el: ReactNode
    function Host() {
      el = KitEdit({ client, src: 'local', kit, lib: [kit], close: () => {}, done: () => {} })
      return <text>page</text>
    }
    const r = await testRender(<Host />, { width: 20, height: 2 })
    await settle(r)
    await act(async () =>
      all(el)
        .find((e) => e.type === KitEditor)!
        .props.set(change),
    )
    await settle(r)
    await act(async () =>
      all(el)
        .find((e) => e.type === 'button' && label(e) === t('kits.save'))!
        .props.onClick(),
    )
    await settle(r)
    expect([name, sent]).toEqual([name, want])
    r.renderer.destroy()
  }
})
