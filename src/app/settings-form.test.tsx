import { expect, test } from 'bun:test'

import { testRender } from '@opentui/react/test-utils'
import { act, isValidElement, useState, type ReactElement, type ReactNode } from 'react'

import { keySet } from '../client/foreman-settings.ts'
import { createMockClient, mockTickets } from '../client/mock.ts'
import { scope } from '../client/scope.ts'
import { msg, state } from '../client/store.ts'
import type { ClientUpdate } from '../client/types.ts'
import { merge, underOf } from '../hostd/settings-layers.ts'
import { t } from '../i18n/index.ts'
import { secretRef, type DockSettings } from '../protocol.ts'
import { until } from '../test-hostd.ts'
import { trackersView } from '../tickets-config.ts'
import { patchTrackers } from '../tickets-config.ts'
import { type Trackers } from '../tickets.ts'
import { KeyField } from './agent-providers.tsx'
import { settle } from './factory-harness.tsx'
import { setLinks } from './models.tsx'
import { host, noDock, text } from './phone-harness.tsx'
import { DockBanner } from './settings-dock.tsx'
import { EnvTab } from './settings-env.tsx'
import { VIEW_PRESETS } from './settings-factory.tsx'
import { ForemanSec } from './settings-foreman.tsx'
import { ForgeTokens } from './settings-forges.tsx'
import { ConnectionPage, OverviewTab } from './settings-host.tsx'
import { Ctx, Dirty, KV, Over } from './settings-kit.tsx'
import { LocalForm } from './settings-project-form.tsx'
import { ProjectPage, type Sub } from './settings-project.tsx'
import { IssueAccess } from './settings-trackers.tsx'
import { Settings } from './settings.tsx'
import { ListRow } from './ui/list.tsx'
import { Select } from './ui/menu.tsx'
import { ConfirmDialog } from './ui/ui.tsx'

function all(n: ReactNode, out: ReactElement<any>[] = []): ReactElement<any>[] {
  if (Array.isArray(n)) n.forEach((x) => all(x, out))
  else if (isValidElement(n)) (out.push(n as ReactElement<any>), all((n as ReactElement<any>).props.children, out))
  return out
}

// LocalForm's props for a copy without an origin: nothing set under it but app's.
const copyForm = (app: DockSettings = {}) => ({
  under: underOf({}, null, app, undefined),
  layer: 'local' as const,
  origin: false,
})
// A setting's Over in a form's tree, its control's props, and what it picks: a value, '' to inherit.
const overIn = (els: ReactElement<any>[], name: string) => {
  const o = els.find((e) => e.type === Over && e.props.children.props.name === name)?.props
  if (!o) return
  const seg = o.children.props
  return { ...o, seg, value: o.own ? seg.value : '', pick: (v: string) => (v ? seg.onChange(v) : o.onInherit()) }
}

// As factory.test: the form's hooks in OpenTUI's test renderer, its tree read without a DOM.
// Regression: a save of one field dropped the run scripts' titles, the layer's permission rules, deny included, and its
// false and [] over a lower layer's values; a stored key order other than the form's kept it dirty.
test("a save on the project page leaves what it has no field for alone: [factory], [roles], [permissions], a run script's title", async () => {
  setLinks({ labs: ['factory'] })
  let el: ReactNode,
    saved: unknown,
    sub: Sub = 'overview',
    redraw = () => {}
  function Host() {
    const [, bump] = useState(0)
    redraw = () => bump((n) => n + 1)
    const s = { busy: false, ok: false, err: null, go() {} } as never
    el = LocalForm({
      ...copyForm(),
      sub,
      cur: {
        factory: { on: false, maxUsd: 5 },
        roles: { qa: { agent: 'claude', brief: 'b' } },
        permissions: { rules: { push: { prefix: [['git'], ['push']], decision: 'deny' } } },
        scripts: {
          run: {
            dev: { title: 'Dev server', default: false, command: 'bun dev' },
            lint: { default: false, command: 'bun lint' },
          },
          setup: 'make',
        },
        files: [],
        views: { map: { serve: 'serve $PORT', prompt: 'p', at: [] } },
      },
      save: (p) => void (saved = p),
      discard() {},
      s,
      host: 'local',
      toEnv() {},
      effective: {} as never,
    })
    return <text>form</text>
  }
  const r = await testRender(<Host />, { width: 20, height: 2 })
  const find = (f: (e: ReactElement<any>) => boolean) => all(el).find(f)!
  await settle(r)
  expect(find((e) => e.props.discard !== undefined && e.props.save !== undefined).props.on).toBe(false)
  await act(async () => ((sub = 'scripts'), redraw())) // another tab of the same draft
  await settle(r)
  await act(async () =>
    find((e) => e.props.title === t('settings.project.setup')).props.children.props.onChange({
      target: { value: 'make dev' },
    }),
  )
  await settle(r)
  find((e) => e.props.discard !== undefined && e.props.save !== undefined).props.save()
  expect(saved).toEqual({ scripts: { setup: 'make dev' } })
  await act(async () => find((e) => e.props.value === 'dev').props.onChange({ target: { value: 'serve' } }))
  await settle(r)
  find((e) => e.props.discard !== undefined && e.props.save !== undefined).props.save()
  expect(saved).toEqual({
    scripts: {
      setup: 'make dev',
      run: { dev: null, serve: { command: 'bun dev', title: 'Dev server', default: false } },
    },
  })
  // Git's edit goes with the Scripts' ones in one save; Overview between them keeps it
  for (const x of ['git', 'overview', 'git'] as const) {
    await act(async () => ((sub = x), redraw()))
    await settle(r)
  }
  await act(async () =>
    find((e) => e.type === 'input' && e.props['aria-label'] === t('settings.project.branchPrefix')).props.onChange({
      target: { value: 'x/' },
    }),
  )
  await settle(r)
  await act(async () => ((sub = 'scripts'), redraw()))
  await settle(r)
  // its title cleared: the key goes
  await act(async () => find((e) => e.props.value === 'Dev server').props.onChange({ target: { value: '' } }))
  await settle(r)
  find((e) => e.props.discard !== undefined && e.props.save !== undefined).props.save()
  expect(saved).toEqual({
    branchPrefix: 'x/',
    scripts: { setup: 'make dev', run: { dev: null, serve: { command: 'bun dev', default: false } } },
  })
  // its command cleared: the script goes, no title or false without one
  await act(async () =>
    find((e) => e.props.placeholder === t('settings.project.runTitle')).props.onChange({ target: { value: 'T' } }),
  )
  await settle(r)
  await act(async () => find((e) => e.props.value === 'bun dev').props.onChange({ target: { value: '' } }))
  await settle(r)
  find((e) => e.props.discard !== undefined && e.props.save !== undefined).props.save()
  expect(saved).toEqual({ branchPrefix: 'x/', scripts: { setup: 'make dev', run: { dev: null } } })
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
  const form = () => all(el).find((e) => e.props.raw !== undefined && e.props.set)!.props
  const dirty = () => all(el).find((e) => e.props.label === t('host.saveReconnect'))!.props
  await settle(r)
  await act(async () => form().set('Host b\n  HostName h2'))
  await settle(r)
  await act(async () => dirty().save())
  await act(async () => form().set(B)) // typed while the save is out
  await settle(r)
  await act(async () => land())
  await settle(r)
  expect(form().raw).toBe(B)
  expect(dirty().on).toBe(true)
})

