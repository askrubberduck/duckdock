import { afterEach, expect, test } from 'bun:test'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import {
  fake,
  fakeCalls,
  listCommands as fakeCommands,
  listModels as fakeModels,
  listUsage as fakeUsage,
} from '../adapters/fake.ts'
import type {
  AdapterFactory,
  AgentUsage,
  ListCommands,
  ListModels,
  ListUsage,
  Project,
  Session,
  SessionEvent,
  SettingsView,
  SlashCommand,
  Workspace,
} from '../protocol.ts'
import { accountProbe, resetAccounts } from './accounts.ts'
import { openDb } from './db.ts'
import { configFiles } from './host-status.ts'
import { claudeAs, cleanup, client, servers, temp, until } from './hostd-harness.ts'
import { limits } from './limits.ts'
import { startServer } from './server.ts'

const saved = { ...limits }
afterEach(async () => {
  Object.assign(limits, saved)
  fakeCalls.length = 0
  await cleanup()
})

// hostd on home with the fake adapter and lister; call() goes through the real client.
async function hostd(
  lister: ListModels = fakeModels,
  home?: string,
  adapter: AdapterFactory = fake,
  usage: ListUsage = fakeUsage,
  commander: ListCommands = fakeCommands,
) {
  home ??= await temp()
  const s = (await startServer(
    home,
    () => adapter,
    () => {},
    () => lister,
    () => usage,
    () => commander,
  ))!
  servers.push(s)
  return { ...(await client(s.path)), home }
}
type H = Awaited<ReturnType<typeof hostd>>

async function chat(h: H, extra: object = {}, files: Record<string, string> = {}) {
  const dir = await temp()
  for (const [f, text] of Object.entries(files)) {
    mkdirSync(join(dir, f, '..'), { recursive: true })
    writeFileSync(join(dir, f), text)
  }
  const p = await h.call<Project>('project.add', { path: dir })
  const w = await h.call<Workspace>('workspace.create', { project: p.id, mode: 'folder' })
  return h.call<Session>('session.create', { workspace: w.id, agent: 'claude', plan: false, ...extra }) // plan: its own test (hostd-plan)
}
async function turn(h: H, s: Session, text: string) {
  const since = (await h.call<SessionEvent[]>('session.events', { session: s.id, since: 0 })).length
  await h.call('session.send', { session: s.id, text })
  return until(
    async () =>
      (await h.call<SessionEvent[]>('session.events', { session: s.id, since })).find((e) => e.type === 'turn_end'),
    3000,
    'turn_end',
  )
}

// The new-chat window's slash menu, before a session exists to ask.
test("agent.commands: the agent's commands from the env and dir a new chat would get; cached; a failure is an error result", async () => {
  const seen: { cwd: string; untrusted?: boolean }[] = []
  let fail = false
  const h = await hostd(fakeModels, undefined, fake, fakeUsage, async (o) => {
    seen.push({ cwd: o.cwd, untrusted: o.untrusted })
    if (fail) throw new Error('no claude here')
    return fakeCommands(o)
  })
  const r = await h.call('agent.commands', { agent: 'claude' })
  expect(r.commands).toEqual([{ name: 'review', description: 'fake review' }])
  expect(seen).toEqual([{ cwd: h.home, untrusted: true }])
  expect(await h.call('agent.commands', { agent: 'claude' })).toEqual(r) // cache
  fail = true
  expect(await h.call('agent.commands', { agent: 'claude', refresh: true })).toMatchObject({
    commands: [],
    error: 'no claude here',
  })
  // A failure (opencode still loading) is not kept: with nothing listed yet, the next ask lists again.
  expect(await h.call('agent.commands', { agent: 'opencode' })).toMatchObject({
    commands: [],
    error: 'no claude here',
  })
  fail = false
  expect((await h.call('agent.commands', { agent: 'opencode' })).commands).toEqual(r.commands)
  expect(seen).toHaveLength(4)
  await expect(h.call('agent.commands', { agent: 'nope' })).rejects.toThrow('unknown agent nope')
})

