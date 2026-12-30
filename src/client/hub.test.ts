// setHub's ADD_KEY, as a member's shell runs it: the hub's line once, on a line of its own.
import { afterEach, expect, test } from 'bun:test'
import { readFileSync, writeFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { runFile } from '../node/proc.ts'
import { HostError, isKind } from '../protocol.ts'
import { ADD_KEY, forgetHost, moveHub, removeHost } from './hub.ts'

let home = ''
afterEach(() => rm(home, { recursive: true, force: true }))

const LINE = 'restrict,command="~/.duckdock/bin/duckdock hostd --bridge" ssh-ed25519 AAAAhub duckdock-hub'
const add = () => runFile(['sh', '-c', ADD_KEY], { env: { ...process.env, HOME: home }, stdin: LINE + '\n' })
const keys = () => readFileSync(join(home, '.ssh', 'authorized_keys'), 'utf8')

test('the hub key makes ~/.ssh and the file when there are none; it goes in once, after a last line without its newline', async () => {
  home = await mkdtemp(join(tmpdir(), 'dd-hub-'))
  expect((await add()).code).toBe(0)
  expect(keys()).toBe(`${LINE}\n`)
  writeFileSync(join(home, '.ssh', 'authorized_keys'), 'ssh-ed25519 AAAAmine')
  expect((await add()).code).toBe(0)
  expect((await add()).code).toBe(0)
  expect(keys()).toBe(`ssh-ed25519 AAAAmine\n${LINE}\n`)
})

test('moveHub: the new hub first; an old one that cannot stop is named, the new one stays', async () => {
  const calls: string[] = []
  const kits: string[] = []
  // checked as able; then no ssh resolves it
  const able = async (ms: string[]) => ms.map((name) => ({ name, ok: true as const }))
  const call = (async (host: string, m: string, p: { members: unknown[] }) => {
    if (m !== 'hub.set') {
      kits.push(`${host}:${m}`)
      if (host === 'old') throw new HostError('disconnected', 'disconnected')
      return { id: host }
    }
    calls.push(`${host}:${p.members.length}`)
    if (host === 'old') throw new Error('disconnected')
    return { key: 'x' }
  }) as never
  const hosts = [{ name: 'old', hub: ['b'] }, { name: 'b' }, { name: 'local' }]
  const was = process.env.DUCKDOCK_SSH
  process.env.DUCKDOCK_SSH = 'false' // no ssh resolves "old": it cannot be a member
  try {
    await expect(moveHub(call, hosts, 'b', false, able)).rejects.toThrow(
      'hub members not set up: old: ssh cannot resolve it. still a hub: old: disconnected',
    )
  } finally {
    if (was === undefined) delete process.env.DUCKDOCK_SSH
    else process.env.DUCKDOCK_SSH = was
  }
  expect(calls).toEqual(['b:0', 'old:0']) // old cannot be a member here (no ssh): the hub is set without it
  // the kits' library: b waits for old's first; old off line, its copy waits for its connect
  expect(kits).toEqual([
    'old:library.state',
    'b:library.state',
    'b:kit.pending',
    'b:library.state',
    'old:library.state',
  ])
})

test('moveHub: no host that can be a member: refused before anything moves', async () => {
  const calls: string[] = []
  const call = (async (h: string, m: string) => (calls.push(`${h}:${m}`), {})) as never
  const none = async (ms: string[]) => ms.map((name) => ({ name, ok: false as const, why: 'no key' }))
  await expect(moveHub(call, [{ name: 'a' }, { name: 'b' }], 'a', false, none)).rejects.toThrow('b: no key')
  expect(calls).toEqual([])
})

test('forgetHost: the hub lets it go, the others end its access, then it erases; off line they know it by its name; one that answers and does not erase throws', async () => {
  const calls: string[] = []
  let fail: Error | undefined
  const call = (async (h: string, m: string) => {
    calls.push(`${h} ${m}`)
    if (m === 'host.forget' && fail) throw fail
    if (m === 'box.revoke' && h === 'hub') throw new Error('no such access')
    return {
      machine: `${h}-id`,
      from: [
        { machine: 'a-id', name: 'a' },
        { machine: 'c-id', name: 'c' },
      ],
    }
  }) as unknown as Parameters<typeof forgetHost>[0]
  const hosts = (connected: boolean) => [
    { name: 'hub', connected: true, hub: ['a', 'b'] },
    { name: 'a', connected },
    { name: 'b', connected: true },
  ]
  expect(await forgetHost(call, hosts(false), 'a')).toBe(false)
  const ends = ['hub box.revoke', 'b box.revoke']
  expect(calls.splice(0)).toEqual(['hub hub.drop', 'hub box.list', 'b box.list', ...ends])
  expect(await forgetHost(call, hosts(true), 'a')).toBe(true)
  expect(calls).toEqual(['hub hub.drop', 'a box.pool', ...ends, 'a host.forget'])
  fail = new HostError('disconnected', 'gone')
  expect(await forgetHost(call, hosts(true), 'a')).toBe(false) // off line meanwhile: removed as one off line
  fail = new Error('secrets-shared.json is held')
  await expect(forgetHost(call, hosts(true), 'a')).rejects.toThrow('may still be there')
})

test('removeHost: a hub with members that answers is refused before anything; a silent one goes; a member erases while it is still listed', async () => {
  const done: string[] = []
  const at = (connected: boolean) => ({
    hosts: () => [
      { name: 'hub', connected, hub: ['a'] },
      { name: 'a', connected: true },
    ],
    call: async (h: string, m: string) => (done.push(`${h} ${m}`), {}),
    removeHost: async (h: string) => void done.push(`disconnect ${h}`),
  })
  const rm = (connected: boolean, name: string) =>
    removeHost(
      at(connected) as never,
      name,
      async () => done.push(`unlist ${name}`),
      () => {},
    )
  expect(isKind(await rm(true, 'hub').catch((e: Error) => e), 'refused')).toBe(true)
  expect(done).toEqual([])
  await rm(false, 'hub')
  expect(done.splice(0)).toEqual(['a box.list', 'unlist hub', 'disconnect hub'])
  await rm(true, 'a')
  expect(done).toEqual(['hub hub.drop', 'a box.pool', 'hub box.list', 'a host.forget', 'unlist a', 'disconnect a'])
})
