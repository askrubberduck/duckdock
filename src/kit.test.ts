import { expect, test } from 'bun:test'
import { mkdtempSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { kitSlug } from './client/kit-look.ts'
import { KIT_NAME } from './kit-schema.ts'
import { editKit, encodeKit, filesOf, kitOf, readKit, packTar, renamed, scanKit, unpackTar } from './kit.ts'

const dir = () => {
  const d = mkdtempSync(join(tmpdir(), 'kit-'))
  writeFileSync(join(d, 'kit.toml'), 'name = "vk-base"\nagents = ["claude"]\n')
  mkdirSync(join(d, 'skills/x'), { recursive: true })
  writeFileSync(join(d, 'skills/x/SKILL.md'), '---\nname: x\n---\nhi')
  return d
}
test('round trip and stable version', () => {
  const d = dir()
  const a = readKit(encodeKit(filesOf(d)))
  const b = readKit(encodeKit(filesOf(d)))
  expect(a.version).toBe(b.version)
  expect(a.exec).toBe('')
  expect([...a.files.keys()]).toEqual(['kit.toml', 'skills/x/SKILL.md'])
})
test('system tar reads', () => {
  const d = dir()
  const t = join(d, 'k.tar')
  Bun.spawnSync(['tar', '--format=ustar', '-cf', t, 'kit.toml', 'skills'], { cwd: d })
  expect(unpackTar(new Uint8Array(readFileSync(t))).size).toBe(2)
})
test('link refused', () => {
  const d = dir()
  symlinkSync('/etc/passwd', join(d, 'skills/x/p'))
  expect(() => filesOf(d)).toThrow('link')
  const t = join(d, 'k.tar')
  Bun.spawnSync(['tar', '--format=ustar', '-cf', t, 'kit.toml', 'skills'], { cwd: d })
  expect(() => unpackTar(new Uint8Array(readFileSync(t)))).toThrow('regular files')
})
test('dotdot refused', () => {
  const f = new Map([
    ['kit.toml', { data: new TextEncoder().encode('name="a"'), x: false }],
    ['skills/../x', { data: new Uint8Array(1), x: false }],
  ])
  expect(() => unpackTar(packTar(f))).toThrow('no place')
})
test('two paths one letter case apart are refused: APFS takes them as one file', () => {
  const t = (s: string) => ({ data: new TextEncoder().encode(s), x: false })
  const f = new Map([
    ['kit.toml', t('name="a"')],
    ['agents/r.md', t('1')],
    ['agents/R.md', t('2')],
  ])
  expect(() => unpackTar(packTar(f))).toThrow('letter case')
})

test('a package with / needs cmd: it is no command to look for', () => {
  const t = (x: string) => ({ data: new TextEncoder().encode(x), x: false })
  const f = (toml: string) => new Map([['kit.toml', t(toml)]])
  expect(() => kitOf(f('name = "a"\n[tools]\nnpm = [{ name = "@s/q" }]\n'))).toThrow('needs cmd')
  expect(kitOf(f('name = "a"\n[tools]\nnpm = [{ name = "@s/q", cmd = "q" }]\n')).exec).toMatch(/^[0-9a-f]{64}$/)
})

test('a key scan finds the key shapes and a stored secret; a rename changes the top-level name alone', () => {
  const t = (x: string) => ({ data: new TextEncoder().encode(x), x: false })
  const f = new Map([
    ['kit.toml', t('name = "a"\n[mcp.x]\nname = "keep"\n')],
    ['agents/r.md', t(`ok\ntoken ghp_${'a'.repeat(36)}\n`)],
    ['commands/c.md', t('my-own-secret-value\n-----BEGIN OPENSSH PRIVATE KEY-----\n')],
  ])
  expect(scanKit(f, ['my-own-secret-value'])).toEqual([
    'agents/r.md:2 (ghp_…)',
    'commands/c.md:1 (a stored secret)',
    'commands/c.md:2 (-----BEGIN)',
  ])
  expect(new TextDecoder().decode(renamed(f, 'b').get('kit.toml')!.data)).toBe('name = "b"\n[mcp.x]\nname = "keep"\n')
})

test("an agent's or skill's frontmatter hooks make the whole version its exec; hooks in its text do not", () => {
  const t = (x: string) => ({ data: new TextEncoder().encode(x), x: false })
  const k = (agent: string) =>
    kitOf(
      new Map([
        ['kit.toml', t('name = "a"\n')],
        ['skills/s/SKILL.md', t('---\nname: s\n---\nhi\n')],
        ['agents/r.md', t(agent)],
      ]),
    )
  const hooked = k('---\nname: r\nhooks:\n  PreToolUse: []\n---\nreview\n')
  expect(hooked.exec).toBe(hooked.version)
  expect(k('---\nname: r\n---\nhooks: are mentioned here only\n').exec).toBe('')
})

test("a kit's file name comes from any name the human gives it", () => {
  for (const [title, file] of <[string, string][]>[
    ['vk-base', 'vk-base'],
    ['VK Base!', 'vk-base'],
    ['Мой кит для ревью', 'moi-kit-dlya-revyu'],
    ['café', 'cafe'],
    ['---', ''],
  ])
    expect(kitSlug(title)).toBe(file)
  expect(KIT_NAME.test(kitSlug('x'.repeat(60) + ' y'))).toBe(true)
})

test('an edit drops, takes, puts and sets fields; an MCP server goes with its secrets; a hand kit.toml stays', () => {
  const t = (x: string) => ({ data: new TextEncoder().encode(x), x: false })
  const base = kitOf(
    new Map([
      [
        'kit.toml',
        t('# mine\nname = "a"\n\n[mcp.lin]\ncommand = "lin"\nrepos = ["*"]\nenv = { K = "${secret:LIN}" }\n'),
      ],
      ['skills/x/SKILL.md', t('---\nname: x\n---\n')],
      ['agents/r.md', t('r')],
    ]),
  )
  const other = kitOf(
    new Map([
      ['kit.toml', t('name = "b"\n')],
      ['skills/y/SKILL.md', t('---\nname: y\n---\n')],
      ['skills/y/more.md', t('more')],
    ]),
  )
  const lib = (n: string) => (n === 'b' ? other : null)
  const files = editKit(base, { name: 'a', base: base.version, drop: ['agents/r.md'] }, lib).files
  expect([...files.keys()].toSorted()).toEqual(['kit.toml', 'skills/x/SKILL.md'])
  expect(new TextDecoder().decode(files.get('kit.toml')!.data)).toStartWith('# mine') // no field changed
  const k = editKit(
    base,
    {
      name: 'a',
      base: base.version,
      title: 'Кит А',
      take: [{ kit: 'b', paths: ['skills/y'] }],
      put: [{ path: 'commands/go.md', data: Buffer.from('go').toString('base64') }],
      dropMcp: ['lin'],
    },
    lib,
  )
  expect(k.manifest).toEqual({ name: 'a', title: 'Кит А' })
  expect(k.exec).toBe('') // its MCP server gone: nothing to approve
  expect([...k.files.keys()].toSorted()).toEqual([
    'agents/r.md',
    'commands/go.md',
    'kit.toml',
    'skills/x/SKILL.md',
    'skills/y/SKILL.md',
    'skills/y/more.md',
  ])
  expect(() =>
    editKit(base, { name: 'a', base: base.version, take: [{ kit: 'b', paths: ['skills/z'] }] }, lib),
  ).toThrow('b has no skills/z')
  expect(() =>
    editKit(base, { name: 'a', base: base.version, put: [{ path: 'skills/z/a.md', data: '' }] }, lib),
  ).toThrow('no SKILL.md')
  // a taken part replaces the kit's part of that name whole
  const two = kitOf(new Map([...base.files, ['skills/x/old.md', t('old')]]))
  const x = kitOf(
    new Map([
      ['kit.toml', t('name = "b"\n')],
      ['skills/x/SKILL.md', t('---\nname: x\n---\nnew\n')],
    ]),
  )
  const swapped = editKit(two, { name: 'a', base: two.version, take: [{ kit: 'b', paths: ['skills/x'] }] }, () => x)
  expect([...swapped.files.keys()].filter((f) => f.startsWith('skills/'))).toEqual(['skills/x/SKILL.md'])
  // a captured kit's MCP server comes with its secret
  const cap = kitOf(
    new Map([['kit.toml', t('name = "c"\n[mcp.gh]\ncommand = "gh"\nrepos = ["*"]\nenv = { T = "${secret:GH}" }\n')]]),
  )
  const m = editKit(base, { name: 'a', base: base.version }, lib, cap).manifest
  expect(Object.keys(m.mcp!)).toEqual(['lin', 'gh'])
  expect(m.secrets).toEqual(['GH'])
})
