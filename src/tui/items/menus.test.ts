// The TUI's menus on the demo's data (mock): the rows each builder gives and what their runs call or open.
import { afterEach, expect, test } from 'bun:test'

import { createMockClient, mockLimits } from '../../client/mock.ts'
import { modelsOf } from '../../client/scope.ts'
import { connect, key, sessionOf, state } from '../../client/store.ts'
import type { Client } from '../../client/types.ts'
import { t } from '../../i18n/index.ts'
import { secretRef } from '../../protocol.ts'
import type { Away } from '../hooks/use-away.ts'
import type { HostInfo } from '../hooks/use-host-info.ts'
import { hostItems, updateItems } from './host.ts'
import { modelItems } from './models.ts'
import { newChatItems } from './new-chat.ts'
import { paletteItems } from './palette.ts'
import type { Item, Pop } from './pop.ts'
import { trustItems } from './trust.ts'
import { usageItems } from './usage.ts'

const none = () => {}
// The demo, its hosts the store's as the TUI's; its open chat (local's "add request logging"); the calls made, the
// last call a row ran (ran) and the popup it opened (top). The store's hosts and notices are put back after each test.
const was = { hosts: state.hosts, notices: state.notices }
afterEach(() => void Object.assign(state, was))
function demo() {
  const mock = createMockClient()
  connect(mock) // its rows follow the mock's updates, as the TUI's
  const calls: unknown[][] = []
  const call: Client['call'] = (...x) => (calls.push(x), mock.call(...x))
  const h = state.hosts.find((x) => x.name === 'local')!,
    session = h.sessions.find((s) => s.id === 'a3f9')!
  let top: Pop | null = null,
    ran: Promise<unknown> = Promise.resolve()
  const setPop = (p: Pop | null | ((m: Pop | null) => Pop | null)) => void (top = typeof p === 'function' ? p(top) : p)
  const run = (p: Promise<unknown>) => (ran = p)
  const cur = { host: h, session, key: key('local', session.id) }
  return { mock, call, calls, cur, setPop, top: () => top, run, ran: () => ran }
}
const by = (rows: Item[], left: string) => rows.find((r) => r.left.startsWith(left))!

test("the host popup's writing style: as on all hosts by default, enter pins askrubberduck, read back from the host", async () => {
  const d = demo()
  const style = async () => {
    const v = await d.mock.call('local', 'settings.get', {})
    return { host: 'local', own: v.host.style, eff: v.effective.style ?? 'askrubberduck' }
  }
  const rows = (
    s: NonNullable<HostInfo['style']>,
    setStyle: HostInfo['setStyle'] = none,
    missing: HostInfo['missing'] = null,
    signing: Away['signing'] = new Map(),
  ) =>
    hostItems(
      {
        host: 'local',
        sys: null,
        style: s,
        keep: null,
        missing,
        signin: null,
        mcp: null,
        mcpOpen: false,
        hubArm: false,
      },
      {
        call: d.call,
        run: d.run,
        setPop: () => {},
        loadSignin: async () => {},
        login: async () => {},
        logout: async () => {},
        install: async () => {},
        signing,
        selfUpdate: async () => {},
        check: async () => {},
        setStyle,
        setKeep: none,
        openFacSettings: none,
        setHub: async () => {},
        setHubArm: none,
        setMcpOpen: none,
      },
    )
  const set: unknown[] = []
  const r = by(
    rows(await style(), (s) => void set.push(s)),
    'Answer text style',
  )
  expect(r.left).toBe('Answer text style: Same as all hosts (askrubberduck (STE))')
  r.run!()
  await d.ran()
  expect(d.calls).toEqual([['local', 'settings.setHost', { patch: { style: 'askrubberduck' } }]])
  expect(set).toEqual([{ host: 'local', own: 'askrubberduck', eff: 'askrubberduck' }])
  expect(by(rows(await style()), 'Answer text style').left).toStartWith(
    'Answer text style: askrubberduck (STE) · Short, plain sentences',
  )
  // Sign-in rows: before the status, log in each; then one row a tool, log out (the account beside it) or log in.
  const auth = (xs: Item[]) => xs.filter((x) => /^log (in|out) /.test(x.left)).map((x) => [x.left, x.right])
  expect(auth(rows(await style())).every(([l]) => l!.startsWith('log in '))).toBe(true)
  const st = await d.mock.call('local', 'host.status', {})
  expect(auth(rows(await style(), none, { host: 'local', tools: [], st }))).toEqual([
    ['log out claude', 'me@example.com'],
    ['log out codex', st.agents.codex!.detail],
    ['log in opencode', ''],
    ['log out grok', 'signed in'],
    ['log out GitHub', 'octocat'],
  ])
  // a sign-in hostd runs, its popup hidden (esc): its row shows it again, its code beside it
  let shown = 0
  const going = new Map([['local/codex', { code: 'K7QF-29LM', show: () => void shown++ }]])
  const row = rows(await style(), none, { host: 'local', tools: [], st }, going).find((x) => x.left.includes('codex'))!
  expect([row.left, row.right]).toEqual(['sign-in to codex runs — show', 'K7QF-29LM'])
  row.run!()
  expect(shown).toBe(1)
  // hostd's warnings on the agents show after the sign-in rows, each once, as the app's banners
  const bad = 'secrets.json is not valid JSON'
  const warned = {
    ...st,
    agents: {
      ...st.agents,
      claude: { ...st.agents.claude!, warning: bad },
      codex: { ...st.agents.codex!, warning: bad },
    },
  }
  const xs = rows(await style(), none, { host: 'local', tools: [], st: warned })
  expect(xs[xs.findIndex((x) => x.left === 'log out GitHub') + 1]!.left).toBe(`  ${bad}`)
  expect(xs.filter((x) => x.left === `  ${bad}`)).toHaveLength(1)
})