// The menu waits for no listing it has seen before; grok lists none without a session, so its chats' lists serve.
test("agent.commands: a stale list answers at once; a chat's own list serves its project's new chat", async () => {
  let listed: SlashCommand[] = [{ name: 'review', description: 'fake review' }]
  const h = await hostd(fakeModels, undefined, fake, fakeUsage, async () => listed)
  const first = await h.call('agent.commands', { agent: 'claude' })
  limits.modelsTtl = 0
  listed = [{ name: 'next', description: 'listed again' }]
  expect((await h.call('agent.commands', { agent: 'claude' })).commands).toEqual(first.commands)
  await until(async () => (await h.call('agent.commands', { agent: 'claude' })).commands[0]?.name === 'next')
  listed = []
  const s = await chat(h)
  const own = (await h.call('session.commands', { session: s.id })).commands
  expect(own).toEqual([{ name: 'fake', description: 'a fake command' }])
  const project = s.workspace.projectId
  expect((await h.call('agent.commands', { agent: 'claude', project, refresh: true })).commands).toEqual(own)
})

test('agent.models: cached, refresh re-lists, one listing in flight, env from the layers', async () => {
  const seen: { env?: Record<string, string>; cwd: string; untrusted?: boolean }[] = []
  let gate = Promise.withResolvers<void>()
  const h = await hostd(async (o) => {
    seen.push({ env: o.env, cwd: o.cwd, untrusted: o.untrusted })
    await gate.promise
    return fakeModels(o)
  })
  await h.call('settings.setHost', { patch: { env: { A: '1' }, agents: { claude: { env: { B: '2' } } } } })
  const [a, b] = [
    h.call('agent.models', { agent: 'claude' }),
    h.call('agent.models', { agent: 'claude', refresh: true }),
  ]
  await Bun.sleep(20)
  gate.resolve()
  const [ra, rb] = await Promise.all([a, b])
  expect(seen).toHaveLength(1) // the refresh joined the running listing
  expect(seen[0]).toEqual({ env: { A: '1', B: '2' }, cwd: h.home, untrusted: true })
  expect(ra).toEqual(rb)
  expect(ra.models.map((m: any) => m.id)).toEqual(['fake-default', 'fake-big'])
  expect(await h.call('agent.models', { agent: 'claude' })).toEqual(ra) // cache
  gate = Promise.withResolvers()
  gate.resolve()
  const fresh = await h.call('agent.models', { agent: 'claude', refresh: true })
  expect(seen).toHaveLength(2)
  expect(fresh.fetchedAt).toBeGreaterThanOrEqual(ra.fetchedAt)
  limits.modelsTtl = 0
  await h.call('agent.models', { agent: 'claude' })
  expect(seen).toHaveLength(3) // expired
  // Another env is another key. A project lists from its own path only once its file is trusted:
  // until then its hooks, plugins and MCP servers stay out of a picker.
  const s = await chat(h, {}, { '.duckdock/settings.toml': 'prompt = "hi"\n' })
  const project = s.workspace.projectId
  await h.call('settings.setLocal', { project, patch: { env: { C: '3' } } })
  await h.call('agent.models', { agent: 'claude', project })
  expect(seen.at(-1)).toEqual({ env: { A: '1', B: '2', C: '3' }, cwd: h.home, untrusted: true })
  const v = await h.call<SettingsView>('settings.get', { project })
  await h.call('settings.trust', { project, hash: v.trust!.hash })
  await h.call('agent.models', { agent: 'claude', project })
  expect(seen.at(-1)).toEqual({ env: { A: '1', B: '2', C: '3' }, cwd: s.workspace.dir, untrusted: false })
  await expect(h.call('agent.models', { agent: 'nope' })).rejects.toThrow('unknown agent nope')
  await expect(h.call('agent.models', { agent: 'claude', project: 'zzz' })).rejects.toThrow('no project zzz')
  h.close()
})

test('agent.models: errors come back redacted and uncached; a hung listing times out and is aborted', async () => {
  let aborted = false
  let mode: 'fail' | 'hang' | 'ok' = 'fail'
  const h = await hostd(async (o) => {
    if (mode === 'fail') throw new Error(`login failed for key ${o.env?.KEY}`)
    if (mode === 'hang') {
      o.signal?.addEventListener('abort', () => (aborted = true))
      return new Promise(() => {})
    }
    return fakeModels(o)
  })
  await h.call('secret.set', { name: 'KEY', value: 'sk-very-secret-1' })
  await h.call('settings.setHost', { patch: { agents: { codex: { env: { KEY: '${secret:KEY}' } } } } })
  const r = await h.call('agent.models', { agent: 'codex' })
  expect(r).toMatchObject({ models: [], error: 'login failed for key ${secret:KEY}' })
  mode = 'hang'
  limits.modelsTimeout = 50
  expect((await h.call('agent.models', { agent: 'codex' })).error).toBe('no answer from codex within 0.05 s')
  expect(aborted).toBe(true)
  mode = 'ok'
  expect((await h.call('agent.models', { agent: 'codex' })).models).toHaveLength(2) // the failures were not cached
  h.close()
})

