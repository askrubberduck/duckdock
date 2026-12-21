import { afterAll, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { channel } from '../adapters/claude-channel.ts'
import type { AgentChannel, ToolStatus } from '../protocol.ts'
import { toolUpdates, viaOf } from './updates.ts'

const dir = mkdtempSync(join(tmpdir(), 'dd-updates-'))
const latest = async () => ({ channel: 'latest' as const })
afterAll(() => rmSync(dir, { recursive: true, force: true }))
// A file at dir/<real>, and a link to it at dir/bin/<name>: as `which` finds a tool.
const tool = (name: string, real: string, body = '') => {
  mkdirSync(dirname(join(dir, real)), { recursive: true })
  writeFileSync(join(dir, real), body, { mode: 0o755 })
  mkdirSync(join(dir, 'bin'), { recursive: true })
  symlinkSync(join(dir, real), join(dir, 'bin', name))
  return join(dir, 'bin', name)
}

test('via: from where the path really lives, the package named by its dir', () => {
  expect(viaOf(tool('claude', 'opt/homebrew/Caskroom/claude-code@latest/2.1.310/claude'))).toEqual({
    by: 'brew',
    pkg: 'claude-code@latest',
    cask: true,
  })
  expect(viaOf(tool('codex', 'opt/homebrew/Caskroom/codex/0.164.0/bin/codex'))).toEqual({
    by: 'brew',
    pkg: 'codex',
    cask: true,
  })
  expect(viaOf(tool('gh', 'opt/homebrew/Cellar/gh/2.103.2/bin/gh'))).toEqual({ by: 'brew', pkg: 'gh', cask: false })
  expect(viaOf(tool('codex-npm', 'usr/lib/node_modules/@openai/codex/bin/codex.js'))).toEqual({
    by: 'npm',
    pkg: '@openai/codex',
  })
  expect(
    viaOf(tool('codex-keg', 'opt/homebrew/Cellar/node/24.0.0/lib/node_modules/@openai/codex/bin/codex.js')),
  ).toEqual({ by: 'npm', pkg: '@openai/codex' })
  expect(viaOf(tool('pi-keg', 'opt/homebrew/Cellar/node@22/22.1.0/lib/node_modules/pi/bin/pi.js'))).toEqual({
    by: 'npm',
    pkg: 'pi',
  })
  expect(viaOf(tool('node-bin', 'opt/homebrew/Cellar/node/24.0.0/bin/node'))).toEqual({
    by: 'brew',
    pkg: 'node',
    cask: false,
  })
  expect(
    viaOf(
      tool('gemini', 'opt/homebrew/Cellar/gemini-cli/1.0/libexec/lib/node_modules/@google/gemini-cli/bin/gemini.js'),
    ),
  ).toEqual({ by: 'brew', pkg: 'gemini-cli', cask: false })
  expect(viaOf(tool('claude-vendor', 'home/.local/share/claude/versions/2.1.310'))).toBeUndefined()
  expect(viaOf(join(dir, 'nowhere'))).toBeUndefined()
})

test('tool.updates: one brew run per prefix, npm and GitHub fetched, only newer versions; a failure is an error beside the rest', async () => {
  const b = join(dir, 'brew')
  const gh = tool('gh-b', 'brew/Cellar/gh/2.103.2/bin/gh')
  const claude = tool('claude-b', 'brew/Caskroom/claude-code@latest/2.1.310/claude')
  mkdirSync(join(b, 'bin'))
  writeFileSync(
    join(b, 'bin/brew'),
    `#!/bin/sh\nprintf '%s\\n' "$*" >> "${b}/calls"\n[ "$1" = outdated ] && echo '${JSON.stringify({
      formulae: [
        { name: 'gh', installed_versions: ['2.103.2'], current_version: '2.103.3' },
        { name: 'jq', current_version: '9' },
      ],
      casks: [{ name: 'claude-code@latest', installed_versions: ['2.1.310'], current_version: '2.1.311' }],
    })}'\nexit 0\n`,
    { mode: 0o755 },
  )
  const asked: string[] = []
  const get = (async (u: string) => {
    asked.push(u)
    if (u.includes('@openai/codex')) return Response.json({ latest: '0.165.0', alpha: '0.166.0-alpha.1' })
    if (u.includes('@anthropic-ai/claude-code')) throw new Error('offline')
    if (u.includes('github.com'))
      return new Response(null, {
        status: 302,
        headers: { location: 'https://github.com/cli/cli/releases/tag/v2.104.0' },
      })
    return new Response('', { status: 404 })
  }) as typeof fetch
  const s = (path: string, version: string, via?: ToolStatus['via']): ToolStatus => ({
    path,
    version,
    ...(via && { via }),
  })

  const r = await toolUpdates(
    {
      gh: s(gh, 'gh version 2.103.2 (2026-09-30)', viaOf(gh)),
      claude: s(claude, '2.1.310 (Claude Code)', viaOf(claude)),
      codex: s('/x/codex', 'codex-cli 0.164.0', { by: 'npm', pkg: '@openai/codex' }),
      opencode: s('/x/opencode', 'opencode v2.0.32'),
      git: s('/x/git', 'git version 2.47.0'),
      tmux: null,
    },
    latest,
    get,
  )
  // claude's channel beside: the one its own update follows
  expect(r).toEqual({
    latest: { gh: '2.103.3', claude: '2.1.311', codex: '0.165.0' },
    channels: { claude: { channel: 'latest' } },
  })
  expect(readFileSync(join(b, 'calls'), 'utf8').trim().split('\n')).toEqual([
    'update --quiet',
    'outdated --json=v2 --greedy-auto-updates',
  ])
  expect(asked).toEqual(['https://registry.npmjs.org/-/package/@openai/codex/dist-tags']) // opencode, git: not checked

  // Not by how they were installed either: opencode v2 on npm would be offered v1's latest, a downgrade.
  asked.length = 0
  const bx = await toolUpdates(
    {
      opencode: s('/x/opencode', '0.0.0-beta-7', { by: 'npm', pkg: 'opencode-ai' }),
      git: s(gh, 'git version 1.0.0', { by: 'brew', pkg: 'git', cask: false }),
      tmux: s('/x/tmux', 'tmux 1.0', { by: 'npm', pkg: 'tmux' }),
    },
    latest,
    get,
  )
  expect([bx, asked, readFileSync(join(b, 'calls'), 'utf8').trim().split('\n').length]).toEqual([{ latest: {} }, [], 2])

  // The vendors' installs: claude and codex on npm, gh's latest release; the same version is no update.
  asked.length = 0
  const v = await toolUpdates(
    {
      claude: s('/x/claude', '2.1.0 (Claude Code)'),
      codex: s('/x/codex', 'codex-cli 0.165.0'),
      gh: s('/x/gh', 'gh version 2.103.2'),
    },
    latest,
    get,
  )
  expect(v).toEqual({
    latest: { gh: '2.104.0' },
    channels: { claude: { channel: 'latest' } },
    error: 'claude: offline',
  })
  expect(asked.sort()).toEqual([
    'https://github.com/cli/cli/releases/latest',
    'https://registry.npmjs.org/-/package/@anthropic-ai/claude-code/dist-tags',
    'https://registry.npmjs.org/-/package/@openai/codex/dist-tags',
  ])
})

test("claude's channel: user settings, then the managed file, then its drop-ins in name order (managed: duckdock's cannot win); latest when unset", () => {
  const home = join(dir, 'claude-home'),
    sys = join(dir, 'claude-sys')
  mkdirSync(home)
  mkdirSync(join(sys, 'managed-settings.d'), { recursive: true })
  const managed = join(sys, 'managed-settings.json'),
    env = { CLAUDE_CONFIG_DIR: home }
  const put = (f: string, c: unknown) => writeFileSync(f, c === null ? '' : JSON.stringify({ autoUpdatesChannel: c }))
  const seen: AgentChannel[] = []
  for (const c of [null, 'beta', 'stable']) {
    put(join(home, 'settings.json'), c) // unset, a value claude does not know (as unset), stable
    seen.push(channel(env, managed))
  }
  put(managed, 'latest')
  seen.push(channel(env, managed))
  put(join(sys, 'managed-settings.d/20-b.json'), 'stable')
  put(join(sys, 'managed-settings.d/10-a.json'), 'latest')
  seen.push(channel(env, managed))
  expect(seen).toEqual([
    { channel: 'latest' },
    { channel: 'latest' },
    { channel: 'stable' },
    { channel: 'latest', managed: true },
    { channel: 'stable', managed: true },
  ])
})

test("tool.updates: the installed version against the npm tag of the agent's channel", async () => {
  // npm's tags as on the bug's day: stable 2.1.332, latest 2.1.346.
  const get = (async (_: string) => Response.json({ stable: '2.1.332', latest: '2.1.346' })) as typeof fetch
  const offer = async (version: string, tag: 'latest' | 'stable', via?: ToolStatus['via']) =>
    (
      await toolUpdates(
        { claude: { path: '/x/claude', version, ...(via && { via }) } },
        async () => ({ channel: tag }),
        get,
      )
    ).latest.claude
  const npm = { by: 'npm', pkg: '@anthropic-ai/claude-code' } as const
  expect(
    await Promise.all([
      offer('2.1.332 (Claude Code)', 'stable'),
      offer('2.1.320 (Claude Code)', 'stable'),
      offer('2.1.332 (Claude Code)', 'latest'),
      offer('2.1.346 (Claude Code)', 'stable'), // ahead of stable: no downgrade offered
      offer('2.1.332 (Claude Code)', 'stable', npm),
    ]),
  ).toEqual([undefined, '2.1.332', '2.1.346', undefined, undefined])
})
