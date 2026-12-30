import { expect, test } from 'bun:test'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { type CheckStep, check, payload, trustKey } from './deploy.ts'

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

// An unknown host key: the check shows its fingerprint, and trustKey adds only the key the host still offers. A changed
// key (ssh has another for the host) gets no fingerprint: ssh refuses it, and nothing offers to trust it.
test('a check shows an unknown host key, never a changed one; trustKey adds only that key', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dd-hostkey-'))
  const known = join(dir, 'ssh', 'known_hosts')
  const line = 'box ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl'
  // A fake ssh: -G names the known_hosts file; accept-new appends the host's key unless the file has one for box (a
  // changed key, as ssh refuses it); without it BatchMode refuses.
  writeFileSync(
    join(dir, 'ssh-fake'),
    `#!/bin/sh
for a; do case "$a" in -G) echo "hostname box"; echo "userknownhostsfile ${known} ${known}2"; exit 0;;
UserKnownHostsFile=*) f=\${a#UserKnownHostsFile=}; f=\${f#\\"}; f=\${f%\\"};; esac; done
[ -n "$f" ] && ! grep -q '^box ' "$f" && { echo '${line}' >> "$f"; echo 'Permission denied (publickey).' >&2; exit 255; }
echo 'Host key verification failed.' >&2
exit 255
`,
    { mode: 0o755 },
  )
  const was = process.env.DUCKDOCK_SSH
  process.env.DUCKDOCK_SSH = join(dir, 'ssh-fake')
  try {
    const steps: CheckStep[] = []
    expect(await check({ alias: 'box' }, (s) => steps.push(s))).toBe(false)
    const key = 'ED25519 SHA256:+DiY3wvvV6TuJJhbpZisF/zLDA0zPMSvHdkr4UvCOqU'
    expect(steps.at(-1)).toMatchObject({ step: 'connect', state: 'fail', key })

    await expect(trustKey({ alias: 'box' }, 'ED25519 SHA256:other')).rejects.toThrow(
      'the host key changed since the check',
    )
    expect(existsSync(known)).toBe(false)
    await trustKey({ alias: 'box' }, key)
    expect(readFileSync(known, 'utf8')).toBe(line + '\n')

    writeFileSync(known, 'box ssh-ed25519 AAAAother\n') // the host's key changed
    steps.length = 0
    expect(await check({ alias: 'box' }, (s) => steps.push(s))).toBe(false)
    expect(steps.at(-1)).toMatchObject({ step: 'connect', state: 'fail', why: 'Host key verification failed.' })
    expect(steps.at(-1)!.key).toBeUndefined()
    await expect(trustKey({ alias: 'box' }, key)).rejects.toThrow('the host offered no new key')
  } finally {
    if (was === undefined) delete process.env.DUCKDOCK_SSH
    else process.env.DUCKDOCK_SSH = was
  }
})
