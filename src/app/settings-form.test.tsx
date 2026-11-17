import { expect, test } from 'bun:test'

import { testRender } from '@opentui/react/test-utils'
import { act, isValidElement, useState, type ReactElement, type ReactNode } from 'react'

import { createMockClient, mockTickets } from '../client/mock.ts'
import { state } from '../client/store.ts'
import { t } from '../i18n/index.ts'
import type { DockSettings } from '../protocol.ts'
import { setLinks } from './models.tsx'
import { host, text } from './phone-harness.tsx'
import { VIEW_PRESETS } from './settings-factory.tsx'
import { ConnectionPage } from './settings-host.tsx'
import { Ctx } from './settings-kit.tsx'
import { LocalForm, ProjectPage, type Sub } from './settings-project.tsx'
import { Settings } from './settings.tsx'
import { Tab } from './ui/ui.tsx'

function all(n: ReactNode, out: ReactElement<any>[] = []): ReactElement<any>[] {
  if (Array.isArray(n)) n.forEach((x) => all(x, out))
  else if (isValidElement(n)) (out.push(n as ReactElement<any>), all((n as ReactElement<any>).props.children, out))
  return out
}

// As factory.test: the form's hooks in OpenTUI's test renderer, its tree read without a DOM.
test("a save on the project page leaves the local [factory] and [roles] alone: the host's Factory page owns them", async () => {
  setLinks({ labs: ['factory'] })
  let el: ReactNode,
    saved: unknown,
    opened = 0,
    sub: Sub = 'factory',
    redraw = () => {}
  function Host() {
    const [, bump] = useState(0)
    redraw = () => bump((n) => n + 1)
    const s = { busy: false, ok: false, err: null, go() {} } as never
    el = LocalForm({
      sub,
      cur: { factory: { on: false, maxUsd: 5 }, roles: { qa: { agent: 'claude', brief: 'b' } } },
      save: (p) => void (saved = p),
      discard() {},
      s,
      host: 'local',
      toEnv() {},
      toFactory: () => void opened++,
      effective: {},
    })
    return <text>form</text>
  }
  const r = await testRender(<Host />, { width: 20, height: 2 })
  const settle = () =>
    act(async () => {
      await Bun.sleep(20)
      await r.renderOnce()
    })
  const find = (f: (e: ReactElement<any>) => boolean) => all(el).find(f)!
  await settle()
  all(find((e) => e.props.id === 'factory').props.head)
    .find((e) => e.props.children === t('factorySettings.open'))!
    .props.onClick()
  expect(opened).toBe(1)
  await act(async () => ((sub = 'scripts'), redraw())) // another sub-page of the same draft
  await settle()
  await act(async () =>
    find((e) => e.props.title === t('settings.project.setup')).props.children.props.onChange({
      target: { value: 'make dev' },
    }),
  )
  await settle()
  find((e) => e.props.discard !== undefined && e.props.save !== undefined).props.save()
  expect(saved).toEqual({ scripts: { setup: 'make dev' } })
  setLinks({ labs: [] })
})

test('Connection: an edit made while a save is out stays a draft once that save lands', async () => {
  const A = 'Host b\n  HostName h',
    B = 'Host b\n  HostName h\n  Compression yes'
  let saved = '',
    land = () => {}
  const client = {
    sshHost: async () => ({ raw: saved || A, own: true }),
    sshAliases: async () => [],
    sshKeys: () => new Promise(() => {}),
    setSshHost: (_: string, r: string) => new Promise<void>((ok) => (land = () => ((saved = r), ok()))),
  } as never
  let el: ReactNode
  function Host() {
    el = ConnectionPage({ client, host: 'b' })
    return <text>page</text>
  }
  const r = await testRender(<Host />, { width: 20, height: 2 })
  const settle = () =>
    act(async () => {
      await Bun.sleep(20)
      await r.renderOnce()
    })
  const form = () => all(el).find((e) => e.props.raw !== undefined && e.props.set)!.props
  const dirty = () => all(el).find((e) => e.props.label === t('host.saveReconnect'))!.props
  await settle()
  await act(async () => form().set('Host b\n  HostName h2'))
  await settle()
  await act(async () => dirty().save())
  await act(async () => form().set(B)) // typed while the save is out
  await settle()
  await act(async () => land())
  await settle()
  expect(form().raw).toBe(B)
  expect(dirty().on).toBe(true)
})

