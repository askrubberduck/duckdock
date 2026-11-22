import { expect, test } from 'bun:test'

import { npmArgv, pkgArgv } from './install-argv.ts'

test('a package goes as one argument after --: no option, no shell text, sudo -n when hidden', () => {
  expect(pkgArgv('apt-get', 'ripgrep', { root: false, hidden: true })).toEqual([
    ['sudo', '-n', '--', 'apt-get', 'update'],
    ['sudo', '-n', '--', 'apt-get', 'install', '-y', '--', 'ripgrep'],
  ])
  expect(pkgArgv('brew', 'tmux', { root: false, hidden: true })).toEqual([['brew', 'install', 'tmux']])
  expect(npmArgv('@tobilu/qmd')).toEqual(['npm', 'i', '-g', '--', '@tobilu/qmd'])
  for (const bad of ['-x', 'a;b', 'a b', '$(id)', 'https://x/y', '/bin/sh', '../x'])
    expect(() => pkgArgv('dnf', bad, { root: true, hidden: true })).toThrow('no package name')
})