test("the model menu cycles the chat's agent options in place: values, then back to the default", async () => {
  const d = demo()
  const { session } = d.cur
  const rows = () =>
    modelItems(
      { cur: { ...d.cur, session: sessionOf(d.cur.key)! }, slots: [] }, // the row as the TUI renders it now
      {
        call: d.call,
        run: d.run,
        modelTarget: () => ({
          host: 'local',
          project: session.workspace.projectId,
          slot: { agent: session.agent, model: session.model ?? '' },
        }),
        slotLabel: () => '',
        setModel: none,
        setOptionInForm: none,
      },
    )
  modelsOf(d.call, 'local', session.agent, session.workspace.projectId)
  await Bun.sleep(60) // the listing loaded (agent.models)
  expect(rows().map((r) => r.left)).toEqual(
    expect.arrayContaining(['Agent: default', 'Output style: default (default)']),
  )
  for (const [next, shows] of [
    ['code-reviewer', 'Agent: code-reviewer'],
    ['Explore', 'Agent: Explore'],
    [null, 'Agent: default'],
  ] as const) {
    await by(rows(), 'Agent: ').run!()
    expect(d.calls.at(-1)).toEqual(['local', 'session.configure', { session: session.id, options: { agent: next } }])
    expect(by(rows(), 'Agent: ').left).toBe(shows)
  }
})

// "clean build dir" is a workspace and its chat, which waits for an approval: the chat, the one that needs you, first.
test('a query ranks a waiting chat above its workspace of the same name', async () => {
  const speed = mockLimits.speed
  mockLimits.speed = 10 // the harness's while the demo's turns are scheduled: the chat asks within 0.2 s
  try {
    demo()
  } finally {
    mockLimits.speed = speed
  }
  const chat = () => state.hosts.flatMap((h) => h.sessions).find((s) => s.title === 'clean build dir')!
  while (chat().status !== 'needs-approval') await Bun.sleep(20)
  const rows = paletteItems(
    {
      q: 'clean build dir',
      ctx: 'chats',
      also: undefined,
      evs: undefined,
      cur: undefined,
      now: Date.now(),
      live: () => false,
    },
    {
      ACT: {},
      openLink: none,
      setFilter: none,
      tabTo: none,
      pickWs: none,
      focusOn: none,
      dump: none,
      viewsOf: () => [],
      openP: async () => {},
      rebuildP: () => new Promise(none),
      unlisted: () => true,
      desc: String,
      slashRun: none,
      decisions: none,
      mcp: () => {},
    },
  ).map((r) => `${r.left} ${r.right}`)
  const at = (re: RegExp) => rows.findIndex((r) => re.test(r))
  expect(at(/app › clean build dir claude/)).toBeGreaterThan(-1)
  expect(at(/app › clean build dir claude/)).toBeLessThan(at(/app › clean build dir workspace/))
})

