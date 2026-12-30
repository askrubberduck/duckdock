// What host.status and an account tell of a host: the login shell's PATH, each tool's sign-in, the agents'
// accounts and the machine. The status tests run a real hostd started as a client starts it (bridge), with
// stand-ins on the login shell's PATH.
import { beforeEach, describe, expect, test } from 'bun:test'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { NEEDS_V2, VERSION, withCharge } from '../../protocol.ts'
import { bridge, until } from '../hostd-harness.ts'
import {
  hostSystem,
  parseDiskstats,
  parseIoreg,
  parseMounts,
  parseNetDev,
  parseNetstat,
  parseNvidiaSmi,
} from '../system.ts'
import { keyId, resetAccounts, resolveAccount } from './accounts.ts'

describe('the login PATH', () => {
  // hostd started the way a client starts it (`duckdock hostd --bridge` over ssh: a bare PATH, no login shell) finds
  // an agent only the login shell's PATH has, and runs it. Bun resolves executables against the PATH a process
  // started with, so this goes through a real start, not loginPath alone.
  test("hostd started over a bare ssh PATH finds agents on the login shell's PATH", async () => {
    const dir = mkdtempSync(join(tmpdir(), 'duckdock-path-'))
    const bin = join(dir, 'agentbin'),
      sh = join(dir, 'loginsh')
    mkdirSync(bin)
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
    mkdirSync(bin)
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
    mkdirSync(bin)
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
    mkdirSync(bin)
    writeFileSync(
      join(bin, 'claude'),
      `#!/bin/sh\n[ "$1" = --version ] && echo x >> ${calls}\necho "9.9.9 (Claude Code)"\n`,
    )
    writeFileSync(join(bin, 'codex'), '#!/bin/sh\n[ "$1" = --version ] && exec sleep 30\necho "Logged in"\n')
    writeFileSync(sh, `#!/bin/sh\nPATH=${bin}:/usr/bin:/bin; eval "$2"\n`)
    for (const f of [join(bin, 'claude'), join(bin, 'codex'), sh]) chmodSync(f, 0o755)
    const b = bridge(dir, { SHELL: sh })
    const asks = () => readFileSync(calls, 'utf8').split('\n').filter(Boolean).length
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
})

describe('sign-in', () => {
  // host.status reports gh's github.com login from a real hostd start, with a gh stand-in on the login shell's PATH
  // that answers `auth status --json` as gh does (state, account, token source; never a token).
  test('host.status: gh logged in or not, asked without --show-token, cached 60 s unless refreshed, bounded, old gh named', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'duckdock-ghauth-'))
    const bin = join(dir, 'bin'),
      sh = join(dir, 'loginsh')
    mkdirSync(bin)
    writeFileSync(
      join(bin, 'gh'),
      `#!/bin/sh
  case "$1" in --version) echo "gh version 2.102.0 (2026-09-30)"; exit 0;; esac
  printf '%s\\n' "$*" >> "${dir}/gh.calls"
  [ -f "${dir}/slow" ] && sleep 20
  [ -f "${dir}/old" ] && echo "unknown flag: --json" >&2 && exit 1
  case "$*" in *--hostname*) ;; *) [ -f "${dir}/logged-in" ] && printf 'ghe.corp\\tduck\\tkeyring\\n'; exit 0;; esac
  [ -f "${dir}/bad-token" ] && printf 'error\\t\\tGH_TOKEN\\n' && exit 0
  [ -f "${dir}/logged-in" ] && printf 'success\\toctocat\\tkeyring\\n'
  exit 0
  `,
    )
    writeFileSync(sh, `#!/bin/sh\nPATH=${bin}:/usr/bin:/bin; eval "$2"\n`)
    for (const f of [join(bin, 'gh'), sh]) chmodSync(f, 0o755)
    const b = bridge(dir, { SHELL: sh })
    try {
      const out = await b.ask('host.status')
      expect(out.forges.github).toMatchObject({ auth: 'missing' })
      writeFileSync(join(dir, 'logged-in'), '')
      expect((await b.ask('host.status')).forges.github).toMatchObject({ auth: 'missing' }) // cached
      expect((await b.ask('host.status', { refresh: true })).forges.github).toEqual({
        auth: 'ok',
        detail: 'octocat',
        info: [
          ['version', 'gh version 2.102.0 (2026-09-30)'],
          ['account', 'octocat'],
          ['credentials', 'keyring'],
        ],
        logins: [
          { host: 'github.com', account: 'octocat', source: 'keyring' },
          { host: 'ghe.corp', account: 'duck', source: 'keyring' },
        ],
      })
      writeFileSync(join(dir, 'bad-token'), '')
      expect((await b.ask('host.status', { refresh: true })).forges.github).toMatchObject({
        auth: 'missing',
        detail: 'token: error',
      })
      writeFileSync(join(dir, 'old'), '')
      expect((await b.ask('host.status', { refresh: true })).forges.github).toMatchObject({
        auth: 'unknown',
        detail: 'gh auth status failed (needs a gh with --json)',
      })
      rmSync(join(dir, 'old'))
      writeFileSync(join(dir, 'slow'), '')
      const t0 = Date.now()
      expect((await b.ask('host.status', { refresh: true })).forges.github).toMatchObject({
        auth: 'unknown',
        detail: 'gh auth status timed out',
      })
      expect(Date.now() - t0).toBeLessThan(9000)
      const calls = readFileSync(join(dir, 'gh.calls'), 'utf8').trim().split('\n')
      expect(calls.length).toBe(10) // github.com's, and the other hosts'
      expect(
        calls.every(
          (c) =>
            /^auth status --active (--hostname github\.com )?--json hosts --jq/.test(c) && !c.includes('--show-token'),
        ),
      ).toBe(true)
    } finally {
      await b.stop()
    }
  }, 30_000)

  // An agent's home-dir override in its env (Settings › Agents › proxy & paths) is where its chats keep their login:
  // host.status asks each CLI's status with it too, and names the config file in it. Real hostd start, with
  // stand-ins on the login shell's PATH that report the home dir they were given.
  test("host.status: sign-in and config file follow the agent's home-dir override", async () => {
    const dir = mkdtempSync(join(tmpdir(), 'duckdock-homeauth-'))
    const bin = join(dir, 'bin'),
      sh = join(dir, 'loginsh'),
      signedOut = join(dir, 'signed-out')
    mkdirSync(bin)
    const stand = {
      claude: `case "$1" in --version) echo "2.1.0 (Claude Code)";; *) echo "{\\"loggedIn\\":true,\\"authMethod\\":\\"claude.ai\\",\\"email\\":\\"\${CLAUDE_CONFIG_DIR:-none}\\",\\"configDirectory\\":\\"\${CLAUDE_CONFIG_DIR:-/default}\\"}";; esac`,
      codex: `case "$1" in --version) echo "codex-cli 0.50.0";; *) if [ -f "${signedOut}" ]; then echo "Not logged in"; exit 1; fi; echo "Logged in at \${CODEX_HOME:-none}";; esac`,
      opencode: `case "$1" in --version) echo "opencode v2.0.32";; *) echo "[{\\"id\\":\\"x\\",\\"name\\":\\"\${OPENCODE_CONFIG_DIR:-none}\\",\\"connections\\":[{\\"type\\":\\"oauth\\"}]}]";; esac`,
    }
    for (const [name, body] of Object.entries(stand))
      (writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`), chmodSync(join(bin, name), 0o755))
    writeFileSync(sh, `#!/bin/sh\nPATH=${bin}:/usr/bin:/bin; eval "$2"\n`)
    chmodSync(sh, 0o755)
    // No override at first, and a HOME of its own so hostd's usage scan finds no transcripts there either.
    const b = bridge(dir, { SHELL: sh, HOME: dir, CLAUDE_CONFIG_DIR: undefined, CODEX_HOME: undefined })
    try {
      expect((await b.ask('host.status', {})).agents.codex.detail).toBe('Logged in at none')
      writeFileSync(signedOut, '')
      const lost = (await b.ask('host.status', { refresh: true })).agents.codex.lostLogin
      expect(lost).toMatchObject({ at: expect.any(Number), info: [['login', 'Logged in at none']] })
      expect((await b.ask('host.status', { refresh: true })).agents.codex.lostLogin).toEqual(lost)
      await b.ask('settings.setHost', {
        patch: {
          agents: {
            claude: { env: { CLAUDE_CONFIG_DIR: '/alt/claude' } },
            codex: { env: { CODEX_HOME: '/alt/codex' } },
            opencode: { env: { OPENCODE_CONFIG_DIR: '/alt/oc' } },
          },
        },
      })
      expect((await b.ask('host.status', { refresh: true })).agents.codex.lostLogin).toBeUndefined()
      unlinkSync(signedOut)
      const st = await b.ask('host.status', { refresh: true })
      expect(st.agents.claude).toMatchObject({ auth: 'ok', configFile: '/alt/claude/settings.json' })
      expect(st.agents.claude.info).toContainEqual(['email', '/alt/claude'])
      expect(st.agents.codex).toMatchObject({
        auth: 'ok',
        detail: 'Logged in at /alt/codex',
        configFile: '/alt/codex/config.toml',
      })
      expect(st.agents.opencode).toMatchObject({ auth: 'ok', detail: '/alt/oc', configFile: '/alt/oc/opencode.json' })
    } finally {
      await b.stop()
    }
  }, 30_000)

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
      expect((await b.ask('host.status')).agents.opencode).toMatchObject({
        auth: 'unknown',
        detail: NEEDS_V2('1.19.3'),
      })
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
      await b.ask('settings.setHost', {
        patch: { agents: { opencode: { env: { XDG_CONFIG_HOME: '/no-providers' } } } },
      })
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
})

