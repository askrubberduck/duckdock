import { expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { brewOf, dmgOf, selfUpdate } from './self-update.ts'

const cask = (v: string) => `cask "duckdock" do\n  version "${v}"\n  sha256 "x"\nend\n`

test("duckdock.dev's answer wins; a site that fails or gives no version falls back to the tap's cask", async () => {
  const asked: string[] = []
  const by = (site: Response | Error, tap = cask('0.2.118')) =>
    (async (url: string) => {
      asked.push(new URL(url).host)
      if (!url.startsWith('https://duckdock.dev/')) return new Response(tap)
      if (site instanceof Error) throw site
      return site
    }) as unknown as typeof fetch
  expect((await selfUpdate(by(Response.json({ version: '0.2.117', extra: 1 })), '0.2.116'))?.latest).toBe('0.2.117')
  expect(await selfUpdate(by(Response.json({ version: '0.2.116' })), '0.2.116')).toBeNull()
  expect(asked.splice(0)).toEqual(['duckdock.dev', 'duckdock.dev'])
  for (const site of [
    new Error('offline'),
    new Response('x', { status: 503 }),
    new Response('<html>'),
    Response.json({ version: 'v1' }),
  ]) {
    expect((await selfUpdate(by(site), '0.2.116'))?.latest).toBe('0.2.118')
    expect(asked.splice(0)).toEqual(['duckdock.dev', 'raw.githubusercontent.com'])
  }
  // the cask unreadable, the same or older: none
  for (const tap of ['Not Found', cask('0.2.116'), cask('0.2.9')])
    expect(await selfUpdate(by(new Error('offline'), tap), '0.2.116')).toBeNull()
})

test('brew installed it: a Cellar binary is the formula, a Caskroom on macOS the cask, else neither', () => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), 'dd-self-')))
  const exe = join(d, 'Cellar/duckdock/0.2.116/bin/duckdock')
  mkdirSync(join(exe, '..'), { recursive: true })
  writeFileSync(exe, '')
  expect(brewOf(exe, [])).toBe('formula')
  const plain = join(d, 'duckdock')
  writeFileSync(plain, '')
  expect(brewOf(plain, [d])).toBeNull()
  mkdirSync(join(d, 'Caskroom/duckdock'), { recursive: true })
  expect(brewOf(plain, [d])).toBe(process.platform === 'darwin' ? 'cask' : null)
})

test('the dmg is for the app alone: a bare CLI has none', () => {
  expect(dmgOf('0.19.0', '/Applications/duckdock.app/Contents/MacOS/duckdock')).toBe(
    'https://github.com/askrubberduck/homebrew-tap/releases/download/duckdock-0.19.0/duckdock-macos-arm64.dmg',
  )
  expect(dmgOf('0.19.0', '/usr/local/bin/duckdock')).toBeUndefined()
})
