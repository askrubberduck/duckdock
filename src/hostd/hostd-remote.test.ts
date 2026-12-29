import { afterEach, expect, test } from 'bun:test'
import { chmodSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { claude } from '../adapters/claude.ts'
import { limits } from '../node/limits.ts'
import { type AdapterFactory, HostError, type Session, type SessionEvent } from '../protocol.ts'
import { chat, cleanup, client, manual, PNG, repo, servers, start, temp, until, waitStatus } from './hostd-harness.ts'
import { idleLimits } from './sessions-turns.ts'

const saved = { ...limits },
  idle = { ...idleLimits }
afterEach(async () => {
  await cleanup()
  Object.assign(limits, saved)
  Object.assign(idleLimits, idle)
})

// hostd on home, and again after a stop.
async function host(home: string, factory: AdapterFactory) {
  let server = await start(home, factory)
  const h = {
    c: await client(server.path),
    async stop() {
      await server.stop()
      servers.splice(servers.indexOf(server), 1)
    },
    async again() {
      await h.stop()
      server = await start(home, factory)
      h.c = await client(server.path)
    },
    row: async (id: string) => (await h.c.call<Session[]>('session.list')).find((x) => x.id === id)!,
    events: (id: string) => h.c.call<SessionEvent[]>('session.events', { session: id, since: 0 }),
    errors: async (id: string) => (await h.events(id)).flatMap((e) => (e.type === 'error' ? [e.message] : [])),
  }
  return h
}

// The real claude adapter on a CLI that says what claude says when the human acts on claude.ai (fake-claude.ts "web …").
test('remote: what the human does on claude.ai reaches the chat once; a wider permission mode runs no tool; a restart takes up the same link', async () => {
  const dir = await temp(),
    log = join(dir, 'log'),
    binary = join(dir, 'claude')
  const cli = join(import.meta.dir, '../adapters/fixtures/fake-claude.ts')
  writeFileSync(binary, `#!/bin/sh\nexec ${process.execPath} ${cli} "$@"\n`)
  chmodSync(binary, 0o755)
  const h = await host(await temp(), (o) =>
    claude({ ...o, binary, env: { ...o.env, FAKE_CLAUDE_LOG: log, FAKE_CLAUDE_PNG: PNG } }),
  )
  const asked = async (subtype: string) =>
    (await Bun.file(log).text())
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l).request)
      .filter((r) => r?.subtype === subtype)
  const s = await chat(h.c, await temp(), 'folder', { permission: 'ask' })
  const on = await h.c.call<Session>('session.remote', { session: s.id, on: true })
  expect(on.remote).toBe('https://claude.ai/code/session_fake1')
  expect(await asked('remote_control')).toMatchObject([{ enabled: true, name: s.title }])

  // One send here is one turn; "web said" makes a second of its own.
  const ends = async () => (await h.events(s.id)).filter((e) => e.type === 'turn_end').length
  let turns = 0
  const send = async (text: string, n = 1) => {
    const since = (await h.row(s.id)).lastSeq
    await h.c.call('session.send', { session: s.id, text })
    turns += n
    await until(async () => (await ends()) === turns && (await h.row(s.id)).status === 'idle')
    return (await h.events(s.id)).filter((e) => e.seq > since)
  }
  const said = await send('web said', 2)
  expect(said.flatMap((e) => (e.type === 'user' || e.type === 'assistant_text' ? [e.text] : []))).toEqual([
    'web said',
    'ok',
    'from the web',
    'seen',
  ])
  expect(said.findLast((e) => e.type === 'user')).toMatchObject({ images: [{ mime: 'image/png' }] })
  for (const d of ['allow', 'deny'])
    expect((await send(`web ${d}`)).find((e) => e.type === 'approval_resolved')).toMatchObject({
      id: `toolu_${d}`,
      decision: d,
      by: 'agent',
    })
  expect((await send('web mode')).findLast((e) => e.type === 'assistant_text')).toMatchObject({
    text: 'deny, then run',
  })
  expect((await asked('set_permission_mode')).map((r) => r.mode)).toEqual(['plan', 'plan']) // its start's, then set back
  // a plan approved there goes on in the chat's own mode, out of plan mode
  await send('web plan')
  expect((await asked('set_permission_mode')).at(-1)?.mode).toBe('default')
  expect((await h.row(s.id)).plan).toBeUndefined()
  await send('web pick')
  expect(await h.row(s.id)).toMatchObject({ model: 'big', title: 'named on the web' })
  expect((await send('web stop')).filter((e) => e.type === 'error')).toEqual([])

  const permit = (permission: Session['permission']) => h.c.call('session.configure', { session: s.id, permission })
  await permit('bypass') // its next claude starts in bypass
  await h.again()
  await until(async () => (await asked('remote_control')).length === 2)
  expect((await asked('remote_control'))[1]).toMatchObject({ reattach_session_id: 'cse_fake1' })
  expect((await h.row(s.id)).remote).toBe(on.remote)
  // the login is gone: off, in claude's words
  await until(async () => (await h.row(s.id)).status === 'idle')
  // back in ask here: claude.ai cannot return it to the bypass its claude started in
  await permit('ask')
  expect((await asked('set_permission_mode')).at(-1)?.mode).toBe('default')
  expect((await send('web bypass')).findLast((e) => e.type === 'assistant_text')).toMatchObject({
    text: 'deny, then run',
  })
  await send('web gone')
  expect((await h.row(s.id)).remote).toBeUndefined()
  expect(await h.errors(s.id)).toEqual(['Remote Control: Remote Control requires a claude.ai subscription.'])
}, 30_000)

