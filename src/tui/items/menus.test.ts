// The TUI's menus on the demo's data (mock): the rows each builder gives and what their runs call or open.
import { afterEach, expect, test } from 'bun:test'

import { createMockClient, mockLimits } from '../../client/mock.ts'
import { live } from '../../client/notices.ts'
import { connect, key, state } from '../../client/store.ts'
import type { Client } from '../../client/types.ts'
import { t } from '../../i18n/index.ts'
import { type DockSettings, secretRef } from '../../protocol.ts'
import type { Away } from '../hooks/use-away.ts'
import type { HostInfo } from '../hooks/use-host-info.ts'
import { hostItems, ownMcpItems, updateItems } from './host.ts'
import { newChatItems } from './new-chat.ts'
import { paletteItems } from './palette.ts'
import type { Item, Pop } from './pop.ts'
import { prefsItems } from './prefs.ts'
import { trustItems } from './trust.ts'
import { usageItems } from './usage.ts'

const none = () => {}
// The demo, its hosts the store's as the TUI's; its open chat (local's "add request logging"); the calls made, the
// last call a row ran (ran) and the popup it opened (top). The store's hosts and notices are put back after each test.
const was = { hosts: state.hosts, notices: live() }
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

test("/prefs: every host's answer style and steer write dock.json, a default as none; the host popup logs in or out by the login", async () => {
  const d = demo()
  let dock: DockSettings = {}
  const saved: unknown[] = []
  const prefs = () =>
    prefsItems(
      {
        lang: 'en',
        openLinks: 'host',
        openGitLinks: 'host',
        host: { profile: 'once' },
        browsers: [],
        dock,
      },
      { setPop: none, write: none, lang: none, run: d.run, saveDock: async (p) => void saved.push(p) },
    )
  const rows = (missing: HostInfo['missing'] = null, signing: Away['signing'] = new Map()) =>
    hostItems(
      {
        host: 'local',
        sys: null,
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
        reread: async () => {},
        openFacSettings: none,
        setHub: async () => {},
        setHubArm: none,
        setMcpOpen: none,
      },
    )
  const press = async (left: string) => {
    by(prefs(), left).run!()
    await d.ran()
    return saved.pop()
  }
  const style = 'Answer style: '
  const steer = 'Messages mid-turn: '
  expect(await press(`${style}askrubberduck (STE)`)).toEqual({ style: 'none' })
  expect(await press(steer)).toEqual({ steer: false }) // steer by default: the press queues
  dock = { style: 'none', steer: false }
  expect(await press(style)).toEqual({ style: null })
  expect(await press(steer)).toEqual({ steer: true }) // explicit: a 0.8.x hostd reads none as the queue
  expect(d.calls).toEqual([]) // none is this host's own
  // Sign-in rows: before the status, log in each; then one row a tool, log out or log in.
  const auth = (xs: Item[]) => xs.filter((x) => /^log (in|out) /.test(x.left)).map((x) => x.left)
  expect(auth(rows()).every((l) => l.startsWith('log in '))).toBe(true)
  const st = await d.mock.call('local', 'host.status', {})
  expect(auth(rows({ host: 'local', tools: [], st }))).toEqual(
    expect.arrayContaining(['log out Claude Code', 'log in opencode', 'log out GitHub']),
  )
  // a sign-in hostd runs, its popup hidden (esc): its row shows it again
  let shown = 0
  const going = new Map([['local/codex', { code: 'K7QF-29LM', show: () => void shown++ }]])
  const row = rows({ host: 'local', tools: [], st }, going).find((x) => x.left.includes('Codex'))!
  row.run!()
  expect(shown).toBe(1)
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
      unlisted: () => true,
      desc: String,
      slashRun: none,
      decisions: none,
      mcp: () => {},
    },
  ).map((r) => `${r.left} ${r.right}`)
  const at = (re: RegExp) => rows.findIndex((r) => re.test(r))
  expect(at(/app › clean build dir Claude Code/)).toBeGreaterThan(-1)
  expect(at(/app › clean build dir Claude Code/)).toBeLessThan(at(/app › clean build dir workspace/))
})

