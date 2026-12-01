import { expect, jest, test } from 'bun:test'

import { AGENT_TRAITS } from '../agents.ts'
import { AGENTS } from '../protocol.ts'
import { deviceRow, loginHow, SIGN_IN_MS, signIn, signInWait, type SignIn } from './agent-login.ts'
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
  f.send({ type: 'usage', host: 'local', agent: 'codex', usage: { windows: [] } as never }) // no account: waits on
  expect(seen.at(-1)?.state).toBe('asking') // its end came before its page
  f.send({ type: 'usage', host: 'local', agent: 'codex', usage: { account: { kind: 'subscription' } } as never })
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

test("done waits for its host's account of that agent: its plan and email, or none after accountMs", async () => {
  const f = fake(),
    seen: SignIn[] = []
  signIn(f.client, 'vps1', 'codex', 'device', (s) => seen.push(s))
  await Bun.sleep(0)
  const usage = (host: string, agent: 'codex' | 'claude') =>
    f.send({
      type: 'usage',
      host,
      agent,
      usage: { account: { kind: 'subscription', plan: 'plus', email: 'a@b.c' } } as never,
    })
  usage('vps1', 'codex') // before its end: an earlier reading
  f.send({ type: 'login', host: 'vps1', id: 'l1', ok: true })
  usage('local', 'codex')
  usage('vps1', 'claude')
  expect(seen.at(-1)?.state).toBe('waiting')
  usage('vps1', 'codex')
  expect(seen.at(-1)).toEqual({ state: 'done', account: { plan: 'plus', email: 'a@b.c' } })
  const g = fake(),
    bare: SignIn[] = []
  const was = signInWait.accountMs
  signInWait.accountMs = 10
  try {
    const cancel = signIn(g.client, 'vps1', 'codex', 'device', (s) => bare.push(s))
    await Bun.sleep(0)
    g.send({ type: 'login', host: 'vps1', id: 'l1', ok: true })
    cancel() // the dialog closed while it waits: its sign-in has ended, nothing to cancel
    expect(g.calls.map(([m]) => m)).toEqual(['agent.login'])
    const h = fake()
    signIn(h.client, 'vps1', 'codex', 'device', (s) => bare.push(s))
    await Bun.sleep(0)
    h.send({ type: 'login', host: 'vps1', id: 'l1', ok: true })
    await Bun.sleep(30)
    expect(bare.at(-1)).toEqual({ state: 'done' })
  } finally {
    signInWait.accountMs = was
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
  const { modules } = await import('../adapters/index.ts')
  const ms = await Promise.all(AGENTS.map((a) => modules[a]()))
  expect(ms.map((m) => !!m.login)).toEqual(AGENTS.map((a) => AGENT_TRAITS[a].hostLogin))
  expect(ms.map((m) => !!m.loginPolicy)).toEqual(AGENTS.map((a) => AGENT_TRAITS[a].loginPolicy))
})
