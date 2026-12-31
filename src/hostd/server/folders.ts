import type { Db } from '../db.ts'
import type { createFolderSync } from '../folders/folders.ts'
import type { createFolderLink } from '../folders/link.ts'
import type { Sock } from './connections.ts'
import type { Handlers } from './requests.ts'

type FolderDeps = {
  db: Db
  centerOf: ReturnType<typeof createFolderSync>
  folders: ReturnType<typeof createFolderLink<Sock>>
}

// The center's folder list and its status, including a hub error the link holds.
export function folderHandlers({ db, centerOf, folders }: FolderDeps) {
  return {
    'folders.hosts': ({ hosts }) => {
      db.setSettings('folderHosts', { hosts })
      centerOf.push()
      return {}
    },
    'folders.status': async () => {
      const s = await centerOf.status(),
        error = folders.hubError()
      return error ? { ...s, engine: { ...s.engine, error } } : s
    },
  } satisfies Pick<Handlers, 'folders.hosts' | 'folders.status'>
}