test("Views: the section only with its lab on; the file's read only, a preset added and saved as a local view, no $PORT blocks the save", async () => {
  let el: ReactNode,
    saved: unknown,
    redraw = () => {}
  const file = { serve: 'node s.mjs --port $PORT', prompt: 'p', at: ['gate'] },
    mine = { serve: 'python3 -m http.server $PORT', prompt: 'q' }
  function Host() {
    const [, bump] = useState(0)
    redraw = () => bump((n) => n + 1)
    const s = { busy: false, ok: false, err: null, go() {} } as never
    el = LocalForm({
      sub: 'misc',
      cur: { views: { mine } },
      save: (p) => void (saved = p),
      discard() {},
      s,
      host: 'local',
      toEnv() {},
      toFactory() {},
      effective: { views: { floorplan: file, mine } },
    })
    return <text>form</text>
  }
  const r = await testRender(<Host />, { width: 20, height: 2 })
  const settle = () =>
    act(async () => {
      await Bun.sleep(20)
      await r.renderOnce()
    })
  const sec = () => all(el).find((e) => e.props.file !== undefined && e.props.views)?.props
  const dirty = () => all(el).find((e) => e.props.discard && 'blocked' in e.props)!.props
  setLinks({ labs: [] })
  await settle()
  expect(sec()).toBeUndefined()
  await act(async () => (setLinks({ labs: ['views'] }), redraw()))
  await settle()
  expect(sec()!.file.map(([n]: [string]) => n)).toEqual(['floorplan'])
  expect(sec()!.views.map((v: { name: string }) => v.name)).toEqual(['mine'])
  await act(async () => sec()!.set([...sec()!.views, { name: 'graphify', ...VIEW_PRESETS.graphify }]))
  await settle()
  expect(dirty().blocked).toBeUndefined()
  dirty().save()
  expect(saved).toEqual({
    views: {
      graphify: {
        at: ['accept'],
        agent: 'claude',
        keep: 'graphify-out',
        serve: VIEW_PRESETS.graphify.serve,
        prompt: VIEW_PRESETS.graphify.prompt,
      },
    },
  })
  await act(async () => sec()!.set([{ ...sec()!.views[0], serve: 'python3 -m http.server 8000' }]))
  await settle()
  expect(dirty().blocked).toBe(t('settings.views.serveBad'))
  setLinks({ labs: [] })
})

test("the project's writing style: the host's by default; a pick saves it, the host's again drops it", async () => {
  let el: ReactNode, saved: unknown
  function Host() {
    const s = { busy: false, ok: false, err: null, go() {} } as never
    el = LocalForm({
      sub: 'misc',
      cur: {},
      save(p: unknown) {
        saved = p
      },
      discard() {},
      s,
      host: 'local',
      toEnv() {},
      toFactory() {},
      effective: {},
    } as never)
    return <text>form</text>
  }
  const r = await testRender(<Host />, { width: 20, height: 2 })
  const settle = () =>
    act(async () => {
      await Bun.sleep(20)
      await r.renderOnce()
    })
  const find = (f: (e: ReactElement<any>) => boolean) => all(el).find(f)!
  const seg = () => find((e) => e.props.name === 'style').props
  const dirty = () => find((e) => e.props.discard !== undefined && e.props.save !== undefined).props
  await settle()
  expect(seg().value).toBe('')
  expect(seg().options.map((o: { value: string }) => o.value)).toEqual(['', 'askrubberduck', 'none'])
  await act(async () => seg().onChange('none'))
  await settle()
  expect(dirty().on).toBe(true)
  dirty().save()
  expect(saved).toMatchObject({ style: 'none' })
  await act(async () => seg().onChange(''))
  await settle()
  expect(dirty().on).toBe(false)
})

test("the project's writing style: a saved one, set back to the host's, saves its removal", async () => {
  let el: ReactNode, saved: unknown
  function Host() {
    const s = { busy: false, ok: false, err: null, go() {} } as never
    el = LocalForm({
      sub: 'misc',
      cur: { style: 'none' },
      save(p: unknown) {
        saved = p
      },
      discard() {},
      s,
      host: 'local',
      toEnv() {},
      toFactory() {},
      effective: { style: 'none' },
    } as never)
    return <text>form</text>
  }
  const r = await testRender(<Host />, { width: 20, height: 2 })
  const settle = () =>
    act(async () => {
      await Bun.sleep(20)
      await r.renderOnce()
    })
  const find = (f: (e: ReactElement<any>) => boolean) => all(el).find(f)!
  await settle()
  expect(find((e) => e.props.name === 'style').props.value).toBe('none')
  await act(async () => find((e) => e.props.name === 'style').props.onChange(''))
  await settle()
  find((e) => e.props.discard !== undefined && e.props.save !== undefined).props.save()
  expect(saved).toMatchObject({ style: null })
})

