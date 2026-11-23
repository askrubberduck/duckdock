import { expect, test } from 'bun:test'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { NEEDS_V2 } from '../protocol.ts'
import { bridge, until } from './hostd-harness.ts'

// host.status reports opencode's sign-in from a real hostd start, with an opencode stand-in on the login shell's PATH:
// a v1 is named as too old (and not asked), a v2 is asked with --standalone (a plain `auth list` would start opencode's
// background server and leave it running) for its JSON listing.
test('host.status: opencode uses standalone JSON and keeps login history per environment', async () => {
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
if [ "$XDG_CONFIG_HOME" = '/no-providers' ]; then echo '[]'; exit 0; fi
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
        ['provider', 'Anthropic'],
      ],
    })
    expect(readFileSync(join(dir, 'calls'), 'utf8').trim().split('\n')).toEqual([
      'auth list --standalone --format json',
    ])
    await b.ask('settings.setHost', { patch: { agents: { opencode: { env: { XDG_CONFIG_HOME: '/no-providers' } } } } })
    const changed = (await b.ask('host.status', { refresh: true })).agents.opencode
    expect(changed.auth).toBe('missing')
    expect(changed.lostLogin).toBeUndefined()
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

test('a late status using the old opencode cache keeps the confirmed login loss', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'duckdock-oclogin-'))
  const bin = join(dir, 'bin')
  const sh = join(dir, 'loginsh')
  const file = (name: string) => join(dir, name)
  const touch = (name: string) => writeFileSync(file(name), '')
  const seen = (name: string) => existsSync(file(name))
  mkdirSync(bin)
  writeFileSync(
    join(bin, 'opencode'),
    `#!/bin/sh
case "$1" in --version) echo 'opencode v2.3.2'; exit 0;; esac
if [ -f "${file('missing')}" ]; then
  touch "${file('refresh-started')}"
  while [ ! -f "${file('release-refresh')}" ]; do sleep 0.02; done
  echo '[]'
else
  echo '[{"id":"example","name":"Example","connections":[{"type":"oauth"}]}]'
fi
`,
    { mode: 0o755 },
  )
  writeFileSync(
    join(bin, 'codex'),
    `#!/bin/sh
case "$1" in --version) echo 'codex-cli 0.50.0'; exit 0;; esac
if [ -f "${file('block-plain')}" ]; then
  touch "${file('plain-started')}"
  while [ ! -f "${file('release-plain')}" ]; do sleep 0.02; done
else
  touch "${file('codex-ready')}"
fi
echo 'Logged in using ChatGPT'
`,
    { mode: 0o755 },
  )
  writeFileSync(sh, `#!/bin/sh\nPATH=${bin}:/usr/bin:/bin; eval "$2"\n`, { mode: 0o755 })
  const b = bridge(dir, { SHELL: sh })
  try {
    expect((await b.ask('host.status')).agents.opencode.auth).toBe('ok')
    unlinkSync(file('codex-ready'))
    touch('missing')
    const refresh = b.ask('host.status', { refresh: true })
    await until(() => seen('refresh-started') && seen('codex-ready'), 5000, 'refresh in flight')
    touch('block-plain')
    const plain = b.ask('host.status')
    await until(() => seen('plain-started'), 5000, 'the competing status in flight')
    touch('release-refresh')
    const lost = (await refresh).agents.opencode
    expect(lost.auth).toBe('missing')
    expect(lost.lostLogin?.at).toBeNumber()
    touch('release-plain')
    expect((await plain).agents.opencode).toEqual(lost)
    expect((await b.ask('host.status')).agents.opencode).toEqual(lost)
  } finally {
    touch('release-refresh')
    touch('release-plain')
    await b.stop()
  }
}, 30_000)
