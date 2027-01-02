/** @jsxImportSource react */
// The changes model the panel's list and the main view (files/diff.tsx, a lazy chunk) share: one workspace.diff fetch, the
// pick (chip), the file picked, revert. Light: no @pierre/diffs here, so the panel's list loads at once.
import { type ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'

import {
  changedFiles,
  changeTree,
  fileOrder,
  diffPicks,
  liveTurn,
  pickOnChatSwitch,
  watchEdits,
  type ChangedFile,
} from '../../client/changes.ts'
import type { LineRange } from '../../client/line-threads.ts'
import { FILE_ROLE, prStatus, prWords } from '../../client/look.ts'
import { defaultPick, diffLayers, layerLook, type DiffBase } from '../../client/prs/prs.ts'
import { sessionOf, state, type Key } from '../../client/store.ts'
import type { Client } from '../../client/types.ts'
import { useDiff } from '../../client/use-ws-git.ts'
import { t, tn } from '../../i18n/index.ts'
import type { PullRequest, SessionId, WorkspaceId } from '../../protocol.ts'
import { useSelect } from '../hooks/use-slice.ts'
import { STATUS_ICON, StatusIcon } from '../pr/parts.tsx'
import { copy, isRemote } from '../tauri.ts'
import { FindBar } from '../ui/find-bar.tsx'
import { Icon } from '../ui/icons.tsx'
import { Chip, type MenuItems } from '../ui/menu.tsx'
import { Empty, IconButton, Stat, Loading } from '../ui/ui.tsx'

export type Confirm = (text: string, label: string, act: () => Promise<unknown>, danger?: false) => void

// @pierre/diffs + shiki: their own chunk, fetched once a workspace's changes are shown so the first open does not
// wait on it
export const loadDiff = () => import('./diff.tsx')

// at: what the diff is of; undefined (no workspace) or on false (neither the panel's Changes nor the main view shown):
// nothing fetched. chat: the selected chat; what is not committed, one of the branch's commits (hostd lists them) or
// one of its turns can be picked instead of the whole branch. bases: what else the branch can be compared with
// (client/prs/prs.ts diffBases), the default first among them unvalued. A file of the branch view goes back to how it is at
// that base (workspace.revert) where hostd says it can (revertable), after a confirm; not in a folder workspace
// (canRevert false). branch: the workspace's live one; a switch hides reverts until the new diff. pr: the branch's;
// merged, its own changes are the default view (client/prs/prs.ts defaultPick).
export function useChanges({
  client,
  at,
  on,
  branch,
  chat,
  tick,
  bases,
  confirm,
  canRevert,
  task,
  pr,
  asked: askPick = (p) => p,
}: {
  client: Client
  at?: { host: string; ws: WorkspaceId; chats?: WorkspaceId } // chats: the workspace whose chats edit it (a task), else its own
  on: boolean
  branch: string | null
  chat?: { id: SessionId; k: Key }
  tick: number
  bases: DiffBase[]
  confirm: Confirm
  canRevert: boolean
  task?: boolean // at is a task: only its chat's turns
  pr?: PullRequest
  asked?: (pick: string) => string // client/prs/prs.ts askedPick
}) {
  const host = at?.host ?? '',
    ws = at?.ws ?? '',
    def = defaultPick(pr)
  const [pick, setPick] = useState(def) // client/changes.ts diffParams
  const [again, setAgain] = useState(0)
  const [count, setCount] = useState<number | null>(null) // the default view's files, for the tab's badge
  const [res, asked, listed] = useDiff(
    client,
    host,
    ws,
    branch,
    chat?.id,
    askPick(pick),
    `${tick}\0${again}`,
    pick === def ? setCount : undefined,
    on && !!at,
  )
  const branchView = pick === '' || pick.startsWith('b:')
  const [picked, setSel] = useState<{ ws: string; path: string } | null>(null) // a path of ws: a refresh may list new files before it
  const sel = picked?.ws === ws ? picked.path : null
  const [seek, setSeek] = useState(0) // moves when a file is shown: the main view scrolls to it
  const [asTree, setAsTree] = useState(false)
  // the chat's turns, as each ends: its last turn_end's number (chat:k), and the running one (row:k), read only while
  // All changes shows
  const n = useSelect(`chat:${chat?.k ?? ''}`, () => {
    const e = on && chat ? state.events.get(chat.k)?.findLast((e) => e.type === 'turn_end') : undefined
    return e?.type === 'turn_end' ? e.turn : 0
  })
  const running = useSelect(`row:${chat?.k ?? ''}`, () => (on && chat ? liveTurn(sessionOf(chat.k)) : undefined))
  const was = useRef(ws)
  const next = useRef<{ ws: string; pick: string; chat?: SessionId }>(null) // a view asked for of a workspace, or a turn of a chat, not shown yet
  // Before the workspace's own effect: a view asked for of a workspace that brings its chat along stays.
  useEffect(() => {
    const turn = next.current?.chat && next.current.chat === chat?.id ? next.current.pick : undefined
    if (next.current?.chat) next.current = null
    setPick((p) => turn ?? pickOnChatSwitch(p, def))
  }, [chat?.k])
  useEffect(() => {
    setPick(next.current?.ws === ws ? next.current.pick : def)
    next.current = null
    const opened = was.current !== ws
    setSel((x) => (x?.ws === ws && opened ? x : null)) // a file shown there as it opened: kept
    was.current = ws
  }, [ws, def])
  useEffect(() => setCount(null), [host, ws])
  useEffect(() => setPick((p) => (p.startsWith('b:') ? def : p)), [bases.map((b) => b.value).join('\0')])
  // The workspace's chats editing: the diff asked again (client/changes.ts watchEdits).
  useEffect(
    () => (on && at ? watchEdits(client, host, at.chats ?? ws, () => setAgain((n) => n + 1)) : undefined),
    [host, ws, on],
  )

  const files = useMemo(() => (res ? changedFiles(res.patch, res.stat) : []), [res])
  const order = fileOrder(files, asTree)
  // One chip over client/changes.ts diffPicks; its branch stop is one per base (or the workspace's own).
  // No at (a non-base view, a failed ask, or no base): the branch stop is not labeled with a base.
  const known = bases.length > 0 && (pick.startsWith('b:') || !res || !!res.at)
  const branchOpts = known
    ? bases.map((b) => ({ value: b.value === undefined ? '' : `b:${b.value}`, label: b.label, hint: b.hint }))
    : [{ value: '', label: t('diff.wholeBranch') }]
  const commits = listed ?? []
  const picks = diffPicks({
    def,
    branch: branchOpts.map((o) => o.value),
    commits,
    lastEnded: n,
    running,
    pick,
    task,
  }).filter((v) => task || v === pick || !/^[ct]:/.test(v)) // the History tab lists the commits and the turns
  // a pick's kind (the bases, uncommitted, the commits, the turns): the menu separates them
  const kind = (v: string) => /^(u$|c:|t:)/.exec(v)?.[0] ?? ''
  const options = picks.map((v, i): { value: string; label: string; hint?: string; sep?: boolean } => {
    const rest = v.slice(2),
      sep = i > 0 && kind(v) !== kind(picks[i - 1]!)
    if (v.startsWith('p:')) return { value: v, label: `#${rest}`, hint: t('diff.hintMerged') }
    if (v === 'u') return { value: v, label: t('diff.uncommitted'), sep }
    if (v.startsWith('c:'))
      return {
        value: v,
        label: `${rest.slice(0, 7)} ${commits.find((c) => c.sha === rest)?.subject ?? ''}`.trim(),
        sep,
      }
    if (v.startsWith('t:'))
      return {
        value: v,
        label: t(Number(rest) === running ? 'diff.turnRunning' : 'diff.turn', { id: chat!.id, n: rest }),
        sep,
      }
    return branchOpts.find((o) => o.value === v)!
  })
  // of, by: its workspace, and a turn's chat, when it is not the one shown
  const choose = (v: string, of = ws, by = chat?.id) =>
    of === ws && by === chat?.id
      ? (setSel(null), setPick(v))
      : void (next.current = { ws: of, pick: v, ...(of === ws && { chat: by }) })
  // Only a branch view's rows, while they are the diff now picked (not a previous workspace's or base's).
  const revertable = (f: ChangedFile) => canRevert && branchView && res?.for === asked && !!res.at && !!f.revertable
  const revert = (f: ChangedFile) => {
    const r = res!
    confirm(t('diff.revertConfirm', { path: f.path }), t('diff.revert'), async () => {
      try {
        await client.call(host, 'workspace.revert', {
          id: r.ws,
          path: f.path,
          ...(f.prev !== undefined && { from: f.prev }),
          at: r.at!,
          ...(r.base !== undefined && { base: r.base }),
        })
      } finally {
        setAgain((n) => n + 1)
      }
    })
  }
  // A file of the shown diff's side (DiffSides), for the lines around a change (files/diff.tsx loadDiffFiles).
  const blob = (tree: string, path: string) => client.call(host, 'workspace.blob', { id: res!.ws, tree, path })
  const show = (path: string, go = true, of: string = ws) => (setSel({ ws: of, path }), go && setSeek((n) => n + 1)) // go: the main view scrolls to it; of: the workspace about to show
  const sum = (k: 'added' | 'removed') => files.reduce((n, f) => n + f[k], 0)
  return {
    pick,
    choose,
    options,
    known,
    branchView,
    res,
    files,
    order,
    asTree,
    setAsTree,
    sel,
    show,
    seek,
    revertable,
    revert,
    blob,
    count,
    sum,
  }
}
export type Changes = ReturnType<typeof useChanges>

// The base chip: the panel's and the main view's.
export const BaseChip = ({ c }: { c: Changes }) => (
  <>
    <Chip
      value={c.pick}
      onChange={c.choose}
      options={c.options}
      prefix={c.known && c.branchView ? t('diff.vs') : undefined}
      title={t('diff.baseTip')}
    />
    {c.pick.startsWith('t:') && <span className="muted">{t('diff.turnNote')}</span>}
  </>
)

// The stack's layers over the files (client/prs/prs.ts diffLayers): a press on this workspace's own or one below takes the
// changes from it up; on one above, opens its PR.
function Layers({ c, stack: { pr, stack, openPr } }: { c: Changes; stack: LayersOf }) {
  const rows = diffLayers(pr, stack, c.pick)
  const list = useRef<HTMLDivElement>(null)
  // a tall stack scrolls: its own layer in sight as it opens
  useLayoutEffect(
    () => void list.current?.querySelector('.on')?.scrollIntoView({ block: 'nearest' }),
    [pr?.number, rows.length],
  )
  if (!rows.length) return null
  return (
    <div
      ref={list}
      className="diff-layers"
      role="group"
      aria-label={t('diff.layers')}
    >
      {rows.map(({ pr: p, pick, on }) => {
        const n = p.number,
          up = pick === undefined
        return (
          <button
            key={n}
            type="button"
            className={`row diff-layer${on ? ' on' : ''}${up ? ' muted' : ''}`}
            aria-pressed={up ? undefined : on}
            title={`${p.title}\n${up ? t('diff.layerUp', { n }) : n === pr?.number ? t('diff.layerOwn') : t('diff.layerFrom', { n, to: pr!.number })}`}
            onClick={() => (up ? openPr(n) : c.choose(pick))}
          >
            <span
              className={`lead ${layerLook(p).role}`}
              role="img"
              aria-label={prWords(p)}
            >
              <StatusIcon name={STATUS_ICON[prStatus(p)]} />
            </span>
            <span className="mono xs muted">#{n}</span>
            <span className="grow trunc">{p.title}</span>
            {up && (
              <Icon
                name="arrowUpRight"
                size={12}
              />
            )}
          </button>
        )
      })}
    </div>
  )
}
type LayersOf = { pr?: PullRequest; stack: PullRequest[] | null; openPr: (n: number) => void }

// The panel's Changes: the files (flat or a folder tree), each a status dot, dim dir, name, +N −M; a click (Enter) opens
// it in the main view. menu: right-click and the hover ⋯ (main.tsx menuOn, dots).
export function ChangesList({
  c,
  open,
  menu,
  stack,
}: {
  c: Changes
  open: (path: string) => void
  stack?: LayersOf
  menu: {
    on: (items: () => MenuItems) => object
    dots: (items: () => MenuItems) => React.ReactNode
    items: (f: ChangedFile) => MenuItems
  }
}) {
  const { files, order } = c,
    picked = files.find((f) => f.path === c.sel)
  const list = useRef<HTMLDivElement>(null)
  const [q, setQ] = useState('')
  const [closedDirs, setClosedDirs] = useState<Set<string>>(() => new Set())
  const ql = q.trim().toLowerCase()
  const toggleDir = (p: string) =>
    setClosedDirs((s) => {
      const n = new Set(s)
      if (n.has(p)) n.delete(p)
      else n.add(p)
      return n
    })
  const dirHidden = (p: string) => {
    for (let i = p.indexOf('/'); i >= 0; i = p.indexOf('/', i + 1)) {
      if (closedDirs.has(p.slice(0, i))) return true
    }
    return false
  }
  useLayoutEffect(() => void list.current?.querySelector('.row.on')?.scrollIntoView({ block: 'nearest' }), [c.sel])
  function onKey(e: React.KeyboardEvent) {
    if ((e.target as Element).closest?.('button, input') || !files.length) return
    const d = { ArrowUp: -1, ArrowDown: 1 }[e.key]
    const at = picked ? order.indexOf(files.indexOf(picked)) : -1,
      n = order.length
    if (d) c.show(files[order[at < 0 ? (d > 0 ? 0 : n - 1) : (at + d + n) % n]!]!.path)
    else if (e.key === 'Enter' && picked) open(picked.path)
    else return
    e.preventDefault()
  }
  const row = (i: number, depth: number, dir: boolean) => {
    const f = files[i]!,
      items = () => menu.items(f)
    return (
      <div
        key={`f${i}`}
        className={`row list-row${f === picked ? ' on' : ''}`}
        style={depth ? ({ '--depth': depth } as React.CSSProperties) : undefined}
        onClick={() => open(f.path)}
        role="button"
        tabIndex={0}
        onKeyDown={(e) =>
          e.target === e.currentTarget
          && (e.key === 'Enter' || e.key === ' ')
          && (e.preventDefault(), e.stopPropagation(), open(f.path))
        }
        {...menu.on(items)}
      >
        <FileName
          f={f}
          dir={dir}
          title={f.prev ? `${f.prev} → ${f.path}` : f.path}
        />
        {menu.dots(items)}
      </div>
    )
  }
  return (
    <div
      className="changes"
      tabIndex={0}
      onKeyDown={onKey}
    >
      {stack && (
        <Layers
          c={c}
          stack={stack}
        />
      )}
      <div className="changes-tools">
        <BaseChip c={c} />
        <div className="diff-sum">
          {c.res && files.length > 0 && (
            <>
              <span className="muted grow trunc">{tn('count.files', files.length)}</span>
              <Stat
                add={c.sum('added')}
                del={c.sum('removed')}
              />
            </>
          )}
          <IconButton
            icon="folder"
            className={c.asTree ? 'on' : ''}
            aria-pressed={c.asTree}
            label={t('diff.tree')}
            onClick={() => c.setAsTree((x) => !x)}
          />
        </div>
      </div>
      <div
        className="diff-files"
        ref={list}
      >
        {files.length > 0 && (
          <FindBar
            value={q}
            onChange={setQ}
            placeholder={t('filter.files')}
          />
        )}
        {c.res === null ? <Loading /> : !files.length ? <Empty>{t('diff.noChanges')}</Empty> : null}
        {ql
          ? order.filter((i) => files[i]!.path.toLowerCase().includes(ql)).map((i) => row(i, 0, true))
          : c.asTree
            ? changeTree(files).map((r) => {
                if (r.kind === 'dir') {
                  if (dirHidden(r.path)) return null
                  const closed = closedDirs.has(r.path)
                  return (
                    <button
                      key={`d${r.path}`}
                      type="button"
                      className="row list-row muted hit"
                      aria-expanded={!closed}
                      style={r.depth ? ({ '--depth': r.depth } as React.CSSProperties) : undefined}
                      onClick={() => toggleDir(r.path)}
                    >
                      <span className="list-mark">
                        <Icon
                          name={closed ? 'chevronRight' : 'chevronDown'}
                          size={12}
                        />
                      </span>
                      {r.name}
                    </button>
                  )
                }
                const dir = files[r.i]!.path.split('/').slice(0, -1).join('/')
                return dir && (closedDirs.has(dir) || dirHidden(dir)) ? null : row(r.i, r.depth, false)
              })
            : order.map((i) => row(i, 0, true))}
      </div>
    </div>
  )
}

// A file's line: its status as a coloured dot in the mark's slot (the letter for a screen reader), dir (dim), name and
// children at the left, +N −M at the right. a dot's class is its role, the text role's fg. className: the left part's (a
// header's bold). title: the path's tooltip, on the path itself (a tooltip of a full-width row shows at its edge).
export const FileName = ({
  f,
  dir,
  className = '',
  title,
  children,
}: {
  f: ChangedFile
  dir: boolean
  className?: string
  title?: string
  children?: ReactNode
}) => (
  <>
    <span className={`hstack grow ${className}`.trim()}>
      <span className="list-mark">
        <span
          className={`dot ${FILE_ROLE[f.status] === 'text' ? 'fg' : FILE_ROLE[f.status]}`}
          role="img"
          aria-label={f.status}
          title={f.status}
        />
      </span>
      <span
        className="fpath"
        title={title}
      >
        {dir && f.dir && (
          <span dir="rtl">
            <bdi>{f.dir}/</bdi>
          </span>
        )}
        <span className="trunc">{f.name}</span>
      </span>
      {children}
    </span>
    <span className="meta flex-none">
      <span className="ok">+{f.added}</span> <span className="err">−{f.removed}</span>
    </span>
  </>
)

// A file's menu (the changes list's, the main view's headers, the Files tab's). discard: a changed file's revert, on
// where revertable. editors: items/files.tsx editorItems' choices.
export const fileItems = ({
  path,
  abs,
  editors,
  deleted,
  discard,
}: {
  path: string
  abs: string
  editors: MenuItems
  deleted?: boolean
  discard?: { on: boolean; run: () => void }
}): MenuItems => [
  ...(isRemote ? [] : [{ label: t('diff.openIn'), disabled: deleted, sub: editors }, null]), // the Mac's editor
  { label: t('menu.copyPath'), act: () => copy(abs) },
  { label: t('diff.copyRelPath'), act: () => copy(path) },
  ...(discard ? [null, { label: `${t('diff.revert')}…`, danger: true, disabled: !discard.on, act: discard.run }] : []),
]

export const rangeLabel = (r: LineRange) => {
  const a = Math.min(r.start, r.end),
    b = Math.max(r.start, r.end)
  return a === b ? t('diff.line', { n: a }) : t('diff.lines', { a, b })
}