test("remote: Claude chats alone, one its agent has read: another agent's and a fresh fork's are refused, a switch to another agent turns it off", async () => {
  Object.assign(limits, { remoteTickMs: 20 })
  const m = manual(),
    h = await host(await temp(), m.factory)
  const s = await chat(h.c, await temp(), 'folder')
  await h.c.call('session.send', { session: s.id, text: 'hi' })
  m.emit({ type: 'turn_complete' })
  await waitStatus(h.c, s.id, 'idle')
  const f = await h.c.call<Session>('session.fork', { session: s.id, seq: (await h.row(s.id)).lastSeq })
  const on = () => h.c.call('session.remote', { session: f.id, on: true }).then(String, (e: Error) => e.message)
  expect(await on()).toContain('send a message here first')
  await h.c.call('session.configure', { session: f.id, agent: 'codex' })
  expect(await on()).toContain('only a Claude chat can use it')

  const said = [expect.stringContaining('only a Claude chat can use it')]
  await h.c.call('session.remote', { session: s.id, on: true })
  await h.c.call('session.configure', { session: s.id, agent: 'codex' })
  await until(async () => (await h.row(s.id)).remote === undefined)
  expect(await h.errors(s.id)).toEqual(said)
  await Bun.sleep(100) // off in the DB too: the next looks find no chat to turn off
  expect(await h.errors(s.id)).toEqual(said)
})

