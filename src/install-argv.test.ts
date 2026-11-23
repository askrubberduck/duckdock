import { expect, test } from 'bun:test'

import { npmArgv, pkgArgv, pkgTermArgv } from './install-argv.ts'

test('a package goes as one argument after --: no option, no shell text, sudo -n when hidden', () => {
  expect(pkgArgv('apt-get', 'ripgrep', { root: false, hidden: true })).toEqual([
    ['sudo', '-n', '--', 'apt-get', '-o', 'DPkg::Lock::Timeout=300', 'update'],
    ['sudo', '-n', '--', 'apt-get', '-o', 'DPkg::Lock::Timeout=300', 'install', '-y', '--', 'ripgrep'],
  ])
  expect(pkgArgv('brew', 'tmux', { root: false, hidden: true })).toEqual([['brew', 'install', 'tmux']])
  expect(npmArgv('@tobilu/qmd')).toEqual(['npm', 'i', '-g', '--', '@tobilu/qmd'])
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
