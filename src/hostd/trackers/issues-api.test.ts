import { afterEach, expect, test } from 'bun:test'
import { chmodSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { AGENT_METHODS, isKind, type Params } from '../../protocol.ts'
import { setEnv } from '../../test-hostd.ts'
import { cleanup, client, realTemp, start, temp } from '../hostd-harness.ts'

afterEach(cleanup)
const PATH = process.env.PATH
afterEach(() => setEnv('PATH', PATH))

test("issues.api: an issue request goes through the host's gh, the server's refusal is its status; nothing else gets the login", async () => {
  const bin = await realTemp(),
    log = join(bin, 'log')
  // the last argument selects the answer, as gh prints it with -i
  writeFileSync(
    join(bin, 'gh'),
    `#!/bin/sh
echo "$*" >> "${log}"
case "$*" in
  *issues/1/comments) printf 'HTTP/2.0 201 Created\\r\\nX-Secret: s\\r\\n\\r\\n'; cat;;
  *issues/2) printf 'HTTP/2.0 403 Forbidden\\r\\nRetry-After: 7\\r\\n\\r\\n{"message":"slow down"}'; exit 1;;
  *) echo 'To get started with GitHub CLI, please run:  gh auth login' >&2; exit 4;;
esac
`,
  )
  chmodSync(join(bin, 'gh'), 0o755)
  process.env.PATH = `${bin}:${PATH}`
  const c = await client((await start(await temp())).path)
  const api = (method: Params<'issues.api'>['method'], path: string, body?: string) =>
    c.call('issues.api', { tracker: 'github', site: 'https://ghe.acme.com', method, path, ...(body && { body }) })

  expect(await api('POST', '/repos/a/b/issues/1/comments', '{"body":"hi"}')).toEqual({
    status: 201,
    headers: {},
    body: '{"body":"hi"}',
  })
  expect(await api('GET', '/repos/a/b/issues/2')).toEqual({
    status: 403,
    headers: { 'retry-after': '7' },
    body: '{"message":"slow down"}',
  })
  const out = await api('GET', '/user').catch((e) => e)
  expect(isKind(out, 'forge')).toBe(true)
  expect(out.message).toContain('not signed in to ghe.acme.com')
  const ran = readFileSync(log, 'utf8')
  expect(ran).toContain('--hostname ghe.acme.com')

  for (const [m, p] of [
    ['DELETE', '/repos/a/b/issues/1'],
    ['GET', '/repos/a/b/contents/x'],
    ['GET', '/repos/a/b/issues/../../../user/keys'],
    ['GET', '/repos/a/b/issues/%2e%2e/%2e%2e/pulls'],
    ['PATCH', '/repos/a/b'],
    ['GET', '/repos/:owner/b/issues'],
  ] as const)
    await expect(api(m, p)).rejects.toThrow('is not an issue request')
  expect(readFileSync(log, 'utf8')).toBe(ran)
  expect(AGENT_METHODS as readonly string[]).not.toContain('issues.api')
  c.close()
})