test("the host popup's history row: every host's, then 180 and 365 days, then back to every host's", async () => {
  const d = demo()
  let keep: HostInfo['keep'] = { host: 'local', own: undefined }
  const row = () =>
    by(
      hostItems(
        {
          host: 'local',
          sys: null,
          style: null,
          keep,
          missing: null,
          signin: null,
          mcp: null,
          mcpOpen: false,
          hubArm: false,
        },
        {
          call: d.call,
          run: d.run,
          setPop: () => {},
          loadSignin: async () => {},
          login: async () => {},
          logout: async () => {},
          install: async () => {},
          signing: new Map(),
          selfUpdate: async () => {},
          check: async () => {},
          setStyle: none,
          setKeep: (k) => void (keep = typeof k === 'function' ? k(keep) : k),
          openFacSettings: none,
          setHub: async () => {},
          setHubArm: none,
          setMcpOpen: none,
        },
      ),
      'Keep history',
    )
  const seen: string[] = []
  for (let i = 0; i < 4; i++) (seen.push(row().left), row().run!(), await d.ran())
  expect(seen).toEqual([
    'Keep history: never (Same as all hosts)',
    'Keep history: 90 days',
    'Keep history: 180 days',
    'Keep history: 365 days',
  ])
  expect(row().left).toBe('Keep history: never (Same as all hosts)')
  expect(d.calls.map((c) => (c[2] as { patch: unknown }).patch)).toEqual([
    { retentionDays: 90 },
    { retentionDays: 180 },
    { retentionDays: 365 },
    { retentionDays: null },
  ])
  expect((await d.mock.call('local', 'settings.get', {})).host.retentionDays).toBeUndefined()
})

test('the host, usage and trust popups: their rows, and what a row runs', async () => {
  const d = demo()
  const procs = await d.mock.call('local', 'host.procs', {})
  const host = hostItems(
    {
      host: 'local',
      sys: { host: 'local', s: await d.mock.call('local', 'host.system', {}) },
      procs: { open: true, view: 'tree', closed: new Set(), host: 'local', p: procs },
      style: null,
      keep: null,
      signin: null,
      missing: null,
      mcp: null,
      mcpOpen: false,
      hubArm: false,
    },
    {
      call: d.call,
      run: d.run,
      setPop: () => {},
      loadSignin: async () => {},
      login: async () => {},
      logout: async () => {},
      install: async () => {},
      signing: new Map(),
      selfUpdate: async () => {},
      check: async () => {},
      setStyle: none,
      setKeep: none,
      openFacSettings: none,
      setHub: async () => {},
      setHubArm: none,
      setMcpOpen: none,
      setProcs: none,
    },
  )
  const runs = host.filter((r) => r.run).map((r) => r.left)
  expect(runs[0]).toBe('log in claude') // the first a row selects
  expect(runs).toContain('log in GitHub')
  expect(host.some((r) => r.left.startsWith('Resources: CPU 6% 42% · MEM'))).toBe(true)
  expect(host.some((r) => r.left.includes('■ DD  OVERALL'))).toBe(true)
  expect(host.some((r) => r.left.includes('CPU     6%    42%'))).toBe(true)
  expect(host.some((r) => r.left.startsWith('hostd  '))).toBe(true)
  expect(host.some((r) => r.left.startsWith('load ('))).toBe(false)
  const u = await d.mock.call('local', 'agent.usage', { agent: d.cur.session.agent })
  const usage = usageItems(
    {
      cur: d.cur,
      usage: { [`local/${d.cur.session.agent}`]: u },
      uKey: `local/${d.cur.session.agent}`,
      now: Date.now(),
    },
    { setPop: d.setPop, call: d.call, run: d.run },
  )
  const compact = by(usage, 'compact the conversation')
  expect(compact.right).toBe('/compact')
  compact.run!() // the chat works: refused
  const top = d.top()
  expect(top?.k === 'choose' ? top.text : state.notices.at(-1)?.text).toMatch(
    /The agent summarizes|Compact once the turn is over/,
  )
  const project = d.cur.session.workspace.projectId
  const trust = trustItems(
    { host: 'local', project, trustV: await d.mock.call('local', 'settings.get', { project }), now: 0 },
    { call: d.call, run: d.run, setPop: d.setPop, loadTrust: async () => {} },
  )
  expect(trust.map((r) => r.left)).toEqual(expect.arrayContaining(['trusted', 'approve file']))
  by(trust, 'unsafe').run!()
  const c = d.top()
  if (c?.k !== 'choose') throw new Error(`a confirm, not ${c?.k}`)
  expect(c.text).toContain("ignore demo's project file entirely?")
})

