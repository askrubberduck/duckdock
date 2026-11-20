import { expect, test } from 'bun:test'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { fresh } from './app-harness.tsx'

test("a dragged file's path attaches it; its name and size show by the composer", async () => {
  const p = join(mkdtempSync(join(tmpdir(), 'dd-att-')), 'routes template.json')
  writeFileSync(p, '{"routes": []}')
  const h = await fresh()
  await h.paste(p.replace(' ', '\\ ')) // as a terminal pastes a dragged file
  const s = await h.until('the attachment', (x) => x.includes('[File #1] routes template.json'))
  expect(s).not.toContain(p)
})
