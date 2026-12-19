// Mutagen, the program that syncs the folders, as this machine installs it for itself: one exact version, because two
// versions do not talk to each other. From its official release, checked against the sums here.
import { randomUUID } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, renameSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { join } from 'node:path'

import { ttlCache } from '../cache.ts'
import { HostError } from '../protocol.ts'
import { limits } from './limits.ts'
import { runFile } from './proc.ts'

export const VERSION = '0.18.1'
const PLATFORM = `${process.platform}_${process.arch === 'x64' ? 'amd64' : process.arch}`
// The release's SHA256SUMS. Tests put a server and a sum of their own here.
export const mutagenRelease: { url: string; sha256: Record<string, string> } = {
  url: `https://github.com/mutagen-io/mutagen/releases/download/v${VERSION}/mutagen_${PLATFORM}_v${VERSION}.tar.gz`,
  sha256: {
    darwin_amd64: '7d06f7d8fcfe90bc7e55cc834a2f2f20c2e0af9ea9bc35911fc4341ad56a9bbf',
    darwin_arm64: '6f810416d9e5fc4fd5e18431146f8b3c5a2056ba5a24f76c1e66da86eb3257e2',
    linux_amd64: '7735286c778cc438418209f24d03a64f3a0151c8065ef0fe079cfaf093af6f8f',
    linux_arm64: 'bcba735aebf8cbc11da9b3742118a665599ac697fa06bc5751cac8dcd540db8a',
  },
}
const DOWNLOAD_MS = 15 * 60_000, // about 100 MB
  MAX_BYTES = 256 << 20

export type MutagenFiles = ReturnType<typeof createMutagenFiles>
// settled: an install ended, with the files or without.
export function createMutagenFiles(home: string, log: (s: string) => void, settled: () => void) {
  // There only whole: it moves into place as the last step. mutagen finds mutagen-agents.tar.gz beside itself.
  const dir = join(home, 'mutagen', VERSION),
    files = { agent: join(dir, 'mutagen-agent'), mutagen: join(dir, 'mutagen') },
    all = [...Object.values(files), join(dir, 'mutagen-agents.tar.gz')]
  const quit = new AbortController(),
    tries = ttlCache<Promise<void>>(limits.mutagenRetryMs, 1)
  let failed: string | undefined

  async function install() {
    const want = mutagenRelease.sha256[PLATFORM]
    if (!want) throw new Error(`it has no build for ${PLATFORM}`)
    const tmp = join(home, 'tmp', `mutagen-${randomUUID()}`), // a hostd's start empties tmp
      got = join(tmp, 'release.tar.gz'),
      to = join(tmp, 'files')
    const untar = async (archive: string, ...names: string[]) => {
      const r = await runFile(['tar', '-xzf', archive, '-C', to, ...names], { signal: quit.signal })
      if (r.code !== 0) throw new Error(`tar: ${r.stderr.trim().slice(0, 500) || 'stopped'}`)
    }
    mkdirSync(to, { recursive: true })
    try {
      const signal = AbortSignal.any([quit.signal, AbortSignal.timeout(DOWNLOAD_MS)])
      const r = await fetch(mutagenRelease.url, { signal })
      if (!r.ok || !r.body) throw new Error(`${mutagenRelease.url} answered ${r.status}`)
      const sum = new Bun.CryptoHasher('sha256'),
        out = Bun.file(got).writer()
      let size = 0
      try {
        for await (const b of r.body) {
          if ((size += b.length) > MAX_BYTES) throw new Error(`the download is over ${MAX_BYTES >> 20} MB`)
          sum.update(b)
          void out.write(b)
          await out.flush()
        }
      } finally {
        await out.end()
      }
      if (sum.digest('hex') !== want) throw new Error("the download's sha256 is not the release's")
      await untar(got, 'mutagen', 'mutagen-agents.tar.gz')
      await untar(join(to, 'mutagen-agents.tar.gz'), PLATFORM)
      renameSync(join(to, PLATFORM), join(to, 'mutagen-agent'))
      for (const f of ['mutagen', 'mutagen-agent']) chmodSync(join(to, f), 0o755)
      quit.signal.throwIfAborted()
      mkdirSync(join(home, 'mutagen'), { recursive: true })
      if (existsSync(dir)) renameSync(dir, join(tmp, 'broken')) // it lacks a file
      renameSync(to, dir)
    } finally {
      await rm(tmp, { recursive: true, force: true })
    }
  }

  return {
    // The files' paths, else a throw that says why they are not there, kind installing while they come. It starts the install, and a failed one again,
    // at most once in limits.mutagenRetryMs.
    ready() {
      if (all.every((f) => existsSync(f))) return files
      void tries.once('', false, async () => {
        failed = undefined
        await install().then(
          () => {
            tries.delete('') // a file lost later comes back at once
            settled()
          },
          (e: Error) => {
            failed = e.message || String(e)
            if (quit.signal.aborted) return
            log(`mutagen did not install: ${failed}`)
            settled()
          },
        )
      })
      if (failed) throw new Error(`mutagen did not install: ${failed}`)
      throw new HostError('installing', 'installing mutagen on this machine')
    },
    stop: () => quit.abort(),
  }
}