// The project popup's layout rows: this copy's own setting (settings.setLocal), the default cleared with null; ✓ on
// the one set, with the layer the layout in effect comes from.
test("the project popup's layout: default ✓ from the default; a pick writes this copy's setting", async () => {
  const d = demo()
  const project = state.hosts[0]!.projects[0]!.id
  const trust = trustItems(
    { host: 'local', project, trustV: await d.mock.call('local', 'settings.get', { project }), now: 0 },
    { call: d.call, run: d.run, setPop: d.setPop, loadTrust: async () => {} },
  )
  expect(trust.filter((r) => r.left.startsWith('Layout')).map((r) => [r.left, r.right])).toEqual([
    ['Layout: Default (Workspaces)', '✓ default'],
    ['Layout: Chats', ''],
    ['Layout: Workspaces', ''],
  ])
  by(trust, 'Layout: Chats').run!()
  await d.ran()
  expect(d.calls.at(0)).toEqual(['local', 'settings.setLocal', { project, patch: { layout: 'chats' } }])
  by(trust, 'Layout: Default').run!()
  expect(d.calls.at(-1)).toEqual(['local', 'settings.setLocal', { project, patch: { layout: null } }])
})

// artifacts.html: the Claude Doc copy (enter: inherit, on, off, this copy's setting) and its folder, with the Labs'
// artifacts on only.
test("the project popup's Claude Doc copy: none with the lab off; enter steps it through on, off, inherit", async () => {
  const d = demo()
  const project = state.hosts[0]!.projects[0]!.id
  const rows = async (arts: boolean) =>
    trustItems(
      { host: 'local', project, trustV: await d.mock.call('local', 'settings.get', { project }), now: 0, arts },
      { call: d.call, run: d.run, setPop: d.setPop, loadTrust: async () => {} },
    )
  expect((await rows(false)).some((r) => r.left.startsWith('Claude Doc copy'))).toBe(false)
  const on = await rows(true)
  expect(
    on.filter((r) => r.left.startsWith('Claude Doc copy') || r.left.startsWith('Folder for copies')),
  ).toMatchObject([
    { left: 'Claude Doc copy: Inherit', right: 'on' },
    { left: 'Folder for copies: .duckdock/artifacts' },
  ])
  const steps: unknown[] = []
  for (const _ of [1, 2, 3]) {
    by(await rows(true), 'Claude Doc copy').run!()
    await d.ran()
    const call = d.calls.at(-1)!
    steps.push((call[2] as { patch: unknown }).patch)
    await d.mock.call('local', 'settings.setLocal', call[2] as never)
  }
  expect(steps).toEqual([{ artifactCopy: true }, { artifactCopy: false }, { artifactCopy: null }])
})

// n's Where in a git project of the chats layout: the folder, a workspace (its list), a new one; each place picked is
// startChat's.
test("the new chat's Where: the folder, the workspaces' list, a new workspace; a pick starts there", () => {
  demo()
  const h = state.hosts[0]!,
    p = h.projects[0]!
  const started: unknown[] = [],
    opened: string[] = []
  const acts = {
    start: (at: unknown, label: string) => void started.push([at, label]),
    pickWs: () => void opened.push('list'),
    newWs: () => void opened.push('newWs'),
  }
  const rows = newChatItems({ host: 'local', p }, acts)
  expect(rows.map((r) => [r.left, r.right])).toEqual([
    ['Project folder', '/Users/me/code/demo'],
    ['Workspace…', '3'],
    ['New workspace…', 'branch, PR, ticket'],
  ])
  rows[0]!.run!()
  rows[1]!.run!()
  rows[2]!.run!()
  expect(started).toEqual([[{ k: 'folder' }, 'Project folder']])
  expect(opened).toEqual(['list', 'newWs'])
  const list = newChatItems({ host: 'local', p, list: true }, acts)
  expect(list.map((r) => r.left)).toEqual(['Request logging', 'e441', 'Fix the login redirect loop'])
  expect(by(list, 'Request').right).toBe('dd/a3f9 · 1 chat')
  by(list, 'Request').run!()
  expect(started.at(-1)).toEqual([{ k: 'workspace', id: 'a3f9' }, 'Request logging'])
})

