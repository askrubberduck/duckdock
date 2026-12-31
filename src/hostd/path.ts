import { isAbsolute, sep } from 'node:path'

export const inside = (root: string, p: string) => p === root || p.startsWith(root + sep)

export const dotGit = (x: string) =>
  x
    .normalize('NFC')
    .replace(/[\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g, '')
    .replace(/[. ]+$/, '')
    .toLowerCase() === '.git'
// A path in a workspace that a write may take: relative, no empty, . or .. segment, none that is .git in any case or
// with characters a filesystem ignores (HFS+; NTFS's trailing dots and spaces).
export const treePath = (x: unknown): x is string =>
  typeof x === 'string'
  && !!x
  && x.length <= 4096
  && !x.includes('\0')
  && !isAbsolute(x)
  && !x.split('/').some((y) => !y || y === '.' || y === '..' || dotGit(y))
