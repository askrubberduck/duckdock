// setHub's ADD_KEY, as a member's shell runs it: the hub's line once, on a line of its own.
import { afterEach, expect, test } from 'bun:test'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { runFile } from '../hostd/proc.ts'
import { HostError } from '../protocol.ts'
import { ADD_KEY, moveHub } from './hub.ts'

let home = ''
afterEach(() => rm(home, { recursive: true, force: true }))

const LINE = 'restrict,command="~/.duckdock/bin/duckdock hostd --bridge" ssh-ed25519 AAAAhub duckdock-hub'
const add = () => runFile(['sh', '-c', ADD_KEY], { env: { ...process.env, HOME: home }, stdin: LINE + '\n' })
const keys = () => readFileSync(join(home, '.ssh', 'authorized_keys'), 'utf8')

test('the hub key goes in once, after a last line without its newline', async () => {
  home = await mkdtemp(join(tmpdir(), 'dd-hub-'))
  mkdirSync(join(home, '.ssh'))
  writeFileSync(join(home, '.ssh', 'authorized_keys'), 'ssh-ed25519 AAAAmine')
  expect((await add()).code).toBe(0)
  expect((await add()).code).toBe(0)
  expect(keys()).toBe(`ssh-ed25519 AAAAmine\n${LINE}\n`)
})

test('the hub key makes ~/.ssh and the file when there are none', async () => {
  home = await mkdtemp(join(tmpdir(), 'dd-hub-'))
  expect((await add()).code).toBe(0)
  expect(keys()).toBe(`${LINE}\n`)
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
