/** @jsxImportSource react */
// A host's folders (fs.list) for the add-project and move pickers.
import { useEffect, useState } from 'react'

import { shownDir, msg } from '../../client/store.ts'
import { parent } from '../../client/types.ts'
import { t } from '../../i18n/index.ts'
import type { Result } from '../../protocol.ts'
import type { WsClient } from '../app-types.ts'
import { PickList } from '../ui/menu.tsx'

// Folders of q's directory part on host (fs.list), filtered by the rest; shared by the add-project and move pickers (dialogs/add-project.tsx).
export function useFolders(call: WsClient['call'], host: string, q: string) {
  const cut = q.lastIndexOf('/')
  const valid = q.startsWith('/') || q.startsWith('~')
  const dir = !valid ? '~/' : cut < 0 ? '~' : q.slice(0, cut + 1)
  const tail = !valid ? q : cut < 0 ? '' : q.slice(cut + 1)
  const [ls, setLs] = useState<{ host: string; dir: string; r?: Result<'fs.list'>; err?: string } | null>(null)
  useEffect(() => {
    let live = true
    call(host, 'fs.list', { path: dir }).then(
      (r) => live && setLs({ host, dir, r }),
      (e) => live && setLs({ host, dir, err: msg(e) }),
    )
    return () => void (live = false)
  }, [host, dir])
  const cur = ls?.host === host && ls.dir === dir ? ls : null
  const items = (cur?.r?.dirs ?? [])
    .filter((d) => shownDir(tail, d))
    .map((d) => ({ id: d.name, label: `${d.name}/`, badge: d.git ? 'git' : undefined, git: d.git }))
  const empty = cur?.err ? <span className="err">{cur.err}</span> : cur ? t('pick.noDirs') : t('common.loading')
  // The parent of dir, or "" while home is unknown.
  const d = dir.replace(/\/$/, '')
  const base = d === '~' ? (cur?.r?.home ?? '') : d
  const up = base && `${parent(base)}/`.replace('//', '/')
  return { valid, dir, tail, cur, items, empty, up }
}

// The move dialog's folder field and add-project's root: path input plus the target host's folders; picking one enters it.
export function FolderPick({
  call,
  host,
  q,
  set,
}: {
  call: WsClient['call']
  host: string
  q: string
  set: (q: string) => void
}) {
  const { valid, dir, tail, items, empty, up } = useFolders(call, host, q)
  return (
    <PickList
      items={items}
      q={q}
      setQ={set}
      filter={tail}
      placeholder="~/code/repo"
      empty={empty}
      onPick={(x) => set(`${dir}${x.id}/`)}
      onKey={(e, sel) => {
        const atEnd = e.currentTarget.selectionStart === q.length
        if ((e.key === 'Tab' && !e.shiftKey && sel) || (e.key === 'ArrowRight' && atEnd && sel))
          (e.preventDefault(), set(`${dir}${sel.id}/`))
        else if (e.key === 'Backspace' && !tail && atEnd && valid && up) (e.preventDefault(), set(up))
      }}
    />
  )
}