test("Views: the file's read only, a preset added and saved as a local view, no $PORT blocks the save", async () => {
  let el: ReactNode, saved: unknown
  const file = { serve: 'node s.mjs --port $PORT', prompt: 'p', at: ['gate'] },
    mine = { serve: 'python3 -m http.server $PORT', prompt: 'q' }
  function Host() {
    const s = { busy: false, ok: false, err: null, go() {} } as never
    el = LocalForm({
      ...copyForm(),
      sub: 'chats',
      cur: { views: { mine } },
      save: (p) => void (saved = p),
      discard() {},
      s,
      host: 'local',
      toEnv() {},
      effective: { views: { floorplan: file, mine } } as never,
    })
    return <text>form</text>
  }
  setLinks({ labs: ['views'] })
  const r = await testRender(<Host />, { width: 20, height: 2 })
  const sec = () => all(el).find((e) => e.props.file !== undefined && e.props.views)?.props
  const dirty = () => all(el).find((e) => e.props.discard && 'blocked' in e.props)!.props
  await settle(r)
  expect(sec()!.file.map(([n]: [string]) => n)).toEqual(['floorplan'])
  expect(sec()!.views.map((v: { name: string }) => v.name)).toEqual(['mine'])
  await act(async () => sec()!.set([...sec()!.views, { name: 'graphify', ...VIEW_PRESETS.graphify }]))
  await settle(r)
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
  await settle(r)
  expect(dirty().blocked).toBe(t('settings.views.serveBad'))
  setLinks({ labs: [] })
})

// Regression: a two-way switch could not set false over the app layer's true.
test("the project's auto-archive: off saves false over the app layer's on; a saved one, set back to inherit, saves its removal; the other saved fields stay", async () => {
  let el: ReactNode,
    saved: unknown,
    // saved fields of other tabs: a save that drops one from the form would send its removal
    cur: Parameters<typeof LocalForm>[0]['cur'] = { style: 'none', artifactCopy: false, artifactDir: 'docs/x' }
  function Host() {
    const s = { busy: false, ok: false, err: null, go() {} } as never
    el = LocalForm({
      ...copyForm(),
      sub: 'git',
      cur,
      save: (p) => void (saved = p),
      discard() {},
      s,
      host: 'local',
      toEnv() {},
      effective: { autoArchiveOnMerge: cur.autoArchiveOnMerge ?? true } as never,
    })
    return <text>form</text>
  }
  const pick = async (from: string, to: string) => {
    const r = await testRender(<Host />, { width: 20, height: 2 })
    const find = (f: (e: ReactElement<any>) => boolean) => all(el).find(f)!
    await settle(r)
    expect(overIn(all(el), 'autoArchiveOnMerge')!.value).toBe(from)
    await act(async () => overIn(all(el), 'autoArchiveOnMerge')!.pick(to))
    await settle(r)
    find((e) => e.props.discard !== undefined && e.props.save !== undefined).props.save()
    r.renderer.destroy()
  }
  await pick('', 'false')
  expect(saved).toEqual({ autoArchiveOnMerge: false })
  cur = merge(cur, saved) as typeof cur // the layer as saved
  await pick('false', '')
  expect(saved).toEqual({ autoArchiveOnMerge: null })
})

