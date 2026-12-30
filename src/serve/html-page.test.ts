import { afterAll, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { asWorkspaceId } from '../protocol/ids.ts'
import { createHtmlPages } from './html-page.ts'

const dir = realpathSync(mkdtempSync(join(tmpdir(), 'dd-html-')))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

// A trusted page's scripts reach the files of its folder only: not above it, by a link either, and no dot file.
test('an html page gives its own folder and nothing else', async () => {
  mkdirSync(join(dir, 'site'))
  for (const f of ['secret.css', 'site/a b.html', 'site/a.css', 'site/.env']) writeFileSync(join(dir, f), f)
  symlinkSync(join(dir, 'secret.css'), join(dir, 'site/out.css'))
  const pages = createHtmlPages(async ({ path }) => {
    const data = readFileSync(path).toString('base64')
    return { path, real: realpathSync(path), size: 1, binary: false, truncated: false, text: null, data }
  })
  const get = (path: string) => pages.serve(new Request(`http://127.0.0.1${path}`))
  const at = await pages.open({ host: 'local', ws: asWorkspaceId('w1'), path: join(dir, 'site/a b.html') })
  const root = at.slice(0, at.lastIndexOf('/'))

  expect((await get(at))?.headers.get('content-security-policy')).toBe('sandbox allow-scripts')
  expect(await (await get(`${root}/a.css`))?.text()).toBe('site/a.css')
  const out = ['.env', 'out.css', '..%2fsecret.css', '%2e%2e/secret.css', '%E0%A4%A', ''].map((x) => `${root}/${x}`)
  for (const p of [...out, '/html/other/a.css']) expect([p, (await get(p))?.status]).toEqual([p, 404])
})