test('session.configure: persisted, broadcast, applied live, kept across restart; turn_end names the model', async () => {
  let h = await hostd()
  const s = await chat(h, { model: 'm1' })
  expect(s).toMatchObject({ model: 'm1' })
  expect(s.effort).toBeUndefined()
  expect(await turn(h, s, 'a')).toMatchObject({ type: 'turn_end', model: 'm1' })
  expect(fakeCalls).toEqual([{ call: 'start', model: 'm1' }])

  const c = await h.call<Session>('session.configure', { session: s.id, model: 'm2', effort: 'low' })
  expect(c).toMatchObject({ model: 'm2', effort: 'low' })
  expect(h.notes.findLast((n) => n.method === 'session')?.params).toMatchObject({
    id: s.id,
    model: 'm2',
    effort: 'low',
  })
  expect(fakeCalls.at(-1)).toEqual({ call: 'configure', model: 'm2', effort: 'low' }) // the running adapter
  expect(await turn(h, s, 'b')).toMatchObject({ model: 'm2' })

  // null: back to the CLI's own default
  const back = await h.call<Session>('session.configure', { session: s.id, model: null })
  expect(back.model).toBeUndefined()
  expect(fakeCalls.at(-1)).toEqual({ call: 'configure', effort: 'low' })
  await expect(h.call('session.configure', { session: s.id, effort: '' })).rejects.toThrow(
    'effort must be a non-empty string or null',
  )
  await expect(h.call('session.configure', { session: s.id, model: 3 })).rejects.toThrow('model must be')

  await h.call('session.configure', { session: s.id, model: 'm3' })
  h.close()
  await servers.pop()!.stop()
  h = await hostd(fakeModels, h.home)
  expect((await h.call<Session[]>('session.list')).find((x) => x.id === s.id)).toMatchObject({
    model: 'm3',
    effort: 'low',
  })
  fakeCalls.length = 0
  expect(await turn(h, s, 'c')).toMatchObject({ model: 'm3' })
  expect(fakeCalls).toEqual([{ call: 'start', model: 'm3', effort: 'low' }]) // the fresh adapter starts with it
  h.close()
})

test('a retired key in a saved layer is dropped at start silently, an invalid value with a warning; a patch setting a retired key is refused', async () => {
  let h = await hostd()
  const p = await h.call<Project>('project.add', { path: await temp() })
  h.close()
  await servers.pop()!.stop()
  const db = openDb(h.home)
  db.setSettings('host', {
    shell: '/bin/sh',
    agents: { codex: { model: 'm', defaultPermission: 'ask' }, claude: { favorites: [] } },
  })
  db.setSettings(`local:${p.id}`, { factory: { inspector: 'x', wip: 2, proposals: -1 } })
  db.close()
  h = await hostd(fakeModels, h.home)
  const v = await h.call<SettingsView>('settings.get', { project: p.id })
  expect(v.host).toEqual({ shell: '/bin/sh', agents: { codex: { defaultPermission: 'ask' }, claude: {} } })
  expect(v.local).toEqual({ factory: { wip: 2 } })
  expect(v.warning).toBe('dropped from saved settings: local.factory.proposals must be a whole number, 0 or more')
  expect((await h.call<SettingsView>('settings.get')).warning).toBeUndefined() // the host layer lost retired keys only
  expect(await h.call('settings.setHost', { patch: { shell: '/bin/zsh' } })).toMatchObject({ shell: '/bin/zsh' })
  expect(await h.call('settings.setLocal', { project: p.id, patch: { factory: { wip: 3 } } })).toEqual({
    factory: { wip: 3 },
  })
  await expect(h.call('settings.setHost', { patch: { agents: { claude: { model: 'x' } } } })).rejects.toThrow(
    'unknown setting host.agents.claude.model',
  )
  await expect(h.call('settings.setHost', { patch: { agents: { codex: { favorites: ['a'] } } } })).rejects.toThrow(
    'unknown setting host.agents.codex.favorites',
  )
  await expect(h.call('settings.setLocal', { project: p.id, patch: { factory: { inspector: 'x' } } })).rejects.toThrow(
    'unknown setting local.factory.inspector',
  )
  h.close()
})

