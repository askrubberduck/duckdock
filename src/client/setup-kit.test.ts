import { afterAll, expect, test } from 'bun:test'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { installCmd, type Installable } from '../install-cmd.ts'
import { kitOf, manifestToml } from '../kit.ts'
import { quoted } from '../shell-words.ts'
import { SETUP_ITEMS, type SetupId, setupKit } from './setup-kit.ts'

const dir = mkdtempSync(join(tmpdir(), 'dd-setup-kit-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))
const enc = (s: string) => new TextEncoder().encode(s)
const asKit = (k: ReturnType<typeof setupKit>) =>
  kitOf(
    new Map([
      ['kit.toml', { data: enc(manifestToml(k.manifest)), x: false }],
      ...(k.install ? ([['install.sh', { data: enc(k.install), x: false }]] as const) : []),
    ]),
  )

// Catches a [tools] entry that kit.put refuses (a name with / and no cmd, a name with spaces), and an install.sh that
// sh cannot read (a quote of install-cmd's scripts gone wrong).
test('the whole catalog makes a kit that kitOf and sh accept', () => {
  const k = setupKit({ items: Object.keys(SETUP_ITEMS) as SetupId[], sudo: true }, 'box-setup')
  const kit = asKit(k)
  expect(kit.manifest.tools?.npm).toEqual([{ name: '@colbymchenry/codegraph', cmd: 'codegraph' }])
  expect(kit.manifest.tools?.pkg?.map((t) => t.name)).not.toContain('build-essential') // a dnf host has none
  writeFileSync(join(dir, 'all.sh'), k.install!)
  expect(Bun.spawnSync(['sh', '-n', join(dir, 'all.sh')]).exitCode).toBe(0)
  // [tools] alone: no install.sh, so no whole-version approval for plain packages
  const plain = setupKit({ items: ['tmux', 'jq'] }, 'plain')
  expect(plain.install).toBeNull()
  expect(asKit(plain).manifest.tools?.pkg?.map((t) => t.name)).toEqual(['git', 'tmux', 'jq'])
})

// Catches a pick that installs without what it runs on, and floorplan's install failing on a host without claude.
test('picks pull in their deps and drop what cannot install', () => {
  const k = setupKit({ items: ['codegraph', 'graphify', 'floorplan', 'antigravity'] }, 'x')
  expect(k.items).toEqual(['git', 'curl', 'codegraph', 'graphify', 'uv', 'nodejs', 'npm'])
  expect(k.why).toEqual({ nodejs: ['codegraph'], npm: ['codegraph'], uv: ['graphify'], curl: ['uv'] })
  // uv's installer runs before graphify's, which needs it
  expect(k.install!.indexOf('astral.sh')).toBeLessThan(k.install!.indexOf('graphifyy'))
  const fp = setupKit({ items: ['floorplan', 'claude'] }, 'x').install!
  expect(fp.indexOf('claude.ai/install.sh')).toBeLessThan(fp.indexOf('plugin install floorplan'))
})

// Catches a second copy of an installer's URL or script that drifts from install-cmd.ts.
test('agents, gh, graphify and floorplan install as installCmd does', () => {
  const ts: Installable[] = ['claude', 'codex', 'opencode', 'gh', 'graphify', 'floorplan']
  const sh = setupKit({ items: ts as SetupId[] }, 'x').install!
  for (const t of ts) expect(sh).toContain(installCmd(t, { hidden: true }).map(quoted).join(' '))
})

// Catches install.sh giving a manager another manager's name (apt's pkg-config is dnf's pkgconf-pkg-config), and an
// apt-get update for each package, and brew given two names as one.
test('install.sh installs the name of the host manager', () => {
  const run = (manager: string, os = 'Linux') => {
    const bin = join(dir, manager)
    mkdirSync(bin)
    const stub = (n: string, body: string) => (
      writeFileSync(join(bin, n), `#!/bin/sh\n${body}\n`),
      chmodSync(join(bin, n), 0o755)
    )
    // A closed PATH: the host's own managers and packages (CI's apt-get, pkg-config) stay out of reach.
    for (const t of ['sh', 'id', 'true']) symlinkSync(Bun.which(t)!, join(bin, t))
    stub('uname', `echo ${os}`)
    stub('sudo', '[ "$1" = -n ] && shift; exec "$@"')
    stub(manager, `echo "$*" >> ${join(bin, 'log')}`)
    writeFileSync(join(bin, 'install.sh'), setupKit({ items: ['fd', 'pkg-config'] }, 'x').install!)
    const r = Bun.spawnSync(['sh', join(bin, 'install.sh')], { env: { PATH: bin, HOME: bin } })
    return { code: r.exitCode, log: readFileSync(join(bin, 'log'), 'utf8') }
  }
  expect(run('apt-get')).toEqual({
    code: 0,
    log: '-o DPkg::Lock::Timeout=300 update\n-o DPkg::Lock::Timeout=300 install -y fd-find pkg-config\n',
  })
  expect(run('dnf')).toEqual({ code: 0, log: 'install -y fd-find pkgconf-pkg-config\n' })
  expect(run('brew', 'Darwin')).toEqual({ code: 0, log: 'install fd\ninstall pkgconf\n' })
})
