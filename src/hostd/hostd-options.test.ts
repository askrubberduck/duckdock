import { afterEach, expect, test } from 'bun:test'

import {
  fake,
  fakeCalls,
  listCommands as fakeCommands,
  listModels as fakeModels,
  listUsage as fakeUsage,
} from '../adapters/fake.ts'
import type { Project, Session, SessionEvent, Workspace } from '../protocol.ts'
import { cleanup, client, servers, temp, until } from './hostd-harness.ts'
import { startServer } from './server.ts'

afterEach(async () => {
  fakeCalls.length = 0
  await cleanup()
})

test('session.configure options: checked against the listing, stored, and a start-only one restarts the agent before the next turn', async () => {
  const s0 = (await startServer(
    await temp(),
    () => fake,
    () => {},
    () => fakeModels,
    () => fakeUsage,
    () => fakeCommands,
  ))!
  servers.push(s0)
  const h = await client(s0.path)
  const p = await h.call<Project>('project.add', { path: await temp() })
  const w = await h.call<Workspace>('workspace.create', { project: p.id, mode: 'folder' })
  const s = await h.call<Session>('session.create', { workspace: w.id, agent: 'claude', plan: false })
  const turn = async (text: string) => {
    const since = (await h.call<SessionEvent[]>('session.events', { session: s.id, since: 0 })).length
    await h.call('session.send', { session: s.id, text })
    await until(
      async () =>
        (await h.call<SessionEvent[]>('session.events', { session: s.id, since })).find((e) => e.type === 'turn_end'),
      3000,
      'turn_end',
    )
    return (await h.call<SessionEvent[]>('session.events', { session: s.id, since }))
      .filter((e) => e.type === 'error')
      .map((e) => (e as { message: string }).message)
  }
  await turn('a')
  // nothing listed yet: hostd lists first rather than take an option unchecked
  await expect(h.call('session.configure', { session: s.id, options: { bogus: 'x' } })).rejects.toThrow(
    'claude has no option bogus',
  )
  expect((await h.call('agent.models', { agent: 'claude', project: p.id })).options).toEqual([
    {
      id: 'agent',
      name: 'Agent',
      values: [
        { id: 'build', name: 'build' },
        { id: 'plan', name: 'plan' },
      ],
      default: 'build',
    },
  ])
  await expect(h.call('session.configure', { session: s.id, options: { agent: 'nope' } })).rejects.toThrow(
    'Agent has no value nope; one of build, plan',
  )
  await expect(h.call('session.configure', { session: s.id, options: { bogus: 'x' } })).rejects.toThrow(
    'claude has no option bogus',
  )
  await expect(h.call('session.configure', { session: s.id, options: { agent: 3 } })).rejects.toThrow(
    'options.agent must be',
  )

  // effort alone: taken live, no restart
  await h.call('session.configure', { session: s.id, effort: 'low' })
  expect(await turn('b')).toEqual([])
  expect(fakeCalls.filter((c) => c.call === 'start')).toHaveLength(1)

  const c = await h.call<Session>('session.configure', { session: s.id, options: { agent: 'plan' } })
  expect(c.options).toEqual({ agent: 'plan' })
  expect(fakeCalls.at(-1)).toMatchObject({ call: 'configure', options: { agent: 'plan' } })
  expect(await turn('c')).toEqual(['agent options changed: the agent restarts with them'])
  expect(fakeCalls.filter((c) => c.call === 'start').at(-1)).toMatchObject({
    options: { agent: 'plan' },
    effort: 'low',
  })

  // null: back to the agent's default
  expect(
    (await h.call<Session>('session.configure', { session: s.id, options: { agent: null } })).options,
  ).toBeUndefined()
  expect(await turn('d')).toEqual(['agent options changed: the agent restarts with them'])
  expect(fakeCalls.filter((c) => c.call === 'start').at(-1)?.options).toBeUndefined()

  // concurrent changes of two ids both land (one configure at a time per chat)
  const both = await Promise.all([
    h.call<Session>('session.configure', { session: s.id, options: { agent: 'plan' } }),
    h.call<Session>('session.configure', { session: s.id, options: { agent: 'build' } }),
    h.call<Session>('session.configure', { session: s.id, effort: 'high' }),
  ])
  expect(both.at(-1)).toMatchObject({ options: { agent: 'build' }, effort: 'high' })

  // a new chat takes them at create, checked the same way
  await expect(
    h.call('session.create', { workspace: w.id, agent: 'claude', plan: false, options: { agent: 'nope' } }),
  ).rejects.toThrow('Agent has no value nope')
  const n = await h.call<Session>('session.create', {
    workspace: w.id,
    agent: 'claude',
    plan: false,
    options: { agent: 'plan' },
    prompt: 'hi',
  })
  expect(n.options).toEqual({ agent: 'plan' })
  await until(
    () => fakeCalls.findLast((c) => c.call === 'start')?.options?.agent === 'plan',
    3000,
    "the new chat's start",
  )
  h.close()
})

// typesafe.models: GET <typesafe.url>/models with the host's key, the fixture's names; a refusal its HTTP status.
test('typesafe.models: the names /models lists, asked with the key; a refusal is an error and no models', async () => {
  const fx = await Bun.file(new URL('./fixtures/systemone-models.json', import.meta.url)).json()
  const asked: { path: string; auth: string | null }[] = []
  using api = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: (r) => (
      asked.push({ path: new URL(r.url).pathname, auth: r.headers.get('authorization') }),
      asked.length > 1 ? new Response('no', { status: 403 }) : Response.json(fx.response)
    ),
  })
  const s = (await startServer(await temp(), () => fake))!
  servers.push(s)
  const h = await client(s.path)
  await h.call('secret.set', { name: 'TYPESAFE_API_KEY', value: 'dk-1' })
  // a 0.9.0 client's patch and read (before 0.10.0): its typesafe goes to decision.typesafe and comes back as both
  const url = `http://127.0.0.1:${api.port}/v1/`
  expect(await h.call('settings.setHost', { patch: { typesafe: { url } } })).toMatchObject({
    decision: { typesafe: { url } },
    typesafe: { url },
  })
  expect((await h.call('settings.get', {})).host).toMatchObject({ decision: { typesafe: { url } }, typesafe: { url } })
  expect(await h.call('typesafe.models')).toEqual({ models: ['jev-latest', 'jev-2'] })
  expect(asked).toEqual([{ path: '/v1/models', auth: 'Bearer dk-1' }])
  expect(await h.call('typesafe.models')).toEqual({ models: [], error: 'HTTP 403' })
})
