import { expect, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// A node CLI that ignores SIGTERM and leaves a child on its pipes: cliAsync still answers, failed, past its deadline,
// so serve --remote's next check is never held. In a process of its own: PREFS (the node's socket dir) is fixed at load.
test('a hung node CLI answers failed past its deadline: SIGTERM ignored, its pipes held', async () => {
  const home = await mkdtemp(join(tmpdir(), 'dd-tsnode-'))
  try {
    const fake = join(home, 'tailscaled')
    await Bun.write(fake, "#!/bin/sh\ntrap '' TERM\nsleep 8 &\nwhile :; do sleep 1; done\n")
    Bun.spawnSync(['chmod', '+x', fake])
    const script = `
      const { mkdirSync, writeFileSync } = require('node:fs')
      const { cliAsync, cliLimits, sock } = await import(${JSON.stringify(join(import.meta.dir, 'tsnode.ts'))})
      mkdirSync(require('node:path').dirname(sock()), { recursive: true })
      writeFileSync(sock(), '')
      cliLimits.ms = 1000 // the stand-in has its trap set by then
      const t = Date.now(), r = await cliAsync('status', '--json')
      console.log(JSON.stringify({ ...r, ms: Date.now() - t }))
      process.exit(0)`
    const { DUCKDOCK_MOCK: _, ...env } = process.env
    const p = Bun.spawnSync(['bun', '-e', script], {
      env: { ...env, HOME: home, XDG_CONFIG_HOME: home, DUCKDOCK_TAILSCALED: fake },
      stdout: 'pipe',
      stderr: 'pipe',
      timeout: 15_000,
    })
    const r = JSON.parse(p.stdout.toString().trim().split('\n').at(-1) || '{}')
    expect({ ok: r.ok, out: r.out }, p.stderr.toString()).toEqual({ ok: false, out: 'no answer in 1 s' })
    expect(r.ms).toBeLessThan(6000)
  } finally {
    await rm(home, { recursive: true, force: true })
  }
}, 20_000)
