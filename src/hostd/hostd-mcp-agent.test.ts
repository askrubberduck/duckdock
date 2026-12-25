// An agent's relay tools (mcp.ts mcp_relay_put): hostd asks the human itself, in a bypass chat too, then writes the
// host's own layer; a plain secret and a reviewer's chat are refused unasked.
import { afterEach, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import type { AdapterStart, Result, Session, SessionEvent, Workspace } from '../protocol.ts'
import { setEnv, sh } from '../test-hostd.ts'
import { agent, cleanup, client, fakeGh, moveRig, start, temp, until, waitStatus } from './hostd-harness.ts'

afterEach(cleanup)
fakeGh()

test("mcp.agent_put: a bypass chat's put waits for the human, lands in the host layer and the next chat's servers; a plain secret and a reviewer are refused", async () => {
  const a = agent('commit'),
    starts: AdapterStart[] = []
  const c = await client((await start(await temp(), async (o) => (starts.push(o), a.factory(o)))).path)
  const p = await c.call('project.add', { path: (await moveRig()).src })
  const w = await c.call<Workspace>('workspace.create', { project: p.id, mode: 'worktree' })
  const chat = await c.call<Session>('session.create', {
    workspace: w.id,
    agent: 'claude',
    permission: 'bypass',
    prompt: 'add a server',
  })
  await waitStatus(c, chat.id, 'idle')
  const token = a.tokens.at(-1)!
  const asks = async () =>
    (await c.call<SessionEvent[]>('session.events', { session: chat.id, since: 0 })).filter(
      (e) => e.type === 'approval_request',
    )

  await expect(
    c.call('mcp.agent_put', { token, name: 'echo', command: 'echo', env: { API_TOKEN: 'abc' } }),
  ).rejects.toThrow('API_TOKEN=${secret:')
  expect(await asks()).toEqual([])

  const put = c.call('mcp.agent_put', { token, name: 'echo', command: 'echo', args: ['hi'] })
  const ask = await until(async () => (await asks())[0], 5000, 'the ask')
  expect(ask).toMatchObject({ tool: 'mcp__duckdock__mcp_relay_put', input: { name: 'echo', repos: ['*'] } })
  expect((await c.call<Result<'settings.get'>>('settings.get', {})).host.mcp?.echo).toBeUndefined()
  await c.call('session.approve', { session: chat.id, id: ask.id, decision: 'allow' })
  expect(await put).toEqual({})
  expect((await c.call<Result<'settings.get'>>('settings.get', {})).host.mcp?.echo).toEqual({
    command: 'echo',
    args: ['hi'],
    repos: ['*'],
  })

  // the same of a device: no act reaches it before the human's word, though the chat is in bypass
  const bin = await temp(),
    log = join(bin, 'log'),
    PATH = process.env.PATH
  sh(bin, 'adb', `echo "$*" >> ${log}; [ "$1" = devices ] && echo "s1 device model:Duck_1"`)
  setEnv('PATH', `${bin}:${PATH}`)
  try {
    await c.call('settings.labs', { board: true, artifacts: true, browser: true })
    const go = { token, description: 'pay', device: true, app: 'com.pond' }
    // plan mode, a new chat's own: no act on the page or the device, and hostd does not ask the human
    for (const x of [go, { token, description: 'look', url: 'http://localhost:1/' }])
      await expect(c.call('screen.open', x)).rejects.toThrow('plan mode')
    await expect(c.call('screen.act', { token, description: 'pay', do: 'click' })).rejects.toThrow('plan mode')
    expect(await asks()).toHaveLength(1)
    await c.call('session.configure', { session: chat.id, plan: false })
    // opencode's own Plan is plan mode too
    const oc = { workspace: w.id, agent: 'opencode', permission: 'bypass', options: { agent: 'plan' }, prompt: 'hi' }
    await waitStatus(c, (await c.call<Session>('session.create', oc)).id, 'idle')
    await expect(c.call('screen.open', { ...go, token: a.tokens.at(-1)! })).rejects.toThrow('plan mode')
    await expect(c.call('screen.open', go)).rejects.toThrow('opened no device')
    const size = { width: 400, height: 600, touch: true, codecs: [] }
    await expect(c.call('screen.attach', { workspace: w.id, ...size, device: 'android:s1' })).rejects.toThrow()
    const opened = c.call('screen.open', go).catch((e: unknown) => e)
    const tap = await until(async () => (await asks())[1], 5000, 'the ask of the app')
    expect(tap).toMatchObject({ tool: 'mcp__duckdock__device_open', input: { device: 'Duck 1', description: 'pay' } })
    await c.call('session.approve', { session: chat.id, id: tap.id, decision: 'deny' })
    expect(await opened).toMatchObject({ kind: 'refused' })
    expect(new Set(readFileSync(log, 'utf8').trim().split('\n'))).toEqual(new Set(['devices -l']))
  } finally {
    setEnv('PATH', PATH)
  }

  const next = await c.call<Session>('session.create', { workspace: w.id, agent: 'claude', prompt: 'hi' })
  await waitStatus(c, next.id, 'idle')
  expect(Object.keys(starts.at(-1)!.servers ?? {})).toContain('echo')
  // the screen's switch reaches a running agent at its next message
  for (const browser of [false, true]) {
    await c.call('settings.labs', { board: true, artifacts: true, browser })
    await c.call('session.send', { session: next.id, text: 'again' })
    await until(() => !!starts.at(-1)!.adb === browser || undefined, 10_000, 'the restart')
    await waitStatus(c, next.id, 'idle')
  }
  // the same of adb in a bypass chat's shell: codex's hook waits for the human, and a hostd it cannot reach refuses too
  const shell = async (command: string, hook = starts.at(-1)!.adb!.hook) => {
    const stdin = new Blob([JSON.stringify({ tool_name: 'Bash', tool_input: { command } })])
    const x = Bun.spawn(['sh', '-c', hook], { stdin, stderr: 'pipe' })
    return [await x.exited, await new Response(x.stderr).text()] as const
  }
  expect((await shell('cat adb.md'))[0]).toBe(0)
  const ran = shell('cd x && adb shell rm -r /sdcard')
  const cmd = await until(
    async () =>
      (await c.call<SessionEvent[]>('session.events', { session: next.id, since: 0 })).find(
        (e) => e.type === 'approval_request',
      ),
    10_000,
    'the ask of adb',
  )
  expect(cmd).toMatchObject({ tool: 'Bash', input: { command: 'cd x && adb shell rm -r /sdcard' }, human: true })
  await c.call('session.approve', { session: next.id, id: cmd.id, decision: 'deny' })
  expect(await ran).toEqual([2, expect.stringContaining('The human declined')])
  expect((await shell('adb devices', starts.at(-1)!.adb!.hook.replace('.json', '.gone')))[0]).not.toBe(0)

  await c.call('session.review', { token })
  const rev = await until(() => a.revs[0], 10_000, 'the reviewer')
  await expect(c.call('mcp.agent_put', { token: rev.token, name: 'x', command: 'echo' })).rejects.toThrow(
    "a reviewer's chat has no MCP relay tools",
  )
}, 30_000)

test("mcp.agent_put: the human's deny changes nothing and its message reaches the agent; deny and stop interrupts the turn; an archive mid-ask is no allow", async () => {
  const a = agent('held')
  const c = await client((await start(await temp(), a.factory)).path)
  const p = await c.call('project.add', { path: (await moveRig()).src })
  const w = await c.call<Workspace>('workspace.create', { project: p.id, mode: 'worktree' })
  const chat = await c.call<Session>('session.create', {
    workspace: w.id,
    agent: 'claude',
    permission: 'bypass',
    prompt: 'add a server',
  })
  const token = await until(() => a.tokens.at(-1), 5000, 'the agent')
  const events = () => c.call<SessionEvent[]>('session.events', { session: chat.id, since: 0 })
  const ask = async (n: number) => {
    const put = c.call('mcp.agent_put', { token, name: 'echo', command: 'echo' })
    put.catch(() => {})
    const ev = await until(
      async () => (await events()).filter((e) => e.type === 'approval_request')[n],
      5000,
      `ask ${n}`,
    )
    return { put, id: ev.id }
  }

  const one = await ask(0)
  await c.call('session.approve', { session: chat.id, id: one.id, decision: 'deny', message: 'not now' })
  await expect(one.put).rejects.toThrow('The human declined: nothing changed.\n\nThe human said: not now')
  expect((await c.call<Result<'settings.get'>>('settings.get', {})).host.mcp?.echo).toBeUndefined()

  const two = await ask(1)
  await c.call('session.approve', { session: chat.id, id: two.id, decision: 'deny', stop: true })
  await expect(two.put).rejects.toThrow('The human declined')
  expect(a.interrupts()).toBe(1)
  expect((await events()).find((e) => e.type === 'approval_resolved' && e.id === two.id)).toMatchObject({ stop: true })

  const three = await ask(2)
  await c.call('session.archive', { session: chat.id })
  await expect(three.put).rejects.toThrow("The chat's turn or agent ended before the human answered")
  expect((await events()).find((e) => e.type === 'approval_resolved' && e.id === three.id)).toMatchObject({
    decision: 'deny',
  })
  expect((await c.call<Result<'settings.get'>>('settings.get', {})).host.mcp?.echo).toBeUndefined()
}, 30_000)
