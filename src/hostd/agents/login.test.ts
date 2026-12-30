// agent.login: a sign-in hostd runs on its host (codex's app-server login), its page and code back at once, its end to
// every client as a login notification; agent.loginCode types a code page's code back (claude's); agent.loginCancel
// ends it; an agent that signs in through its CLI is refused.
import { afterEach, expect, test } from 'bun:test'

import type { AgentLogin, AgentLoginHow } from '../../protocol.ts'
import { cleanup, client, start, temp, until } from '../hostd-harness.ts'

afterEach(cleanup)

test("a sign-in's page and code come back; its end reaches every client; a cancel ends it; a CLI's agent is refused", async () => {
  const runs: { how: AgentLoginHow; end: (r: { ok: boolean; error?: string }) => void; cancelled: boolean }[] = []
  const login: AgentLogin = async (_o, how) => {
    const done = Promise.withResolvers<{ ok: boolean; error?: string }>()
    const r = { how, end: done.resolve, cancelled: false }
    runs.push(r)
    return {
      url: how === 'device' ? 'https://auth.example/device' : 'https://auth.example/oauth',
      ...(how === 'device' && { code: 'ABCD-1234' }),
      done: done.promise,
      cancel: () => ((r.cancelled = true), done.resolve({ ok: false, error: 'cancelled' })),
    }
  }
  const s = await start(await temp(), undefined, undefined, login)
  const a = await client(s.path),
    b = await client(s.path)
  const dev = await a.call('agent.login', { agent: 'codex', how: 'device' })
  expect(dev).toMatchObject({ url: 'https://auth.example/device', code: 'ABCD-1234' })
  runs[0]!.end({ ok: true })
  await until(() => b.notes.find((n) => n.method === 'login' && n.params.id === dev.id))
  expect(b.notes.find((n) => n.method === 'login')!.params).toEqual({ id: dev.id, ok: true })

  const web = await a.call('agent.login', { agent: 'codex', how: 'browser' })
  expect(web).toEqual({ id: expect.any(String), url: 'https://auth.example/oauth' })
  await a.call('agent.loginCancel', { id: web.id })
  expect(runs[1]!.cancelled).toBe(true)
  await until(() => a.notes.find((n) => n.method === 'login' && n.params.id === web.id))
  expect(a.notes.findLast((n) => n.method === 'login')!.params).toEqual({ id: web.id, ok: false, error: 'cancelled' })

  await expect(a.call('agent.login', { agent: 'opencode', how: 'browser' })).rejects.toMatchObject({ kind: 'refused' })
  await expect(a.call('agent.loginCode', { id: dev.id, code: 'x' })).rejects.toMatchObject({ kind: 'refused' })
})

test("a code page's sign-in: its ways reach the adapter, its code goes back, its end reaches the clients", async () => {
  const got: { ways?: object; code?: string } = {}
  const done = Promise.withResolvers<{ ok: boolean; error?: string }>()
  const login: AgentLogin = async (_o, _how, ways) => (
    (got.ways = ways),
    {
      url: 'https://claude.example/oauth/authorize?code=true',
      done: done.promise,
      cancel: () => {},
      send: (code) => ((got.code = code), done.resolve({ ok: true })),
    }
  )
  const s = await start(await temp(), undefined, undefined, login)
  const a = await client(s.path)
  const r = await a.call('agent.login', { agent: 'claude', how: 'device', console: true })
  expect(r).toEqual({ id: expect.any(String), url: 'https://claude.example/oauth/authorize?code=true', paste: true })
  expect(got.ways).toEqual({ console: true })
  await a.call('agent.loginCode', { id: r.id, code: 'abc#state' })
  expect(got.code).toBe('abc#state')
  await until(() => a.notes.find((n) => n.method === 'login' && n.params.id === r.id))
  expect(a.notes.findLast((n) => n.method === 'login')!.params).toEqual({ id: r.id, ok: true })
})