test("the host popup's hub row: a hub's members and stop, a member's hub, else make it one in two ⏎; MCP listed on ⏎", () => {
  const d = demo()
  const h = state.hosts[0]!
  state.hosts = [
    { ...h, name: 'a', hub: ['b', 'c'] },
    { ...h, name: 'b' },
    { ...h, name: 'c' },
  ]
  const hubs: (string | null)[] = [],
    armed: boolean[] = [],
    opened: boolean[] = []
  const mcp = {
    host: 'b',
    own: {},
    fromHub: { figma: { command: 'npx', args: ['figma-mcp'], repos: ['github.com/acme/app'] } },
  }
  const rows = (host: string, o: { hubArm?: boolean; mcpOpen?: boolean } = {}) =>
    hostItems(
      {
        host,
        sys: null,
        style: null,
        keep: null,
        signin: null,
        missing: null,
        mcp: { ...mcp, host },
        mcpOpen: !!o.mcpOpen,
        hubArm: !!o.hubArm,
      },
      {
        call: d.call,
        run: (p) => p,
        setPop: () => {},
        loadSignin: async () => {},
        login: async () => {},
        logout: async () => {},
        install: async () => {},
        signing: new Map(),
        selfUpdate: async () => {},
        check: async () => {},
        setStyle: none,
        setKeep: none,
        openFacSettings: none,
        setHub: async (x) => void hubs.push(x),
        setHubArm: (x) => void armed.push(x as boolean),
        setMcpOpen: (x) => void opened.push(x as boolean),
      },
    )
  const hubRow = (host: string, o?: { hubArm?: boolean }) => rows(host, o).find((r) => r.left.startsWith('Hub'))!
  const a = hubRow('a')
  expect(a.left).toBe('Hub: this host · b ○ c ○')
  a.run!()
  expect([armed, hubs]).toEqual([[true], []]) // armed only: a stray ⏎ stops nothing
  hubRow('a', { hubArm: true }).run!()
  expect(hubs).toEqual([null])
  expect(hubRow('b')).toMatchObject({ left: 'Hub: a · this host is a member', keep: true })
  state.hosts = [
    { ...h, name: 'a' },
    { ...h, name: 'b' },
  ]
  const make = rows('a').find((r) => r.left === 'Make this host the hub')!
  make.run!()
  expect([armed, hubs]).toEqual([[true, true], [null]]) // armed only
  rows('a', { hubArm: true }).find((r) => r.left === 'Make this host the hub: b?')!.run!()
  expect(hubs).toEqual([null, 'a'])
  state.hosts = [
    { ...h, name: 'a', hub: ['b'] },
    { ...h, name: 'b' },
  ]
  const m = rows('b').find((r) => r.left.startsWith('MCP Relay'))!
  expect(m.left).toBe('MCP Relay: figma from a')
  m.run!()
  expect(opened).toEqual([true])
  expect(
    rows('b', { mcpOpen: true }).some((r) => r.left.includes('figma      npx figma-mcp  github.com/acme/app')),
  ).toBe(true)
  expect(rows('b', { mcpOpen: true }).some((r) => r.left === `  ${t('mcp.noneHub', { host: 'b' })}`)).toBe(true) // a member's none: add one, or the hub's
  const lin = { command: 'lin', repos: ['github.com/acme/app'] }
  Object.assign(mcp, { own: { lin }, app: { lin, gh: { command: 'gh', repos: [] } }, missing: { gh: ['GH_TOKEN'] } })
  const c = rows('a', { mcpOpen: true })
  expect(c[c.findIndex((r) => r.left.startsWith('MCP Relay'))]!.left).toBe('MCP Relay: lin · gh from the app') // the host's lin wins
  expect(c.find((r) => r.left.startsWith('  gh '))).toMatchObject({ right: 'secret GH_TOKEN missing on a' })
})

// The help and host popups' duckdock row: a check now while none is known, else the newer one's brew update.
test("duckdock's row checks now, or updates by the way brew installed it", async () => {
  const did: string[] = []
  const acts = {
    check: async () => void did.push('check'),
    selfUpdate: async (v: string, brew: 'cask' | 'formula') => void did.push(`${v} ${brew}`),
  }
  await updateItems({ update: null }, acts)[0]!.run!()
  await updateItems({ update: { latest: '0.3.0', brew: 'cask' } }, acts)[0]!.run!()
  expect(did).toEqual(['check', '0.3.0 cask'])
})

