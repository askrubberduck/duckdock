// A file of an official release, checked against the sum that duckdock pins for it.
import { randomInt } from 'node:crypto'
import { existsSync, mkdirSync, renameSync, rmSync } from 'node:fs'
import { join } from 'node:path'

import { Duration } from '../lib/time.ts'

const DOWNLOAD_MS = Duration.Minute

export async function download(
  url: string,
  o: { to: string; sha256: string; maxBytes: number; signal: AbortSignal },
): Promise<void> {
  const r = await fetch(url, { signal: o.signal })
  if (!r.ok || !r.body) throw new Error(`${url} answered ${r.status}`)
  const sum = new Bun.CryptoHasher('sha256'),
    out = Bun.file(o.to).writer()
  let size = 0
  try {
    for await (const b of r.body) {
      if ((size += b.length) > o.maxBytes) throw new Error(`the download is over ${o.maxBytes >> 20} MB`)
      sum.update(b)
      void out.write(b)
      await out.flush()
    }
  } finally {
    await out.end()
  }
  if (sum.digest('hex') !== o.sha256) throw new Error("the download's sha256 is not the release's")
}

// One that stays in duckdock's home, at <name>/<version>: downloaded at the first call. unpack: makes the file to keep
// out of the downloaded one.
export function kept(o: {
  home: string
  name: string
  version: string
  release: { url: string; sha256: string } // read at the call
  maxBytes: number
  what: string // for the human
  unpack?: (from: string, to: string) => Promise<void>
}) {
  const file = join(o.home, o.name, o.version)
  let getting: Promise<string> | undefined
  return () => {
    if (existsSync(file)) return Promise.resolve(file)
    return (getting ??= (async () => {
      const got = join(o.home, 'tmp', `${o.name}-${randomInt(2 ** 32)}`),
        made = `${got}.out`
      for (const d of ['tmp', o.name]) mkdirSync(join(o.home, d), { recursive: true })
      try {
        await download(o.release.url, {
          ...o.release,
          to: got,
          maxBytes: o.maxBytes,
          signal: AbortSignal.timeout(DOWNLOAD_MS),
        })
        await o.unpack?.(got, made)
        renameSync(o.unpack ? made : got, file)
        return file
      } catch (e) {
        throw new Error(`${o.what} did not install: ${e instanceof Error ? e.message : String(e)}`)
      } finally {
        for (const f of [got, made]) rmSync(f, { force: true })
        getting = undefined
      }
    })())
  }
}
