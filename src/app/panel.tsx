/** @jsxImportSource react */
// Right panel for the selected workspace: a PR header (stack position, number, state, Ready for review), then
// Changes (the list, changes.tsx; a file opens in the main view, diff.tsx), PR (details, checks), Ticket (the branch's, tickets.ts), Files, Status; the scripts are in the dock (dock.tsx). Refetches when `tick`
// moves (manual refresh, a turn_end or a script exit in this workspace, or a script run).
import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react'

import {
  artName,
  openThreads,
  readThreads,
  threadsOn,
  useArtifacts,
  useThreads,
  watchFile,
} from '../client/artifacts.ts'
import type { ChangedFile } from '../client/changes.ts'
import { CHECK_ROLE, prRole, prState, REVIEW_ROLE, syncState, usd } from '../client/look.ts'
import { canSquash, checkTiming, prOf } from '../client/prs.ts'
import { artQuote } from '../client/quotes.ts'
import { ago, notify, state, wsLabel, msg, notifyError } from '../client/store.ts'
import type { Client } from '../client/types.ts'
import { locale, t, tn } from '../i18n/index.ts'
import {
  type Artifact,
  type ArtifactThread,
  type SessionId,
  byteType,
  isKind,
  type FileContent,
  type PrCheck,
  type ProjectId,
  type PullRequest,
  type Result,
  type Workspace,
  type WorkspaceStatus,
} from '../protocol.ts'
import type { Category, Ticket, TicketView as TicketData } from '../tickets.ts'
import { type Changes, ChangesList, type Confirm } from './changes.tsx'
import { Link, LinkHost, links, Markdown, OriginalLink } from './markdown.tsx'
import { lab } from './models.tsx'
import { prefs } from './prefs.ts'
import { ReplyBox, type QuoteActs, SelPop } from './sel-pop.tsx'
import { Err, useLoad } from './settings-kit.tsx'
import { isRemote } from './tauri.ts'
import { type ThreadActs, Threads } from './threads.tsx'
import { Elapsed } from './ui/elapsed.tsx'
import { Icon, type IconName } from './ui/icons.tsx'
import { type MenuItems, Seg } from './ui/menu.tsx'
import { Empty, IconButton, Stat, Tab, Tabs } from './ui/ui.tsx'
import { hasSource, Viewer } from './viewer.tsx'

const bytes = (n: number) =>
  new Intl.NumberFormat(locale(), { style: 'unit', unit: 'byte', unitDisplay: 'long' }).format(n)
export type PanelTab = 'changes' | 'files' | 'artifacts' | 'status' | 'pr' | 'ticket' // pr: the PR tab (details, checks, stack)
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

