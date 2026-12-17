import { afterEach, expect, test } from 'bun:test'

import { fake } from '../adapters/fake.ts'
import type { AdapterStart, SessionEvent } from '../protocol.ts'
import { chat, cleanup, client, start, temp, types, until, waitStatus } from './hostd-harness.ts'

afterEach(cleanup)

const outs = (c: Awaited<ReturnType<typeof client>>, session: string) =>
  c.notes
    .filter((n) => n.method === 'output' && n.params.session === session)
    .map((n) => n.params as { id: string; tail: string })

test("output, pending: a running shell's and tool call's tail (a call's pending first) goes to the chat's subscribers, redacted, before its end", async () => {
  const { path } = await start(await temp())
  const c = await client(path)
  await c.call('secret.set', { name: 'TOK', value: 'tok-value-123' })
  const s = await chat(c, await temp(), 'folder', { env: { TOK: '${secret:TOK}' } } as any)
  const other = await client(path)
  await c.call('session.events', { session: s.id, since: 0 }) // subscribes

  await c.call('session.send', { session: s.id, text: '!out tok-value-123' })
  await waitStatus(c, s.id, 'idle')
  const call = c.events(s.id).find((e): e is Extract<SessionEvent, { type: 'tool_call' }> => e.type === 'tool_call')!
  expect(
    outs(c, s.id)
      .filter((o) => o.id === call.id)
      .map((o) => o.tail),
  ).toEqual(['one\n${secret:TOK}']) // the chunks batched, whole lines, redacted
  expect(c.notes.filter((n) => n.method === 'pending').map((n) => n.params)).toEqual([
    { session: s.id, id: call.id, name: 'Bash' },
  ]) // its call still being written
  expect(types(await c.call('session.events', { session: s.id, since: 0 }))).not.toContain('output') // not logged
  expect(types(await c.call('session.events', { session: s.id, since: 0 }))).not.toContain('pending')
  expect(other.notes.some((n) => n.method === 'output' || n.method === 'pending')).toBe(false) // not subscribed
  const { id } = await c.call('session.shell', {
    session: s.id,
    command: 'echo one; echo tok-value-123; sleep 0.6; echo two; sleep 0.6',
  })
  await until(() => outs(c, s.id).some((o) => o.id === id))
  expect(outs(c, s.id).find((o) => o.id === id)!.tail).toBe('one\n${secret:TOK}')
  await until(() => c.events(s.id).some((e) => e.type === 'shell_end'))
  await Bun.sleep(300)
  const notes = c.notes.filter(
    (n) => (n.method === 'output' && n.params.id === id) || (n.method === 'event' && n.params.type === 'shell_end'),
  )
  expect(notes.at(-1)!.method).toBe('event') // nothing after its end
  expect(notes.some((n) => n.method === 'output' && n.params.tail === 'one\n${secret:TOK}\ntwo')).toBe(true)

  other.close()
  c.close()
})

test("live: the answer as it is written goes to the chat's subscribers alone, whole and then what it gained, redacted, a line without its newline too; never logged", async () => {
  const { path } = await start(await temp())
  const c = await client(path)
  await c.call('secret.set', { name: 'TOK', value: 'tok-value-123' })
  await c.call('settings.dock', { dock: { stream: true } }) // live text, off by default
  const s = await chat(c, await temp(), 'folder', { env: { TOK: '${secret:TOK}' } } as any)
  const other = await client(path)
  await c.call('session.events', { session: s.id, since: 0 }) // subscribes
  await c.call('session.send', { session: s.id, text: '!stream the key is tok-value-123 and then some more' })
  await waitStatus(c, s.id, 'idle')
  const lives = c.notes.filter((n) => n.method === 'live' && n.params.session === s.id).map((n) => n.params)
  expect(lives[0]).toMatchObject({ kind: 'text', at: 0, full: true }) // whole first, then what it gained
  expect(lives.slice(1).some((p) => !p.full && p.at > 0)).toBe(true)
  const text = lives.reduce((t: string, p) => (p.full ? p.chunk : (expect(p.at).toBe(t.length), t + p.chunk)), '')
  expect(text).toBe('the key is ${secret:TOK} and th') // its last 12 wait: a secret may begin there
  expect(types(await c.call('session.events', { session: s.id, since: 0 }))).not.toContain('delta')
  expect(other.notes.some((n) => n.method === 'live')).toBe(false) // not subscribed
  other.close()
  c.close()
})