test("settings' repositories: one row per origin across hosts, a folder its host's; a project's deep link opens its repo there", async () => {
  const mock = createMockClient()
  const was = state.hosts
  state.hosts = mock.hosts()
  try {
    const r = await host(() =>
      Settings({
        client: { call: mock.call } as never,
        tickets: mockTickets() as never,
        init: { tab: 'project', host: 'server-1', project: 'server-1/p5' },
        close() {},
        login() {},
        install() {},
        addHost() {},
        reconnect() {},
        openFile() {},
        fileItems: () => [],
      }),
    )
    const nav = r.find((e) => e.props.className?.startsWith?.('ghost nav-item') && e.key?.startsWith('r/'))
    expect(nav.map((e) => text(e.props.children))).toEqual([
      'demolocalserver-1',
      'notes · local',
      'legacylocal',
      'appserver-1',
    ])
    expect(nav.filter((e) => e.props['aria-current']).map((e) => e.key)).toEqual(['r/o:github.com/me/demo'])
    expect(text(r.find((e) => e.type === 'h2')[0]!.props.children)).toContain(t('settings.on', { host: 'server-1' }))
    expect(r.find((e) => e.type === Tab).map((e) => [text(e.props.children), e.props.on])).toEqual([
      ['local', false],
      ['server-1', true],
    ])
    r.done()
  } finally {
    state.hosts = was
  }
})

test("a repo's sub-pages: listed under the open repo only, Git by default; a deep link's sec opens the page that holds it", async () => {
  const mock = createMockClient()
  const was = state.hosts
  state.hosts = mock.hosts()
  const open = (sec?: string) =>
    host(() =>
      Settings({
        client: { call: mock.call } as never,
        tickets: mockTickets() as never,
        init: { tab: 'project', host: 'server-1', project: 'server-1/p5', sec },
        close() {},
        login() {},
        install() {},
        addHost() {},
        reconnect() {},
        openFile() {},
        fileItems: () => [],
      }),
    )
  const subs = (r: Awaited<ReturnType<typeof open>>) =>
    r
      .find((e) => e.props.className?.startsWith?.('ghost nav-item') && e.key?.startsWith('s/'))
      .map((e) => [e.key, !!e.props['aria-current']])
  try {
    const r = await open()
    expect(subs(r)).toEqual([
      ['s/git', true],
      ['s/env', false],
      ['s/scripts', false],
      ['s/actions', false],
      ['s/hosts', false],
      ['s/misc', false],
    ])
    r.done()
    const h = await open('trust')
    expect(subs(h).filter(([, on]) => on)).toEqual([['s/hosts', true]])
    expect(text(h.find((e) => e.type === 'h2')[0]!.props.children)).toContain(t('settings.repo.hosts'))
    h.done()
  } finally {
    state.hosts = was
  }
})

test("a dirty draft: another sub-page of the same copy keeps it and asks nothing; another host's copy asks first", async () => {
  const mock = createMockClient()
  const was = state.hosts
  state.hosts = mock.hosts()
  try {
    const r = await host(() =>
      Settings({
        client: { call: mock.call } as never,
        tickets: mockTickets() as never,
        init: { tab: 'project', host: 'server-1', project: 'server-1/p5', sec: 'scripts' },
        close() {},
        login() {},
        install() {},
        addHost() {},
        reconnect() {},
        openFile() {},
        fileItems: () => [],
      }),
    )
    const ctx = () => r.find((e) => e.props.value?.setDirty)[0]!.props.value
    const page = () => r.find((e) => e.type === ProjectPage)[0]!.props
    const form = () => r.find((e) => e.type === 'fieldset')[0]!.key
    await act(async () => ctx().setDirty(true))
    await r.settle()
    await act(async () => r.find((e) => e.key === 's/git')[0]!.props.onClick())
    await r.settle()
    expect([page().sub, page().host, form(), ctx().leaving]).toEqual(['git', 'server-1', 'server-1', false])
    await act(async () => r.find((e) => e.type === Tab && !e.props.on)[0]!.props.onClick())
    await r.settle()
    expect([page().sub, page().host, ctx().leaving]).toEqual(['git', 'server-1', true])
    r.done()
  } finally {
    state.hosts = was
  }
})