// One file of the workspace by its type (viewer.tsx): md rendered or its source, html in a sandbox, pdf and images
// from their bytes. back: to the list it came from, labelled so; note: the agent's words on it, above it.
function FileView({
  client,
  host,
  ws,
  path,
  tick,
  editor,
  back,
  backLabel,
  note,
  url,
  comment,
  threads,
}: {
  client: Client
  host: string
  ws: Workspace
  path: string
  tick: number
  editor: (file?: string) => void
  back: () => void
  backLabel: string
  note?: string
  url?: string // an artifact's original: its link beside Open
  comment?: QuoteActs & { session: SessionId } // an artifact's chat (artifacts.html steps 4, 5): a selection, Comment and a new thread go there
  threads?: ArtifactThread[] // the workspace's (step 5): this file's show under it
}) {
  const [file, setFile] = useState<FileContent | null>(null)
  const [commenting, setCommenting] = useState(false)
  const view = useRef<HTMLDivElement>(null)
  // a thread's call; the threads read again at once (its own note need not wait for an event)
  const said = (r: Promise<unknown>) =>
    r.then(
      () => (void readThreads(client.call, host, ws.id), true),
      (e) => (notifyError(e), false),
    )
  const newThread = (quote: string | undefined, text: string) =>
    said(
      client.call(host, 'artifact.comment', {
        id: ws.id,
        path,
        session: comment!.session,
        ...(quote && { quote: quote.slice(0, 2000) }), // hostd's cap: a longer selection keeps its start
        text,
      }),
    )
  const tActs: ThreadActs = {
    note: (thread, text) => said(client.call(host, 'artifact.comment', { id: ws.id, path, thread, text })),
    resolve: (thread, open) => said(client.call(host, 'artifact.resolve', { thread, open })),
  }
  const sel: QuoteActs | undefined = comment && {
    ...(comment.add && { add: (s: string) => comment.add!(artQuote(path, s)) }),
    reply: (s, text) => comment.reply(artQuote(path, s), text),
    thread: newThread,
  }
  const [source, setSource] = useState<'preview' | 'source'>('preview')
  // A file read whole (a pdf, an image) is not read again on each tick: up to 13 MB of base64 a turn end. Its re-read
  // keeps the shown file until the new one comes.
  const whole = !!byteType(path)
  const [again, setAgain] = useState(0) // the agent changed it (watchFile)
  useEffect(() => watchFile(client, host, ws.id, path, () => setAgain((n) => n + 1)), [host, ws.id, path])
  useEffect(() => {
    let live = true
    setFile((f) => (f?.path === path ? f : null))
    client.call(host, 'workspace.read', { id: ws.id, path, ...(whole && { as: 'bytes' as const }) }).then(
      (r) => live && setFile(r),
      (e) => live && !again && (back(), notifyError(e)), // mid-edit (a rewrite by rename): the shown one stays
    )
    return () => void (live = false)
  }, [host, ws.id, path, whole ? 0 : tick, again])
  return (
    <div className="fileview">
      <div className="panel-tools">
        <button
          className="sm"
          onClick={back}
        >
          <Icon
            name="arrowLeft"
            size={12}
          />{' '}
          {backLabel}
        </button>
        <span
          className="name mono trunc"
          title={path}
        >
          {path}
        </span>
        {hasSource(path) && (
          <Seg
            value={source}
            onChange={setSource}
            options={[
              { value: 'preview', label: t('panel.preview') },
              { value: 'source', label: t('panel.source') },
            ]}
          />
        )}
        {!isRemote && ( // the Mac's editor
          <button
            className="sm"
            title={t('panel.openTip')}
            onClick={() => editor(path)}
          >
            {t('panel.open')}
          </button>
        )}
        {comment && (
          <button
            className="sm"
            onClick={() => setCommenting(true)}
          >
            {t('panel.comment')}
          </button>
        )}
        {url && <OriginalLink url={url} />}
      </div>
      {commenting && comment && (
        <ReplyBox
          quote={path}
          send={(text) => newThread(undefined, text)} // step 5: a thread on the whole file
          close={() => setCommenting(false)}
          style={{ position: 'relative', width: 'auto', margin: 'var(--sp-2)' }}
        />
      )}
      {note && <div className="art-note">{note}</div>}
      {!file ? (
        <Empty>{t('common.loading')}</Empty>
      ) : file.binary && file.data === undefined ? (
        <Empty>{t('panel.binary', { size: bytes(file.size) })}</Empty>
      ) : (
        <>
          {file.truncated && <div className="banner warn flat">{t('panel.truncated', { size: bytes(file.size) })}</div>}
          <div
            ref={view}
            className="viewer-wrap"
          >
            <Viewer
              file={file}
              source={source === 'source'}
            />
          </div>
          {sel && (
            <SelPop
              root={view}
              acts={sel}
            />
          )}
          <Threads
            list={threadsOn(threads, path)}
            acts={tActs}
          />
        </>
      )}
    </div>
  )
}

