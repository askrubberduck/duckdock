// The factory line's acts after an await (factory.ts send, judgeNow): what changed meanwhile wins, on scripted agents.
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { AdapterFactory, FactoryItem, Session } from '../protocol.ts'
import { aTick, fakeGh, until, shared } from './hostd-harness.ts'

fakeGh()
const h = shared() // after fakeGh: its gh on PATH before this hostd starts

// git on PATH, as is, but workspace.status's last call waits while the file block exists (hit: it is waiting).
let bin = ''
beforeAll(() => {
  bin = mkdtempSync(join(tmpdir(), 'duckdock-git-'))
  writeFileSync(
    join(bin, 'git'),
    `#!/bin/sh\ncase "$*" in *upstream:track*) [ -e "${bin}/block" ] && touch "${bin}/hit"; n=0; while [ -e "${bin}/block" ] && [ $n -lt 400 ]; do sleep 0.05; n=$((n+1)); done;; esac\nexec ${Bun.which('git')} "$@"\n`,
  )
  chmodSync(join(bin, 'git'), 0o755)
  process.env.PATH = `${bin}:${process.env.PATH}`
})
afterAll(() => {
  process.env.PATH = process.env.PATH!.replace(`${bin}:`, '') // only its own: fakeGh restores its own
  rmSync(bin, { recursive: true, force: true })
})

test('a judgment whose chat went on during its look at the worktree (a turn, a question) judges nothing', async () => {
  const { a, c, p, item } = await h.line('held', { retries: 0 })
  await c.call('factory.enqueue', { project: p.id, key: 'ENG-1' })
  await until(() => (a.emits.length ? true : null), 10_000, 'its prompt')
  const it = await item('ENG-1')
  writeFileSync(join(bin, 'block'), '')
  a.emits[0]!({ type: 'turn_complete' }) // no commits: with retries 0, judged it parks
  await until(() => (existsSync(join(bin, 'hit')) ? true : null), 10_000, "the judgment's look")
  await c.call('session.send', { session: it.session, text: 'one more thing' })
  a.emits[1]!({ type: 'question', id: 'q1', questions: [{ text: '?', options: [{ label: 'y' }] }] })
  await until(async () => ((await item('ENG-1')).ask ? true : null), 10_000, 'the ask')
  rmSync(join(bin, 'block'))
  await aTick()
  expect(await item('ENG-1')).toMatchObject({ state: 'working', attempts: 0, ask: { id: 'q1' } })
}, 20_000)

test("a stop while a retry's send waits on a trust restart: the send is dropped, the chat stays idle", async () => {
  let stopping = false,
    release = () => {}
  const gate = new Promise<void>((r) => (release = r))
  const slowStop =
    (f: AdapterFactory): AdapterFactory =>
    async (o) => ({ ...(await f(o)), stop: () => ((stopping = true), gate) })
  const { a, c, p, item } = await h.line('held', { retries: 1 }, slowStop)
  try {
    await c.call('factory.enqueue', { project: p.id, key: 'ENG-1' })
    await until(() => (a.emits.length ? true : null), 10_000, 'its prompt')
    await c.call('project.setTrust', { project: p.id, mode: 'trusted' }) // the agent started untrusted: the next send restarts it
    a.emits[0]!({ type: 'turn_complete' }) // no commits: a retry
    await until(() => (stopping ? true : null), 10_000, "the retry's trust restart")
    const it = await c.call<FactoryItem>('factory.stop', { project: p.id, key: 'ENG-1' })
    expect([it.state, a.interrupts()]).toEqual(['waiting-human', 0])
    release()
    await Bun.sleep(1000)
    const s = (await c.call<Session[]>('session.list')).find((x) => x.id === it.session)!
    expect([s.status, a.sends.length, (await item('ENG-1')).state]).toEqual(['idle', 1, 'waiting-human'])
  } finally {
    release()
  }
}, 20_000)

// The hub's factory.release while start awaits its ticket's fresh read: the start runs in its serial, so the release
// is refused busy (the hub asks again); were it let through, start reads the item again and does not take it to
// working.
test('factory.release while start awaits fresh: release refused busy, or start sees dropped and does not move to working', async () => {
  const { c, p, enqueue, item, tk } = await h.line('hang', { wip: 1 })
  await c.call('factory.halt', { project: p.id, on: true })
  await enqueue('ENG-1')
  await c.call('hub.join', { hub: 'h', epoch: 1 })
  let released: unknown = null
  tk.onGet = async (k) => {
    if (k !== 'ENG-1' || released) return
    released = await c
      .call('factory.release', { project: p.id, key: 'ENG-1', to: 'm2', hub: 'h', epoch: 1, rid: 'r1' })
      .catch((e: unknown) => e)
  }
  await c.call('factory.halt', { project: p.id, on: false })
  await until(() => released, 10_000, 'the release during fresh')
  tk.onGet = null
  const e = released as Error & { kind?: string }
  if (e.kind === 'busy')
    await until(async () => ((await item('ENG-1')).state === 'working' ? true : null), 10_000, 'working')
  else {
    await aTick()
    expect((await item('ENG-1')).state).toBe('dropped')
  }
  expect(e.kind).toBe('busy') // the serial guard is what holds today
}, 30_000)