// An offline host's overview stays live: it can be removed. Its Environment tab is read-only.
test('an offline host: Remove stays in reach, its Environment tab says it has no data', async () => {
  const mock = createMockClient()
  state.hosts = mock.hosts().map((h) => (h.name === 'server-1' ? { ...h, connected: false } : h))
  // as the store tells the hosts domain: server-1 up, then dropped, which lets go of its answers
  const seen = (up: boolean, at: number) =>
    Promise.all(
      mock
        .hosts()
        .map((h) =>
          scope.emit('hosts.snapshot', { host: { ...h, connected: h.name === 'server-1' ? up : h.connected }, at }),
        ),
    )
  const open = (sec?: string) =>
    host(() =>
      Settings({
        client: { call: mock.call, ...noDock } as never,
        tickets: mockTickets() as never,
        init: { tab: 'host', host: 'server-1', sec },
        close() {},
        login() {},
        logout() {},
        install() {},
        addHost() {},
        reconnect() {},
        openFile() {},
        fileItems: () => [],
      }),
    )
  const page = (r: Awaited<ReturnType<typeof open>>) =>
    r.find((e) => e.type === 'fieldset' && e.key === 'server-1')[0]!.props
  try {
    await seen(true, 0)
    await seen(false, 1)
    const o = await open()
    expect(page(o).disabled).toBe(false)
    const ov = o.find((e) => e.type === OverviewTab)[0]!.props as Parameters<typeof OverviewTab>[0]
    o.done()
    const r = await host(() => OverviewTab(ov))
    const btn = (label: string) => r.find((e) => e.type === 'button' && text(e.props.children) === label)[0]
    expect(btn(t('settings.hosts.remove'))!.props.disabled).toBeFalsy()
    r.done()
    const e = await open('env')
    expect(page(e).disabled).toBe(true)
    const env = e.find((x) => x.type === EnvTab)[0]!.props as Parameters<typeof EnvTab>[0]
    e.done()
    // the hosts domain holds no settings for a host that dropped (#831): one line, not inherited values or an error
    const b = await host(() => EnvTab(env))
    expect(b.find((x) => x.type === Over)).toHaveLength(0)
    expect(b.find((x) => x.type === 'p').map((x) => text(x.props.children))).toEqual([t('settings.host.noData')])
    b.done()
  } finally {
    await seen(true, 2) // server-1 back for the next tests
  }
})

