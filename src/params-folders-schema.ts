// hostd's RPC params of a synced folder's stream (params-schema.ts PARAMS), and what else of it crosses a connection.
import { z } from 'zod'

import { validAlias } from './client/sshconfig.ts'
import { folderName, folderPath } from './kit-schema.ts'
import { P, chars } from './params-base-schema.ts'
import type { Method } from './protocol.ts'
import { groupId, isStr, machineId, rule, str } from './settings-schema.ts'

const folder = { group: groupId, folder: folderName },
  n = chars(1, 100),
  opening = chars(1, 100), // AllowedFolder's id
  error = chars(1, 2000).optional(),
  installing = z.literal(true).optional(),
  version = {
    ...folder,
    file: rule<string>(
      'a path in the folder',
      (v) =>
        isStr(v) && v.length <= 4096 && !v.includes('\0') && v.split('/').every((x) => !!x && x !== '.' && x !== '..'),
    ),
    sha: rule<string>('a SHA-1', (v) => isStr(v) && /^[0-9a-f]{40}$/.test(v)),
  },
  alias = rule<string>('an ssh alias', (v) => isStr(v) && validAlias(v))

export const FOLDER_PARAMS = {
  'folders.pipe': P({ machine: machineId, ...folder, opening }),
  'folders.join': P({
    machine: machineId,
    name: chars(1, 255),
    folders: z.array(P({ ...folder, id: opening, error, installing }), { error: 'a list of folders' }).max(1000),
  }),
  'folders.dial': P({ machine: machineId, n, error }),
  'folders.hub': P({ hub: alias.nullable() }),
  'folders.allow': P({ ...folder, path: folderPath.nullable() }),
  'folders.allowed': P({}),
  'folders.file': P(version),
  'folders.aside': P(version),
  'folders.hosts': P({
    hosts: z.array(P({ host: alias, off: z.literal(true).optional() }), { error: 'a list of hosts' }).max(1000),
  }),
  'folders.status': P({}),
} satisfies Partial<Record<Method, z.ZodType>>

// A machine's folders.allowed, as the center takes it: what a machine answers may be anything.
export const foldersAnswer = P({
  machine: machineId,
  group: groupId.optional(),
  folders: z
    .array(P({ ...folder, path: chars(1, 4096), id: opening, error, installing }), { error: 'a list of folders' })
    .max(1000),
})
// The same of a 0.10 host: its kit.status and library.state.
export const oldAnswer = P({ machine: machineId, group: groupId.optional() })

// The hub's folders.open, as the machine takes it.
export const folderOpen = P({ n, ...folder, opening })
export type FolderOpen = z.infer<typeof folderOpen>
// `duckdock hostd --folder`'s one line to its hostd.
export const folderAsk = P({ token: str, pair: str })
