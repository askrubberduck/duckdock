// Add project's lists (add-project.tsx): the Folder tab's rows, the Clone tab's sources and another host's projects.
// The dialog's PickList picks them; a row carries no act.
import { originOf, type Group } from '../../client/sidebar.ts'
import { ago } from '../../client/store.ts'
import { t } from '../../i18n/index.ts'
import { ghShorthand, originKey, type Result } from '../../protocol.ts'
import { MOD } from '../keys.ts'
import type { PickItem } from '../ui/menu.tsx'

export const NEW_DIR = '\0new' // the "+ New folder" row's id: no folder is named so

export type FolderRow = PickItem & { git: boolean }
// "+ New folder" first while the path names a folder (valid, nothing typed after its last /), then its folders.
export const folderRows = ({ valid, tail, dirs }: { valid: boolean; tail: string; dirs: FolderRow[] }): FolderRow[] => [
  ...(valid && !tail ? [{ id: NEW_DIR, label: t('add.newFolder'), glyph: '+', kbd: `${MOD}N`, git: false }] : []),
  ...dirs,
]

export type SourceModel = {
  host: string // the dialog's host
  source: string // the source field, trimmed
  url: boolean // source is a URL: one row clones it, the gh list hides
  repos: Result<'gh.repos'>['repos']
  all: Group[] // every project group (groups(state.hosts)): a repo added somewhere is badged here or on its host
  now: number
}
export const sourceRows = ({ host, source, url, repos, all, now }: SourceModel): PickItem[] => {
  if (url) return [{ id: source, label: t('add.cloneUrl'), glyph: '↓', keywords: source, sub: source }]
  const byKey = new Map(all.map((g) => [g.key, g]))
  return repos.map((r) => {
    const g = byKey.get(`o:${originKey(ghShorthand(r.name) ?? r.name)}`), // the sidebar's groups: by originKey
      on = g?.on.find((x) => x.h.name === host) ?? g?.on[0]
    return {
      id: r.name,
      label: r.name,
      sub: [r.description, r.updatedAt && ago(now - Date.parse(r.updatedAt))].filter(Boolean).join(' · '),
      hint: r.private ? t('add.private') : undefined,
      badge: on && (on.h.name === host ? t('add.here') : t('add.onHost', { host: on.h.name })),
    }
  })
}

export const ALL = '\0all' // the "select all" row's id: no group key is so

export type FromRow = PickItem & { checked: boolean; clone?: { g: Group; origin: string } } // clone: not on "select all"
// The git projects of host from with an approved origin (what addToHost clones), "select all" first. One in a group
// that is on host already is there by its origin: badged and off.
export const fromRows = ({
  host,
  from,
  all,
  picked,
}: {
  host: string
  from: string
  all: Group[]
  picked: string[]
}) => {
  const rows: FromRow[] = all.flatMap((g) => {
    const p = g.on.find((x) => x.h.name === from)?.p
    if (!p?.git || !p.approvedOrigin) return []
    const here = g.on.some((x) => x.h.name === host)
    return [
      {
        id: g.key,
        label: p.name,
        sub: `${p.path} · ${originOf(g)}`,
        disabled: here,
        badge: here ? t('add.here') : undefined,
        checked: !here && picked.includes(g.key),
        clone: { g, origin: p.approvedOrigin },
      },
    ]
  })
  const free = rows.filter((x) => !x.disabled)
  return free.length
    ? [{ id: ALL, label: t('add.allBut', { n: free.length }), checked: free.every((x) => x.checked) }, ...rows]
    : rows
}