test("the host popup's sign-in: a key asked for on first use, then on and off by its secret's reference; the key stays saved", async () => {
  const d = demo()
  let pop: Pop | null = null
  const rows = (signin: HostInfo['signin']) =>
    hostItems(
      {
        host: 'local',
        sys: null,
        style: null,
        keep: null,
        missing: null,
        signin,
        mcp: null,
        mcpOpen: false,
        hubArm: false,
      },
      {
        call: d.call,
        run: d.run,
        setPop: (f) => void (pop = typeof f === 'function' ? f(pop) : f),
        loadSignin: async () => {},
        login: async () => {},
        logout: async () => {},
        install: async () => {},
        signing: new Map(),
        selfUpdate: async () => {},
        check: async () => {},
        setStyle: none,
        setKeep: none,
        openFacSettings: none,
        setHub: async () => {},
        setHubArm: none,
        setMcpOpen: none,
      },
    )
  const fresh = rows({ host: 'local', env: { codex: {} }, secrets: [] })
  expect(by(fresh, 'codex: sign in with').right).toBe('CLI login')
  expect(fresh.some((r) => r.left.includes('replace the CODEX_API_KEY'))).toBe(false)
  by(fresh, 'codex: sign in with').run!()
  expect(pop).toMatchObject({ k: 'rename', text: 'codex API key (CODEX_API_KEY), kept as a host secret:' })
  const save = (pop as unknown as { save: (v: string) => Promise<unknown> }).save
  expect(save('  ')).rejects.toThrow('Type the key.')
  await save(' sk-new ')
  expect(d.calls).toEqual([
    ['local', 'secret.set', { name: 'CODEX_API_KEY', value: 'sk-new' }],
    [
      'local',
      'settings.setHost',
      { patch: { agents: { codex: { env: { CODEX_API_KEY: '${secret:CODEX_API_KEY}' } } } } },
    ],
  ])
  d.calls.length = 0
  const on = rows({
    host: 'local',
    env: { codex: { CODEX_API_KEY: '${secret:CODEX_API_KEY}' } },
    secrets: ['CODEX_API_KEY'],
  })
  expect(by(on, 'codex: sign in with').right).toBe('API key')
  by(on, 'codex: sign in with').run!()
  await d.ran()
  expect(d.calls).toEqual([
    ['local', 'settings.setHost', { patch: { agents: { codex: { env: { CODEX_API_KEY: null } } } } }],
  ])
  const off = rows({ host: 'local', env: { codex: {} }, secrets: ['CODEX_API_KEY'] })
  expect(by(off, '  replace the CODEX_API_KEY').right).toBe('saved, not used')
})

test("the host popup's sign-in choice: a codex config that allows only an API key keeps the key; ⏎ never switches to the login", async () => {
  const d = demo()
  const st = await d.call('local', 'host.status', {})
  const codex = { ...st.agents.codex!, auth: 'missing' as const, policy: { only: 'key' as const } }
  const rows = (used: boolean) =>
    hostItems(
      {
        host: 'local',
        sys: null,
        style: null,
        keep: null,
        missing: { host: 'local', tools: [], st: { ...st, agents: { ...st.agents, codex } } },
        signin: {
          host: 'local',
          env: { codex: used ? { CODEX_API_KEY: secretRef('CODEX_API_KEY') } : {} },
          secrets: ['CODEX_API_KEY'],
        },
        mcp: null,
        mcpOpen: false,
        hubArm: false,
      },
      {
        call: d.call,
        run: d.run,
        setPop: () => {},
        loadSignin: async () => {},
        login: async () => {},
        logout: async () => {},
        install: async () => {},
        signing: new Map(),
        selfUpdate: async () => {},
        check: async () => {},
        setStyle: () => {},
        setKeep: () => {},
        openFacSettings: () => {},
        setHub: async () => {},
        setHubArm: () => {},
        setMcpOpen: () => {},
      },
    )
  by(rows(true), 'codex: sign in with').run!()
  await d.ran()
  expect(d.calls.filter(([, m]) => m === 'settings.setHost')).toEqual([]) // the key stays: no CODEX_API_KEY: null
  by(rows(false), 'codex: sign in with').run!() // a saved key not in use: ⏎ uses it
  await d.ran()
  expect(d.calls.filter(([, m]) => m === 'settings.setHost')).toEqual([
    [
      'local',
      'settings.setHost',
      { patch: { agents: { codex: { env: { CODEX_API_KEY: secretRef('CODEX_API_KEY') } } } } },
    ],
  ])
  expect(rows(true).some((r) => r.left.includes(t('agents.policy.key', { agent: 'codex' })))).toBe(true) // and why
})
