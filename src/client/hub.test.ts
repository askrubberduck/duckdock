// setHub's ADD_KEY, as a member's shell runs it: the hub's line once, on a line of its own.
import { afterEach, expect, test } from 'bun:test'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { runFile } from '../hostd/proc.ts'
import { ADD_KEY } from './hub.ts'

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
