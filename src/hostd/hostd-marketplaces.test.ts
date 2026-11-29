import { afterAll, afterEach, expect, test } from 'bun:test'
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { readKit } from '../kit.ts'
import type { BlobInfo, Marketplace } from '../protocol.ts'
import { setEnv } from '../test-hostd.ts'
import { cleanup, client, readBlob, repo, start, temp } from './hostd-harness.ts'

const KEEP = ['HOME', 'PATH', 'GIT_CONFIG_COUNT', 'GIT_CONFIG_KEY_0', 'GIT_CONFIG_VALUE_0'] as const
const was = Object.fromEntries(KEEP.map((k) => [k, process.env[k]]))
afterEach(cleanup)
afterAll(() => KEEP.forEach((k) => setEnv(k, was[k])))

const json = (path: string, v: unknown) => (
  mkdirSync(join(path, '..'), { recursive: true }),
  writeFileSync(path, JSON.stringify(v))
)
const skill = (dir: string, n: string) => (
  mkdirSync(join(dir, 'skills', n), { recursive: true }),
  writeFileSync(join(dir, 'skills', n, 'SKILL.md'), `---\nname: ${n}\n---\n`)
)

// claude, codex and agy on PATH, printing their real outputs' shapes (claude 2.1, codex 0.13x, agy 1.5) from fixture
// files.
async function rig() {
  const user = await temp()
  setEnv('HOME', user)
  const fx = join(user, 'fx'),
    bin = join(user, 'bin')
  mkdirSync(bin, { recursive: true })
  const cli = (name: string, cases: Record<string, string>) =>
    writeFileSync(
      join(bin, name),
      `#!/bin/sh\ncase "$*" in\n${Object.entries(cases)
        .map(([args, file]) => `  "${args}") cat "${join(fx, file)}" ;;\n`)
        .join('')}  *) exit 2 ;;\nesac\n`,
      { mode: 0o755 },
    )
  cli('claude', { 'plugin marketplace list --json': 'claude-markets.json' })
  cli('codex', { 'plugin marketplace list --json': 'codex-markets.json', 'plugin list --json': 'codex-plugins.json' })
  cli('agy', { 'plugin list --json': 'agy-plugins.json' })
  json(join(fx, 'agy-plugins.json'), [{ name: 'ponytail' }])
  setEnv('PATH', `${bin}:${was.PATH}`)

  // claude's connected ponytail: its plugin in the repo with two skills (a link and a dir without SKILL.md left out),
  // one elsewhere (url), one whose path leaves the repo, one whose skills dir links out of it
  const pony = join(user, 'mk', 'ponytail')
  json(join(pony, '.claude-plugin', 'marketplace.json'), {
    name: 'ponytail',
    plugins: [
      { name: 'ponytail', description: 'Lazy', source: './' },
      { name: 'far', source: { source: 'url', url: 'https://github.com/x/far.git' } },
      { name: 'out', source: './../..' },
      { name: 'linkdir', source: './linkdir' },
    ],
  })
  skill(pony, 'ponytail-review')
  skill(pony, 'ponytail')
  skill(join(user, 'elsewhere'), 'linked')
  symlinkSync(join(user, 'elsewhere', 'skills', 'linked'), join(pony, 'skills', 'linked'))
  mkdirSync(join(pony, 'skills', 'empty'))
  mkdirSync(join(pony, 'linkdir'))
  symlinkSync(join(user, 'elsewhere', 'skills'), join(pony, 'linkdir', 'skills'))
  json(join(fx, 'claude-markets.json'), [
    { name: 'ponytail', source: 'github', repo: 'DietrichGebert/ponytail', installLocation: pony },
  ])
  const claude = join(user, 'claude')
  json(join(claude, 'plugins', 'installed_plugins.json'), {
    version: 2,
    plugins: { 'ponytail@ponytail': [{ scope: 'user', installPath: '/x', version: '1' }] },
  })

  // codex's own curated marketplace: a local plugin, installed as its CLI says (its config.toml lacks it)
  const cur = join(user, 'codex-curated')
  json(join(cur, '.agents', 'plugins', 'marketplace.json'), {
    name: 'openai-curated',
    plugins: [{ name: 'linear', source: { source: 'local', path: './plugins/linear' }, category: 'Productivity' }],
  })
  skill(join(cur, 'plugins', 'linear'), 'linear')
  json(join(fx, 'codex-markets.json'), { marketplaces: [{ name: 'openai-curated', root: cur }] })
  json(join(fx, 'codex-plugins.json'), {
    installed: [
      { pluginId: 'linear@openai-curated', name: 'linear', marketplaceName: 'openai-curated', installed: true },
    ],
  })

  const s = await start(join(user, '.duckdock'))
  const c = await client(s.path)
  await c.call('settings.setHost', { patch: { env: { CLAUDE_CONFIG_DIR: claude, CODEX_HOME: join(user, 'codex') } } })
  return { c, user }
}
const list = async (c: Awaited<ReturnType<typeof client>>, agent: string) =>
  (await c.call<{ marketplaces: Marketplace[] }>('kit.marketplaces', { agent })).marketplaces