test("a repo's sub-page saves to its repository's layer (dock.set's repos); \"on this host only\" to the local one", async () => {
  let d: DockSettings = {}
  const mock = createMockClient(() => d),
    was = state.hosts
  state.hosts = mock.hosts()
  const p = state.hosts.find((h) => h.name === 'local')!.projects.find((x) => x.name === 'demo')!
  const sent: unknown[] = []
  let push = false // the hosts get the dock: off, a push that missed them
  const dock = async (patch: unknown) => (
    sent.push(patch),
    (d = patch as DockSettings),
    push && (await mock.dockChanged!()),
    d
  )
  // The page's hooks under a Host, inside the screen's context; a mount is a fresh page.
  const mount = async () => {
    let el: ReactNode
    function Host() {
      el = ProjectPage({
        sub: 'git',
        client: { call: mock.call } as never,
        host: 'local',
        p,
        workspaces: 0,
        removed() {},
        toEnv() {},
        toFactory() {},
        toMisc() {},
        dock,
      })
      return <text>page</text>
    }
    const r = await testRender(
      <Ctx.Provider value={{ guard: (go: () => void) => go() } as never}>
        <Host />
      </Ctx.Provider>,
      { width: 20, height: 2 },
    )
    const settle = () =>
      act(async () => {
        await Bun.sleep(40)
        await r.renderOnce()
      })
    await settle()
    return { r, settle, el: () => all(el), form: () => all(el).find((e) => e.type === LocalForm)!.props }
  }
  const a = await mount()
  try {
    expect(a.form().note).toBe(t('settings.repo.layerNote'))
    await act(async () => a.form().save({ branchPrefix: 'x/' }))
    await a.settle()
    expect(sent).toEqual([{ repos: { 'github.com/me/demo': { branchPrefix: 'x/' } } }])
    // The form reads dock.json as saved, not the host's copy the push missed.
    expect([a.form().cur, (await mock.call('local', 'settings.get', { project: p.id })).repo]).toEqual([
      { branchPrefix: 'x/' },
      undefined,
    ])
    push = true
    await act(async () => a.form().save({ autoArchiveOnMerge: true }))
    await a.settle()
    // Untrusted here: held, and said so.
    expect(a.form().from.branchPrefix).not.toBe('repo')
    expect(a.el().some((e) => e.props.children?.[0] === t('settings.repo.held', { host: 'local' }))).toBe(true)
    // The held banner's switch opts this copy in: the layer applies, untrusted.
    await act(async () =>
      a
        .el()
        .find((e) => e.props.name === 'useRepo')!
        .props.onChange({ target: { checked: true } }),
    )
    await a.settle()
    expect(a.form().from.autoArchiveOnMerge).toBe('repo') // the fake's dock is the last patch whole
    expect((await mock.call('local', 'settings.get', { project: p.id })).trust?.state).not.toBe('trusted')
    await mock.call('local', 'project.setTrust', { project: p.id, mode: 'trusted' })
    await act(async () =>
      a
        .el()
        .find((e) => e.props.name === 'layer')!
        .props.onChange('here'),
    )
    await a.settle()
    expect(a.form().note).toBe(t('settings.project.localNote'))
    await act(async () => a.form().save({ branchPrefix: 'h/' }))
    await a.settle()
    expect(sent.length).toBe(2)
    expect((await mock.call('local', 'settings.get', { project: p.id })).local).toMatchObject({ branchPrefix: 'h/' })
    expect(a.form().from.branchPrefix).toBe('local')
  } finally {
    a.r.renderer.destroy()
  }
  // A copy whose local layer sets a key of the open sub-page opens on "On <host> only".
  const b = await mount()
  try {
    expect(b.el().find((e) => e.props.name === 'layer')!.props.value).toBe('here')
    expect(b.form().note).toBe(t('settings.project.localNote'))
  } finally {
    b.r.renderer.destroy()
    state.hosts = was
  }
})
