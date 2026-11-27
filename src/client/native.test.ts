import { expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { canLogout, loginArgv, logoutArgv, mcpLoginArgv, nativeCmd, withDir } from './native.ts'

test("a login runs with the agent's config dir from the host's settings (the agent's own over the host's), never a secret", () => {
  expect(
    loginArgv('claude', { env: { CLAUDE_CONFIG_DIR: '/h' }, agents: { claude: { env: { CLAUDE_CONFIG_DIR: '/a' } } } }),
  ).toEqual(['env', 'CLAUDE_CONFIG_DIR=/a', 'claude', 'auth', 'login'])
  expect(loginArgv('codex', { env: { CODEX_HOME: '/c' } }, '/bin/codex', true)).toEqual([
    'env',
    'CODEX_HOME=/c',
    '/bin/codex',
    'login',
    '--device-auth',
  ])
  expect(loginArgv('claude', { env: { CLAUDE_CONFIG_DIR: '${secret:X}' } })).toEqual(['claude', 'auth', 'login'])
  expect(loginArgv('gh', { env: { CLAUDE_CONFIG_DIR: '/h' } })[0]).toBe('gh')
})

test("a logout runs in the login's config dir; antigravity has none", () => {
  expect(logoutArgv('codex', { env: { CODEX_HOME: '/c' } }, '/bin/codex')).toEqual([
    'env',
    'CODEX_HOME=/c',
    '/bin/codex',
    'logout',
  ])
  expect(logoutArgv('claude', {})).toEqual(['claude', 'auth', 'logout'])
  expect(logoutArgv('gh', { env: { CLAUDE_CONFIG_DIR: '/h' } })).toEqual([
    'gh',
    'auth',
    'logout',
    '--hostname',
    'github.com',
  ])
  expect(canLogout('antigravity')).toBe(false)
})

test('an agent given by path runs with its dir first in PATH; a bare name as is', () => {
  const dir = mkdtempSync(join(tmpdir(), 'duckdock-agent-'))
  writeFileSync(join(dir, 'claude'), '#!/bin/sh\necho "${PATH%%:*} $*"\n', { mode: 0o755 })
  const r = Bun.spawnSync(nativeCmd('claude', 's1', join(dir, 'claude')))
  expect(r.stdout.toString().trim()).toBe(`${dir} --resume s1`)
  expect(withDir(['codex', 'login'])).toEqual(['codex', 'login'])
  rmSync(dir, { recursive: true })
})

// An MCP sign-in runs in the chat's workspace (a project's own servers), and a name that looks like a flag stays a name.
test('an MCP sign-in runs the agent CLI in the workspace, its server after --', () => {
  expect(mcpLoginArgv('claude', null, '/w/repo', '-x')).toEqual([
    'sh',
    '-c',
    'cd "$1" && shift && exec "$@"',
    'sh',
    '/w/repo',
    'claude',
    'mcp',
    'login',
    '--',
    '-x',
  ])
  expect(mcpLoginArgv('opencode', null, '/w', 'linear').slice(5)).toEqual(['opencode', 'mcp', 'auth', '--', 'linear'])
})
