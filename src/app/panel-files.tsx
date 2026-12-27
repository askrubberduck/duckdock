/** @jsxImportSource react */
// The panel's Files tab (the workspace's tree) and Artifacts tab (the chat's documents); a file opens in FileView.
import { Fragment, useEffect, useState, type ReactNode } from 'react'

import { artName, openThreads } from '../client/artifacts.ts'
import type { ChangedFile } from '../client/changes.ts'
import { clear, notify } from '../client/notices.ts'
import { ago } from '../client/store.ts'
import type { Client } from '../client/types.ts'
import { t, tn } from '../i18n/index.ts'
import type { Artifact, ArtifactThread, Workspace } from '../protocol.ts'
import type { TabFile } from './file-view.tsx'
import { Link } from './markdown.tsx'
import { useLoad } from './settings-kit.tsx'
import { Chev, Icon } from './ui/icons.tsx'
import type { MenuItems } from './ui/menu.tsx'
import { Empty, Loading } from './ui/ui.tsx'

// A row's menu (main.tsx): right-click (on) and the hover ⋯ (dots); file: a path's items, f a changed file's (its
// revert).
export interface RowMenu {
  on: (items: () => MenuItems) => object
  dots: (items: () => MenuItems) => ReactNode
  file: (path: string, f?: ChangedFile) => MenuItems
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

// A folder's rows are built only once it is opened: a big repo's tree costs what is shown. depth: its rows' indent
// (ui.css .list-row --depth).
function TreeView({
  t: node,
  prefix,
  depth,
  open,
  menu,
}: {
  t: Tree
  prefix: string
  depth: number
  open: (path: string, pin?: boolean) => void
  menu: RowMenu
}) {
  const [shown, setShown] = useState<Set<string>>(new Set())
  const entries = [...node].sort(([a, x], [b, y]) => Number(!x) - Number(!y) || a.localeCompare(b)) // dirs first
  const flip = (name: string) => setShown((s) => (s.has(name) ? (s.delete(name), new Set(s)) : new Set(s.add(name))))
  const style = depth ? ({ '--depth': depth } as React.CSSProperties) : undefined
  return (
    <>
      {entries.map(([name, sub]) =>
        sub ? (
          <Fragment key={name}>
            <button
              className="row list-row"
              style={style}
              aria-expanded={shown.has(name)}
              onClick={() => flip(name)}
            >
              <Chev />
              <span className="trunc">{name}</span>
            </button>
            {shown.has(name) && (
              <TreeView
                t={sub}
                prefix={`${prefix}${name}/`}
                depth={depth + 1}
                open={open}
                menu={menu}
              />
            )}
          </Fragment>
        ) : (
          (() => {
            const path = prefix + name,
              items = () => menu.file(path)
            return (
              <div
                key={name}
                className="row list-row"
                style={style}
                role="button"
                tabIndex={0}
                onClick={() => open(path)}
                onDoubleClick={() => open(path, true)}
                onKeyDown={(e) =>
                  e.target === e.currentTarget
                  && (e.key === 'Enter' || e.key === ' ')
                  && (e.preventDefault(), open(path))
                }
                {...menu.on(items)}
              >
                <span className="list-mark">
                  <Icon
                    name="file"
                    size={14}
                  />
                </span>
                <span
                  className="trunc grow"
                  title={path}
                >
                  {name}
                </span>
                {menu.dots(items)}
              </div>
            )
          })()
        ),
      )}
    </>
  )
}

const artFile = (a: Artifact): TabFile => ({
  path: a.path,
  title: a.title,
  art: { note: a.note, url: a.url, session: a.session },
})

// The chat's documents (workspace.artifacts), newest first; a row opens in the main area (acts/tabs.ts openFile).
export function Artifacts({
  list,
  threads,
  open,
}: {
  list: Artifact[] | null
  threads?: ArtifactThread[] // the workspace's: a row's open count
  open: (f: TabFile, pin?: boolean) => void
}) {
  return (
    <div className="art-list">
      {!list ? (
        <Loading />
      ) : !list.length ? (
        <Empty>{t('panel.noArtifacts')}</Empty>
      ) : (
        list.map((a) => {
          const name = artName(a)
          const path =
            a.path === name ? '' : name && a.path.endsWith('/' + name) ? a.path.slice(0, -name.length) : a.path
          return a.kind === 'doc' ? (
            // a Claude Doc (artifacts.html 2b): no file here, the row opens its link as any chat link
            <Link
              key={a.path}
              href={a.path}
              kind="host"
              className="art-row no-ext"
            >
              <Icon
                name="globe"
                size={14}
              />
              <span className="name trunc">{name}</span>
              <span className="muted">{ago(Date.now() - a.at)}</span>
              <span className="sub">
                <span className="accent">{t('panel.artifact.doc')}</span>
                <span>·</span>
                <span className="trunc">{a.path.replace(/^https:\/\//, '')}</span>
              </span>
            </Link>
          ) : (
            <button
              key={a.path}
              className="art-row"
              title={a.note}
              onClick={() => open(artFile(a))}
              onDoubleClick={() => open(artFile(a), true)}
            >
              <Icon
                name="file"
                size={14}
              />
              <span className="name trunc">{name}</span>
              <span className="muted">{ago(Date.now() - a.at)}</span>
              <span className="sub">
                <span className={a.kind === 'published' ? 'accent' : undefined}>{t(`panel.artifact.${a.kind}`)}</span>
                {path && (
                  <>
                    <span>·</span>
                    <span
                      className="trunc"
                      title={a.path}
                    >
                      {path}
                    </span>
                  </>
                )}
                {openThreads(threads, a.path) > 0 && (
                  <>
                    <span>·</span>
                    <span>{tn('thread.n', openThreads(threads, a.path))}</span>
                  </>
                )}
              </span>
            </button>
          )
        })
      )}
    </div>
  )
}

// The workspace's file tree; a file opens in the main area (acts/tabs.ts openFile).
export function Files({
  client,
  host,
  ws,
  tick,
  open,
  menu,
}: {
  client: Client
  host: string
  ws: Workspace
  tick: number
  open: (f: TabFile, pin?: boolean) => void
  menu: RowMenu
}) {
  const [list, , , failed] = useLoad(() => client.call(host, 'workspace.files', { id: ws.id }), [host, ws.id, tick])
  const [q, setQ] = useState('')
  const ql = q.trim().toLowerCase()
  useEffect(() => {
    const cause = `load:files:${host}/${ws.id}`
    if (failed) notify(failed, 'error', { cause })
    else clear(cause)
  }, [failed, list])
  const filtered = list && ql ? list.files.filter((p) => p.toLowerCase().includes(ql)) : null
  return (
    <div className="files">
      {list && list.files.length > 0 && (
        <div className="panel-filter">
          <input
            className="input mono"
            type="search"
            value={q}
            placeholder={t('filter.files')}
            aria-label={t('filter.files')}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => e.key === 'Escape' && q && (e.preventDefault(), setQ(''))}
          />
        </div>
      )}
      {!list ? (
        <Loading />
      ) : !list.files.length ? (
        <Empty>{t('panel.noFiles')}</Empty>
      ) : filtered ? (
        filtered.length ? (
          filtered.map((path) => (
            <button
              key={path}
              type="button"
              className="row list-row mono trunc hit"
              title={path}
              onClick={() => open({ path })}
              onDoubleClick={() => open({ path }, true)}
            >
              {path}
            </button>
          ))
        ) : (
          <Empty>{t('panel.noFiles')}</Empty>
        )
      ) : (
        <TreeView
          t={tree(list.files)}
          prefix=""
          depth={0}
          open={(path, pin) => open({ path }, pin)}
          menu={menu}
        />
      )}
      {list?.truncated && <Empty>{t('panel.listTruncated')}</Empty>}
    </div>
  )
}