describe('accounts', () => {
  beforeEach(resetAccounts)

  // An agent's API key, in its env or its auth file, becomes a hash: never the key.
  test.each([
    ['claude', { ANTHROPIC_API_KEY: 'sk-ant-secret' }, {}, 'anthropic', 'sk-ant-secret'],
    [
      'codex',
      { CODEX_HOME: '/c' },
      { readFile: () => JSON.stringify({ OPENAI_API_KEY: 'sk-codex-secret' }) },
      'openai',
      'sk-codex-secret',
    ],
    ['opencode', { OPENROUTER_API_KEY: 'or-secret' }, {}, 'openrouter', 'or-secret'],
    ['antigravity', { GEMINI_API_KEY: 'gm-secret' }, {}, 'gemini', 'gm-secret'],
  ] as const)('%s: an API key becomes a hash, never the key', async (agent, env, o, label, key) => {
    const a = await resolveAccount(agent, env, o)
    expect(a).toEqual({ id: keyId(key), agent, kind: 'apiKey', label })
    expect(JSON.stringify(a)).not.toContain('secret')
    expect(keyId(key)).toMatch(/^key:[0-9a-f]{8}$/)
  })

  const jwt = (o: object) => `x.${Buffer.from(JSON.stringify(o)).toString('base64url')}.y`

  test("claude subscription: the login's email; two config dirs, two accounts", async () => {
    const status = async (env: Record<string, string | undefined>) => ({
      loggedIn: true,
      authMethod: 'claude.ai',
      subscriptionType: 'max',
      email: env.CLAUDE_CONFIG_DIR === '/a' ? 'a@x' : 'b@x',
    })
    const a = await resolveAccount('claude', { CLAUDE_CONFIG_DIR: '/a' }, { claudeStatus: status })
    const b = await resolveAccount('claude', { CLAUDE_CONFIG_DIR: '/b' }, { claudeStatus: status })
    expect([a.id, b.id, a.kind, a.label]).toEqual(['a@x', 'b@x', 'subscription', 'max'])
  })

  test("the default config dir is the var unset (claude's keychain login), another one is passed", async () => {
    const seen: (string | undefined)[] = []
    const status = async (env: Record<string, string | undefined>) => (
      seen.push(env.CLAUDE_CONFIG_DIR),
      { loggedIn: true, authMethod: 'claude.ai', email: 'a@x' }
    )
    await resolveAccount(
      'claude',
      { HOME: '/h', CLAUDE_CONFIG_DIR: '/h/projects/../.claude' },
      { claudeStatus: status },
    )
    await resolveAccount('claude', { HOME: '/h', CLAUDE_CONFIG_DIR: '/h/.claude-work' }, { claudeStatus: status })
    expect(seen).toEqual([undefined, '/h/.claude-work'])
  })

  test('claude console login is other', async () => {
    const status = async () => ({ loggedIn: true, authMethod: 'console', orgName: 'Acme' })
    const a = await resolveAccount('claude', {}, { claudeStatus: status })
    expect(a).toEqual({ id: 'console:Acme', agent: 'claude', kind: 'other' })
  })

  test('claude status is re-read after the TTL; unknown is never cached', async () => {
    let email = 'a@x'
    let t = 0
    const status = async () => ({ loggedIn: true, authMethod: 'claude.ai', email })
    const o = { claudeStatus: status, now: () => t }
    expect((await resolveAccount('claude', {}, o)).id).toBe('a@x')
    email = 'b@x'
    expect((await resolveAccount('claude', {}, o)).id).toBe('a@x')
    t = 61_000
    expect((await resolveAccount('claude', {}, o)).id).toBe('b@x')
    let ok = false
    const flaky = async () => (ok ? { loggedIn: true, authMethod: 'claude.ai', email: 'c@x' } : null)
    expect((await resolveAccount('claude', { X: '1' }, { claudeStatus: flaky })).id).toBe('unknown')
    ok = true
    expect((await resolveAccount('claude', { X: '1' }, { claudeStatus: flaky })).id).toBe('c@x')
  })

  test("claude: the plan's display name, tier and an estimated next charge from the cached profile", async () => {
    const status = async () => ({ loggedIn: true, authMethod: 'claude.ai', subscriptionType: 'max', email: 'a@x' })
    const profile = () => ({
      planDisplayName: 'Ultra',
      organizationRateLimitTier: 'default_claude_max_20x',
      organizationRole: 'admin',
      billingType: 'stripe_subscription',
      subscriptionCreatedAt: '2026-01-25T14:11:11Z',
    })
    const now = Date.parse('2026-11-20T00:00:00Z')
    const a = await resolveAccount('claude', {}, { claudeStatus: status, claudeProfile: profile, now: () => now })
    expect(a).toEqual({
      id: 'a@x',
      agent: 'claude',
      kind: 'subscription',
      label: 'Ultra',
      email: 'a@x',
      tier: 'default_claude_max_20x',
      role: 'admin',
      billing: {
        type: 'stripe_subscription',
        since: Date.parse('2026-01-25T14:11:11Z'),
        next: Date.parse('2026-11-25T14:11:11Z'),
        estimated: true,
      },
    })
  })

  test("codex: the ChatGPT plan and its paid-until date from the id_token's claims", async () => {
    const file = JSON.stringify({
      auth_mode: 'chatgpt',
      tokens: {
        account_id: 'acc-1',
        id_token: jwt({
          email: 'me@x',
          'https://api.openai.com/auth': {
            chatgpt_plan_type: 'team',
            chatgpt_subscription_active_until: '2026-12-27T03:19:17+00:00',
          },
        }),
      },
    })
    const a = await resolveAccount(
      'codex',
      { CODEX_HOME: '/c' },
      { readFile: (p) => (p === '/c/auth.json' ? file : null) },
    )
    expect(a).toEqual({
      id: 'acc-1',
      agent: 'codex',
      kind: 'subscription',
      email: 'me@x',
      label: 'team',
      billing: { until: Date.parse('2026-12-27T03:19:17+00:00') },
    })
  })

  test("the human's charge day beats an estimate, never a date the login tells; monthly from it", () => {
    const now = Date.parse('2026-11-20T00:00:00Z'),
      est = { since: 1, next: Date.parse('2026-11-25T00:00:00Z'), estimated: true }
    expect(withCharge(est, '2026-12-11', now)).toEqual({
      since: 1,
      next: Date.parse('2026-12-11T12:00:00Z'),
      estimated: false,
    })
    expect(withCharge(est, '2026-10-11', now)?.next).toBe(Date.parse('2026-12-11T12:00:00Z'))
    expect(withCharge({ next: 5 }, '2026-12-11', now)).toEqual({ next: 5 })
    expect(withCharge(est, undefined, now)).toBe(est)
  })
})

