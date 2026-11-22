// A package manager's install as argvs, no shell between (hostd/kit-run.ts, a kit's [tools]). A name is a package's
// only (kit-schema PKG_NAME): never an option, a URL or a path; '--' ends the options before it all the same.
import { PKG_NAME } from './kit-schema.ts'

export const MANAGERS = ['brew', 'apt-get', 'dnf', 'yum', 'apk', 'pacman', 'zypper'] as const
export type Manager = (typeof MANAGERS)[number]

const checked = (name: string) => {
  if (!PKG_NAME.test(name) || name.includes('://') || name.includes('..') || name.startsWith('/'))
    throw new Error(`${JSON.stringify(name)} is no package name`)
  return name
}
const CMD: Record<Manager, (n: string) => string[][]> = {
  brew: (n) => [['brew', 'install', n]],
  'apt-get': (n) => [
    ['apt-get', 'update'],
    ['apt-get', 'install', '-y', '--', n],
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
export const npmArgv = (name: string) => ['npm', 'i', '-g', '--', checked(name)]
