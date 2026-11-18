import { expect, test } from 'bun:test'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { payload } from './deploy.ts'

// The .app ships host builds as .zst: as is to a host with zstd, else gzip the host's gunzip unpacks to the same bytes.
test('payload sends the fewest bytes the host can unpack', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dd-payload-'))
  const plain = new TextEncoder().encode('#!/bin/sh\necho host build\n'.repeat(100))
  const zst = join(dir, 'b.zst'),
    gz = join(dir, 'b.gz'),
    raw = join(dir, 'b')
  writeFileSync(zst, Bun.zstdCompressSync(plain))
  writeFileSync(gz, Bun.gzipSync(plain))
  writeFileSync(raw, plain)

  const z = await payload(zst, true)
  expect(z.unpack).toBe('zstd -dc')
  expect(z.bytes).toEqual(new Uint8Array(await Bun.file(zst).bytes()))
  for (const [bin, zstd] of [
    [zst, false],
    [gz, true],
    [raw, true],
  ] as const) {
    const p = await payload(bin, zstd)
    expect(p.unpack).toBe('gunzip -c')
    expect(new Uint8Array(Bun.gunzipSync(p.bytes))).toEqual(plain)
  }
})