// The chat's documents (workspace.artifacts), newest first; open: the one shown, its row's path.
function Artifacts({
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
function Files({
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

// A git client's sync: the branch against its upstream, the last commit, a merge or rebase under way with its
// conflicts, and Fetch, Pull, Push (Publish without an upstream), Abort; the quiet fetches are main.tsx's poll. done:
// the status, diff and PRs asked again.
function Sync({
  client,
  host,
  ws,
  st,
  done,
  confirm,
}: {
  client: Client
  host: string
  ws: Workspace
  st: WorkspaceStatus
  done: () => void
  confirm: Confirm
}) {
  const [busy, setBusy] = useState<string | null>(null)
  // A busy workspace refuses pull and abort without force: a confirm says why, then retries with it.
  const go = (op: 'fetch' | 'pull' | 'push' | 'abort', force = false): Promise<void> => {
    setBusy(op)
    return client
      .call(host, 'workspace.git', { id: ws.id, op, ...(force && { force }) })
      .then(done, (e: Error) =>
        isKind(e, 'busy') && !force
          ? confirm(t('git.busyAsk', { why: e.message, op }), t('git.anyway'), () => go(op, true))
          : void notifyError(e),
      )
      .finally(() => setBusy(null))
  }
  const s = st.sync,
    up = st.upstream
  const state = syncState(st)
  const conflicts = st.conflicts ?? []
  return (
    <>
      {st.op && (
        <div className="banner warn">
          <div>{t(conflicts.length ? 'git.opConflicts' : 'git.op', { op: st.op, n: conflicts.length })}</div>
          {conflicts.map((f) => (
            <div
              key={f}
              className="mono small"
            >
              {f}
            </div>
          ))}
          <button
            className="sm"
            disabled={!!busy}
            onClick={() => confirm(t('git.abortAsk', { op: st.op! }), t('git.abort'), () => go('abort'))}
          >
            {t('git.abort')}
          </button>
        </div>
      )}
      <dl>
        <dt>{t('common.branch')}</dt>
        <dd>
          {st.branch ?? t('git.detached')}
          {up && <span className="dim"> → {up}</span>}
        </dd>
        {st.branch !== null && st.upstream !== undefined && (
          <>
            <dt>{t('git.sync')}</dt>
            <dd>
              {s ? (
                <span className="mono">
                  ↑{s.ahead} ↓{s.behind}{' '}
                </span>
              ) : null}
              {state}
            </dd>
          </>
        )}
        {st.head && (
          <>
            <dt>{t('git.head')}</dt>
            <dd>
              <span className="mono dim">{st.head.sha.slice(0, 7)}</span> {st.head.subject}{' '}
              <span className="dim">· {ago(Date.now() - st.head.at)}</span>
            </dd>
          </>
        )}
        {st.origin && (
          <>
            <dt>{t('git.fetched')}</dt>
            <dd>{st.fetchedAt ? ago(Date.now() - st.fetchedAt) : t('git.never')}</dd>
          </>
        )}
      </dl>
      {st.branch && st.origin && (
        <div className="row-btns">
          <button
            className="sm"
            disabled={!!busy}
            onClick={() => go('fetch')}
          >
            <Icon
              name="refresh"
              size={12}
            />
            {busy === 'fetch' ? t('git.fetching') : t('git.fetch')}
          </button>
          <button
            className={`sm${s?.behind ? ' primary' : ''}`}
            disabled={!!busy || !up || !!st.op}
            onClick={() => go('pull')}
          >
            <Icon
              name="arrowDown"
              size={12}
            />
            {busy === 'pull' ? t('git.pulling') : t('git.pull')}
            {s?.behind ? ` ${s.behind}` : ''}
          </button>
          <button
            className={`sm${s?.ahead || !up ? ' primary' : ''}`}
            disabled={!!busy || !!st.op || (!!s && !!s.behind && !!s.ahead)}
            title={s?.behind && s.ahead ? t('git.pullFirst') : undefined}
            onClick={() => go('push')}
          >
            <Icon
              name="arrowUp"
              size={12}
            />
            {busy === 'push' ? t('git.pushing') : up ? t('git.push') : t('git.publish')}
            {up && s?.ahead ? ` ${s.ahead}` : ''}
          </button>
        </div>
      )}
    </>
  )
}

// st, err: the Panel's workspace.status.
function Status({
  client,
  host,
  ws,
  st,
  err,
  done,
  confirm,
}: {
  client: Client
  host: string
  ws: Workspace
  st: WorkspaceStatus | null
  err: unknown
  done: () => void
  confirm: Confirm
}) {
  useEffect(() => void (err && notifyError(err)), [err])
  if (!st) return <Empty>{t('common.loading')}</Empty>
  const n = (x: number | null) => (x === null ? '—' : String(x))
  // The chats as they are now (the host's live rows, as the sidebar's); st only for their cost.
  const ss = state.hosts.find((h) => h.name === host)?.sessions.filter((s) => s.workspace.id === ws.id) ?? []
  return (
    <div className="status pad">
      <Sync
        client={client}
        host={host}
        ws={ws}
        st={st}
        done={done}
        confirm={confirm}
      />
      <dl>
        <dt>{t('common.mode')}</dt>
        <dd>{ws.mode}</dd>
        <dt>{t('panel.dir')}</dt>
        <dd className="mono">{ws.dir}</dd>
        {(st.baseBranch ?? st.baseSha) && (
          <>
            <dt>{t('panel.base')}</dt>
            <dd>
              {st.baseBranch ?? '—'} <span className="dim mono">{st.baseSha?.slice(0, 8)}</span>
            </dd>
            <dt>{t('panel.aheadBehind')}</dt>
            <dd className="mono">
              ↑{n(st.ahead)} ↓{n(st.behind)}
            </dd>
          </>
        )}
        <dt>{t('panel.dirty')}</dt>
        <dd>
          {n(st.dirty)}
          {ws.diff && (ws.diff.added || ws.diff.removed) ? (
            <>
              {' '}
              <Stat
                add={ws.diff.added}
                del={ws.diff.removed}
              />
            </>
          ) : null}
        </dd>
      </dl>
      <h4>{t('panel.chats')}</h4>
      {!ss.length && <div className="dim">{t('panel.none')}</div>}
      {ss.map((s) => (
        <div
          key={s.id}
          className={`row st-${s.status}`}
        >
          <span className="name trunc">
            <span className="sid">{s.id}</span> {s.title}
          </span>
          <span className="dim small">
            {s.agent} · {t(`status.${s.status}`)}
            {prefs().showCost ? ` · ${usd(st.sessions.find((x) => x.id === s.id)?.costUsd ?? 0)}` : ''}
          </span>
        </div>
      ))}
    </div>
  )
}

// Glyph + #N on GitHub's solid label; the state is its glyph and colour (look.ts prRole), in words only in the title
// and label.
const PR_ICON = { open: 'pullRequest', draft: 'pullRequest', merged: 'gitMerge', closed: 'prClosed' } as const
export function PrBadge({ pr }: { pr: PullRequest }) {
  const st = prState(pr),
    label = t('pr.chip', { n: pr.number, state: t(`pr.state.${st}`) })
  return (
    <span
      className={`badge pr-badge gh-label ${prRole(pr)}`}
      role="img"
      aria-label={label}
      title={[label, pr.title, pr.checks && t(`pr.checks.${pr.checks}`)].filter(Boolean).join(' · ')}
    >
      <Icon
        name={PR_ICON[st]}
        size={11}
      />
      #{pr.number}
    </span>
  )
}

// Dot + key; the dot is the status category (to do hollow, started amber, done green). A ticket not listed (store.ts
// ticketOf): its key only.
const TICKET_DOT: Record<Category, string> = { todo: 'hollow', started: 'warn', done: 'ok', canceled: '' }
export function TicketBadge({ x }: { x: Ticket | { key: string } }) {
  const label = 'state' in x ? t('ticket.chip', { key: x.key, state: x.state }) : x.key
  return (
    <span
      className="badge pr-badge"
      role="img"
      aria-label={label}
      title={'title' in x ? `${label} · ${x.title}` : label}
    >
      {'category' in x && <span className={`dot ${TICKET_DOT[x.category]}`} />}
      {x.key}
    </span>
  )
}

// The branch's ticket: status, assignee, then TicketDetails, and a link to it.
function TicketView({
  host,
  ticket,
  tick,
}: {
  host: string
  ticket: { key: string; view: () => Promise<TicketData> }
  tick: number
}) {
  const [v, err, reload] = useLoad(ticket.view, [ticket.key, tick])
  if (err)
    return (
      <div className="pad">
        <Err
          e={err}
          retry={reload}
        />
      </div>
    )
  if (!v) return <Empty>{t('common.loading')}</Empty>
  const x = v.ticket
  return (
    <div className="pr-view pad">
      <div className="pr-title">
        <b>{x.title}</b>
      </div>
      <div className="pr-line">
        <TicketBadge x={x} />
        <span className="grow dim small">
          {x.state} · {x.assignee ?? t('ticket.unassigned')}
        </span>
        <button
          className="sm"
          onClick={() => links.git(x.url, host)}
        >
          {t('ticket.open')}{' '}
          <Icon
            name="arrowUpRight"
            size={12}
          />
        </button>
      </div>
      <TicketDetails
        v={v}
        host={host}
      />
    </div>
  )
}

// A ticket's priority, labels, reporter and dates, its epic, children and relations, description and comments
// (markdown): the Ticket tab's and the work item page's (work-item.tsx), inside a .pr-view.
const day = (iso: string) => new Date(iso).toLocaleDateString(locale())
function TicketDetails({ v, host }: { v: TicketData; host: string }) {
  const meta = [
    v.priority && `${t('ticket.priority')} ${v.priority}`,
    v.reporter && `${t('ticket.reporter')} ${v.reporter}`,
    v.createdAt && `${t('ticket.created')} ${day(v.createdAt)}`,
    v.ticket.updatedAt && `${t('ticket.updated')} ${day(v.ticket.updatedAt)}`,
  ].filter(Boolean)
  const rels = [
    ['parent', v.parent ? [{ key: v.parent }] : undefined],
    ['children', v.children],
    ['blockedBy', v.blockedBy],
    ['blocks', v.blocks],
    ['related', v.related],
  ] as const
  return (
    <>
      {(meta.length > 0 || v.labels) && (
        <div className="pr-line small chips">
          <span className="dim">{meta.join(' · ')}</span>
          {v.labels?.map((l) => (
            <span
              key={l}
              className="badge"
            >
              {l}
            </span>
          ))}
        </div>
      )}
      {rels.map(([k, rs]) =>
        rs?.length ? (
          <div
            key={k}
            className="pr-line small chips"
          >
            <span className="dim">{t(`ticket.${k}`)}</span>
            {rs.map((r) =>
              'url' in r ? (
                <button
                  key={r.key}
                  className="link"
                  onClick={() => links.git(r.url, host)}
                >
                  <TicketBadge x={r} /> {r.title}
                </button>
              ) : (
                <TicketBadge
                  key={r.key}
                  x={r}
                />
              ),
            )}
          </div>
        ) : null,
      )}
      {v.body ? (
        <div className="pr-body">
          <Markdown text={v.body} />
        </div>
      ) : (
        <div className="dim small">{t('ticket.noBody')}</div>
      )}
      <section>
        <h4>{t('ticket.comments')}</h4>
        {!v.comments.length && <div className="dim small">{t('ticket.noComments')}</div>}
        {v.comments.map((c, i) => (
          <div key={i}>
            <div className="dim small">
              {c.author} · {new Date(c.createdAt).toLocaleString(locale())}
            </div>
            <Markdown text={c.body} />
          </div>
        ))}
      </section>
    </>
  )
}

const STATE_ICON: Record<PrCheck['state'], IconName | 'spin'> = {
  pass: 'check',
  fail: 'x',
  pending: 'spin',
  skipped: 'minus',
} // coloured by look.ts CHECK_ROLE

// A failed check's message to the agent, its failed log's tail fenced below when there is one.
export const checkMsg = (name: string, n: number, tail: string) =>
  tail ? `${t('pr.fixCheck', { name, n })}\n\n\`\`\`\n${tail}\n\`\`\`` : t('pr.fixCheckNoLog', { name, n })

// The workspace's PR: title and body, its git state, CI checks, and the stack around it. A stack row switches this
// workspace to that PR, or opens the workspace that has it. fix: sends a message to the open chat (none open: no
// Send to agent under a failed check).
function PrView({
  client,
  host,
  ws,
  tick,
  pr,
  stack,
  others,
  switchTo,
  jump,
  archive,
  ready,
  merge,
  fix,
}: {
  client: Client
  host: string
  ws: Workspace
  tick: number
  pr: PullRequest
  stack: PullRequest[] | null
  others: Workspace[]
  switchTo?: (pr: PullRequest) => void
  jump: (w: Workspace) => void
  archive: () => void
  ready: () => void
  merge: () => void
  fix?: (text: string) => Promise<unknown>
}) {
  const [fresh, setFresh] = useState(0)
  const [sending, setSending] = useState<string | null>(null)
  const sendCheck = (c: PrCheck) => {
    if (!fix) return
    setSending(c.name)
    void client
      .call(host, 'pr.checkLog', { project: ws.projectId, url: c.url ?? '' })
      .then(
        (r) => ({ tail: r.tail, why: '' }),
        (e) => ({ tail: '', why: msg(e) }),
      )
      .then(({ tail, why }) =>
        fix(checkMsg(c.name, pr.number, tail)).then(() =>
          notify(tail ? t('pr.fixSent') : t('pr.fixSentNoLog', { why }), 'ok'),
        ),
      )
      .catch((e) => notifyError(e))
      .finally(() => setSending(null))
  }
  const [v, err] = useLoad<Result<'pr.view'>>(
    () => client.call(host, 'pr.view', { project: ws.projectId, number: pr.number, ...(fresh && { refresh: true }) }),
    [host, ws.projectId, pr.number, tick, fresh],
  )
  const holder = (p: PullRequest) =>
    others.find((w) => w.id !== ws.id && !w.archivedAt && prOf([p], w.branch, w.createdAt))
  const ps = prState(pr)
  const checks = v?.checks ?? []
  return (
    <div className="pr-view pad">
      <div className="pr-title">
        <b>{pr.title}</b>
      </div>
      <div className="pr-line">
        <span className="grow dim small">{t('pr.by', { author: pr.author, head: pr.head, base: pr.base })}</span>
        <button
          className="sm"
          onClick={() => links.git(pr.url, host)}
        >
          {t('pr.openOnGh')}{' '}
          <Icon
            name="arrowUpRight"
            size={12}
          />
        </button>
      </div>
      <Err
        e={err || v?.error || ''}
        retry={() => setFresh((n) => n + 1)}
      />
      {v?.body ? (
        <div className="pr-body">
          <Markdown text={v.body} />
        </div>
      ) : (
        v && !v.error && <div className="dim small">{t('pr.noBody')}</div>
      )}
      <section>
        <h4>{t('pr.gitStatus')}</h4>
        <div className="pr-line">
          <span className={prRole(pr)}>
            <Icon
              name={ps === 'merged' ? 'pullRequest' : ps === 'draft' ? 'circle' : 'check'}
              size={14}
            />
          </span>
          <span className="grow">{t(`pr.line.${ps}`)}</span>
          {ps === 'draft' && !pr.crossRepo && (
            <button
              className="sm"
              onClick={ready}
            >
              {t('pr.ready')}
            </button>
          )}
          {ps === 'open' && canSquash(client.hosts().find((h) => h.name === host)?.version) && (
            <button
              className="sm"
              disabled={pr.mergeable === 'conflict'}
              title={pr.mergeable === 'conflict' ? t('pr.merge.conflict') : undefined}
              onClick={merge}
            >
              <Icon
                name="gitMerge"
                size={12}
              />
              {t('pr.squash')}
            </button>
          )}
        </div>
        <div className="chips small">
          {pr.review && (
            <span className={`badge ${REVIEW_ROLE[pr.review]}`}>
              {pr.review === 'changes' && (
                <Icon
                  name="circleX"
                  size={11}
                />
              )}
              {t(`pr.review.${pr.review}`)}
            </span>
          )}
          {pr.state === 'open' && (
            <span className={`badge ${pr.mergeable === 'clean' ? 'ok' : pr.mergeable === 'conflict' ? 'err' : ''}`}>
              {pr.mergeable === 'conflict' && (
                <Icon
                  name="x"
                  size={11}
                />
              )}
              {t(`pr.merge.${pr.mergeable}`)}
            </span>
          )}
        </div>
        {pr.state === 'merged' && ws.mode === 'worktree' && !ws.archivedAt && (
          <div className="banner">
            {t('pr.merged')} <button onClick={archive}>{t('cmd.archive')}</button>
          </div>
        )}
      </section>
      <section>
        <h4 className="pr-h">
          {t('pr.checks')}
          <span className="grow" />
          <IconButton
            icon="refresh"
            label={t('common.refresh')}
            onClick={() => setFresh((n) => n + 1)}
          />
        </h4>
        {!v ? (
          !err && <div className="dim small">{t('common.loading')}</div>
        ) : !checks.length ? (
          <div className="dim small">{t('pr.noChecks')}</div>
        ) : (
          <div className="checks">
            {checks.map((c, i) => {
              const icon = STATE_ICON[c.state],
                timing = checkTiming(c)
              return (
                <Fragment key={i}>
                  <div
                    className={`row check${c.url ? '' : ' off'}`}
                    role={c.url ? 'link' : undefined}
                    tabIndex={c.url ? 0 : -1}
                    title={c.url ? t('pr.openCheck') : undefined}
                    onClick={() => c.url && links.git(c.url, host)}
                    onKeyDown={(e) => e.key === 'Enter' && c.url && links.git(c.url, host)}
                  >
                    <span className={`state ${CHECK_ROLE[c.state]}`}>
                      {icon === 'spin' ? (
                        <span className="spin" />
                      ) : (
                        <Icon
                          name={icon}
                          size={14}
                        />
                      )}
                    </span>
                    <span className="name trunc">{c.name}</span>
                    <span className="dim small">
                      {c.state === 'skipped' ? t('pr.skipped') : timing && <Elapsed {...timing} />}
                    </span>
                  </div>
                  {c.state === 'fail' && fix && (
                    <div className="pr-line check-note">
                      <button
                        className="sm"
                        disabled={sending !== null}
                        onClick={() => sendCheck(c)}
                      >
                        {t('pr.sendToAgent')}
                      </button>
                    </div>
                  )}
                </Fragment>
              )
            })}
          </div>
        )}
      </section>
      {stack && (
        <section className="pr-stack">
          <h4>{t('pr.stack')}</h4>
          <div className="dim small">{t('pr.stackNote')}</div>
          <div className="stack-trunk dim small mono">{stack[0]!.base}</div>
          {stack.map((p) => {
            const here = p.number === pr.number
            const other = here ? undefined : holder(p)
            const off = !here && !other && (p.state !== 'open' || !switchTo)
            return (
              <div
                key={p.number}
                role="button"
                tabIndex={off || here ? -1 : 0}
                aria-disabled={off}
                aria-current={here || undefined}
                className={`row stack-row${here ? ' sel' : ''}${off ? ' off' : ''}`}
                title={off && p.state !== 'open' ? t('pr.mergedRow', { n: p.number }) : p.head}
                onClick={() => (here || off ? undefined : other ? jump(other) : switchTo?.(p))}
                onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), e.currentTarget.click())}
              >
                <PrBadge pr={p} />
                <span className="name trunc">{p.title}</span>
                <span className="dim small">
                  {here ? t('pr.here') : other ? t('pr.inWs', { name: wsLabel(other) }) : p.head}
                </span>
              </div>
            )
          })}
        </section>
      )}
    </div>
  )
}

// Stack position, the PR's number (opens it on GitHub), its state, and Ready for review for a draft. No PR: the branch,
// so the tabs under it never move.
function PrHead({
  host,
  pr,
  stack,
  ready,
  branch,
}: {
  host: string
  pr?: PullRequest
  stack: PullRequest[] | null
  ready: () => void
  branch?: string | null
}) {
  if (!pr)
    return (
      <div className="panel-head">
        <span className="name dim mono trunc">{branch}</span>
      </div>
    )
  const ps = prState(pr)
  return (
    <div className="panel-head">
      {stack && (
        <span
          className="badge"
          title={t('pr.stackPos')}
        >
          <Icon
            name="layers"
            size={12}
          />
          {stack.findIndex((p) => p.number === pr.number) + 1}/{stack.length}
        </span>
      )}
      <button
        className={`sm pr-link ${prRole(pr)}`}
        title={t('pr.openOnGh')}
        onClick={() => links.git(pr.url, host)}
      >
        #{pr.number}
        <Icon
          name="arrowUpRight"
          size={12}
        />
      </button>
      <b className="name trunc">{t(`pr.head.${ps}`)}</b>
      {ps === 'draft' && !pr.crossRepo && (
        <button
          className="sm ready"
          onClick={ready}
        >
          <Icon
            name="pullRequest"
            size={14}
          />
          {t('pr.ready')}
        </button>
      )}
    </div>
  )
}

// Ready for review, Squash and merge (the panel's and the Work board's): asked first, then a toast and done().
export const prAct = (
  op: 'ready' | 'merge',
  call: Client['call'],
  confirm: Confirm,
  host: string,
  project: ProjectId,
  pr: PullRequest,
  done: () => unknown,
) =>
  op === 'ready'
    ? confirm(
        t('pr.readyConfirm', { n: pr.number, title: pr.title }),
        t('pr.ready'),
        async () => {
          await call(host, 'pr.ready', { project, number: pr.number })
          notify(t('pr.readyDone', { n: pr.number }))
          await done()
        },
        false,
      )
    : confirm(t('pr.squashConfirm', { n: pr.number, title: pr.title, base: pr.base }), t('pr.squash'), async () => {
        await call(host, 'pr.merge', { project, number: pr.number })
        notify(t('pr.squashDone', { n: pr.number }), 'ok')
        await done()
      })

// st, stErr: main.tsx's workspace.status; branch: the live one (st's once loaded); thePr, stack: the PR by it. changes:
// the list's model (changes.tsx), shared with the main view; open: a file shown there. artifact: the artifact shown on
// its tab (a transcript card opens one), null for the list.
export function Panel({
  client,
  host,
  ws,
  artifact,
  setArtifact,
  comment,
  tick,
  tab: want,
  setTab,
  git,
  refresh,
  editor,
  pr,
  ticket,
  work,
  lane,
  confirm,
  st,
  stErr,
  branch,
  thePr,
  stack,
  changes,
  open,
  menu,
}: {
  client: Client
  host: string
  ws: Workspace
  tick: number
  tab: PanelTab
  setTab: (t: PanelTab) => void
  git: boolean // Project.git: outside git only the Files and Status tabs
  refresh: () => void
  editor: (file?: string) => void
  pr: { list?: Result<'pr.list'> } & Pick<
    Parameters<typeof PrView>[0],
    'others' | 'switchTo' | 'jump' | 'archive' | 'fix'
  >
  ticket?: Parameters<typeof TicketView>[0]['ticket'] // the branch names a ticket and a tracker is set up
  work?: { key: string; open: () => void } // the branch names a ticket: its Work item, linked atop the PR and Ticket tabs
  lane?: ReactNode // the chat's ticket lane (lane.tsx LaneSide), atop the Ticket tab
  confirm: Confirm
  st: WorkspaceStatus | null
  stErr: unknown // the failure itself, for notifyError
  branch: string | null | undefined
  thePr?: PullRequest
  stack: PullRequest[] | null
  changes: Changes
  open: (path: string) => void
  menu: RowMenu
  artifact: string | null
  setArtifact: (path: string | null) => void
  // its chat's (main.tsx): the quick comment and the thread's chat; none, no Comment
  comment?: (a: Pick<Artifact, 'session'>) => (QuoteActs & { session: SessionId }) | undefined
}) {
  const { list, ...prActs } = pr
  const arts = useArtifacts(client, lab('artifacts') ? host : undefined, ws)?.v ?? null // Labs' artifacts off: none
  // read while the Artifacts tab shows: its rows' counts, an open file's threads
  const threads = useThreads(client, lab('artifacts') && want === 'artifacts' ? host : undefined, ws)?.v ?? undefined
  // Its tab is there while it lists one, or shows one a card opened before the list came.
  const hasArts = lab('artifacts') && (!!arts?.length || !!artifact)
  const artsTab = hasArts ? (['artifacts'] as const) : []
  const tab =
    (git || want === 'status' || want === 'artifacts') && (want !== 'artifacts' || hasArts)
      ? want
      : git
        ? 'changes'
        : 'files'
  const count = changes.count
  const ready = () => thePr && prAct('ready', client.call, confirm, host, ws.projectId, thePr, refresh)
  const merge = () => thePr && prAct('merge', client.call, confirm, host, ws.projectId, thePr, refresh)
  const workLink = work && (
    <button
      className="ghost work-link"
      onClick={work.open}
    >
      <Icon
        name="layers"
        size={12}
      />
      <span className="grow">{t('work.link', { key: work.key })}</span>
      <Icon
        name="chevronRight"
        size={12}
      />
    </button>
  )
  // Status: conflicts, else what is to pull and push.
  const s = st?.sync,
    conflicts = st?.conflicts?.length ?? 0
  const sync = conflicts ? (
    <span
      className="count err"
      title={t('git.conflicts', { n: conflicts })}
    >
      !{conflicts}
    </span>
  ) : s && (s.ahead || s.behind) ? (
    <span className="count">{[s.behind && `↓${s.behind}`, s.ahead && `↑${s.ahead}`].filter(Boolean).join(' ')}</span>
  ) : null
  const label = (x: PanelTab) =>
    x === 'changes' && count !== null ? (
      <>
        {t('panel.tab.changes')} <span className="count">{count}</span>
      </>
    ) : x === 'artifacts' && arts?.length ? (
      <>
        {t('panel.tab.artifacts')} <span className="count">{arts.length}</span>
      </>
    ) : x === 'status' && sync ? (
      <>
        {t('panel.tab.status')} {sync}
      </>
    ) : (
      t(`panel.tab.${x}`)
    )
  return (
    <LinkHost.Provider value={host}>
      <div className="panel">
        <PrHead
          host={host}
          pr={thePr}
          stack={stack}
          ready={ready}
          branch={branch}
        />
        <div className="bar">
          <Tabs>
            {(git
              ? ([
                  'changes',
                  'pr',
                  ...(ticket || lane ? ['ticket' as const] : []),
                  ...artsTab,
                  'files',
                  'status',
                ] as const)
              : ([...artsTab, 'files', 'status'] as const)
            ).map((x) => (
              <Tab
                key={x}
                on={tab === x}
                onClick={() => setTab(x)}
              >
                {label(x)}
              </Tab>
            ))}
          </Tabs>
          <div className="acts">
            <IconButton
              icon="refresh"
              label={t('common.refresh')}
              onClick={refresh}
            />
          </div>
        </div>
        {tab === 'changes' && (
          <ChangesList
            c={changes}
            open={open}
            menu={{ on: menu.on, dots: menu.dots, items: (f) => menu.file(f.path, () => open(f.path), f) }}
          />
        )}
        {tab === 'artifacts' && (
          <Artifacts
            list={arts}
            threads={threads}
            open={artifact}
            setOpen={setArtifact}
            view={(a) => (
              <FileView
                key={a.path}
                client={client}
                host={host}
                ws={ws}
                path={a.path}
                tick={tick}
                editor={editor}
                back={() => setArtifact(null)}
                backLabel={t('panel.tab.artifacts')}
                note={a.note}
                url={a.url}
                comment={comment?.(a)}
                threads={threads}
              />
            )}
          />
        )}
        {tab === 'files' && (
          <Files
            client={client}
            host={host}
            ws={ws}
            tick={tick}
            editor={editor}
            menu={menu}
          />
        )}
        {tab === 'status' && (
          <Status
            client={client}
            host={host}
            ws={ws}
            st={st}
            err={stErr}
            done={refresh}
            confirm={confirm}
          />
        )}
        {(tab === 'pr' || (tab === 'ticket' && !lane)) && workLink}
        {tab === 'pr'
          && (!branch ? (
            <Empty>{t('pr.noBranch')}</Empty>
          ) : !list ? (
            <Empty>{t('common.loading')}</Empty>
          ) : list.error ? (
            <div className="pad">
              <Err
                e={list.error}
                retry={refresh}
              />
            </div>
          ) : !thePr ? (
            <Empty>{t('pr.none', { branch })}</Empty>
          ) : (
            <PrView
              client={client}
              host={host}
              ws={ws}
              tick={tick}
              pr={thePr}
              stack={stack}
              ready={ready}
              merge={merge}
              {...prActs}
            />
          ))}
        {tab === 'ticket' && lane}
        {tab === 'ticket'
          && (ticket ? (
            <TicketView
              host={host}
              ticket={ticket}
              tick={tick}
            />
          ) : (
            !lane && <Empty>{t('ticket.none')}</Empty>
          ))}
      </div>
    </LinkHost.Provider>
  )
}
