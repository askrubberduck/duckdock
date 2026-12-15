/** @jsxImportSource react */
// The changes model the panel's list and the main view (diff.tsx, a lazy chunk) share: one workspace.diff fetch, the
// pick (chip), the file picked, revert. Light: no @pierre/diffs here, so the panel's list loads at once.
import { type ReactNode, useEffect, useMemo, useState } from 'react'

import {
  changedFiles,
  changeTree,
  diffParams,
  fileOrder,
  diffPicks,
  liveTurn,
  pickOnChatSwitch,
  watchEdits,
  type ChangedFile,
} from '../client/changes.ts'
import type { LineRange } from '../client/line-threads.ts'
import { FILE_ROLE } from '../client/look.ts'
import { clear, notify } from '../client/notices.ts'
import { defaultPick, type DiffBase } from '../client/prs.ts'
import { sessionOf, state, type Key } from '../client/store.ts'
import type { Client } from '../client/types.ts'
import { t, tn } from '../i18n/index.ts'
import {
  type DiffAt,
  type DiffCommit,
  type DiffSides,
  type DiffStat,
  isKind,
  type PullRequest,
  type SessionId,
  type WorkspaceId,
} from '../protocol.ts'
import { useSelect } from './hooks/use-slice.ts'
import { copy, isRemote } from './tauri.ts'
import { Icon } from './ui/icons.tsx'
import { Chip, type MenuItems } from './ui/menu.tsx'
import { Empty, IconButton, Stat } from './ui/ui.tsx'

export type Confirm = (text: string, label: string, act: () => Promise<unknown>, danger?: false) => void

// @pierre/diffs + shiki: their own chunk, fetched once a workspace's changes are shown so the first open does not
// wait on it
export const loadDiff = () => import('./diff.tsx')

