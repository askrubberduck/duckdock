import { expect, test } from 'bun:test'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { NEEDS_V2 } from '../protocol.ts'
import { bridge } from './hostd-harness.ts'

// host.status reports opencode's sign-in from a real hostd start, with an opencode stand-in on the login shell's PATH:
// a v1 is named as too old (and not asked), a v2 is asked with --standalone (a plain `auth list` would start opencode's
// background server and leave it running) for its JSON listing.
test("host.status: opencode v1 needs v2; v2's auth list asked standalone, as JSON", async () => {
  const dir = mkdtempSync(join(tmpdir(), 'duckdock-ocauth-'))
  const bin = join(dir, 'bin'),
    sh = join(dir, 'loginsh')
  mkdirSync(bin)
  // An update replaces the binary: hostd keeps a version by the binary's path, mtime and size.
  const opencode = (version: string) =>
    writeFileSync(
      join(bin, 'opencode'),
      `#!/bin/sh
case "$1" in --version) echo '${version}'; exit 0;; esac
printf '%s\\n' "$*" >> "${dir}/calls"
echo '[{"id":"anthropic","name":"Anthropic","connections":[{"type":"env","name":"ANTHROPIC_API_KEY"}]}]'
`,
      { mode: 0o755 },
    )
  opencode('1.19.3')
  writeFileSync(sh, `#!/bin/sh\nPATH=${bin}:/usr/bin:/bin; eval "$2"\n`)
  chmodSync(sh, 0o755)
  const b = bridge(dir, { SHELL: sh })
  try {
    expect((await b.ask('host.status')).agents.opencode).toMatchObject({ auth: 'unknown', detail: NEEDS_V2('1.19.3') })
    opencode('opencode v2.0.32')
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

// opencode 2.3's auth list can take 20 s: a plain host.status answers before it ends ("slow", one run in flight), a
// refresh waits for a fresh one whole, and a plain status within the minute has that answer, asked no more.
test('host.status: a slow opencode auth list holds a plain status 3 s at most; a refresh waits for it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'duckdock-ocslow-'))
  const bin = join(dir, 'bin'),
    sh = join(dir, 'loginsh'),
    done = join(dir, 'done')
  mkdirSync(bin)
  writeFileSync(
    join(bin, 'opencode'),
    `#!/bin/sh
case "$1" in --version) echo 'opencode v2.3.2'; exit 0;; esac
printf '%s\\n' "$*" >> "${dir}/calls"
sleep 6
echo '[{"id":"anthropic","name":"Anthropic","connections":[{"type":"env","name":"ANTHROPIC_API_KEY"}]}]'
touch "${done}"
`,
  )
  writeFileSync(sh, `#!/bin/sh\nPATH=${bin}:/usr/bin:/bin; eval "$2"\n`)
  for (const f of [join(bin, 'opencode'), sh]) chmodSync(f, 0o755)
  const b = bridge(dir, { SHELL: sh })
  const calls = () => readFileSync(join(dir, 'calls'), 'utf8').trim().split('\n').length
  try {
    await b.ask('host.info') // hostd up: its start is not the status's wait
    expect((await b.ask('host.status')).agents.opencode).toMatchObject({
      auth: 'unknown',
      detail: 'opencode auth list is slow; it answers on the next status',
    })
    expect(existsSync(done)).toBe(false) // answered while the listing ran
    expect((await b.ask('host.status', { refresh: true })).agents.opencode).toMatchObject({ auth: 'ok' })
    expect(calls()).toBe(2)
    expect((await b.ask('host.status')).agents.opencode).toMatchObject({ auth: 'ok', detail: 'Anthropic' })
    expect(calls()).toBe(2)
  } finally {
    await b.stop()
  }
}, 40_000)