test("a dirty draft: another tab of the same copy keeps it and asks nothing; another host's copy or a new link asks first", async () => {
  const mock = createMockClient()
  const was = state.hosts
  state.hosts = mock.hosts()
  let init: Parameters<typeof Settings>[0]['init'] = {
    tab: 'project',
    host: 'server-1',
    project: 'server-1/p5',
    sec: 'scripts',
  }
  try {
    const r = await host(() =>
      Settings({
        client: { call: mock.call, ...noDock } as never,
        tickets: mockTickets() as never,
        init,
        close() {},
        login() {},
        logout() {},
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
    await act(async () => r.find((e) => e.props.name === 'copy')[0]!.props.onChange('local/p1'))
    await r.settle()
    expect([page().sub, page().host, ctx().leaving]).toEqual(['git', 'server-1', true])
    // a link followed while the screen is open (Add host's «To the host»)
    await act(async () => ctx().stay())
    init = { tab: 'host', host: 'local' }
    await r.settle()
    await r.settle()
    expect([page().host, ctx().leaving]).toEqual(['server-1', true])
    await act(async () => ctx().leave())
    await r.settle()
    expect([r.find((e) => e.type === ProjectPage).length, form()]).toEqual([0, 'local'])
    r.done()
  } finally {
    state.hosts = was
  }
})

test("a repo's tab saves to its repository's layer (dock.set's repos); \"on this host only\" to the local one", async () => {
  let d: DockSettings = {}
  const mock = createMockClient(() => d),
    was = state.hosts
  state.hosts = mock.hosts()
  const p = state.hosts.find((h) => h.name === 'local')!.projects.find((x) => x.name === 'demo')!
  const sent: unknown[] = []
  let push = false // the hosts get the dock: off, a push that missed them
  const dock = async (patch: unknown) => (
    sent.push(patch),
    (d = merge(d, patch) as DockSettings),
    push && (await mock.dockChanged!()),
    d
  )
  // The page's hooks under a Host, inside the screen's context; a mount is a fresh page.
  const mount = async () => {
    let el: ReactNode,
      sub: Sub = 'git',
      redraw = () => {}
    const ctx = { guard: (go: () => void) => go(), dirty: false }
    function Host() {
      const [, bump] = useState(0)
      redraw = () => bump((n) => n + 1)
      el = ProjectPage({
        sub,
        client: { call: mock.call } as never,
        host: 'local',
        p,
        workspaces: 0,
        removed() {},
        toEnv() {},
        toChats() {},
        dock,
        layer: d, // dock.json: the patches merged
      })
      return <text>page</text>
    }
    const r = await testRender(
      <Ctx.Provider value={ctx as never}>
        <Host />
      </Ctx.Provider>,
      { width: 20, height: 2 },
    )
    await settle(r, 40)
    return {
      r,
      settle: () => settle(r, 40),
      el: () => all(el),
      form: () => all(el).find((e) => e.type === LocalForm)!.props,
      tab: async (to: Sub, dirty: boolean) => {
        ctx.dirty = dirty
        await act(async () => ((sub = to), redraw()))
        await settle(r, 40)
      },
    }
  }
  const a = await mount()
  try {
    expect(a.form().note).toBe(t('settings.repo.layerNote'))
    await act(async () => a.form().save({ branchPrefix: 'x/' }))
    await a.settle()
    expect(sent).toEqual([{ repos: { 'github.com/me/demo': { branchPrefix: 'x/' } } }])
    // The form reads dock.json, not the host's copy the push missed.
    expect([a.form().cur, (await mock.call('local', 'settings.get', { project: p.id })).repo]).toEqual([
      { branchPrefix: 'x/' },
      undefined,
    ])
    push = true
    await act(async () => a.form().save({ autoArchiveOnMerge: true }))
    await a.settle()
    // Untrusted here: held, and said so.
    expect(a.form().from.branchPrefix).not.toBe('repo')
    expect(a.el().some((e) => e.props.children === t('settings.repo.held', { host: 'local' }))).toBe(true)
    // The held banner's button opts this copy in: the layer applies, untrusted.
    await act(async () =>
      a
        .el()
        .find((e) => e.props.children === t('settings.repo.useHere', { host: 'local' }))!
        .props.onClick(),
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
  // A copy whose local layer sets a key of the open tab opens on "On <host> only".
  const b = await mount()
  try {
    expect(b.el().find((e) => e.props.name === 'layer')!.props.value).toBe('here')
    expect(b.form().note).toBe(t('settings.project.localNote'))
    // A draft keeps its layer, and so its form, on a tab whose own default is the repository's; with none the tab opens
    // on its own.
    for (const x of ['overview', 'scripts'] as const) {
      await b.tab(x, true)
      expect(b.form().note).toBe(t('settings.project.localNote'))
    }
    await b.tab('overview', false)
    await b.tab('scripts', false)
    expect(b.form().note).toBe(t('settings.repo.layerNote'))
    // Factory saves at once, to the layer picked; this copy's own value is said on the repository's.
    await b.tab('factory', false)
    const foreman = () => b.el().find((e) => e.type === ForemanSec)!.props
    const level = () => foreman().tab.levels.find((x: { kind: string }) => x.kind === 'review')
    const put = (x: string | null) => act(async () => void (await foreman().write(keySet(level(), x))))
    const layer = async (x: string) => {
      const seg = b.el().find((e) => e.props.name === 'layer')!
      await act(async () => seg.props.onChange(x))
      await b.settle()
    }
    // the demo's local layer has a [factory]: the tab opens on it
    expect(b.el().find((e) => e.props.name === 'layer')!.props.value).toBe('here')
    await put('human')
    await b.settle()
    expect(level()).toMatchObject({ own: 'human', under: 'advise', value: 'human', from: 'local' })
    await layer('')
    expect(level()).toMatchObject({ under: 'advise', value: 'human', over: 'human' })
    expect(level().own).toBeUndefined()
    await put('advise')
    await b.settle()
    expect(sent.at(-1)).toEqual({
      repos: { 'github.com/me/demo': { factory: { foreman: { levels: { review: 'advise' } } } } },
    })
    await layer('here')
    await put(null)
    await b.settle()
    expect(level()).toMatchObject({ under: 'advise', value: 'advise', from: 'repo' })
  } finally {
    b.r.renderer.destroy()
    state.hosts = was
  }
})

// What each layer inherits and what is over it, as settings.get has it stored.
test("a repo's setting: own on the repository, over it on the copy; both reset to what they inherit", async () => {
  let d: DockSettings = { plan: false }
  const mock = createMockClient(() => d),
    was = state.hosts
  state.hosts = mock.hosts()
  const p = state.hosts.find((h) => h.name === 'local')!.projects.find((x) => x.name === 'demo')!
  await mock.call('local', 'project.setTrust', { project: p.id, mode: 'trusted' })
  await mock.dockChanged!()
  const sent: unknown[] = []
  let page: ReactNode, form: ReactNode
  function Form(props: Parameters<typeof LocalForm>[0]) {
    form = LocalForm(props)
    return <text>form</text>
  }
  function Host() {
    page = ProjectPage({
      sub: 'chats',
      client: { call: mock.call } as never,
      host: 'local',
      p,
      workspaces: 0,
      removed() {},
      toEnv() {},
      toChats() {},
      dock: async (patch) => (sent.push(patch), (d = merge(d, patch) as DockSettings), await mock.dockChanged!(), d),
      layer: d,
    })
    const f = all(page).find((e) => e.type === LocalForm)
    return f ? (
      <Form
        {...(f.props as Parameters<typeof LocalForm>[0])}
        key={f.key}
      />
    ) : null
  }
  const r = await testRender(
    <Ctx.Provider value={{ guard: (go: () => void) => go(), dirty: false } as never}>
      <Host />
    </Ctx.Provider>,
    { width: 20, height: 2 },
  )
  const plan = () => overIn(all(form), 'plan')!
  const does = async (f: () => unknown) => {
    await act(async () => void f())
    await settle(r, 40)
  }
  const save = () =>
    does(() =>
      all(form)
        .find((e) => e.type === Dirty)!
        .props.save(),
    )
  const layer = (x: string) =>
    does(() =>
      all(page)
        .find((e) => e.props.name === 'layer')!
        .props.onChange(x),
    )
  const [on, off] = [t('settings.switchOn'), t('settings.switchOff')]
  try {
    await settle(r, 40)
    expect([plan().own, plan().inherited]).toEqual([false, off])
    await does(() => plan().onOwn())
    expect(plan().value).toBe('false') // the inherited value, now its own
    await does(() => plan().pick('true'))
    expect(sent).toEqual([]) // a draft till the save
    await save()
    expect(sent.at(-1)).toEqual({ repos: { 'github.com/me/demo': { plan: true } } })
    // The copy inherits the repository's, and takes its own over it.
    await layer('here')
    expect([plan().own, plan().inherited]).toEqual([false, on])
    await does(() => plan().onOwn())
    await does(() => plan().pick('false'))
    await save()
    await layer('')
    expect(plan().value).toBe('true')
    // Reset, one layer after the other.
    await does(() => plan().onInherit())
    await save()
    expect([sent.at(-1), plan().inherited]).toEqual([{ repos: { 'github.com/me/demo': { plan: null } } }, off])
    await layer('here')
    await does(() => plan().onInherit())
    await save()
    expect([plan().own, plan().inherited]).toEqual([false, off])
    expect((await mock.call('local', 'settings.get', { project: p.id })).local?.plan).toBeUndefined()
  } finally {
    r.renderer.destroy()
    state.hosts = was
  }
})

test("All hosts reads dock.json (dock.get, then its updates), not the host's copy; missing while a host has one: Take writes it, a save asks first; unparseable: said, locked, no values", async () => {
  const mock = createMockClient(() => ({ branchPrefix: 'host/' })), // the host's stored copy
    was = state.hosts
  state.hosts = mock.hosts()
  let on: (u: ClientUpdate) => void = () => {}
  const set: unknown[][] = []
  const client = {
    call: mock.call,
    getDock: async () => ({ dock: {}, missing: true }), // this computer's: none
    on: (fn: typeof on) => ((on = fn), () => {}),
    setDock: async (patch: unknown, ifEmpty?: boolean) => (
      set.push([patch, ...(ifEmpty ? [true] : [])]),
      { dock: patch, failed: [] }
    ),
  }
  try {
    const r = await host(() =>
      Settings({
        client: client as never,
        tickets: mockTickets() as never,
        init: { tab: 'git', host: 'local' },
        close() {},
        login() {},
        logout() {},
        install() {},
        addHost() {},
        reconnect() {},
        openFile() {},
        fileItems: () => [],
      }),
    )
    const git = () => r.find((e) => e.props.app !== undefined && e.props.h !== undefined)[0]!
    // The page's own field, from what it is given: dock.json's, not the host's.
    const page = async <T,>(f: (g: Awaited<ReturnType<typeof host>>) => T) => {
      const g = await host(() => (git().type as (p: object) => ReactNode)(git().props))
      await g.settle()
      const v = await f(g)
      g.done()
      return v
    }
    const field = () => page((g) => g.find((e) => e.props.name === 'branchPrefix')[0]?.props.value)
    expect(git().props.dock).toEqual({})
    expect(await field()).toBe('')
    // A save now would replace every host's copy: asked first; no, nothing sent.
    const save = await page(
      (g) => g.find((e) => e.props.name === 'branchPrefix')[0]!.props.save as (x: string) => Promise<boolean>,
    )
    let saving!: Promise<boolean>
    await act(async () => void (saving = save('mine/')))
    await r.settle()
    const ask = () => r.find((e) => e.props.label === t('settings.dockSaveAnyway'))[0]
    expect(ask()!.props.text).toBe(t('settings.dockSaveNone', { host: 'local, server-1' }))
    await act(async () => ask()!.props.close())
    await saving
    expect(set).toEqual([])
    const banner = r.find((e) => e.props.take !== undefined && e.props.takes !== undefined)[0]!
    expect(banner.props.takes).toEqual([{ hosts: ['local', 'server-1'], app: { branchPrefix: 'host/' } }])
    const b = await host(() => (banner.type as (p: object) => ReactNode)(banner.props))
    expect(text(b.el())).toContain(t('settings.dockNone', { host: 'local, server-1' }))
    await act(async () =>
      b
        .find(
          (e) => e.type === 'button' && text(e.props.children) === t('settings.dockTake', { host: 'local, server-1' }),
        )[0]!
        .props.onClick(),
    )
    await b.settle()
    b.done()
    expect(set).toEqual([[{ branchPrefix: 'host/' }, true]]) // only into an empty file
    // The file as serve's watch sends it; an edit elsewhere (the TUI, by hand) reaches the open form too.
    await act(async () => on({ type: 'dock', dock: { branchPrefix: 'z/' } }))
    await r.settle()
    expect(await field()).toBe('z/')
    expect(r.find((e) => e.props.take !== undefined && e.props.takes !== undefined)[0]!.props.takes).toEqual([])
    // A moved panel's copy: shown, read-only.
    await act(async () => on({ type: 'dock', dock: { branchPrefix: 'copied/' }, copy: true }))
    await r.settle()
    expect([await field(), r.find((e) => e.type === 'fieldset')[0]!.props.disabled]).toEqual(['copied/', true])
    const copied = await host(() =>
      DockBanner(r.find((e) => e.props.take !== undefined && e.props.takes !== undefined)[0]!.props as never),
    )
    expect(text(copied.el())).toBe(t('settings.dockCopy'))
    copied.done()
    // Its hub has not taken the edit (client/store.ts dockWaits).
    const waiting = () =>
      r.find((e) => e.props.className === 'banner warn' && text(e).includes(t('settings.dockWaits', { hub: 'local' })))
    expect(waiting()).toEqual([])
    const hs = state.hosts
    state.hosts = hs.map((h) => (h.name === 'local' ? { ...h, dockWait: true } : h))
    await act(async () => on({ type: 'dock', dock: { branchPrefix: 'y/' } }))
    await r.settle()
    expect(waiting().length).toBe(1)
    state.hosts = hs
    await act(async () => on({ type: 'dock', error: '/x/dock.json: JSON Parse error' }))
    await r.settle()
    expect(r.find((e) => e.type === 'fieldset')[0]!.props.disabled).toBe(true)
    expect(await field()).toBe('') // none shown, not the host's copy
    const bad = r.find((e) => e.props.take !== undefined && e.props.takes !== undefined)[0]!
    const c = await host(() => (bad.type as (p: object) => ReactNode)(bad.props))
    expect(text(c.el())).toBe(t('settings.dockBad', { error: '/x/dock.json: JSON Parse error' }))
    c.done()
    r.done()
  } finally {
    state.hosts = was
  }
})

test("a repo's page while dock.json does not parse: its error said; the repository layer's forms locked; trust, remove and the local layer usable", async () => {
  setLinks({ labs: ['factory'] })
  const mock = createMockClient(),
    was = state.hosts
  state.hosts = mock.hosts()
  const error = '/x/dock.json: JSON Parse error'
  const client = { call: mock.call, getDock: async () => ({ error }), on: () => () => {} }
  // Each element with whether it is disabled, itself or by a disabled fieldset over it.
  const off = (n: ReactNode, under = false, out: [ReactElement<any>, boolean][] = []) => {
    if (Array.isArray(n)) n.forEach((x) => off(x, under, out))
    else if (isValidElement(n)) {
      const e = n as ReactElement<any>,
        o = under || (e.type === 'fieldset' && !!e.props.disabled)
      out.push([e, o || !!e.props.disabled])
      off(e.props.children, o, out)
    }
    return out
  }
  try {
    const r = await host(() =>
      Settings({
        client: client as never,
        tickets: mockTickets() as never,
        init: { tab: 'project', host: 'server-1', project: 'server-1/p5' },
        close() {},
        login() {},
        logout() {},
        install() {},
        addHost() {},
        reconnect() {},
        openFile() {},
        fileItems: () => [],
      }),
    )
    const banner = r.find((e) => e.props.take !== undefined && e.props.takes !== undefined)[0]!
    const b = await host(() => (banner.type as (p: object) => ReactNode)(banner.props))
    expect(text(b.el())).toBe(t('settings.dockBad', { error }))
    b.done()
    const props = r.find((e) => e.type === ProjectPage)[0]!.props
    expect([props.locked, props.layer]).toEqual([true, {}])
    expect(r.find((e) => e.type === 'fieldset').map((e) => !!e.props.disabled)).toEqual([false])
    r.done()
    // The page's hooks under a Host, inside the screen's context.
    const mount = async (sub: Sub) => {
      let el: ReactNode
      function Host() {
        el = ProjectPage({ ...props, sub })
        return <text>page</text>
      }
      const m = await testRender(
        <Ctx.Provider value={{ guard: (go: () => void) => go() } as never}>
          <Host />
        </Ctx.Provider>,
        { width: 20, height: 2 },
      )
      await settle(m, 40)
      const all = () => off(el)
      const layer = async (v: '' | 'here') => {
        await act(async () =>
          all()
            .find(([e]) => e.props.name === 'layer')![0]
            .props.onChange(v),
        )
        await settle(m, 40)
      }
      return { all, layer, done: () => m.renderer.destroy() }
    }
    const is = (ok: (e: ReactElement<any>) => boolean) => (all: [ReactElement<any>, boolean][]) =>
      all.filter(([e]) => ok(e)).map(([, o]) => o)
    const forms = is((e) => e.type === LocalForm),
      pick = is((e) => e.props.name === 'layer'),
      remote = is((e) => e.props.id === 'remote' || 'remotes' in e.props)
    const form = (all: [ReactElement<any>, boolean][]) => {
      const o = forms(all)
      expect(o.length).toBeGreaterThan(0)
      return [...new Set(o)]
    }
    const p = await mount('git')
    try {
      await p.layer('')
      expect([pick(p.all()), form(p.all())]).toEqual([[false], [true]]) // the repository's layer: locked
      expect(remote(p.all())).toEqual([false]) // the copy's own, whatever the layer
      await p.layer('here')
      expect([pick(p.all()), form(p.all())]).toEqual([[false], [false]]) // the local layer: usable
    } finally {
      p.done()
    }
    const h = await mount('overview')
    try {
      const modes = is((e) => e.type === 'input' && e.props.type === 'radio')(h.all())
      expect(modes.length).toBe(3)
      expect(modes.every((x) => !x)).toBe(true)
      expect(is((e) => e.type === 'button' && e.props.className === 'btn danger sm')(h.all())).toEqual([false])
    } finally {
      h.done()
    }
  } finally {
    setLinks({ labs: [] })
    state.hosts = was
  }
})

// Regression: after a host's return the form kept its old copy, so a save wrote back what had changed meanwhile; a failed
// read on the return dropped the draft.
test("a project's form over a host's drop: without edits it takes the fresh values, a draft stays and saves its own edit alone", async () => {
  const mock = createMockClient(),
    was = state.hosts
  state.hosts = mock.hosts()
  const p = state.hosts.find((x) => x.name === 'local')!.projects.find((x) => x.name === 'notes')!
  const sent: unknown[] = []
  let fail = false,
    up = true,
    page: ReactNode,
    form: ReactNode,
    redraw = () => {}
  const call = async (x: string, m: string, a: never) => {
    if (m === 'settings.get' && (!up || fail)) throw new Error('read failed')
    if (m === 'settings.setLocal') sent.push((a as { patch: unknown }).patch)
    return mock.call(x, m as 'settings.get', a)
  }
  // LocalForm's hooks, mounted by the key the page gives it.
  function Form({ p }: { p: Parameters<typeof LocalForm>[0] }) {
    form = LocalForm(p)
    return <text>form</text>
  }
  function Page() {
    const [, bump] = useState(0)
    redraw = () => bump((n) => n + 1)
    page = ProjectPage({
      sub: 'scripts',
      client: { call } as never,
      host: 'local',
      p,
      workspaces: 0,
      removed() {},
      toEnv() {},
      toChats() {},
    })
    const e = all(page).find((x) => x.type === LocalForm)
    return e ? (
      <Form
        key={e.key}
        p={e.props}
      />
    ) : (
      <text>none</text>
    )
  }
  const r = await testRender(
    <Ctx.Provider value={{ guard: (go: () => void) => go(), dirty: false } as never}>
      <Page />
    </Ctx.Provider>,
    { width: 20, height: 2 },
  )
  const input = (k: 'setup' | 'teardown') =>
    all(form).find((e) => e.type === 'input' && e.props['aria-label'] === t(`settings.project.${k}`))!.props
  const shown = () => [input('setup').value, input('teardown').value]
  const foot = () => all(form).find((e) => e.type === Dirty)!.props
  const line = async (on: boolean) => {
    up = on
    state.hosts = state.hosts.map((x) => (x.name === 'local' ? { ...x, connected: on } : x))
    await act(async () => redraw())
    await settle(r, 40)
  }
  const elsewhere = (patch: never) => mock.call('local', 'settings.setLocal', { project: p.id, patch })
  try {
    await settle(r, 40)
    await elsewhere({ scripts: { setup: 'a', teardown: 'x' } } as never)
    await line(false)
    expect(shown()).toEqual(['', ''])
    await line(true)
    expect(shown()).toEqual(['a', 'x'])
    // a variable without a name yet: no draft to save, but a fresh read does not drop it
    const vars = () => all(form).find((e) => e.type === KV)!.props
    await act(async () => vars().set([['', 'v']]))
    await elsewhere({ scripts: { setup: 'b' } } as never)
    await line(false)
    await line(true)
    expect([vars().rows, shown(), foot().on]).toEqual([[['', 'v']], ['a', 'x'], false])
    await act(async () => vars().set([]))
    await settle(r, 40)
    expect(shown()).toEqual(['b', 'x'])
    await act(async () => input('setup').onChange({ target: { value: 'mine' } }))
    await settle(r, 40)
    await line(false)
    expect([foot().on, foot().blocked]).toEqual([true, t('settings.repo.offline', { host: 'local' })])
    await elsewhere({ scripts: { teardown: 'y' } } as never)
    fail = true
    await line(true) // its first read fails: the draft stays, the error beside it
    expect(shown()).toEqual(['mine', 'x'])
    expect(all(page).some((e) => e.props.e === 'read failed')).toBe(true)
    fail = false
    await line(false)
    await line(true)
    expect(shown()).toEqual(['mine', 'x'])
    await act(async () => foot().save())
    await settle(r, 40)
    expect(sent).toEqual([{ scripts: { setup: 'mine' } }])
    expect([shown(), foot().on]).toEqual([['mine', 'y'], false])
  } finally {
    r.renderer.destroy()
    state.hosts = was
  }
})

// A forge with no CLI: its token saved on Git signs the host in, as a secret that the env names; Remove signs it out.
test("a forge's token saved on Git lists its repositories; removed, the host says where to set it", async () => {
  const mock = createMockClient()
  const gate = Promise.withResolvers<void>()
  const call = async (h: string, m: 'secret.delete', p: { name: string }) => (
    m === 'secret.delete' && (await gate.promise),
    mock.call(h, m, p)
  )
  const r = await host(() => ForgeTokens({ client: { call, ...noDock } as never, h: mock.hosts()[0]! }))
  const repos = () => mock.call('local', 'forge.repos', { forge: 'bitbucket' }).then((x) => x.owners, msg)
  const env = async () => (await mock.call('local', 'settings.get', {})).host.env
  const key = (name: string) => r.find((e) => e.type === KeyField && e.props.name === name)[0]!.props
  await r.settle()
  expect(await repos()).toContain('Settings › Git')
  await act(async () => void (await key('BITBUCKET_TOKEN').save('tok', true)))
  await act(async () => void (await r.find((e) => e.props.name === 'BITBUCKET_EMAIL')[0]!.props.save('me@acme.com')))
  await r.settle()
  expect(await env()).toMatchObject({ BITBUCKET_TOKEN: secretRef('BITBUCKET_TOKEN'), BITBUCKET_EMAIL: 'me@acme.com' })
  expect([await repos(), key('BITBUCKET_TOKEN').used]).toEqual([['me', 'acme'], true])
  await act(async () => void key('BITBUCKET_TOKEN').save(null, false))
  await r.settle()
  // the reference is gone, the secret not yet: no token action till then
  expect(r.find((e) => e.type === 'fieldset').every((e) => e.props.disabled)).toBe(true)
  await act(async () => gate.resolve())
  await r.settle()
  expect(await env()).not.toHaveProperty('BITBUCKET_TOKEN')
  expect((await mock.call('local', 'secret.list', {})).map((x) => x.name)).not.toContain('BITBUCKET_TOKEN')
  expect([await repos(), key('BITBUCKET_TOKEN').used]).toEqual([expect.stringContaining('Settings › Git'), false])
  r.done()
})

test('GitHub Issues: a signed-in host is offered and saved as the way in, the other hosts are not; the token it had goes', async () => {
  const mock = createMockClient(),
    was = state.hosts
  state.hosts = mock.hosts()
  const sts = Object.fromEntries(
    await Promise.all(
      state.hosts
        .filter((h) => h.connected)
        .map(async (h) => [h.name, { st: await mock.call(h.name, 'host.status', {}), err: '' }] as const),
    ),
  )
  const had: Trackers = { github: { site: 'https://github.com', token: 'gh-tok' } }
  let saved: unknown
  const r = await host(() =>
    IssueAccess({ x: 'github', v: trackersView(had).github, busy: false, sts, save: async (p) => ((saved = p), true) }),
  )
  await act(async () => r.find((e) => e.props.name === 'access-github')[0]!.props.onChange('login'))
  await r.settle()
  const pick = r.find((e) => e.type === Select)[0]!.props
  expect(pick.value).toBe('local')
  expect(
    pick.options.filter((o: { disabled?: boolean }) => !o.disabled).map((o: { value: string }) => o.value),
  ).toEqual(['local'])
  const form = Object.assign(Object.create(null), { preventDefault() {}, currentTarget: undefined })
  await act(async () => r.find((e) => e.type === 'form')[0]!.props.onSubmit(form))
  // another site: no host is signed in there
  const site = r.find((e) => e.type === 'input' && e.props['aria-label'] === t('trackers.site'))[0]!.props
  await act(async () => site.onChange({ target: { value: 'https://ghe.corp' } }))
  await r.settle()
  expect(r.find((e) => e.type === Select)[0]!.props.value).toBe('')
  expect(patchTrackers(had, { github: saved }).github).toEqual({ site: 'https://github.com', host: 'local' })
  r.done()
  state.hosts = was
})

// A host's tab Environment: «Same as the group» on its own secret over a shared one deletes the own one
// (secret.delete), and the row turns back into the group's. Regression (review): Remove on an own variable deleted it
// at once, with no Dirty bar any more between a misclick and the loss; it asks first, as a secret's does.
test("a host's Environment: «Same as the group» on an own secret deletes it; an own variable's Remove asks first", async () => {
  const mock = createMockClient()
  const was = state.hosts
  state.hosts = mock.hosts()
  const sent: unknown[] = []
  const call = (async (h: string, m: string, p: unknown) => {
    if (m === 'secret.delete' || m === 'settings.setHost') sent.push([h, m, p])
    return mock.call(h as never, m as never, p as never)
  }) as typeof mock.call
  const main = (await mock.call('local', 'group.list', {})).main
  await mock.call('local', 'vault.set', { kind: 'secret', name: 'HF_TOKEN', value: 'shared', groups: [main] })
  await mock.call('local', 'secret.set', { name: 'HF_TOKEN', value: 'own' })
  await mock.call('local', 'settings.setHost', { patch: { env: { MINE: 'x' } } })
  const h = state.hosts.find((x) => x.name === 'local')!
  const r = await host(() => EnvTab({ client: { call, on: () => () => true }, h, toEnv() {} }))
  const row = (id: string) => r.find((e) => e.type === ListRow && e.props.id === id)[0]
  try {
    await until(
      // over the group's once the group is known (before it, the host's own alone)
      async () => (
        await r.settle(),
        row('secret/HF_TOKEN')?.props.action.props['aria-label'] === `${t('env.asGroup')}: HF_TOKEN`
      ),
      5000,
      'the own secret over the shared',
    )
    await act(async () => row('secret/HF_TOKEN')!.props.action.props.onClick())
    await until(async () => (await r.settle(), row('secret/HF_TOKEN')!.props.off), 5000, "the group's row")
    expect(sent).toEqual([['local', 'secret.delete', { name: 'HF_TOKEN' }]])
    expect(text(row('secret/HF_TOKEN')!.props.action.props.children)).toBe(t('env.own'))
    const remove = all(row('var/MINE')!.props.action).find(
      (e) => e.type === 'button' && text(e.props.children) === t('common.remove'),
    )!
    await act(async () => remove.props.onClick())
    await r.settle()
    expect(sent).toHaveLength(1) // nothing gone till the confirm
    await act(async () => r.find((e) => e.type === ConfirmDialog)[0]!.props.act())
    await until(async () => (await r.settle(), !row('var/MINE')), 5000, 'the variable gone')
    expect(sent.at(-1)).toEqual(['local', 'settings.setHost', { patch: { env: { MINE: null } } }])
  } finally {
    r.done()
    state.hosts = was
  }
})
