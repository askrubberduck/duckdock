import { expect, test } from 'bun:test'
import { chmodSync, mkdirSync, mkdtempSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { bridge } from './hostd-harness.ts'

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
