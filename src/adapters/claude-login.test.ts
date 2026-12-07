// claude's hostd sign-in against a CLI that prints what Claude Code 2.1.332 prints (fixtures/fake-claude-login.sh): the
// code page from its OSC 8 link, the code typed back, a wrong code's "Couldn't log in" read as a failure though the CLI
// exits 0, the account kinds as flags, a cancel.
import { afterEach, expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { login } from './claude-login.ts'

const binary = join(import.meta.dir, 'fixtures', 'fake-claude-login.sh')
let dir = ''
afterEach(() => rmSync(dir, { recursive: true, force: true }))
const start = (ways?: { console?: boolean; sso?: boolean }) => {
  dir = mkdtempSync(join(tmpdir(), 'dd-claude-login-'))
  return login({ binary, env: { FAKE_CLAUDE_LOGIN_DIR: dir }, cwd: dir }, 'device', ways)
}

test('the code page comes back; a good code signs in, a wrong one fails with what claude said', async () => {
  const l = await start()
  expect(l.url).toBe(
    'https://claude.ai/oauth/authorize?code=true&client_id=fake&redirect_uri=https%3A%2F%2Fplatform.claude.com%2Foauth%2Fcode%2Fcallback',
  )
  expect(l.code).toBeUndefined()
  l.send!('  good#state \n')
  expect(await l.done).toEqual({ ok: true })
  expect(readFileSync(join(dir, 'argv'), 'utf8').trim()).toBe('auth login')

  const bad = await start({ console: true, sso: true })
  bad.send!('bad')
  expect(await bad.done).toEqual({
    ok: false,
    error: "That code wasn't accepted. Sign in again to get a new code.",
  })
  expect(readFileSync(join(dir, 'argv'), 'utf8').trim()).toBe('auth login --console --sso')
})

test('a cancel ends it as cancelled', async () => {
  const l = await start()
  l.cancel()
  expect(await l.done).toEqual({ ok: false, error: 'cancelled' })
})