test('remote: an idle chat keeps its agent; a lost link is said once and made again; a refused one turns Remote off', async () => {
  Object.assign(idleLimits, { idleMs: 100, sweepMs: 20 })
  Object.assign(limits, { remoteTickMs: 20 })
  const m = manual(),
    h = await host(await temp(), m.factory)
  const dir = await temp()
  const s = await chat(h.c, dir, 'folder')
  await h.c.call('secret.set', { name: 'API_KEY', value: 'sk-remote-5ecret' })
  await h.c.call('session.rename', { session: s.id, title: 'deploy sk-remote-5ecret' })
  let named = ''
  m.remote.link = async (_, name) => ((named = name), 'cse_fake1')
  await h.c.call('session.remote', { session: s.id, on: true })
  expect(named).toBe('deploy ${secret:API_KEY}')
  m.remote.link = async () => {
    throw new Error('fetch failed')
  }
  m.emit({ type: 'remote_lost', message: 'fetch failed' })
  await until(() => m.seen.remote.length >= 4) // tried again and again
  expect(await h.errors(s.id)).toEqual([expect.stringContaining('Remote Control: not connected (fetch failed)')])
  m.remote.link = async (id) => id ?? 'cse_new'
  const n = m.seen.remote.length
  await until(() => m.seen.remote.length > n)
  expect(m.seen.remote.at(-1)).toBe('cse_fake1')
  // Answered on claude.ai: an answer from here is refused, the log keeps the one that counted.
  await h.c.call('session.send', { session: s.id, text: 'go' })
  m.emit({ type: 'approval_request', id: 'q1', tool: 'Bash', input: { command: 'ls' } })
  await waitStatus(h.c, s.id, 'needs-approval')
  m.emit({ type: 'ask_away', id: 'q1' })
  const late = h.c.call('session.approve', { session: s.id, id: 'q1', decision: 'deny' })
  expect(await late.then(String, (e: Error) => e.message)).toContain('answered on claude.ai already')
  m.emit({ type: 'ask_closed', id: 'q1', allowed: true })
  m.emit({ type: 'turn_complete' })
  await waitStatus(h.c, s.id, 'idle')
  expect((await h.events(s.id)).find((e) => e.type === 'approval_resolved')).toMatchObject({ decision: 'allow' })
  // Past the idle stop: its agent runs on. One that died starts again by itself.
  await Bun.sleep(200)
  expect([m.seen.starts.length, m.seen.stopped]).toEqual([1, 0])
  m.emit({ type: 'exit', message: 'claude exited' })
  await until(() => m.seen.starts.length === 2)
  // Settings changed while the human writes on claude.ai alone: no send from here restarts it, so the look does.
  await h.c.call('settings.setHost', { patch: { env: { NEW: '1' } } })
  await until(() => m.seen.starts.length === 3 && m.seen.remote.at(-1) === 'cse_fake1')
  expect(m.seen.starts[2]!.env).toMatchObject({ NEW: '1' })
  expect((await h.row(s.id)).remote).toBe('https://claude.ai/code/cse_fake1')

  m.remote.link = async () => {
    throw new HostError('refused', 'run `claude auth login`')
  }
  m.emit({ type: 'remote_lost', message: 'fetch failed' })
  await until(async () => (await h.row(s.id)).remote === undefined)
  expect((await h.errors(s.id)).at(-1)).toBe('Remote Control: run `claude auth login`')
})

test('remote: off, a removal and a hostd stop win over an on under way; an archived workspace turns it off', async () => {
  for (const end of ['off', 'remove', 'stop'] as const) {
    const m = manual(),
      h = await host(await temp(), m.factory),
      made = Promise.withResolvers<string>()
    m.remote.link = () => made.promise
    const s = await chat(h.c, await temp(), 'folder')
    const on = h.c.call('session.remote', { session: s.id, on: true }).catch(() => null)
    await until(() => m.seen.remote.length === 1)
    if (end === 'off') await h.c.call('session.remote', { session: s.id, on: false })
    else if (end === 'remove') await h.c.call('session.remove', { session: s.id })
    else await h.stop()
    made.resolve('cse_late')
    await on
    await until(() => m.seen.remote.at(-1) === 'off')
    if (end === 'off') expect((await h.row(s.id)).remote).toBeUndefined()
  }
  const home = await temp(),
    m = manual(),
    h = await host(home, m.factory)
  const s = await chat(h.c, await repo(), 'worktree')
  await h.c.call('session.remote', { session: s.id, on: true })
  await h.c.call('workspace.archive', { id: s.workspace.id })
  expect((await h.row(s.id)).remote).toBeUndefined()
})
