// hostd's RPC params of a synced folder's stream (params-schema.ts PARAMS), and what else of it crosses a connection.
import { z } from 'zod'

import { validAlias } from './client/sshconfig.ts'
import { folderName, folderPath, machineId } from './kit-schema.ts'
import { P, chars } from './params-base-schema.ts'
import type { Method } from './protocol.ts'
import { groupId, isStr, rule, str } from './settings-schema.ts'

const folder = { group: groupId, folder: folderName },
  n = chars(1, 100)

export const FOLDER_PARAMS = {
  'folders.pipe': P({ machine: machineId, ...folder }),
  'folders.join': P({ machine: machineId }),
  'folders.dial': P({ machine: machineId, n, error: chars(1, 2000).optional() }),
  'folders.hub': P({ hub: rule<string>('an ssh alias', (v) => isStr(v) && validAlias(v)).nullable() }),
  'folders.allow': P({ ...folder, path: folderPath.nullable() }),
  'folders.allowed': P({}),
} satisfies Partial<Record<Method, z.ZodType>>

// The hub's folders.open, as the machine takes it.
export const folderOpen = P({ n, ...folder })
export type FolderOpen = z.infer<typeof folderOpen>
// `duckdock hostd --folder`'s one line to its hostd.
export const folderAsk = P({ token: str, machine: machineId, ...folder })