// A client that subscribes mid-block drops its gains till a whole one: hostd sends it the open block whole at once,
// not at the next LIVE_FULL_MS, so its text does not freeze.
test('live: a late subscriber gets the open block whole', async () => {
  const { path } = await start(await temp())
  const c = await client(path)
  await c.call('settings.dock', { dock: { stream: true } })
  const s = await chat(c, await temp(), 'folder')
  await c.call('session.events', { session: s.id, since: 0 })
  const late = await client(path)
  await c.call('session.send', { session: s.id, text: '!stream the quick brown fox jumps over the lazy dog again' })
  await until(() => c.notes.some((n) => n.method === 'live')) // the block is open, its second half 300 ms away
  await late.call('session.events', { session: s.id, since: 0 })
  await waitStatus(c, s.id, 'idle')
  const lives = late.notes.filter((n) => n.method === 'live').map((n) => n.params)
  expect(lives[0]).toMatchObject({ at: 0, full: true })
  late.close()
  c.close()
})

// A catch-up read of a chat already subscribed sends no open block whole again: only a new subscriber needs it.
test('live: a catch-up read by a subscriber sends no block whole again', async () => {
  const { path } = await start(await temp())
  const c = await client(path)
  await c.call('settings.dock', { dock: { stream: true } })
  const s = await chat(c, await temp(), 'folder')
  await c.call('session.events', { session: s.id, since: 0 })
  await c.call('session.send', { session: s.id, text: '!stream the quick brown fox jumps over the lazy dog again' })
  await until(() => c.notes.some((n) => n.method === 'live'))
  await c.call('session.events', { session: s.id, since: 0 }) // a reconnect's catch-up
  await waitStatus(c, s.id, 'idle')
  expect(c.notes.filter((n) => n.method === 'live' && n.params.full).length).toBe(1) // the first alone
  c.close()
})

// A call a running background task carries on (a codex terminal) keeps its output past its turn: it streams on to the
// chat's subscribers, and session.taskOutput reads it, the task having no output file.
test("output: a background task's call streams past its turn; taskOutput reads its tail", async () => {
  const { path } = await start(await temp())
  const c = await client(path)
  const s = await chat(c, await temp(), 'folder')
  await c.call('session.events', { session: s.id, since: 0 })
  await c.call('session.send', { session: s.id, text: '!bgout listening on 3000' })
  await waitStatus(c, s.id, 'idle')
  const call = c.events(s.id).find((e): e is Extract<SessionEvent, { type: 'tool_call' }> => e.type === 'tool_call')!
  await until(() => outs(c, s.id).some((o) => o.id === call.id && o.tail.includes('3000')))
  expect(outs(c, s.id).at(-1)!.tail).toBe('started\nlistening on 3000') // what the turn had too
  expect(await c.call('session.taskOutput', { session: s.id, task: call.id })).toEqual({
    text: 'started\nlistening on 3000\n',
    truncated: false,
  })
  c.close()
})

// The app layer's suggest switch reaches a paid agent's chat, read as it changes; claude suggests at no cost, unasked.
test('suggest: the app switch reaches a codex chat live; a claude chat gets none', async () => {
  const starts = new Map<string, AdapterStart>()
  const { path } = await start(await temp(), async (o) => (starts.set(o.cwd, o), fake(o)))
  const c = await client(path)
  const codex = await chat(c, await temp(), 'folder', { agent: 'codex' })
  const claude = await chat(c, await temp(), 'folder')
  for (const s of [codex, claude]) {
    await c.call('session.send', { session: s.id, text: 'hi' })
    await waitStatus(c, s.id, 'idle')
  }
  const on = starts.get(codex.workspace.dir)!.suggest!
  expect(on()).toBe(false) // off by default
  await c.call('settings.dock', { dock: { suggest: true } })
  expect(on()).toBe(true)
  expect(starts.get(claude.workspace.dir)!.suggest).toBeUndefined()
  c.close()
})
