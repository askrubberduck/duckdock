import { sep } from 'node:path'

export const inside = (root: string, p: string) => p === root || p.startsWith(root + sep)