test("the host popup's history row: every host's, then 180 and 365 days, then back to every host's", async () => {
  const d = demo()
  let keep: HostInfo['keep'] = { host: 'local', own: undefined, app: undefined }
  const row = () =>
    by(
      hostItems(
        {
          host: 'local',
          sys: null,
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
          reread: async (h) =>
            void (keep = {
              host: h,
              own: (await d.mock.call(h, 'settings.get', {})).host.retentionDays,
              app: undefined,
            }),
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

test('compact is refused while the chat works; unsafe asks before it is set', async () => {
  const d = demo()
  const u = await d.mock.call('local', 'agent.usage', { agent: 'claude' })
  const usage = usageItems(
    {
      cur: d.cur,
      usage: { [`local/${d.cur.session.agent}`]: u },
      uKey: `local/${d.cur.session.agent}`,
      now: Date.now(),
    },
    { setPop: d.setPop, call: d.call, run: d.run },
  )
  by(usage, 'compact the conversation').run!()
  expect(d.top()).toBeNull() // no question
  expect(live().at(-1)?.text).toContain('Compact once the turn is over')
  const project = d.cur.session.workspace.projectId
  const trust = trustItems(
    { host: 'local', project, trustV: await d.mock.call('local', 'settings.get', { project }), now: 0 },
    { call: d.call, run: d.run, setPop: d.setPop, loadTrust: async () => {} },
  )
  by(trust, 'unsafe').run!()
  const c = d.top()
  if (c?.k !== 'choose') throw new Error(`a confirm, not ${c?.k}`)
  expect(c.text).toContain("ignore demo's project file entirely?")
  expect(d.calls).toEqual([]) // nothing set or compacted yet
})

// The project popup's layout rows: this copy's own setting (settings.setLocal), the default cleared with null; ✓ on
// the one set, with the layer the layout in effect comes from.
test("the project popup's layout: default ✓ from the default; a pick writes this copy's setting; the line's level and week limit too", async () => {
  const d = demo()
  const project = state.hosts[0]!.projects[0]!.id
  const trust = trustItems(
    { host: 'local', project, trustV: await d.mock.call('local', 'settings.get', { project }), now: 0 },
    { call: d.call, run: d.run, setPop: d.setPop, loadTrust: async () => {} },
  )
  const at = trust.findIndex((r) => r.left === '── Layout ──')
  expect(trust.slice(at + 1, at + 4).map((r) => [r.left, r.right])).toEqual([
    ['Default (Workspaces)', '✓ default'],
    ['Chats', ''],
    ['Workspaces', ''],
  ])
  trust[at + 2]!.run!()
  await d.ran()
  expect(d.calls.at(0)).toEqual(['local', 'settings.setLocal', { project, patch: { layout: 'chats' } }])
  trust[at + 1]!.run!()
  expect(d.calls.at(-1)).toEqual(['local', 'settings.setLocal', { project, patch: { layout: null } }])
  await d.ran()
  // the line's own rows with the Labs' factory on: enter steps a level, a limit is typed ("-": the week has none)
  const v = await d.mock.call('local', 'settings.get', { project })
  const line = trustItems(
    { host: 'local', project, trustV: v, now: 0, factory: true },
    { call: d.call, run: d.run, setPop: d.setPop, loadTrust: async () => {} },
  )
  expect(trust.some((r) => r.left === '── Factory ──')).toBe(false)
  expect(by(line, 'Failed review').right).toBe('Acts alone · default')
  expect(by(line, 'Change or drop a criterion').run).toBeUndefined()
  by(line, 'Failed review').run!()
  expect(d.calls.at(-1)![2]).toEqual({
    project,
    patch: { factory: { foreman: { levels: { review: 'human' } } } },
  })
  await d.ran()
  by(line, 'Per week').run!()
  const ask = d.top()
  if (ask?.k !== 'rename') throw new Error(`a limit to type, not ${ask?.k}`)
  await ask.save('-')
  expect(d.calls.at(-1)![2]).toEqual({ project, patch: { factory: { weekUsd: false } } })
})

// artifacts.html: the Claude Doc copy (enter: inherit, on, off, this copy's setting) and its folder, with the Labs'
// artifacts on only.
test("the project popup's Claude Doc copy and pool: none with the lab off; enter steps each through its three", async () => {
  const d = demo()
  const project = state.hosts[0]!.projects[0]!.id
  const rows = async (arts: boolean) =>
    trustItems(
      {
        host: 'local',
        project,
        trustV: await d.mock.call('local', 'settings.get', { project }),
        now: 0,
        arts,
        boxes: arts,
      },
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
  for (const row of ['Claude Doc copy', 'Claude Doc copy', 'Claude Doc copy', 'Pool', 'Pool', 'Pool']) {
    by(await rows(true), row).run!()
    await d.ran()
    const call = d.calls.at(-1)!
    steps.push((call[2] as { patch: unknown }).patch)
    await d.mock.call('local', 'settings.setLocal', call[2] as never)
  }
  expect(steps).toEqual([
    ...[{ artifactCopy: true }, { artifactCopy: false }, { artifactCopy: null }],
    ...[{ pool: false }, { pool: true }, { pool: null }],
  ])
})

// n's places in a git project: the folder, a new branch, a source's list, then the live workspaces; each pick starts there.
test("the new chat's places: folder, new branch, sources, workspaces; a pick starts there", () => {
  demo()
  const p = state.hosts[0]!.projects[0]!
  const started: unknown[] = [],
    srcs: string[] = []
  const rows = newChatItems(
    { host: 'local', p },
    { start: (at, label) => void started.push([at, label]), src: (s) => void srcs.push(s), setRepos() {} },
  )
  expect(rows.map((r) => r.left)).toEqual([
    'Project folder',
    'New branch',
    'Branch…',
    'PR…',
    'Ticket…',
    '── workspaces ──',
    'Request logging',
    'e441',
    'Fix the login redirect loop',
  ])
  for (const r of rows) r.run?.()
  expect(srcs).toEqual(['branch', 'pr', 'ticket'])
  expect(started).toEqual([
    [{ k: 'folder' }, 'Project folder'],
    [{ k: 'create', params: { mode: 'worktree' } }, 'New branch'],
    [{ k: 'workspace', id: 'a3f9' }, 'Request logging'],
    [{ k: 'workspace', id: 'e441' }, 'e441'],
    [{ k: 'workspace', id: expect.any(String) }, 'Fix the login redirect loop'],
  ])
  expect(by(rows, 'Request').right).toBe('dd/a3f9 · 1 chat')
})

test("the host popup's hub row: two ⏎ to stop a hub or to make one; a missing MCP secret said", () => {
  const d = demo()
  const h = state.hosts[0]!
  state.hosts = [
    { ...h, name: 'a', hub: ['b'] },
    { ...h, name: 'b' },
  ]
  const hubs: (string | null)[] = [],
    armed: boolean[] = []
  const lin = { command: 'lin', repos: [] }
  const mcp = { own: {}, fromHub: {}, app: { lin, gh: { ...lin, command: 'gh' } }, missing: { gh: ['GH_TOKEN'] } }
  const rows = (host: string, o: { hubArm?: boolean; mcpOpen?: boolean } = {}) =>
    hostItems(
      {
        host,
        sys: null,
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
        reread: async () => {},
        openFacSettings: none,
        setHub: async (x) => void hubs.push(x),
        setHubArm: (x) => void armed.push(x as boolean),
        setMcpOpen: none,
      },
    )
  const a = rows('a').find((r) => r.left.startsWith('Hub'))!
  a.run!()
  expect([armed, hubs]).toEqual([[true], []]) // armed only: a stray ⏎ stops nothing
  rows('a', { hubArm: true }).find((r) => r.left.startsWith('Hub'))!.run!()
  expect(hubs).toEqual([null])
  state.hosts = [
    { ...h, name: 'a' },
    { ...h, name: 'b' },
  ]
  const make = rows('a').find((r) => r.left === 'Make this host the hub')!
  make.run!()
  expect([armed, hubs]).toEqual([[true, true], [null]]) // armed only
  rows('a', { hubArm: true }).find((r) => r.left === 'Make this host the hub: b?')!.run!()
  expect(hubs).toEqual([null, 'a'])
  const gh = rows('a', { mcpOpen: true }).find((r) => r.left.startsWith('  gh '))!
  expect(gh.right).toBe('secret GH_TOKEN missing on a')
})

test("the host popup's own MCP servers: a ⏎ turns one off by name, the other names stay; one the relay gives to every chat has no switch", async () => {
  const d = demo()
  const patches: unknown[] = []
  const all = { command: 'x', repos: ['*'] }
  const found = (...names: string[]) =>
    names.map((name) => ({ name, agent: 'codex' as const, from: '', command: name }))
  const rows = ownMcpItems(
    {
      host: 'a',
      // some: for one repo alone; lost: its secret is missing. Neither runs in every chat, so the agent's own one does
      mcp: {
        host: 'a',
        own: { rea: all, some: { ...all, repos: ['github.com/a/b'] }, lost: all },
        missing: { lost: ['K'] },
        off: { gone: true },
      },
      found: { host: 'a', open: true, servers: found('rea', 'some', 'lost', 'gone') },
    },
    {
      call: (async (_h: string, _m: string, p: unknown) => void patches.push(p)) as unknown as typeof d.call,
      run: d.run,
      reread: async () => {},
      setFound: none,
    },
  )
  expect(rows[0]!.left).toBe('Agents’ own servers: some, lost · off: gone')
  expect(rows.filter((r) => r.run).map((r) => r.id)).toEqual([
    'mcp-own',
    ...['some', 'lost', 'gone'].map((n) => `mcp-own/${n}`),
  ])
  await by(rows, '  some').run!()
  await by(rows, '  gone').run!()
  expect(patches).toEqual([{ patch: { mcpOff: { some: true } } }, { patch: { mcpOff: { gone: null } } }])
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
        reread: async () => {},
        openFacSettings: none,
        setHub: async () => {},
        setHubArm: none,
        setMcpOpen: none,
      },
    )
  const fresh = rows({ host: 'local', env: { codex: {} }, secrets: [] })
  expect(by(fresh, 'Codex: sign in with').right).toBe('CLI login')
  expect(fresh.some((r) => r.left.includes('replace the CODEX_API_KEY'))).toBe(false)
  by(fresh, 'Codex: sign in with').run!()
  expect(pop).toMatchObject({ k: 'rename', text: 'Codex API key (CODEX_API_KEY), kept as a host secret:' })
  const save = (pop as unknown as { save: (v: string) => Promise<unknown> }).save
  await expect(save('  ')).rejects.toThrow('Type the key.')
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
  expect(by(on, 'Codex: sign in with').right).toBe('API key')
  by(on, 'Codex: sign in with').run!()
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
        reread: async () => {},
        openFacSettings: () => {},
        setHub: async () => {},
        setHubArm: () => {},
        setMcpOpen: () => {},
      },
    )
  by(rows(true), 'Codex: sign in with').run!()
  await d.ran()
  expect(d.calls.filter(([, m]) => m === 'settings.setHost')).toEqual([]) // the key stays: no CODEX_API_KEY: null
  by(rows(false), 'Codex: sign in with').run!() // a saved key not in use: ⏎ uses it
  await d.ran()
  expect(d.calls.filter(([, m]) => m === 'settings.setHost')).toEqual([
    [
      'local',
      'settings.setHost',
      { patch: { agents: { codex: { env: { CODEX_API_KEY: secretRef('CODEX_API_KEY') } } } } },
    ],
  ])
  expect(rows(true).some((r) => r.left.includes(t('agents.policy.key', { agent: 'Codex' })))).toBe(true) // and why
})
