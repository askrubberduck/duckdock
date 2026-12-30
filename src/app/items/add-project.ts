// Add project's lists (dialogs/add-project.tsx): the Folder tab's rows, the Clone tab's sources and another host's projects.
// The dialog's PickList picks them; a row carries no act.
import { ago } from '../../client/format.ts'
import { originOf, type Group } from '../../client/sidebar.ts'
import { t } from '../../i18n/index.ts'
import { ghShorthand, originKey, originName, type Result } from '../../protocol.ts'
import { MOD } from '../keys.ts'
import type { PickItem } from '../ui/menu.tsx'

export const NEW_DIR = '\0new' // the "+ New folder" row's id: no folder is named so

type FolderRow = PickItem & { git: boolean }
// "+ New folder" first while the path names a folder (valid, nothing typed after its last /), then its folders.
export const folderRows = ({ valid, tail, dirs }: { valid: boolean; tail: string; dirs: FolderRow[] }): FolderRow[] => [
  ...(valid && !tail ? [{ id: NEW_DIR, label: t('add.newFolder'), glyph: '+', kbd: `${MOD}N`, git: false }] : []),
  ...dirs,
]

type SourceModel = {
  host: string // the dialog's host
  source: string // the source field, trimmed
  url: boolean // source is a URL: one row clones it, the forge's list hides
  repos: Result<'forge.repos'>['repos']
  all: Group[] // every project group (groups(state.hosts)): a repo added somewhere is badged here or on its host
  now: number
}
export const sourceRows = ({ host, source, url, repos, all, now }: SourceModel): PickItem[] => {
  if (url) return [{ id: source, label: t('add.cloneUrl'), glyph: '↓', keywords: source, sub: source }]
  const byKey = new Map(all.map((g) => [g.key, g]))
  return repos.map((r) => {
    const g = byKey.get(`o:${originKey(ghShorthand(r.source) ?? r.source)}`), // the sidebar's groups: by originKey
      on = g?.on.find((x) => x.h.name === host) ?? g?.on[0]
    return {
      id: r.source,
      label: r.name,
      sub: [r.description, r.updatedAt && ago(now - Date.parse(r.updatedAt))].filter(Boolean).join(' · '),
      hint: r.private ? t('add.private') : undefined,
      badge: on && (on.h.name === host ? t('add.here') : t('add.onHost', { host: on.h.name })),
    }
  })
}

export const ALL = '\0all' // the "select all" row's id: no group key is so

export type FromRow = PickItem & {
  checked: boolean
  clone?: { g: Group; origin: string; dir: string } // not on "select all"
  ids?: string[] // "select all": what it checks
}
// The git projects of host from with an approved origin (what addToHost clones), "select all" first. One in a group
// that is on host already is there by its origin: badged and off. Each clones to root/originName(origin): one whose folder
// a checked one takes already is badged and off too, and "select all" takes one a folder.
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
  const found = all.flatMap((g) => {
    const p = g.on.find((x) => x.h.name === from)?.p
    return p?.git && p.approvedOrigin
      ? [
          {
            g,
            p,
            origin: p.approvedOrigin,
            dir: originName(p.approvedOrigin),
            here: g.on.some((x) => x.h.name === host),
          },
        ]
      : []
  })
  const owner = new Map<string, string>() // a folder -> the checked row that takes it
  for (const x of found) if (!x.here && picked.includes(x.g.key) && !owner.has(x.dir)) owner.set(x.dir, x.g.key)
  const rows: FromRow[] = found.map(({ g, p, origin, dir, here }) => {
    const taken = !here && (owner.get(dir) ?? g.key) !== g.key
    return {
      id: g.key,
      label: p.name,
      sub: `${p.path} · ${originOf(g)}`,
      disabled: here || taken,
      badge: here ? t('add.here') : taken ? t('add.dirTaken', { dir }) : undefined,
      checked: owner.get(dir) === g.key,
      clone: { g, origin, dir },
    }
  })
  const dirs = new Map(owner) // "select all": the checked ones, then the first free one a folder left
  for (const x of found) if (!x.here && !dirs.has(x.dir)) dirs.set(x.dir, x.g.key)
  const ids = [...dirs.values()]
  return ids.length
    ? [
        {
          id: ALL,
          label: t('add.allBut', { n: ids.length }),
          checked: dirs.size === owner.size, // every folder taken
          ids,
        },
        ...rows,
      ]
    : rows
}
