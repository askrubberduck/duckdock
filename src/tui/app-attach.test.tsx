import { expect, test } from 'bun:test'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { state } from '../client/store.ts'
import { fresh } from './app-harness.tsx'

test("a dragged file's path attaches it; its name and size show by the composer", async () => {
  const p = join(mkdtempSync(join(tmpdir(), 'dd-att-')), 'routes template.json')
  writeFileSync(p, '{"routes": []}')
  const h = await fresh()
  // Each render sees a host's update, so one falls between the attachment and its tag in the draft: it once took the file
  let hosts = state.hosts
  Object.defineProperty(state, 'hosts', {
    configurable: true,
    get: () => [...hosts],
    set(v) {
      hosts = v
    },
  })
  try {
    await h.paste(p.replace(' ', '\\ ')) // as a terminal pastes a dragged file
    const s = await h.until('the attachment', (x) => x.includes('[File #1] routes template.json'))
    expect(s).not.toContain(p)
  } finally {
    Object.defineProperty(state, 'hosts', { configurable: true, enumerable: true, writable: true, value: hosts })
  }
})
