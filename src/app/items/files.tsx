/** @jsxImportSource react */
// The editor choices (Open with) and a workspace file's menu (changes.tsx fileItems).
import type { ChangedFile } from '../../client/changes.ts'
import { t } from '../../i18n/index.ts'
import type { LinkActs } from '../acts/links.ts'
import { fileItems } from '../changes.tsx'
import type { WorkspaceGit } from '../hooks/use-workspace-git.ts'
import type { WorkspaceState } from '../hooks/use-workspace.ts'
import { prefs, setPrefs, type Prefs } from '../prefs.ts'
import { copy } from '../tauri.ts'
import type { MenuItems } from '../ui/menu.tsx'

// What fileMenus reads from App.
export type FileMenuDeps = Pick<WorkspaceState, 'wsRow'>
  & Pick<WorkspaceGit, 'changes'> & {
    openEditor: LinkActs['openEditor']
  }

export function fileMenus(deps: FileMenuDeps) {
  const editorItems = (host: string, dir: string, file?: string): MenuItems => [
    ...(['code', 'zed', 'custom'] as const).map((e) => ({
      label: EDITORS[e](),
      checked: e === prefs().editor,
      act: () => (setPrefs({ editor: e }), deps.openEditor(host, dir, file, e)),
    })),
    null,
    { label: t('menu.copyPath'), act: () => copy(file ? `${dir}/${file}` : dir) },
  ]
  // A workspace file's menu (changes.tsx fileItems): f, a changed file's (its Discard).
  const fileMenu = (path: string, view: () => void, f?: ChangedFile): MenuItems =>
    !deps.wsRow
      ? []
      : fileItems({
          path,
          abs: `${deps.wsRow.ws.dir}/${path}`,
          view,
          editors: editorItems(deps.wsRow.host.name, deps.wsRow.ws.dir, path).slice(0, 3),
          deleted: f?.status === 'D',
          ...(f && { discard: { on: deps.changes.revertable(f), run: () => deps.changes.revert(f) } }),
        })
  return { editorItems, fileMenu }
}
export type FileMenus = ReturnType<typeof fileMenus>
export const EDITORS: Record<Prefs['editor'], () => string> = {
  code: () => 'VS Code',
  zed: () => 'Zed',
  custom: () => t('settings.app.customCommand'),
}
