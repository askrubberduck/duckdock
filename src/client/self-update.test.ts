import { expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { brewOf, selfUpdate } from './self-update.ts'

const cask = (v: string) => `cask "duckdock" do\n  version "${v}"\n  sha256 "x"\nend\n`
const get = (body: string, status = 200) => (async () => new Response(body, { status })) as unknown as typeof fetch

test("a newer version in the tap's cask is an update; the same, an older, a failed or an unreadable one is none", async () => {
  expect((await selfUpdate(get(cask('0.2.117')), '0.2.116'))?.latest).toBe('0.2.117')
  expect(await selfUpdate(get(cask('0.2.116')), '0.2.116')).toBeNull()
  expect(await selfUpdate(get(cask('0.2.9')), '0.2.116')).toBeNull()
  expect(await selfUpdate(get('Not Found', 404), '0.2.116')).toBeNull()
  expect(await selfUpdate(get('<html>'), '0.2.116')).toBeNull()
  expect(await selfUpdate((async () => Promise.reject(new Error('offline'))) as unknown as typeof fetch)).toBeNull()
})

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
  expect(await selfUpdate(by(new Error('offline'), 'Not Found'), '0.2.116')).toBeNull()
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
