import { shownDir, fuzzy } from '../../client/store.ts'
import { t } from '../../i18n/index.ts'
import { type AddProject } from '../hooks/use-add-project.ts'
import { pathParts, parentDir } from '../keys.ts'
import { C } from '../views.tsx'
import { type Pop, type SetPop, type Item } from './pop.ts'

// Add project's folder tab: the typed path's directory as a file manager, a new folder made in it.
export function dirItems(
  { m, dirs }: { m: Extract<Pop, { k: 'menu' }>; dirs: AddProject['dirs'] },
  {
    setPop,
    addProject,
    newFolder,
  }: { setPop: SetPop; addProject: AddProject['addProject']; newFolder: AddProject['newFolder'] },
): Item[] {
  const { dir, tail } = pathParts(m.q)
  const d = dirs?.for === `${m.host}\0${dir}` ? dirs : null
  if (d?.err) return [{ left: d.err, right: '', fg: C.err }]
  // A file manager: enter opens a folder, tab adds it; the first rows add this folder, make one in it and go up.
  const go = (q: string) => setPop({ ...m, q, idx: 0, sel: undefined })
  const r = d?.r,
    up = r && parentDir(r.path, r.home)
  const here: Item[] =
    r && !tail
      ? [
          {
            left: t('tui.addHere', { path: dir }),
            right: r.git ? t('tui.git') : '',
            run: () => addProject({ ...m, q: dir }),
            add: () => addProject({ ...m, q: dir }),
          },
          { left: t('tui.add.newFolderRow'), right: '', run: () => newFolder(m) },
          ...(up ? [{ left: '../', right: '', run: () => go(up), keep: true }] : []),
        ]
      : []
  return [
    ...here,
    ...(r?.dirs ?? [])
      .filter((x) => shownDir(tail, x) && fuzzy(tail.toLowerCase(), x.name.toLowerCase()))
      .map((x) => ({
        left: `${x.name}/`,
        right: x.git ? t('tui.git') : '',
        run: () => go(`${dir}${x.name}/`),
        keep: true,
        add: () => addProject({ ...m, q: `${dir}${x.name}/` }),
      })),
  ]
}