describe('the machine', () => {
  test('host.system: the machine and this hostd', async () => {
    const s = await hostSystem()
    expect(s.os).not.toBe('')
    expect(s.cpus).toBeGreaterThan(0)
    expect(s.cpuSpeed).toBeGreaterThanOrEqual(0)
    expect(s.cpuUsage).toBeGreaterThanOrEqual(0)
    expect(s.cpuUsage).toBeLessThanOrEqual(1)
    expect(s.ownCpu).toBeGreaterThanOrEqual(0)
    expect(s.ownCpu).toBeLessThanOrEqual(1)
    expect(s.memAvailable).toBeGreaterThan(0)
    expect(s.memAvailable).toBeLessThanOrEqual(s.memTotal)
    expect(s.ownMem).toBeGreaterThan(0)
    expect(s.disks![0]!.mount).toBe('/')
    for (const d of s.disks!) expect(d.free).toBeLessThanOrEqual(d.total)
    expect(s.hostd).toMatchObject({ version: VERSION, pid: process.pid })
  })

  // The tools' own output, cut: counted twice, a partition, a disk image or a tunnel shows traffic that is not there.
  test('disks, disk I/O and network: each device once', () => {
    const mounts = `/dev/sda2 / ext4 rw,relatime 0 0
/dev/loop0 /snap/core/1 squashfs ro 0 0
/dev/sdb1 /data xfs rw 0 0
/dev/sdb1 /srv/bind xfs rw 0 0
/dev/sdc1 /etc/hosts ext4 rw 0 0
/dev/sdc1 /media/My\\040Disk ext4 rw 0 0
nas:/x /mnt/nas nfs4 rw 0 0`
    expect(parseMounts(mounts, false)).toEqual(['/', '/data', '/media/My Disk'])
    const mac = `/dev/disk3s1s1 on / (apfs, sealed, local, read-only, journaled)
/dev/disk3s5 on /System/Volumes/Data (apfs, local, journaled, nobrowse)
/dev/disk3s7 on /Volumes/Same Container (apfs, local, journaled)
/dev/disk4s1 on /Volumes/My Disk (apfs, local, journaled)
/dev/disk5s1 on /Volumes/A (exfat, local, nodev, nosuid)
/dev/disk5s2 on /Volumes/B (hfs, local, nodev, nosuid)
/dev/disk6s1 on /Volumes/Installer (hfs, local, nodev, nosuid, read-only)
//me@nas/x on /Volumes/x (smbfs, nodev, nosuid)`
    expect(parseMounts(mac, true)).toEqual(['/', '/Volumes/A', '/Volumes/B', '/Volumes/My Disk'])
    const stats = `   7       0 loop0 11 0 28 0 0 0 0 0 0 0 0
   8       0 sda 363643 92115 28865467 1388017 24560944 58796079 1318948440 187240497 0 32033611 193642072
   8       2 sda2 361368 92115 28693720 1380751 24560944 58796079 1318948440 187240497 0 38171633 193634806`
    expect(parseDiskstats(stats, (x) => x === 'sda')).toEqual([28865467 * 512, 1318948440 * 512])
    const ioreg = `+-o IOBlockStorageDriver  <class IOBlockStorageDriver, id 0x1000007f6>
  |   "Statistics" = {"Operations (Write)"=6,"Bytes (Read)"=5816,"Errors (Write)"=0,"Bytes (Write)"=915}
  +-o APPLE SSD AP0512Q Media  <class IOMedia, id 0x1000007f8>
+-o IOBlockStorageDriver  <class IOBlockStorageDriver, id 0x1000cda54>
  |   "Statistics" = {"Operations (Write)"=0,"Bytes (Read)"=3187,"Errors (Write)"=0,"Bytes (Write)"=1}
  +-o Apple disk image Media  <class IOMedia, id 0x1000cda55>`
    expect(parseIoreg(ioreg)).toEqual([5816, 915])
    const dev = ` face |bytes    packets errs drop fifo frame compressed multicast|bytes    packets errs drop fifo colls carrier
    lo: 7650157879 2516518    0    0    0     0          0         0 7650157879 2516518    0    0    0     0       0
enp3s0: 106213590324 685133935    0 24104    0     0          0         0 5115952055 15191913    0    0    0     0       0`
    expect(parseNetDev(dev, (x) => x === 'enp3s0')).toEqual([106213590324, 5115952055])
    const netstat = `Name       Mtu   Network       Address            Ipkts Ierrs     Ibytes    Opkts Oerrs     Obytes  Coll
lo0        16384 <Link#1>                      312082367     0 683136809485 312082367     0 683136809485     0
en0        1500  <Link#11>   02:00:00:00:00:00 128003743     0 115670329639 117455292     0  91090990851     0
en0        1500  192.168.1     192.168.1.42    128003743     - 115670329639 117455292     -  91090990851     -
en5        1500  <Link#12>                             1     0           10         1     0           20     0
utun4      1280  <Link#19>                       1595202     0    459894080   9544410     0  10916889854     0`
    expect(parseNetstat(netstat)).toEqual([115670329649, 91090990871])
  })

  test('nvidia-smi: one GPU, several as one, none or unreadable is null', () => {
    const G = 2 ** 20
    expect(parseNvidiaSmi('NVIDIA GeForce RTX 4090, 37, 8192, 24564\n')).toEqual({
      model: 'NVIDIA GeForce RTX 4090',
      util: 0.37,
      memUsed: 8192 * G,
      memTotal: 24564 * G,
    })
    expect(parseNvidiaSmi('NVIDIA A100-SXM4-80GB, 100, 40000, 81920\nNVIDIA A100-SXM4-80GB, 50, 0, 81920\n')).toEqual({
      model: '2 × NVIDIA A100-SXM4-80GB',
      util: 0.75,
      memUsed: 40000 * G,
      memTotal: 2 * 81920 * G,
    })
    expect(parseNvidiaSmi('')).toBeNull()
    expect(parseNvidiaSmi('NVIDIA T4, [N/A], 100, 15360\n')).toBeNull()
  })
})
