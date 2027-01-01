import { afterAll, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { channel } from '../../adapters/claude-channel.ts'
import { updateCmd } from '../../install-cmd.ts'
import { reaches } from '../../lib/versions.ts'
import { viaOf } from '../../node/versions.ts'
import type { ToolStatus } from '../../protocol.ts'
import { findAllAcp } from './host-status.ts'
import { createUpdates, toolUpdates } from './updates.ts'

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

test('an agent over ACP: its own npm package is offered and updated, never the launcher that starts it', async () => {
  const at = (f: string) => join(dir, 'bin', f),
    pkg = '@google/gemini-cli',
    npm = 'usr/lib/node_modules/npm'
  tool('gemini-acp', `usr/lib/node_modules/${pkg}/dist/index.js`, '#!/bin/sh\n[ "$*" = --version ] && echo 0.74.0\n')
  tool('npx', `${npm}/bin/npx-cli.js`, '#!/bin/sh\necho 10.9.0\n')
  tool('by-hand', 'opt/agent/run', '#!/bin/sh\necho 1.0.0\n')
  tool('shim', 'opt/homebrew/Cellar/mise/2026.12.5/bin/mise', '#!/bin/sh\necho 0.74.0\n')
  tool('bun-acp', `home/.bun/install/global/node_modules/${pkg}/index.js`, '#!/bin/sh\necho 0.74.0\n')
  tool('mine', 'usr/lib/node_modules/my-agent/index.js', '#!/bin/sh\necho 1.0.0\n')
  const manifest = (p: string, m: object) =>
    writeFileSync(join(dir, `usr/lib/node_modules/${p}/package.json`), JSON.stringify(m))
  manifest(pkg, { version: '0.74.0', repository: 'google-gemini/gemini-cli' })
  manifest('my-agent', { version: '1.0.0', repository: 'github:me/my-agent' })
  const acp = await findAllAcp(dir, {
    agents: {
      'acp:gemini': { name: 'Gemini', command: [at('gemini-acp'), '--acp'] },
      'acp:launched': { name: 'Launched', command: [at('npx'), '-y', pkg, '--acp'] },
      'acp:by-hand': { name: 'By hand', command: [at('by-hand')] },
      'acp:shim': { name: 'Shim', command: [at('shim'), '--acp'] },
      'acp:bun': { name: 'Bun', command: [at('bun-acp')] },
      'acp:mine': { name: 'Mine', command: [at('mine')] },
      'acp:gone': { name: 'Gone', command: [at('nowhere')] },
    },
  })
  expect(acp).toEqual({
    'acp:gemini': { path: at('gemini-acp'), version: '0.74.0', via: { by: 'npm', pkg } },
    'acp:launched': { path: at('npx'), version: null },
    'acp:by-hand': { path: at('by-hand'), version: '1.0.0' },
    'acp:shim': { path: at('shim'), version: null },
    'acp:bun': { path: at('bun-acp'), version: '0.74.0' },
    'acp:mine': { path: at('mine'), version: '1.0.0', via: { by: 'npm', pkg: 'my-agent' } },
    'acp:gone': null,
  })
  // a stranger's my-agent on the registry, first with the same version, then without it: never an offer
  let strangers = Response.json({ version: '1.0.0', repository: { url: 'git+https://github.com/other/my-agent.git' } })
  const get = (async (u: string) =>
    u.endsWith('/dist-tags')
      ? Response.json({ latest: '99.0.0' })
      : u.endsWith('/my-agent/1.0.0')
        ? strangers
        : Response.json({
            version: '0.74.0',
            repository: { type: 'git', url: 'git+https://github.com/google-gemini/gemini-cli.git' },
          })) as typeof fetch
  expect(await toolUpdates(acp, latest, get)).toEqual({ latest: { 'acp:gemini': '99.0.0' } })
  strangers = new Response('', { status: 404 })
  expect(await toolUpdates(acp, latest, get)).toEqual({ latest: { 'acp:gemini': '99.0.0' } })
  const cmd = (a: keyof typeof acp) => updateCmd(a, acp[a]?.via)?.slice(-2) ?? null
  expect([cmd('acp:gemini'), cmd('acp:launched'), cmd('acp:by-hand')]).toEqual([[pkg, 'latest'], null, null])
})

test("claude's channel: the user's, then the managed file, then its drop-ins in name order; an unknown one is as unset", () => {
  const at = (f: string) => join(dir, 'claude-channel', f)
  mkdirSync(at('managed-settings.d'), { recursive: true })
  const cases = [
    ['settings.json', 'beta', { channel: 'latest' }],
    ['settings.json', 'stable', { channel: 'stable' }],
    ['managed-settings.json', 'latest', { channel: 'latest', managed: true }],
    ['managed-settings.d/20-b.json', 'stable', { channel: 'stable', managed: true }],
    ['managed-settings.d/10-a.json', 'latest', { channel: 'stable', managed: true }],
  ] as const
  for (const [file, autoUpdatesChannel, want] of cases) {
    writeFileSync(at(file), JSON.stringify({ autoUpdatesChannel }))
    expect(channel({ CLAUDE_CONFIG_DIR: at('') }, at('managed-settings.json'))).toEqual(want)
  }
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

// DD-257: a chat's refusal alone reads codex's model list, and its failure leaves the shared check and its cache.
test("tool.updates: an agent's model needs only when asked, beside the check", async () => {
  const asked: string[] = []
  let down = true
  const get = (async (u: string) => {
    asked.push(u.includes('/models.json') ? 'models' : 'tags')
    if (!u.includes('/models.json')) return Response.json({ latest: '0.165.0' })
    if (down) return new Response('', { status: 503 })
    return Response.json({ models: [{ slug: 'gpt-7', minimal_client_version: '0.165.0' }, { slug: 'gpt-0' }] })
  }) as typeof fetch
  const updates = createUpdates(async () => ({ codex: { path: '/x/codex', version: '0.1.0' } }), latest, undefined, get)
  const plain = await updates({})
  expect([asked, plain.latest.codex]).toEqual([['tags'], '0.165.0'])
  expect(await updates({ needs: 'codex' })).toEqual(plain)
  down = false
  expect(await updates({ needs: 'codex' })).toEqual({
    ...plain,
    needs: { agent: 'codex', at: expect.any(Number), min: { 'gpt-7': '0.165.0' } },
  })
  expect(asked).toEqual(['tags', 'models', 'models'])
})

test('a prerelease of the version a model needs is not enough', () => {
  const need = (v: string) => reaches(v, '0.165.0')
  expect(['0.164.9', '0.165.0-alpha.1', '0.165.0', 'codex-cli 0.165.0', '0.166.0-alpha.1'].map(need)).toEqual([
    false,
    false,
    true,
    true,
    true,
  ])
})