test("session.configure refuses before persisting: bad opencode id, an effort the listed model lacks, a live adapter's refusal", async () => {
  let refuse = false
  const picky: AdapterFactory = async (o) => {
    const a = await fake(o)
    return { ...a, configure: async (c) => (refuse ? Promise.reject(new Error('nope')) : a.configure!(c)) }
  }
  const h = await hostd(fakeModels, undefined, picky)
  const oc = await chat(h, { agent: 'opencode' })
  await expect(h.call('session.configure', { session: oc.id, model: 'big-pickle' })).rejects.toThrow(
    'opencode model must be provider/model, got big-pickle',
  )

  const s = await chat(h)
  const project = s.workspace.projectId
  await h.call('session.configure', { session: s.id, effort: 'max' }) // nothing listed yet: the CLI judges
  await h.call('agent.models', { agent: 'claude', project })
  await expect(h.call('session.configure', { session: s.id, effort: 'max' })).rejects.toThrow(
    'fake-default takes no effort max; one of low, high',
  )
  await expect(h.call('session.configure', { session: s.id, model: 'fake-big', effort: 'low' })).rejects.toThrow(
    'fake-big takes no effort low',
  )
  expect(await h.call('session.configure', { session: s.id, effort: 'high' })).toMatchObject({ effort: 'high' })
  expect(await h.call('session.configure', { session: s.id, model: 'unlisted', effort: 'x' })).toMatchObject({
    model: 'unlisted',
    effort: 'x',
  })

  await turn(h, s, 'a') // a live adapter
  refuse = true
  await expect(h.call('session.configure', { session: s.id, model: 'm9' })).rejects.toThrow('nope')
  expect((await h.call<Session[]>('session.list')).find((x) => x.id === s.id)).toMatchObject({
    model: 'unlisted',
    effort: 'x',
  })
  h.close()
})

test('agent.usage: cached 60 s per agent, a stale one read again behind it, refresh re-asks, one run in flight, failures redacted', async () => {
  const seen: { env?: Record<string, string>; cwd: string }[] = []
  let fail = false
  const h = await hostd(fakeModels, undefined, fake, async (o) => {
    seen.push({ env: o.env, cwd: o.cwd })
    if (fail) throw new Error(`denied for ${o.env?.KEY}`)
    return fakeUsage(o)
  })
  const [a, b] = await Promise.all([
    h.call<AgentUsage>('agent.usage', { agent: 'claude' }),
    h.call<AgentUsage>('agent.usage', { agent: 'claude' }),
  ])
  expect(a).toEqual(b)
  expect(a).toMatchObject({
    account: { kind: 'subscription', plan: 'max' },
    windows: [
      { label: '5h', usedPercent: 10 },
      { label: 'week', usedPercent: 20 },
    ],
  })
  expect(seen).toHaveLength(1)
  expect(seen[0]!.cwd).toBe(h.home)
  await h.call('agent.usage', { agent: 'claude' })
  expect(seen).toHaveLength(1)
  await h.call('agent.usage', { agent: 'codex' })
  expect(seen).toHaveLength(2) // per agent
  // A stale reading answers at once; the read behind it reaches every client.
  limits.usageTtl = 0
  expect(await h.call<AgentUsage>('agent.usage', { agent: 'claude' })).toEqual(a)
  await until(() => h.notes.find((n) => n.method === 'usage' && n.params.agent === 'claude'), 3000, 'usage note')
  expect(seen).toHaveLength(3)
  limits.usageTtl = 60_000
  await h.call('secret.set', { name: 'KEY', value: 'sk-very-secret-2' })
  await h.call('settings.setHost', { patch: { agents: { claude: { env: { KEY: '${secret:KEY}' } } } } })
  fail = true
  const r = await h.call<AgentUsage>('agent.usage', { agent: 'claude', refresh: true })
  expect(r).toMatchObject({ windows: [], error: 'denied for ${secret:KEY}' })
  expect(seen.at(-1)!.env?.KEY).toBe('sk-very-secret-2') // hostd resolves it; nothing returns it
  await expect(h.call('agent.usage', { agent: 'nope' })).rejects.toThrow('unknown agent nope')
  h.close()
})

test('agent.usage: hostd reads a logged-in agent again by itself (usagePollMs)', async () => {
  limits.usagePollMs = 100
  const h = await hostd()
  const a = await h.call<AgentUsage>('agent.usage', { agent: 'claude' })
  await until(
    () =>
      h.notes.find(
        (n) => n.method === 'usage' && n.params.agent === 'claude' && n.params.usage.fetchedAt > a.fetchedAt,
      ),
    3000,
    'polled usage',
  )
  h.close()
})

