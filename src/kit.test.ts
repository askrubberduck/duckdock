import { expect, test } from 'bun:test'
import { mkdtempSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { kitSlug } from './client/kit-look.ts'
import { KIT_NAME } from './kit-schema.ts'
import { encodeKit, filesOf, kitOf, readKit, packTar, renamed, scanKit, unpackTar } from './kit.ts'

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
