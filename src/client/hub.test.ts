// setHub's ADD_KEY, as a member's shell runs it: the hub's line once, on a line of its own.
import { afterEach, expect, test } from 'bun:test'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { runFile } from '../hostd/proc.ts'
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

// moveHub: the new hub first; a member it could not set up keeps the old hubs as they are (each member keeps its
// hub, hubJoins); all set up, each old hub stops, and one that cannot is named, the new one stays.
test('moveHub: the old hubs stay while the new one lacks a member; else an old one that cannot stop is named', async () => {
  const calls: string[] = []
  const call = (async (host: string, _m: string, p: { members: unknown[] }) => {
    calls.push(`${host}:${p.members.length}`)
    if (host === 'old') throw new Error('disconnected')
    return { key: 'x', joined: [] }
  }) as never
  const was = process.env.DUCKDOCK_SSH
  process.env.DUCKDOCK_SSH = 'false' // no ssh resolves "old": it cannot be a member
  try {
    await expect(moveHub(call, [{ name: 'old', hub: ['b'] }, { name: 'b' }, { name: 'local' }], 'b')).rejects.toThrow(
      'hub members not set up: old: ssh cannot resolve it; the other hubs are kept',
    )
    expect(calls).toEqual(['b:0']) // old kept: it is still the hub of what b could not take
    calls.length = 0
    await expect(moveHub(call, [{ name: 'old', hub: ['m'] }, { name: 'b' }, { name: 'local' }], null)).rejects.toThrow(
      'still a hub: old: disconnected',
    )
    expect(calls).toEqual(['old:0'])
  } finally {
    if (was === undefined) delete process.env.DUCKDOCK_SSH
    else process.env.DUCKDOCK_SSH = was
  }
})
