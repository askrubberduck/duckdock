import { expect, test } from 'bun:test'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { NEEDS_V2 } from '../protocol.ts'
import { bridge, until } from './hostd-harness.ts'

// host.status reports opencode's sign-in from a real hostd start, with an opencode stand-in on the login shell's PATH:
// a v1 is named as too old (and not asked), a v2 is asked with --standalone (a plain `auth list` would start opencode's
// background server and leave it running) for its JSON listing.
test("host.status: opencode v1 needs v2; v2's auth list asked standalone, as JSON", async () => {
  const dir = mkdtempSync(join(tmpdir(), 'duckdock-ocauth-'))
  const bin = join(dir, 'bin'),
    sh = join(dir, 'loginsh')
  mkdirSync(bin)
  writeFileSync(join(dir, 'version'), '1.19.3')
  writeFileSync(
    join(bin, 'opencode'),
    `#!/bin/sh
case "$1" in --version) cat "${dir}/version"; exit 0;; esac
printf '%s\\n' "$*" >> "${dir}/calls"
echo '[{"id":"anthropic","name":"Anthropic","connections":[{"type":"env","name":"ANTHROPIC_API_KEY"}]}]'
`,
  )
  writeFileSync(sh, `#!/bin/sh\nPATH=${bin}:/usr/bin:/bin; eval "$2"\n`)
  for (const f of [join(bin, 'opencode'), sh]) chmodSync(f, 0o755)
  const b = bridge(dir, { SHELL: sh })
  try {
    expect((await b.ask('host.status')).agents.opencode).toMatchObject({ auth: 'unknown', detail: NEEDS_V2('1.19.3') })
    writeFileSync(join(dir, 'version'), 'opencode v2.0.32')
    expect((await b.ask('host.status')).agents.opencode).toMatchObject({
      auth: 'ok',
      detail: 'Anthropic',
      info: [
        ['version', 'opencode v2.0.32'],
        ['credentials', '0'],
        ['envKeys', '1'],
      ],
    })
    expect(readFileSync(join(dir, 'calls'), 'utf8').trim().split('\n')).toEqual([
      'auth list --standalone --format json',
    ])
  } finally {
    await b.stop()
  }
}, 30_000)

// opencode 2.3's auth list can take 20 s: host.status answers without it after OC_WAIT_MS, and a later status within
// the minute gets the listing, asked once.
test('host.status: a slow opencode auth list holds it 3 s at most; the next status has its answer', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'duckdock-ocslow-'))
  const bin = join(dir, 'bin'),
    sh = join(dir, 'loginsh')
  mkdirSync(bin)
  writeFileSync(
    join(bin, 'opencode'),
    `#!/bin/sh
case "$1" in --version) echo 'opencode v2.3.2'; exit 0;; esac
printf '%s\\n' "$*" >> "${dir}/calls"
sleep 5
echo '[{"id":"anthropic","name":"Anthropic","connections":[{"type":"env","name":"ANTHROPIC_API_KEY"}]}]'
`,
  )
  writeFileSync(sh, `#!/bin/sh\nPATH=${bin}:/usr/bin:/bin; eval "$2"\n`)
  for (const f of [join(bin, 'opencode'), sh]) chmodSync(f, 0o755)
  const b = bridge(dir, { SHELL: sh })
  try {
    const t = Date.now()
    expect((await b.ask('host.status')).agents.opencode).toMatchObject({ auth: 'unknown' })
    expect(Date.now() - t).toBeLessThan(4500)
    await until(async () => (await b.ask('host.status')).agents.opencode.auth === 'ok', 10_000, 'the listing')
    expect(readFileSync(join(dir, 'calls'), 'utf8').trim().split('\n')).toHaveLength(1)
  } finally {
    await b.stop()
  }
}, 30_000)
