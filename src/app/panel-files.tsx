/** @jsxImportSource react */
// The panel's Files tab (the workspace's tree) and Artifacts tab (the chat's documents); a file opens in FileView.
import { useEffect, useState, type ReactNode } from 'react'

import { artName, openThreads } from '../client/artifacts.ts'
import type { ChangedFile } from '../client/changes.ts'
import { ago, notifyError } from '../client/store.ts'
import type { Client } from '../client/types.ts'
import { t, tn } from '../i18n/index.ts'
import type { Artifact, ArtifactThread, Workspace } from '../protocol.ts'
import { FileView } from './file-view.tsx'
import { Link } from './markdown.tsx'
import { useLoad } from './settings-kit.tsx'
import { Icon } from './ui/icons.tsx'
import type { MenuItems } from './ui/menu.tsx'
import { Empty } from './ui/ui.tsx'

// A row's menu (main.tsx): right-click (on) and the hover ⋯ (dots); file: a path's items, view what View does, f a
// changed file's (Discard).
export interface RowMenu {
  on: (items: () => MenuItems) => object
  dots: (items: () => MenuItems) => ReactNode
  file: (path: string, view: () => void, f?: ChangedFile) => MenuItems
}

type Tree = Map<string, Tree | null> // null = file
function tree(files: string[]): Tree {
  const root: Tree = new Map()
  for (const f of files) {
    const parts = f.split('/')
    let t = root
    for (const dir of parts.slice(0, -1)) {
      if (!t.get(dir)) t.set(dir, new Map())
      t = t.get(dir)!
    }
    t.set(parts.at(-1)!, null)
  }
  return root
}

// A folder's rows are built only once it is opened: a big repo's tree costs what is shown.
function TreeView({
  t: node,
  prefix,
  open,
  menu,
}: {
  t: Tree
  prefix: string
  open: (path: string) => void
  menu: RowMenu
}) {
  const [shown, setShown] = useState<Set<string>>(new Set())
  const entries = [...node].sort(([a, x], [b, y]) => Number(!x) - Number(!y) || a.localeCompare(b)) // dirs first
  const flip = (name: string) => setShown((s) => (s.has(name) ? (s.delete(name), new Set(s)) : new Set(s.add(name))))
  return (
    <>
      {entries.map(([name, sub]) =>
        sub ? (
          <div
            key={name}
            className="dir"
          >
            <button
              className="row"
              aria-expanded={shown.has(name)}
              onClick={() => flip(name)}
            >
              <Icon
                name={shown.has(name) ? 'chevronDown' : 'chevronRight'}
                size={12}
              />
              <Icon
                name="folder"
                size={14}
              />
              <span className="name trunc">{name}</span>
            </button>
            {shown.has(name) && (
              <div className="kids">
                <TreeView
                  t={sub}
                  prefix={`${prefix}${name}/`}
                  open={open}
                  menu={menu}
                />
              </div>
            )}
          </div>
        ) : (
          (() => {
            const path = prefix + name,
              items = () => menu.file(path, () => open(path))
            return (
              <div
                key={name}
                className="row file"
                role="button"
                tabIndex={0}
                onClick={() => open(path)}
                onKeyDown={(e) => e.target === e.currentTarget && e.key === 'Enter' && open(path)}
                {...menu.on(items)}
              >
                <Icon
                  name="file"
                  size={14}
                />
                <span className="name trunc">{name}</span>
                {menu.dots(items)}
              </div>
            )
          })()
        ),
      )}
    </>
  )
}

// The chat's documents (workspace.artifacts), newest first; open: the one shown, its row's path.
export function Artifacts({
  list,
  threads,
  open,
  setOpen,
  view,
}: {
  list: Artifact[] | null
  threads?: ArtifactThread[] // the workspace's: a row's open count
  open: string | null
  setOpen: (path: string | null) => void
  view: (a: Pick<Artifact, 'path' | 'note' | 'url' | 'session'>) => ReactNode
}) {
  if (open) return view(list?.find((a) => a.path === open) ?? { path: open })
  return (
    <div className="art-list">
      {!list ? (
        <Empty>{t('common.loading')}</Empty>
      ) : !list.length ? (
        <Empty>{t('panel.noArtifacts')}</Empty>
      ) : (
        list.map((a) =>
          a.kind === 'doc' ? (
            // a Claude Doc (artifacts.html 2b): no file here, the row opens its link as any chat link
            <Link
              key={a.path}
              href={a.path}
              kind="host"
              className="art-row"
            >
              <Icon
                name="globe"
                size={14}
              />
              <span className="name trunc">{artName(a)}</span>
              <span className="dim">{ago(Date.now() - a.at)}</span>
              <span className="sub">
                <span className="art-mark">{t('panel.artifact.doc')}</span>
                <span>·</span>
                <span className="trunc">{a.path.replace(/^https:\/\//, '')}</span>
              </span>
            </Link>
          ) : (
            <button
              key={a.path}
              className="art-row"
              title={a.note}
              onClick={() => setOpen(a.path)}
            >
              <Icon
                name="file"
                size={14}
              />
              <span className="name trunc">{artName(a)}</span>
              <span className="dim">{ago(Date.now() - a.at)}</span>
              <span className="sub">
                <span className={a.kind === 'published' ? 'art-mark' : undefined}>{t(`panel.artifact.${a.kind}`)}</span>
                <span>·</span>
                <span className="trunc">{a.path}</span>
                {openThreads(threads, a.path) > 0 && (
                  <>
                    <span>·</span>
                    <span>{tn('thread.n', openThreads(threads, a.path))}</span>
                  </>
                )}
              </span>
            </button>
          ),
        )
      )}
    </div>
  )
}

// The workspace's file tree; a file opens in FileView.
export function Files({
  client,
  host,
  ws,
  tick,
  editor,
  menu,
}: {
  client: Client
  host: string
  ws: Workspace
  tick: number
  editor: (file?: string) => void
  menu: RowMenu
}) {
  const [list, , , failed] = useLoad(() => client.call(host, 'workspace.files', { id: ws.id }), [host, ws.id, tick])
  useEffect(() => void (failed && notifyError(failed)), [failed])
  const [path, setPath] = useState<string | null>(null)
  useEffect(() => setPath(null), [ws.id])
  if (path)
    return (
      <FileView
        client={client}
        host={host}
        ws={ws}
        path={path}
        tick={tick}
        editor={editor}
        back={() => setPath(null)}
        backLabel={t('panel.tab.files')}
      />
    )
  return (
    <div className="files">
      {!list ? (
        <Empty>{t('common.loading')}</Empty>
      ) : !list.files.length ? (
        <Empty>{t('panel.noFiles')}</Empty>
      ) : (
        <TreeView
          t={tree(list.files)}
          prefix=""
          open={setPath}
          menu={menu}
        />
      )}
      {list?.truncated && <Empty>{t('panel.listTruncated')}</Empty>}
    </div>
  )
}
