// A package manager's install as argvs (hostd/kits/tools.ts, a kit's [tools]). A name is a package's
// only (PKG_NAME): never an option, a URL or a path; '--' ends the options before it all the same.
import { npmPrefix } from './install-cmd.ts'

// A package a manager installs by name: no option, URL or path. Here, not in schema/kit.ts: the app bundles this
// module and must not get zod.
export const PKG_NAME = /^(?!-)[A-Za-z0-9@][A-Za-z0-9@._/+-]*$/

export const MANAGERS = ['brew', 'apt-get', 'dnf', 'yum', 'apk', 'pacman', 'zypper'] as const
export type Manager = (typeof MANAGERS)[number]

const checked = (name: string) => {
  if (!PKG_NAME.test(name) || name.includes('://') || name.includes('..') || name.startsWith('/'))
    throw new Error(`${JSON.stringify(name)} is no package name`)
  return name
}
const CMD: Record<Manager, (n: string) => string[][]> = {
  brew: (n) => [['brew', 'install', n]],
  // apt waits up to 5 min for dpkg's lock (unattended-upgrades on a fresh Ubuntu); an apt before 1.9.11 ignores it.
  'apt-get': (n) => [
    ['apt-get', '-o', 'DPkg::Lock::Timeout=300', 'update'],
    ['apt-get', '-o', 'DPkg::Lock::Timeout=300', 'install', '-y', '--', n],
  ],
  dnf: (n) => [['dnf', 'install', '-y', '--', n]],
  yum: (n) => [['yum', 'install', '-y', '--', n]],
  apk: (n) => [['apk', 'add', '--', n]],
  pacman: (n) => [['pacman', '-S', '--noconfirm', '--', n]],
  zypper: (n) => [['zypper', 'install', '-y', '--', n]],
}
// Each step's argv. root: hostd runs as root; else sudo (brew: never), -n when hidden: a password prompt fails.
export function pkgArgv(m: Manager, name: string, o: { root: boolean; hidden: boolean }): string[][] {
  const steps = CMD[m](checked(name))
  return m === 'brew' || o.root ? steps : steps.map((s) => ['sudo', ...(o.hidden ? ['-n'] : []), '--', ...s])
}
// The same in a terminal, where sudo asks: one argv; several steps go through sh, the name as its $1, never its text.
export function pkgTermArgv(m: Manager, name: string): string[] {
  const steps = CMD[m](checked(name))
  if (m === 'brew') return steps[0]!
  if (steps.length === 1) return ['sudo', '--', ...steps[0]!]
  const n = steps.flat().filter((x) => x === name).length
  if (n !== 1) throw new Error('a step names the package more than once')
  return [
    'sudo',
    'sh',
    '-c',
    steps.map((s) => s.map((x) => (x === name ? '"$1"' : x)).join(' ')).join(' && '),
    'sh',
    name,
  ]
}
// npm's, with npmPrefix before it: through sh, the npm to run as its $0 and the name as its $1, never its text.
export const npmArgv = (name: string, npm = 'npm') => [
  'sh',
  '-c',
  `${npmPrefix('"$0"')}; exec "$0" i -g -- "$1"`,
  npm,
  checked(name),
]
