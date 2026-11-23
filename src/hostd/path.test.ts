import { expect, test } from 'bun:test'
import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { until } from '../test-hostd.ts'
import { bridge } from './hostd-harness.ts'

// hostd started the way a client starts it (`duckdock hostd --bridge` over ssh: a bare PATH, no login shell) finds
// an agent only the login shell's PATH has, and runs it. Bun resolves executables against the PATH a process
// started with, so this goes through a real start, not loginPath alone.
test("hostd started over a bare ssh PATH finds agents on the login shell's PATH", async () => {
  const dir = mkdtempSync(join(tmpdir(), 'duckdock-path-'))
  const bin = join(dir, 'agentbin'),
    sh = join(dir, 'loginsh')
  require('node:fs').mkdirSync(bin)
  writeFileSync(join(bin, 'claude'), '#!/bin/sh\necho "9.9.9 (Claude Code)"\n')
  writeFileSync(sh, `#!/bin/sh\necho "welcome banner"\nPATH=${bin}:/usr/bin:/bin; eval "$2"\n`)
  for (const f of [join(bin, 'claude'), sh]) chmodSync(f, 0o755)
  const b = bridge(dir, { SHELL: sh })
  try {
    const st = await b.ask('host.status')
    expect(st.tools.claude).toEqual({ path: join(bin, 'claude'), version: '9.9.9 (Claude Code)' })
    expect(st.tools.git?.path).toBe('/usr/bin/git') // the bare PATH's entries stay
  } finally {
    await b.stop()
  }
}, 30_000)

// An install into a dir the login shell's PATH only gains afterwards (claude's ~/.local/bin, opencode's own dir): a
// host.status refresh re-reads that PATH and finds the tool, with no hostd restart. Bun resolves bare names against
// the PATH it started with, so this only passes when the lookup is given the current one.
test('host.status refresh: a tool installed into a dir new to the login PATH is found without restarting hostd', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'duckdock-path-'))
  const bin = join(dir, 'newbin'),
    home = join(dir, 'home'),
    sh = join(dir, 'loginsh'),
    marker = join(dir, 'installed')
  require('node:fs').mkdirSync(bin)
  writeFileSync(join(bin, 'codex'), '#!/bin/sh\necho "codex-cli 9.9.9"\n')
  writeFileSync(sh, `#!/bin/sh\nPATH=/usr/bin:/bin; [ -f ${marker} ] && PATH=${bin}:$PATH; eval "$2"\n`)
  for (const f of [join(bin, 'codex'), sh]) chmodSync(f, 0o755)
  const b = bridge(dir, { SHELL: sh, HOME: home })
  try {
    expect((await b.ask('host.status')).tools.codex).toBeNull()
    writeFileSync(marker, '') // the install: the login shell's PATH now has the dir
    expect((await b.ask('host.status')).tools.codex).toBeNull() // a plain status doesn't re-read it
    expect((await b.ask('host.status', { refresh: true })).tools.codex).toEqual({
      path: join(bin, 'codex'),
      version: 'codex-cli 9.9.9',
    })
  } finally {
    await b.stop()
  }
}, 30_000)

// The start's login shell gave no PATH (a loaded machine's rc files past the timeout): hostd reads it again itself,
// so its agents show up without a restart or a refresh.
test('a hostd started without the login PATH reads it again and finds its agents', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'duckdock-path-'))
  const bin = join(dir, 'agentbin'),
    sh = join(dir, 'loginsh'),
    tried = join(dir, 'tried')
  require('node:fs').mkdirSync(bin)
  writeFileSync(join(bin, 'claude'), '#!/bin/sh\necho "9.9.9 (Claude Code)"\n')
  writeFileSync(sh, `#!/bin/sh\n[ -f ${tried} ] || { : > ${tried}; exit 1; }\nPATH=${bin}:/usr/bin:/bin; eval "$2"\n`)
  for (const f of [join(bin, 'claude'), sh]) chmodSync(f, 0o755)
  const b = bridge(dir, { SHELL: sh })
  try {
    const st = await until(async () => {
      const s = await b.ask('host.status')
      return s.tools.claude && s
    })
    expect(st.tools.claude).toEqual({ path: join(bin, 'claude'), version: '9.9.9 (Claude Code)' })
  } finally {
    await b.stop()
  }
}, 30_000)

// A tool's --version is kept by its binary (DD-192): a second status asks no CLI again, and one that hangs holds the
// status for VERSION_MS at most and shows no version, as one that fails.
test('host.status: a version is asked once a binary; a hung --version holds the status 3 s at most', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'duckdock-path-'))
  const bin = join(dir, 'bin'),
    sh = join(dir, 'loginsh'),
    calls = join(dir, 'calls')
  require('node:fs').mkdirSync(bin)
  writeFileSync(
    join(bin, 'claude'),
    `#!/bin/sh\n[ "$1" = --version ] && echo x >> ${calls}\necho "9.9.9 (Claude Code)"\n`,
  )
  writeFileSync(join(bin, 'codex'), '#!/bin/sh\n[ "$1" = --version ] && exec sleep 30\necho "Logged in"\n')
  writeFileSync(sh, `#!/bin/sh\nPATH=${bin}:/usr/bin:/bin; eval "$2"\n`)
  for (const f of [join(bin, 'claude'), join(bin, 'codex'), sh]) chmodSync(f, 0o755)
  const b = bridge(dir, { SHELL: sh })
  const asks = () => require('node:fs').readFileSync(calls, 'utf8').split('\n').filter(Boolean).length
  try {
    await b.ask('host.info') // hostd up, and claude's version kept
    expect(asks()).toBe(1)
    const t = performance.now()
    const st = await b.ask('host.status')
    expect(performance.now() - t).toBeLessThan(10_000)
    expect(st.tools.claude?.version).toBe('9.9.9 (Claude Code)')
    expect(st.tools.codex).toEqual({ path: join(bin, 'codex'), version: null })
    await b.ask('host.status')
    expect(asks()).toBe(1)
  } finally {
    await b.stop()
  }
}, 30_000)
