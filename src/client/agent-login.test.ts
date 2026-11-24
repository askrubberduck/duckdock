import { expect, jest, test } from 'bun:test'

import { AGENT_TRAITS } from '../agents.ts'
import { AGENTS } from '../protocol.ts'
import { deviceRow, loginHow, SIGN_IN_MS, signIn, type SignIn } from './agent-login.ts'
import type { ClientUpdate } from './types.ts'

// A client whose agent.login answers at once; its notifications sent by hand.
function fake() {
  const ons: ((u: ClientUpdate) => void)[] = [],
    calls: [string, unknown][] = []
  return {
    calls,
    send: (u: ClientUpdate) => ons.forEach((f) => f(u)),
    client: {
      on: (f: (u: ClientUpdate) => void) => (ons.push(f), () => ons.splice(ons.indexOf(f), 1).length > 0),
      call: (async (_h: string, m: string, p: unknown) => (
        calls.push([m, p]),
        m === 'agent.login' ? { id: 'l1', url: 'https://x/device', code: 'C0DE' } : {}
      )) as never,
    },
  }
}

test('a sign-in: asked, then its page and code, then its end by its id alone; a cancel after its end sends nothing', async () => {
  const f = fake(),
    seen: SignIn[] = []
  const cancel = signIn(f.client, 'vps1', 'codex', 'device', (s) => seen.push(s))
  await Bun.sleep(0)
  f.send({ type: 'login', host: 'vps1', id: 'other', ok: true }) // another sign-in's
  f.send({ type: 'login', host: 'vps1', id: 'l1', ok: false, error: 'expired' })
  expect(seen).toEqual([
    { state: 'asking' },
    { state: 'waiting', url: 'https://x/device', code: 'C0DE' },
    { state: 'failed', error: 'expired' },
  ])
  cancel()
  expect(f.calls).toEqual([['agent.login', { agent: 'codex', how: 'device' }]])
})

test('an end that comes before the reply is kept; a host gone mid-way gives up after SIGN_IN_MS', async () => {
  const f = fake(),
    seen: SignIn[] = []
  f.client.call = (async (_h: string, m: string) => {
    if (m === 'agent.login') f.send({ type: 'login', host: 'local', id: 'l1', ok: true }) // before the reply lands
    return { id: 'l1', url: 'https://x/oauth' }
  }) as never
  signIn(f.client, 'local', 'codex', 'browser', (s) => seen.push(s))
  await Bun.sleep(0)
  expect(seen.at(-1)).toEqual({ state: 'done' })
  const g = fake(),
    late: SignIn[] = []
  jest.useFakeTimers()
  try {
    signIn(g.client, 'vps1', 'codex', 'device', (s) => late.push(s))
    await Promise.resolve()
    jest.advanceTimersByTime(SIGN_IN_MS)
    expect(late.at(-1)).toEqual({ state: 'failed', error: '' })
  } finally {
    jest.useRealTimers()
  }
})

test('a cancel while it runs ends it on its host', async () => {
  const f = fake()
  const cancel = signIn(f.client, 'local', 'codex', 'browser', () => {})
  await Bun.sleep(0)
  cancel()
  expect(f.calls.at(-1)).toEqual(['agent.loginCancel', { id: 'l1' }])
})

test("a browser sign-in only on local; the device row where the plain login is not one; hostd's logins are the traits'", async () => {
  expect([loginHow('local'), loginHow('local', true), loginHow('vps1'), loginHow('local', false, false)]).toEqual([
    'browser',
    'device',
    'device',
    'device',
  ])
  expect([deviceRow('local', 'codex'), deviceRow('vps1', 'codex'), deviceRow('local', 'claude')]).toEqual([
    true,
    false,
    false,
  ])
  const { logins } = await import('../adapters/index.ts')
  expect(Object.keys(logins).sort()).toEqual(AGENTS.filter((a) => AGENT_TRAITS[a].hostLogin).sort())
})