test('agent.usage: credits with nothing to show (balance 0, nothing used, no limit) come back as none', async () => {
  let balance = '0'
  const h = await hostd(fakeModels, undefined, fake, async (o) => ({
    ...(await fakeUsage(o)),
    credits: { balance, unlimited: false, source: 'codex' as const },
  }))
  expect((await h.call<AgentUsage>('agent.usage', { agent: 'codex' })).credits).toBeUndefined()
  balance = '5'
  expect((await h.call<AgentUsage>('agent.usage', { agent: 'codex', refresh: true })).credits).toMatchObject({
    balance: '5',
  })
  h.close()
})

test("agent.usage: the login's id, name and plan facts win over the adapter's plan", async () => {
  const { claudeStatus, claudeProfile } = accountProbe
  accountProbe.claudeProfile = () => ({ planDisplayName: 'Ultra', organizationRateLimitTier: 'default_claude_max_20x' })
  claudeAs('a@x', { subscriptionType: 'max' })
  try {
    const h = await hostd(fakeModels, undefined, fake, fakeUsage)
    await h.call('settings.setHost', { patch: { accounts: { 'claude:a@x': { name: 'Main' } } } })
    const u = await h.call<AgentUsage>('agent.usage', { agent: 'claude' })
    expect(u.account).toMatchObject({ id: 'a@x', plan: 'Ultra', name: 'Main', tier: 'default_claude_max_20x' })
    await h.call('settings.setHost', { patch: { accounts: { 'claude:a@x': { charge: '2026-12-11' } } } })
    const v = await h.call<AgentUsage>('agent.usage', { agent: 'claude', refresh: true })
    expect(v.account).toMatchObject({ name: 'Main', billing: { estimated: false } })
    expect(new Date(v.account!.billing!.next!).getUTCDate()).toBe(11)
    expect(v.account!.hidden).toBeUndefined()
    await h.call('settings.setHost', { patch: { accounts: { 'claude:a@x': { hidden: true } } } })
    const hid = await h.call<AgentUsage>('agent.usage', { agent: 'claude', refresh: true })
    expect(hid.account).toMatchObject({ hidden: true, name: 'Main', billing: { estimated: false } })
    await h.call('settings.setHost', { patch: { accounts: { 'claude:a@x': { hidden: null } } } })
    expect(
      (await h.call<AgentUsage>('agent.usage', { agent: 'claude', refresh: true })).account!.hidden,
    ).toBeUndefined()
    h.close()
  } finally {
    Object.assign(accountProbe, { claudeStatus, claudeProfile })
    resetAccounts()
  }
})

test("agent.usage: a running chat's rate-limit event updates the cache and notifies every client", async () => {
  let asked = 0
  const h = await hostd(fakeModels, undefined, fake, async (o) => (asked++, fakeUsage(o)))
  await h.call('agent.usage', { agent: 'claude' })
  const s = await chat(h)
  await turn(h, s, '!usage')
  const note = h.notes.find((n) => n.method === 'usage')
  expect(note?.params).toMatchObject({
    agent: 'claude',
    usage: {
      live: true,
      windows: [
        { label: 'week', usedPercent: 20 },
        { label: '5h', usedPercent: 90, status: 'warning' },
      ],
    },
  })
  expect(await h.call<AgentUsage>('agent.usage', { agent: 'claude' })).toEqual(note!.params.usage)
  expect(asked).toBe(1) // no polling, no re-ask
  expect(
    (await h.call<SessionEvent[]>('session.events', { session: s.id, since: 0 })).some(
      (e) => (e.type as string) === 'usage',
    ),
  ).toBe(false) // not logged
  h.close()
})

test("agent.usage: a live update with no percentage right after start keeps the full reading's", async () => {
  let asked = 0
  const h = await hostd(fakeModels, undefined, fake, async (o) => (asked++, fakeUsage(o)))
  const s = await chat(h)
  await turn(h, s, '!usage?') // nothing read yet: hostd just started
  const got = () =>
    h.notes.findLast(
      (n) =>
        n.method === 'usage'
        && n.params.usage.windows.find((w: { label: string }) => w.label === '5h')?.usedPercent !== null,
    )
  const u = await until(got)
  expect(u.params.usage.windows).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ label: '5h', usedPercent: 10 }),
      expect.objectContaining({ label: 'week', usedPercent: 20 }),
    ]),
  )
  expect(asked).toBe(1)
  await turn(h, s, '!usage?') // the known percentage stays
  expect(
    (await h.call<AgentUsage>('agent.usage', { agent: 'claude' })).windows.find((w) => w.label === '5h'),
  ).toMatchObject({ usedPercent: 10, status: 'ok' })
  h.close()
})