// at: what the diff is of; undefined (no workspace) or on false (neither the panel's Changes nor the main view shown):
// nothing fetched. chat: the selected chat; what is not committed, one of the branch's commits (hostd lists them) or
// one of its turns can be picked instead of the whole branch. bases: what else the branch can be compared with
// (client/prs.ts diffBases), the default first among them unvalued. A file of the branch view goes back to how it is at
// that base (workspace.revert) where hostd says it can (revertable), after a confirm; not in a folder workspace
// (canRevert false). branch: the workspace's live one; a switch hides reverts until the new diff. pr: the branch's;
// merged, its own changes are the default view (client/prs.ts defaultPick).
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
  pr,
}: {
  client: Client
  at?: { host: string; ws: WorkspaceId }
  on: boolean
  branch: string | null
  chat?: { id: SessionId; k: Key }
  tick: number
  bases: DiffBase[]
  confirm: Confirm
  canRevert: boolean
  pr?: PullRequest
}) {
  const host = at?.host ?? '',
    ws = at?.ws ?? '',
    def = defaultPick(pr)
  const [pick, setPick] = useState(def) // client/changes.ts diffParams
  const [again, setAgain] = useState(0)
  const [count, setCount] = useState<number | null>(null) // the default view's files, for the tab's badge
  const [res, asked] = useDiff(
    client,
    host,
    ws,
    branch,
    chat?.id,
    pick,
    `${tick}\0${again}`,
    pick === def ? setCount : undefined,
    on && !!at,
  )
  const branchView = pick === '' || pick.startsWith('b:')
  const [sel, setSel] = useState<string | null>(null) // a path: a refresh may list new files before it
  const [seek, setSeek] = useState(0) // moves when a file is shown: the main view scrolls to it
  const [asTree, setAsTree] = useState(false)
  // the chat's turns, as each ends: its last turn_end's number (chat:k), and the running one (row:k), read only while
  // All changes shows
  const n = useSelect(`chat:${chat?.k ?? ''}`, () => {
    const e = on && chat ? state.events.get(chat.k)?.findLast((e) => e.type === 'turn_end') : undefined
    return e?.type === 'turn_end' ? e.turn : 0
  })
  const running = useSelect(`row:${chat?.k ?? ''}`, () => (on && chat ? liveTurn(sessionOf(chat.k)) : undefined))
  useEffect(() => {
    setPick(def)
    setSel(null)
  }, [ws, def])
  useEffect(() => setPick((p) => pickOnChatSwitch(p, def)), [chat?.k])
  useEffect(() => setCount(null), [host, ws])
  useEffect(() => setPick((p) => (p.startsWith('b:') ? def : p)), [bases.map((b) => b.value).join('\0')])
  // The workspace's chats editing: the diff asked again (client/changes.ts watchEdits).
  useEffect(() => (on && at ? watchEdits(client, host, ws, () => setAgain((n) => n + 1)) : undefined), [host, ws, on])

  const files = useMemo(() => (res ? changedFiles(res.patch, res.stat) : []), [res])
  const order = fileOrder(files, asTree)
  // One chip over client/changes.ts diffPicks; its branch stop is one per base (or the workspace's own).
  // No at (a non-base view, a failed ask, or no base): the branch stop is not labeled with a base.
  const known = bases.length > 0 && (pick.startsWith('b:') || !res || !!res.at)
  const branchOpts = known
    ? bases.map((b) => ({ value: b.value === undefined ? '' : `b:${b.value}`, label: b.label, hint: b.hint }))
    : [{ value: '', label: t('diff.wholeBranch') }]
  const commits = res?.commits ?? []
  const picks = diffPicks({
    def,
    branch: branchOpts.map((o) => o.value),
    commits,
    lastEnded: n,
    running,
    pick,
  })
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
  const choose = (v: string) => (setSel(null), setPick(v))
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
  // A file of the shown diff's side (DiffSides), for the lines around a change (diff.tsx loadDiffFiles).
  const blob = (tree: string, path: string) => client.call(host, 'workspace.blob', { id: res!.ws, tree, path })
  const show = (path: string, go = true) => (setSel(path), go && setSeek((n) => n + 1)) // go: the main view scrolls to it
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

// The panel's Changes: the files (flat or a folder tree), each a status dot, dim dir, name, +N −M; a click (Enter) opens
// it in the main view. menu: right-click and the hover ⋯ (main.tsx menuOn, dots).
export function ChangesList({
  c,
  open,
  menu,
}: {
  c: Changes
  open: (path: string) => void
  menu: {
    on: (items: () => MenuItems) => object
    dots: (items: () => MenuItems) => React.ReactNode
    items: (f: ChangedFile) => MenuItems
  }
}) {
  const { files, order } = c,
    picked = files.find((f) => f.path === c.sel)
  function onKey(e: React.KeyboardEvent) {
    if ((e.target as Element).closest?.('button') || !files.length) return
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
        ref={f === picked ? (el) => el?.scrollIntoView({ block: 'nearest' }) : undefined}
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
      <div className="diff-files">
        {c.res === null ? (
          <Empty>{t('common.loading')}</Empty>
        ) : !files.length ? (
          <Empty>{t('diff.noChanges')}</Empty>
        ) : null}
        {c.asTree
          ? changeTree(files).map((r) =>
              r.kind === 'dir' ? (
                <div
                  key={`d${r.path}`}
                  className="row list-row muted"
                  style={r.depth ? ({ '--depth': r.depth } as React.CSSProperties) : undefined}
                >
                  <span className="list-mark">
                    <Icon
                      name="folder"
                      size={12}
                    />
                  </span>
                  {r.name}
                </div>
              ) : (
                row(r.i, r.depth, false)
              ),
            )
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
// where revertable. editors: items/files.tsx editorMenuItems' choices.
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

// The diff picked, fetched again whenever anything in asked changes (a refresh tick or a branch switch counts). for:
// what the shown diff was asked for; a revert goes to that workspace and base with the diff's own at (hostd refuses
// it if the tree's base, HEAD or branch moved), and only while it is still what is picked. on false: not fetched.
// Its host down (the app starting, a reconnect): no toast, the last diff stays, and it is asked again once the host is back.
// onCount: given the files of each diff fetched.
export function useDiff(
  client: Client,
  host: string,
  ws: WorkspaceId | '', // '': none, with on false
  branch: string | null,
  chatId: SessionId | undefined,
  pick: string,
  tick: string,
  onCount: ((n: number) => void) | undefined,
  on = true,
) {
  // workspace.diff's result (commits: absent while no ask has answered; a failed one keeps the last list), and what was asked
  const [res, setRes] = useState<{
    patch: string
    stat: DiffStat[]
    at?: DiffAt
    sides?: DiffSides
    commits?: DiffCommit[]
    for: string
    host: string
    ws: WorkspaceId
    base?: string
  } | null>(null)
  const asked = `${host}\0${ws}\0${branch ?? ''}\0${chatId ?? ''}\0${pick}\0${tick}`
  const up = state.hosts.find((h) => h.name === host)?.connected
  useEffect(() => {
    if (!on || !ws) return
    let live = true
    const t = diffParams(pick, chatId)
    const at = { for: asked, host, ws, ...('base' in t && { base: t.base }) }
    client.call(host, 'workspace.diff', { id: ws, ...t }).then(
      (r) => live && (setRes({ ...r, ...at }), onCount?.(r.stat.length), clear(`load:diff:${host}/${ws}`)),
      // the commits listed stay: the chip still offers them
      // serve or the host down: the rerun on reconnect fetches it
      (e: Error) =>
        live
        && !isKind(e, 'disconnected')
        && state.hosts.find((h) => h.name === host)?.connected
        && (setRes((x) => ({ patch: '', stat: [], commits: x?.commits, ...at })),
        notify(`diff: ${e?.message ?? e}`, 'error', { cause: `load:diff:${host}/${ws}` })),
    )
    return () => void (live = false)
  }, [asked, up, on])
  // another workspace's diff is not shown while this one's loads
  return [res?.host === host && res.ws === ws ? res : null, asked] as const
}
