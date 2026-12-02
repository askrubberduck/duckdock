import { expect, test } from 'bun:test'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { npmArgv, pkgArgv, pkgTermArgv } from './install-argv.ts'
import { installCmd, updateCmd } from './install-cmd.ts'

test('a package goes as one argument after --: no option, no shell text, sudo -n when hidden', () => {
  expect(pkgArgv('apt-get', 'ripgrep', { root: false, hidden: true })).toEqual([
    ['sudo', '-n', '--', 'apt-get', '-o', 'DPkg::Lock::Timeout=300', 'update'],
    ['sudo', '-n', '--', 'apt-get', '-o', 'DPkg::Lock::Timeout=300', 'install', '-y', '--', 'ripgrep'],
  ])
  expect(pkgArgv('brew', 'tmux', { root: false, hidden: true })).toEqual([['brew', 'install', 'tmux']])
  expect(npmArgv('@tobilu/qmd').slice(3)).toEqual(['npm', '@tobilu/qmd']) // sh's $0 and $1, never its text
  for (const bad of ['-x', 'a;b', 'a b', '$(id)', 'https://x/y', '/bin/sh', '../x'])
    expect(() => pkgArgv('dnf', bad, { root: true, hidden: true })).toThrow('no package name')
})

test("a terminal's install is one argv: several steps through sh, the package as its $1", () => {
  expect(pkgTermArgv('apt-get', 'jq')).toEqual([
    'sudo',
    'sh',
    '-c',
    'apt-get -o DPkg::Lock::Timeout=300 update && apt-get -o DPkg::Lock::Timeout=300 install -y -- "$1"',
    'sh',
    'jq',
  ])
  expect(pkgTermArgv('dnf', 'jq')).toEqual(['sudo', '--', 'dnf', 'install', '-y', '--', 'jq'])
})

// Catches a fresh host where a kit's npm tools, codegraph and npm's updates fail with EACCES: Ubuntu's npm has /usr/local,
// root's. Root itself may write anywhere, so it has no closed prefix.
test.skipIf(process.getuid?.() === 0)(
  "npm installs into ~/.local where its global prefix is closed, else as npm's own",
  () => {
    const root = mkdtempSync(join(tmpdir(), 'dd-npm-'))
    const closed: string[] = []
    try {
      const runs = [
        npmArgv('x'),
        npmArgv('x', join(root, 'bin/npm')),
        installCmd('codegraph'),
        updateCmd('codex', { by: 'npm', pkg: 'x' })!,
      ]
      const bin = join(root, 'bin'),
        log = join(root, 'log')
      mkdirSync(bin)
      symlinkSync(Bun.which('sh')!, join(bin, 'sh'))
      symlinkSync(Bun.which('uname')!, join(bin, 'uname'))
      writeFileSync(
        join(bin, 'npm'),
        `#!/bin/sh\n[ "$1" = prefix ] && { echo "$PREFIX"; exit; }\necho "\${NPM_CONFIG_PREFIX:-own}" >> "${log}"\n`,
        { mode: 0o755 },
      )
      const landed = (prefix: string) =>
        runs.map((argv) => {
          rmSync(log, { force: true })
          Bun.spawnSync(argv, { env: { PATH: bin, HOME: join(root, 'my home'), PREFIX: prefix } })
          return existsSync(log) ? readFileSync(log, 'utf8').trim() : 'not run'
        })
      // dirs to make under the prefix, and the one closed
      const at = (name: string, dirs: string[], shut?: string) => {
        const p = join(root, name)
        for (const d of dirs) mkdirSync(join(p, d), { recursive: true })
        if (shut !== undefined) (chmodSync(join(p, shut), 0o555), closed.push(join(p, shut)))
        return landed(p)
      }
      const home = runs.map(() => join(root, 'my home/.local')),
        own = runs.map(() => 'own')
      expect(at('modules-shut', ['lib/node_modules', 'bin'], 'lib/node_modules')).toEqual(home)
      expect(at('no-modules-lib-shut', ['lib', 'bin'], 'lib')).toEqual(home)
      expect(at('empty-shut', [''], '')).toEqual(home)
      expect(at('bin-shut', ['lib/node_modules', 'bin'], 'bin')).toEqual(home)
      expect(at('open', ['lib/node_modules', 'bin'])).toEqual(own)
      expect(at('none-yet', [])).toEqual(own) // npm makes it
      expect(landed('')).toEqual(own) // an npm that names no prefix
    } finally {
      for (const d of closed) chmodSync(d, 0o755)
      rmSync(root, { recursive: true, force: true })
    }
  },
)
