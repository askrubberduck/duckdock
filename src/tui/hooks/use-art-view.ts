import { useEffect, useRef, useState } from 'react'

import { notify } from '../../client/store.ts'
import { type Client } from '../../client/types.ts'
import { t } from '../../i18n/index.ts'
import { type Artifact, type FileContent } from '../../protocol.ts'
import { artsItems } from '../items/arts.ts'
import { run } from '../nav.ts'
import { type Nav } from './use-nav.ts'

type ArtViewModel = Pick<Nav, 'at' | 'setFocus' | 'setPop' | 'view'> & {
  call: Client['call']
  arts?: Artifact[]
  on: boolean // the Labs' artifacts
}
// An artifact in the workspace view (artifacts.html, TUI): o lists the workspace's, enter reads one (workspace.read)
// into the main view, esc goes back to the workspace's info. Another workspace or view closes it.
export function useArtView(m: ArtViewModel) {
  const { arts, at, call, on, setFocus, setPop, view } = m
  const [open, setOpen] = useState<{ key: string; file: FileContent } | null>(null)
  const key = at?.w && view === 'ws' ? `${at.h.name}/${at.w.id}` : ''
  const keyRef = useRef(key)
  keyRef.current = key
  useEffect(() => setOpen(null), [key]) // left: back to the info next time
  const art = open && open.key === key ? open.file : null
  const show = (a: Artifact) => {
    if (!at?.w) return
    const host = at.h.name,
      w = at.w
    void run(
      call(host, 'workspace.read', { id: w.id, path: a.path }).then((file) => {
        const k = `${host}/${w.id}`
        if (keyRef.current !== k) return // the human moved on while it read
        setOpen({ key: k, file })
        setFocus('main')
      }),
    )
  }
  const openArts = () => {
    if (!on || !at?.w) return false // the Labs' artifacts off, or not on a workspace
    if (!arts) return void notify(t('common.loading'))
    if (!arts.length) return void notify(t('panel.noArtifacts'))
    setPop({
      k: 'menu',
      kind: 'arts',
      q: '',
      idx: 0,
      title: t('panel.tab.artifacts'),
      rows: artsItems({ arts }, { show, note: notify }),
    })
  }
  const closeArt = () => !!art && (setOpen(null), true)
  return { art, openArts, closeArt }
}
export type ArtView = ReturnType<typeof useArtView>