test("agent.usage: a window that began after the full reading does not take the old one's percentage", async () => {
  // the reading's 5h window ends at another time than the live update's
  const h = await hostd(fakeModels, undefined, fake, async () => ({
    windows: [{ label: '5h', usedPercent: 96, resetsAt: Date.now() - 1000 }],
  }))
  await h.call('agent.usage', { agent: 'claude' })
  await turn(h, await chat(h), '!usage?')
  expect((await h.call<AgentUsage>('agent.usage', { agent: 'claude' })).windows).toMatchObject([
    { label: '5h', usedPercent: null },
  ])
  h.close()
})

test('agent.usage: live updates with no percentage that come during a read take what it read', async () => {
  const read = Promise.withResolvers<void>()
  const h = await hostd(fakeModels, undefined, fake, async (o) => (await read.promise, fakeUsage(o)))
  const s = await chat(h)
  await turn(h, s, '!usage?') // starts the read
  await turn(h, s, '!usage?')
  read.resolve()
  const note = await until(() => h.notes.find((n) => n.method === 'usage' && n.params.usage.windows.length === 2))
  expect(note.params.usage).toMatchObject({
    live: true,
    windows: [
      { label: 'week', usedPercent: 20 },
      { label: '5h', usedPercent: 10, status: 'ok' },
    ],
  })
  h.close()
})

test('agent.usage: a failed read keeps the windows of a live update', async () => {
  const h = await hostd(fakeModels, undefined, fake, () => Promise.reject(new Error('denied')))
  await turn(h, await chat(h), '!usage')
  const note = await until(() => h.notes.find((n) => n.method === 'usage' && n.params.usage.error))
  expect(note.params.usage).toMatchObject({ windows: [{ label: '5h', usedPercent: 90 }], error: 'denied' })
  expect(
    (await h.call<AgentUsage>('agent.usage', { agent: 'claude', refresh: true })).windows, // failed again
  ).toMatchObject([{ usedPercent: 90 }])
  h.close()
})

test('fast mode: session.create and session.configure carry it to the adapter; refused where the listing has none', async () => {
  const h = await hostd()
  const s = await chat(h, { fast: true })
  expect(s.fast).toBe(true)
  await turn(h, s, 'a')
  expect(fakeCalls).toEqual([{ call: 'start', fast: true }])
  await h.call('agent.models', { agent: 'claude', project: s.workspace.projectId })
  await expect(h.call('session.configure', { session: s.id, model: 'fake-big' })).rejects.toThrow(
    'fake-big has no fast mode',
  )
  await expect(
    h.call('session.create', { workspace: s.workspace.id, agent: 'claude', model: 'fake-big', fast: true }),
  ).rejects.toThrow('fake-big has no fast mode')
  const off = await h.call<Session>('session.configure', { session: s.id, fast: null })
  expect(off.fast).toBeUndefined()
  expect(fakeCalls.at(-1)).toEqual({ call: 'configure' }) // fast off, model/effort the agent's own
  expect((await h.call<Session>('session.configure', { session: s.id, fast: true })).fast).toBe(true)
  expect(fakeCalls.at(-1)).toEqual({ call: 'configure', fast: true })
  await expect(h.call('session.configure', { session: s.id, fast: 'yes' })).rejects.toThrow(
    'fast must be true, false or null',
  )
  await expect(chat(h, { fast: 1 })).rejects.toThrow('fast must be true or false')
  h.close()
})

test('configFiles: no path built from a ${secret:…} value', () => {
  expect(configFiles({ HOME: '/h', CODEX_HOME: '/c', XDG_CONFIG_HOME: '/x' })).toEqual({
    claude: undefined,
    codex: '/c/config.toml',
    opencode: '/x/opencode/opencode.json',
    antigravity: undefined,
    grok: '/h/.grok/config.toml',
  })
  const s = configFiles({ HOME: '/h', CODEX_HOME: '${secret:dir}', XDG_CONFIG_HOME: '/${secret:x}' })
  expect([s.codex, s.opencode]).toEqual([undefined, undefined])
  expect(configFiles({ HOME: '${secret:home}' }).codex).toBeUndefined()
})