test("kit.marketplaces: each agent's connected ones read from their copy, then the known ones unread; askrubberduck first", async () => {
  const { c } = await rig()
  const claude = await list(c, 'claude')
  expect(claude.map((m) => m.name)).toEqual([
    'askrubberduck',
    'ponytail',
    'claude-plugins-official',
    'anthropic-agent-skills',
    'caveman',
    'omc',
    'diagram-design',
    'floorplan',
  ])
  expect(claude[0]).toEqual({ name: 'askrubberduck', source: 'askrubberduck/skills', connected: false, plugins: null })
  expect(claude[1]).toEqual({
    name: 'ponytail',
    source: 'DietrichGebert/ponytail',
    connected: true,
    plugins: [
      { name: 'ponytail', description: 'Lazy', skills: ['ponytail', 'ponytail-review'], installed: true },
      { name: 'far', skills: [], installed: false },
      { name: 'out', skills: [], installed: false },
      { name: 'linkdir', skills: [], installed: false },
    ],
  })

  // antigravity takes Claude's marketplaces; a plugin is its own by agy plugin list's name
  const agy = (await list(c, 'antigravity')).find((m) => m.name === 'ponytail')!.plugins!
  expect(agy.map((p) => [p.name, p.installed])).toEqual([
    ['ponytail', true],
    ['far', false],
    ['out', false],
    ['linkdir', false],
  ])

  const codex = await list(c, 'codex')
  expect(codex.map((m) => [m.name, m.connected])).toEqual([
    ['askrubberduck', false],
    ['openai-curated', true],
    ['caveman', false],
    ['ponytail', false],
    ['floorplan', false],
  ])
  expect(codex[1]).toEqual({
    name: 'openai-curated',
    source: null,
    connected: true,
    plugins: [{ name: 'linear', skills: ['linear'], installed: true }],
  })
})

test("kit.marketplace clones one not connected; a capture copies a plugin's skills from either copy", async () => {
  const { c } = await rig()
  const ddRepo = await repo({
    '.claude-plugin/marketplace.json': JSON.stringify({
      name: 'askrubberduck',
      plugins: [{ name: 'askrubberduck', source: './' }],
    }),
    'skills/alpha/SKILL.md': '---\nname: alpha\n---\n',
    'skills/duck-plan/SKILL.md': '---\nname: duck-plan\n---\nplan\n',
    'skills/commit-authoring/SKILL.md': '---\nname: commit-authoring\n---\n',
  })
  // GitHub's askrubberduck/skills is that repo here
  setEnv('GIT_CONFIG_COUNT', '1')
  setEnv('GIT_CONFIG_KEY_0', `url.file://${ddRepo}.insteadOf`)
  setEnv('GIT_CONFIG_VALUE_0', 'https://github.com/askrubberduck/skills.git')
  expect(await c.call('kit.marketplace', { agent: 'claude', name: 'askrubberduck' })).toEqual({
    name: 'askrubberduck',
    source: 'askrubberduck/skills',
    connected: false,
    plugins: [{ name: 'askrubberduck', skills: ['commit-authoring', 'duck-plan', 'alpha'], installed: false }],
  })
  // one added by its source alone takes the name its marketplace.json gives, not the source's last part
  expect(
    await c.call<Marketplace>('kit.marketplace', { agent: 'claude', source: 'askrubberduck/skills' }),
  ).toMatchObject({ name: 'askrubberduck', source: 'askrubberduck/skills', connected: false })
  // one that cannot be read says why
  const gone = await c.call<Marketplace>('kit.marketplace', {
    agent: 'claude',
    name: 'nope',
    source: 'https://nope.invalid/x.git',
  })
  expect(gone).toMatchObject({
    name: 'nope',
    connected: false,
    plugins: null,
    error: expect.stringContaining('git clone'),
  })

  const b = await c.call<BlobInfo>('kit.capture', {
    agent: 'claude',
    name: 'picked',
    skills: [],
    subagents: [],
    commands: [],
    market: [
      { marketplace: 'askrubberduck', plugin: 'askrubberduck', skills: ['duck-plan'] },
      { marketplace: 'ponytail', plugin: 'ponytail', skills: ['ponytail'] },
    ],
  })
  const k = readKit(await readBlob(c, b.token))
  expect([...k.files.keys()].toSorted()).toEqual(['kit.toml', 'skills/duck-plan/SKILL.md', 'skills/ponytail/SKILL.md'])
  // a plugin that lives elsewhere goes by reference only
  await expect(
    c.call('kit.capture', {
      agent: 'claude',
      name: 'picked',
      skills: [],
      subagents: [],
      commands: [],
      market: [{ marketplace: 'ponytail', plugin: 'far', skills: ['far'] }],
    }),
  ).rejects.toThrow('by reference only')
  // a plugin whose skills dir links out of its marketplace's repo gives none
  await expect(
    c.call('kit.capture', {
      agent: 'claude',
      name: 'picked',
      skills: [],
      subagents: [],
      commands: [],
      market: [{ marketplace: 'ponytail', plugin: 'linkdir', skills: ['linked'] }],
    }),
  ).rejects.toThrow('has no skill linked')
})
