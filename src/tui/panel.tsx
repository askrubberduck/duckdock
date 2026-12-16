import { artName } from '../client/artifacts.ts'
import type { ChangedFile } from '../client/changes.ts'
import { checkOf, checkTitle } from '../client/children.ts'
import {
  AGENT_NAME,
  FILE_ROLE,
  gitOpWord,
  hostLook,
  RELEASED_GLYPH,
  prWords,
  syncState,
  tabRole,
  TRUST_LOOK,
  usd,
} from '../client/look.ts'
import { portWho } from '../client/ports.ts'
import {
  holderOf,
  holdWords,
  prOf,
  prsError,
  stackBase,
  stackGate,
  stackOf,
  stackPlace,
  stackSum,
} from '../client/prs.ts'
import { peekPrs, useDomainValue, useGitBusy, usePorts } from '../client/scope.ts'
import { archivedRows, hostProjects, wsOrder } from '../client/sidebar.ts'
import { syncKey, syncPlace, useStackSync } from '../client/stack-sync.ts'
import {
  ago,
  changed,
  askOf,
  chatMark,
  factoryKind,
  fuzzy,
  isUnread,
  key,
  lastActive,
  marksOf,
  setupText,
  state,
  wsActive,
  wsLabel,
  type Key,
} from '../client/store.ts'
import type { HostState } from '../client/types.ts'
import { t, tn } from '../i18n/index.ts'
import {
  VERSION,
  type Artifact,
  type Project,
  type PullRequest,
  type Session,
  type Workspace,
  type WorkspaceStatus,
} from '../protocol.ts'
import { cut, cutStart, shortVer, tabBorder, width as cols, windowStart } from './keys.ts'
import { chatId, chatsIn } from './nav.ts'
import { MarkText, C, type Row, bg, mark, prChip, Click, MARK } from './views.tsx'

// Project and host rows: their chats' most urgent mark after the name, and how many are unread.
const marksTail = (h: HostState, ss: HostState['sessions'], sel = false) => {
  const { mark: m, unread, ask } = marksOf([{ host: h.name, sessions: ss }])
  return (
    <>
      {m && m !== 'unread' && (
        <MarkText
          m={m}
          ask={ask}
          on={h.connected}
          pre=" "
        />
      )}
      {unread ? (
        <text
          fg={sel && h.connected ? C.text : C.dim}
          flexShrink={0}
        >
          {' '}
          ●{unread}
        </text>
      ) : null}
    </>
  )
}
// A host row's hostd version: dim; a warn badge (R restarts it) when it and this client differ, * when only the
// build ids do.
function HostVer({ h }: { h: HostState }) {
  if (!h.version) return null
  const v = shortVer(h.version),
    star = h.outdated && v === shortVer(VERSION) ? '*' : ''
  if (!h.outdated) return <span fg={C.dim}> {v}</span>
  return (
    <>
      {' '}
      <span
        fg={C.bg}
        bg={C.warn}
      >
        {' '}
        {t(h.outdated === 'hostd' ? 'side.hostdOld' : 'side.hostdNewer', { v: v + star })}
        {h.connected && ' R'}{' '}
      </span>
    </>
  )
}

// Folded or opened by the human (enter), this run only: a project row (p:host/id) and a host's archive row (a:host/).
// Unset: a project open (the keys walk every row; the app folds a quiet one), the archive folded.
const folds = new Map<string, boolean>()
const rowOpen = (id: string) => folds.get(id) ?? id.startsWith('p:')
const fold = (id: string, can = true) => (!can ? '  ' : rowOpen(id) ? '▾ ' : '▸ ')
type ChatRow = ReturnType<typeof chatsIn>[number]
// A row with something to fold: a project with a live workspace (the chats layout: a chat), a host's archive row with
// an archived one.
function foldable(id: string) {
  const i = id.lastIndexOf('/'),
    h = state.hosts.find((x) => x.name === id.slice(2, i))
  if (id.startsWith('a:')) return !!h && archivedOf(h).length > 0
  const p = id.startsWith('p:') ? h?.projects.find((x) => x.id === id.slice(i + 1)) : undefined
  if (!h || !p) return false
  return p.layout === 'chats'
    ? chatsIn(h, p).length > 0
    : h.workspaces.some((w) => w.projectId === p.id && !w.archivedAt)
}
// false: nothing to fold there
export const toggleRow = (id: string) => foldable(id) && (folds.set(id, !rowOpen(id)), changed(), true)
// A workspace or chat picked or selected elsewhere (search, a ticket, a move) shows its row: its project or archive row
// opens.
export function reveal(id: string) {
  const i = id.lastIndexOf('/'),
    host = id.slice(2, i),
    h = state.hosts.find((x) => x.name === host)
  const w = id.startsWith('w:')
    ? h?.workspaces.find((x) => x.id === id.slice(i + 1))
    : id.startsWith('c:')
      ? h?.sessions.find((x) => x.id === id.slice(i + 1))?.workspace
      : undefined
  const s = id.startsWith('c:') ? h?.sessions.find((x) => x.id === id.slice(i + 1)) : undefined
  const archived = id.startsWith('w:') ? w?.archivedAt : s?.archivedAt && !w?.archivedAt
  if (w) folds.set(archived ? `a:${host}/` : `p:${host}/${w.projectId}`, true)
}
// A host's archive row's rows (client/sidebar.ts archivedRows): its archived workspaces and chats, latest first.
const archivedOf = (h: HostState) => archivedRows(h.projects.map((p) => ({ key: p.id, name: p.name, on: [{ h, p }] })))

// Workspaces panel: host > project (p:host/id) > workspace (w:host/id), the main first, or in the chats layout its
// chats (c:host/id); then the host's archived workspaces and chats under one row (a:host/). A filter keeps matching
// workspaces (chats: by title and branch) and their project, every row open.
export function wsRows(q: string): Row[] {
  return state.hosts.flatMap((h) => {
    const on = h.connected
    const hit = (p: Project, w: Workspace) =>
      w.projectId === p.id && (!q || fuzzy(q, `${h.name} ${p.name} ${wsLabel(w)} ${w.name} ${w.branch ?? ''}`))
    const projects = hostProjects(h)
      .map((p) => {
        if (p.layout === 'chats') {
          const cs = chatsIn(h, p).filter(
            (r) => !q || fuzzy(q, `${h.name} ${p.name} ${chatTitle(r.s)} ${r.w.branch ?? ''}`),
          )
          return { p, n: cs.length, rows: () => (cs.length ? cs.map(chatRow) : [noChats(p)]) }
        }
        const wss = h.workspaces.filter((w) => !w.archivedAt && hit(p, w)).sort(wsOrder)
        return { p, n: wss.length, rows: () => wss.map((w) => wsRow(h, p, w)) }
      })
      .filter(({ p, n }) => !q || n || fuzzy(q, `${h.name} ${p.name}`))
    const archived = archivedOf(h).filter(({ p, w, s }) =>
      s ? !q || fuzzy(q, `${h.name} ${p.name} ${chatTitle(s)} ${w.branch ?? ''}`) : hit(p, w),
    )
    if (q && !projects.length && !archived.length) return []
    const host: Row = {
      node: () => (
        <box
          key={h.name}
          flexDirection="row"
          height={1}
          flexShrink={0}
        >
          <text
            fg={on ? C.text : C.dim}
            wrapMode="none"
            flexShrink={0}
          >
            <b>{h.name}</b>
            <HostVer h={h} />
            {on ? '' : ` (${hostLook(h).down})`}
            {!on && h.error && <span fg={C.err}> · {h.error}</span>}
          </text>
          {marksTail(h, h.sessions)}
        </box>
      ),
    }
    const aid = `a:${h.name}/`
    return [
      host,
      ...projects.flatMap(({ p, n, rows }): Row[] => {
        const id = `p:${h.name}/${p.id}`,
          open = !!q || rowOpen(id)
        return [
          {
            id,
            node: (sel, f) => (
              <box
                key={p.id}
                backgroundColor={bg(sel, f)}
                flexDirection="row"
                height={1}
                flexShrink={0}
              >
                <text
                  fg={on ? C.text : C.dim}
                  wrapMode="none"
                  flexShrink={0}
                >
                  {mark(sel)} {q ? '' : fold(id, n > 0)}
                  {p.name}
                  {p.trustColor === 'yellow' && <span fg={on ? C.warn : C.dim}> {TRUST_LOOK.yellow.glyph}</span>}
                  {p.boardYou ? <span fg={on ? C.accentText : C.dim}> ✉{p.boardYou}</span> : ''}
                  {!open && n ? <span fg={C.dim}> {n}</span> : ''}
                </text>
                {marksTail(
                  h,
                  h.sessions.filter((s) => s.workspace.projectId === p.id),
                  sel,
                )}
              </box>
            ),
          },
          ...(open ? rows() : []),
        ]
      }),
      ...(archived.length
        ? [
            {
              id: aid,
              node: (sel: boolean, f: boolean) => (
                <box
                  key={aid}
                  backgroundColor={bg(sel, f)}
                  flexDirection="row"
                  height={1}
                  flexShrink={0}
                >
                  <text
                    fg={C.dim}
                    wrapMode="none"
                  >
                    {mark(sel)} {q ? '' : fold(aid)}
                    {t('side.archived', { n: archived.length })}
                  </text>
                </box>
              ),
            },
            ...(q || rowOpen(aid)
              ? archived.map(({ p, w, s }) =>
                  s ? chatRow({ h, p, w, s, key: key(h.name, s.id), folder: w.mode === 'folder' }) : wsRow(h, p, w),
                )
              : []),
          ]
        : []),
    ]
  })
}

// ⚙ after a factory chat's branch, dim (factoryKind; the human's chat: none).
const gear = (ss: Session[]) =>
  factoryKind(ss) ? (
    <text
      fg={C.dim}
      flexShrink={0}
    >
      {' ⚙'}
    </text>
  ) : null
const chatTitle = (s: Session) => `${s.parent ? '↳ ' : ''}${s.title.replace(/\s+/g, ' ').trim() || s.id}` // a subchat under its parent
// A chat's row (the chats layout): its mark, title (bold while unread), and at its end, dim, its workspace's branch
// when that is not the project's folder, the PR, its age.
function chatRow({ h, p, w, s, key: k, folder }: ChatRow): Row {
  const on = h.connected
  return {
    id: chatId(h.name, s.id),
    node: (sel, f) => {
      const pr = folder ? undefined : prOf(peekPrs(h.name, p.id)?.prs ?? [], w.branch, w.createdAt)
      const title = chatTitle(s),
        at = lastActive(h.name, s)
      return (
        <box
          key={k}
          backgroundColor={bg(sel, f)}
          flexDirection="row"
          height={1}
          flexShrink={0}
        >
          <MarkText
            m={chatMark(h.name, s)}
            ask={askOf(s)}
            on={on}
            none={s.status === 'released' ? RELEASED_GLYPH : ' '}
            pre={`${mark(sel)} `}
            post=" "
          />
          <text
            fg={on ? C.text : C.dim}
            flexGrow={1}
            wrapMode="none"
          >
            {isUnread(k) ? <b>{title}</b> : title}
          </text>
          {folder ? null : (
            <text
              fg={C.dim}
              flexShrink={0}
              wrapMode="none"
            >
              {' '}
              {cut(w.branch ?? wsLabel(w), 16)}
            </text>
          )}
          {gear([s])}
          {pr ? (
            <text
              fg={C.dim}
              flexShrink={0}
            >
              {on ? prChip(pr) : ` #${pr.number}`}
            </text>
          ) : null}
          <text
            fg={C.dim}
            flexShrink={0}
          >
            {' '}
            {ago(Date.now() - at)}
          </text>
        </box>
      )
    },
  }
}
// A chats-layout project with none: a note under it (n starts one).
const noChats = (p: Project): Row => ({
  node: () => (
    <text
      key={`${p.id}/none`}
      fg={C.dim}
      height={1}
      flexShrink={0}
      wrapMode="none"
    >
      {`    ${t('side.noChats')} · n ${t('side.newChatBtn')}`}
    </text>
  ),
})

// A workspace row: its chats' mark, label (bold while unread), and at its end the PR (an archived one: its project,
// or the host it moved to), setup failed, scripts running, unread count, age.
function wsRow(h: HostState, p: Project, w: Workspace): Row {
  const on = h.connected
  return {
    id: `w:${h.name}/${w.id}`,
    node: (sel, f) => {
      const ss = h.sessions.filter((s) => s.workspace.id === w.id)
      const { mark: m, unread, ask } = marksOf([{ host: h.name, sessions: ss }])
      const pr = prOf(peekPrs(h.name, p.id)?.prs ?? [], w.branch, w.createdAt)
      const label = wsLabel(w),
        at = wsActive(h, w)
      return (
        <box
          key={w.id}
          backgroundColor={bg(sel, f)}
          flexDirection="row"
          height={1}
          flexShrink={0}
        >
          <MarkText
            m={m}
            ask={ask}
            on={on}
            none={ss.length ? ' ' : '·'}
            pre={`${mark(sel)} `}
            post=" "
          />
          <text
            fg={on && !w.archivedAt ? C.text : C.dim}
            flexGrow={1}
            wrapMode="none"
          >
            {unread ? <b>{label}</b> : label}
          </text>
          {gear(ss)}
          {w.archivedAt ? (
            <text
              fg={C.dim}
              flexShrink={0}
            >
              {' '}
              {w.movedTo ? t('move.movedTo', { host: w.movedTo.host }) : p.name}
            </text>
          ) : pr ? (
            <text
              fg={C.dim}
              flexShrink={0}
            >
              {on ? prChip(pr) : ` #${pr.number}`}
              {pr.state === 'open' && pr.checks === 'pending' && <span fg={C.dim}>…</span>}
            </text>
          ) : null}
          {w.setup?.state === 'failed' ? (
            <text
              fg={C.err}
              flexShrink={0}
            >
              {' ✕'}
            </text>
          ) : null}
          {w.running ? (
            <text
              fg={on ? C.ok : C.dim}
              flexShrink={0}
            >
              {' '}
              ▶{w.running}
            </text>
          ) : null}
          {unread ? (
            <text
              fg={sel && on ? C.text : C.dim}
              flexShrink={0}
            >
              {' '}
              {unread}
            </text>
          ) : null}
          {at ? (
            <text
              fg={C.dim}
              flexShrink={0}
            >
              {' '}
              {ago(Date.now() - at)}
            </text>
          ) : null}
        </box>
      )
    },
  }
}

// The open workspace's chats as tabs in the chat view's top border (keys.ts tabBorder), the chat's info dim at its
// right: ` n m title │`, n the digit alt opens it with. The open one is dark on the accent, which reads on dark and light
// terminals alike (selBg barely shows); the hidden ones are counted, then +. A click picks a tab (a count: the
// nearest hidden one); + starts a new chat. Then the workspace's other tabs (changes, scripts), each with a note in
// its colour (a count, a state).
export interface Extra {
  on: boolean
  label: string
  note?: string
  noteFg?: string
  click: () => void
}
const extraText = (x: Extra) => ` ${x.label}${x.note ? ` ${x.note}` : ''} `
export function Tabs({
  h,
  keys,
  open,
  width,
  head,
  info,
  focused,
  pick,
  add,
  extra,
}: {
  h: HostState
  keys: Key[]
  open: Key | undefined
  width: number
  head: string
  info: string
  focused: boolean
  pick: (k: Key) => void
  add: () => void
  extra: Extra[] // after the chats' (on: shown instead of the chat)
}) {
  const ss = keys.map((k) => h.sessions.find((s) => key(h.name, s.id) === k)!)
  const ms = ss.map((s) => chatMark(h.name, s))
  const at = keys.indexOf(open ?? '')
  const xw = extra.reduce((n, x) => n + cols(extraText(x)) + 1, 0) // each after a │
  // a checker (store.ts checkOf) follows its chat: ↳ and its title less that chat's
  const name = (s: Session) => {
    const of = checkOf(s)
    return of
      ? `↳ ${checkTitle(
          s,
          h.sessions.find((x) => x.id === of),
        )}`
      : s.title || s.id
  }
  const {
    b,
    info: shown,
    fill,
  } = tabBorder(
    ss.map((s, i) => ({ title: name(s), mark: ms[i] })),
    at,
    head,
    info,
    width - xw,
  )
  const on = h.connected,
    line = focused ? C.accent : C.dim
  return (
    <box
      flexDirection="row"
      height={1}
      flexShrink={0}
    >
      <text
        fg={line}
        flexShrink={0}
        wrapMode="none"
      >
        ┌─<span fg={focused ? C.accentText : C.text}>{head}</span>
      </text>
      {b.left ? (
        <Click click={() => pick(keys[b.left - 1]!)}>
          <text
            fg={C.dim}
            wrapMode="none"
          >
            {' '}
            ‹ {b.left}
            {b.leftMark && <span fg={MARK(b.leftMark)[1]}> {MARK(b.leftMark)[0]}</span>}{' '}
          </text>
        </Click>
      ) : null}
      {b.shown.map(({ i, title }) => {
        // the app's tab states (tab-states.html): the shown tab filled in the accent when the panel has the focus, else
        // dim; text: an error in red, unread bright, released or offline dim, the rest dim (a question: its mark only)
        const sel = i === at,
          fg = sel ? C.bg : undefined,
          u = isUnread(keys[i]!)
        return (
          <box
            key={keys[i]}
            flexDirection="row"
            flexShrink={0}
          >
            <Click
              click={() => pick(keys[i]!)}
              backgroundColor={sel ? (on && focused ? C.accent : C.dim) : undefined}
            >
              <text
                fg={fg ?? C.dim}
                flexShrink={0}
                wrapMode="none"
              >
                {' '}
                {i < 9 ? i + 1 : ' '}
              </text>
              <MarkText
                m={ms[i]}
                ask={askOf(ss[i]!)}
                on={on}
                fg={fg}
                none={ss[i]!.status === 'released' ? RELEASED_GLYPH : ' '}
                pre=" "
                post=" "
              />
              <text
                fg={
                  fg
                  ?? C[
                    tabRole({ away: !on, released: ss[i]!.status === 'released', error: ms[i] === 'error', unread: u })
                      ?? 'muted'
                  ]
                }
                flexShrink={0}
                wrapMode="none"
              >
                {sel || u ? <b>{title}</b> : title}{' '}
              </text>
            </Click>
            <text
              fg={C.dim}
              flexShrink={0}
              wrapMode="none"
            >
              │
            </text>
          </box>
        )
      })}
      {b.right ? (
        <Click click={() => pick(keys[keys.length - b.right]!)}>
          <text
            fg={C.dim}
            wrapMode="none"
          >
            {' '}
            {b.rightMark && <span fg={MARK(b.rightMark)[1]}>{MARK(b.rightMark)[0]} </span>}
            {b.right} ›{' '}
          </text>
        </Click>
      ) : null}
      <Click click={add}>
        <text
          fg={C.dim}
          wrapMode="none"
        >
          {' '}
          +{' '}
        </text>
      </Click>
      {extra.map((x) => (
        <box
          key={x.label}
          flexDirection="row"
          flexShrink={0}
        >
          <text
            fg={C.dim}
            flexShrink={0}
            wrapMode="none"
          >
            │
          </text>
          <Click
            click={x.click}
            backgroundColor={x.on ? (on ? C.accent : C.dim) : undefined}
          >
            <text
              fg={x.on ? C.bg : C.text}
              flexShrink={0}
              wrapMode="none"
            >
              {' '}
              {x.on ? <b>{x.label}</b> : x.label}
              {x.note && <span fg={x.on ? C.bg : (x.noteFg ?? C.dim)}> {x.note}</span>}{' '}
            </text>
          </Click>
        </box>
      ))}
      <text
        fg={line}
        flexShrink={0}
        wrapMode="none"
      >
        {'─'.repeat(fill)}
        {shown && <span fg={C.dim}> {shown} </span>}─┐
      </text>
    </box>
  )
}

// A changed file's line, width columns: its status (coloured), name, dir (dim, its start cut), +N -M at the right.
export function FileLine({
  f,
  width: w,
  indent = '',
  dir,
  sel,
}: {
  f: ChangedFile
  width: number
  indent?: string
  dir: boolean
  sel: boolean
}) {
  const stat = `+${f.added} −${f.removed}`,
    room = Math.max(1, w - cols(indent) - 2 - cols(stat) - 1)
  const name = cut(f.name, room),
    left = room - cols(name) - 1
  const d = dir && f.dir && left > 2 ? cutStart(f.dir, left) : ''
  return (
    <text
      height={1}
      flexShrink={0}
      wrapMode="none"
    >
      {indent}
      <span fg={C[FILE_ROLE[f.status]]}>{f.status}</span>{' '}
      <span fg={sel ? C.bright : C.text}>
        <b>{name}</b>
      </span>
      {d && <span fg={C.dim}> {d}</span>}
      {' '.repeat(Math.max(0, room - cols(name) - (d ? cols(d) + 1 : 0)))} <span fg={C.ok}>+{f.added}</span>{' '}
      <span fg={C.err}>−{f.removed}</span>
    </text>
  )
}

// A side panel: a bordered list with an "N of M" footer at the bottom border's right, a faint note at its left (this
// client's version) while both fit.
export function Panel({
  title,
  focused,
  height,
  width,
  rows,
  sel,
  pick,
  note = '',
}: {
  title: string
  focused: boolean
  height: number
  width: number
  rows: Row[]
  sel: string | undefined
  pick: (id: string) => void
  note?: string
}) {
  const head = `${focused ? '» ' : ''}${title}`
  const inner = Math.max(1, height - 2)
  const i = rows.findIndex((r) => r.id !== undefined && r.id === sel)
  const ids = rows.filter((r) => r.id !== undefined)
  const start = windowStart(Math.max(i, 0), rows.length, inner)
  const at = ids.findIndex((r) => r.id === sel)
  // The bottom border is drawn here: a box's bottomTitle takes its title's colour, and the counter is dim.
  const line = focused ? C.accent : C.dim,
    n = ids.length ? cut(` ${at + 1}/${ids.length} `, width - 4) : ''
  const fits = (s: string) => !!s && cols(s) + 7 + cols(n) <= width // its spaces and a ─ each side
  const v = fits(note) ? ` ${note} ` : ''
  return (
    <box
      height={height}
      flexShrink={0}
      flexDirection="column"
    >
      <box
        border={['top', 'left', 'right']}
        borderColor={line}
        title={cut(head, width - 4)}
        titleColor={focused ? C.accentText : C.text}
        flexGrow={1}
        flexDirection="column"
      >
        {rows.slice(start, start + inner).map((r) =>
          r.id === undefined ? (
            r.node(false, focused)
          ) : (
            <Click
              key={r.id}
              flexDirection="column"
              click={() => pick(r.id!)}
            >
              {r.node(r.id === sel, focused)}
            </Click>
          ),
        )}
      </box>
      <text
        fg={line}
        height={1}
        flexShrink={0}
        wrapMode="none"
      >
        └
        {v && (
          <>
            ─<span fg={C.faint}>{v}</span>
          </>
        )}
        {'─'.repeat(Math.max(0, width - 3 - cols(n) - (v ? cols(v) + 1 : 0)))}
        <span fg={C.dim}>{n}</span>─┘
      </text>
    </box>
  )
}

// The workspace's PR (by its live branch) and the stack around it (stackOf), bottom to top; [ and ] step through an open one.
export function wsStack(h: HostState, w: Workspace, st: WorkspaceStatus | null) {
  const list = peekPrs(h.name, w.projectId)
  const pr = prOf(list?.prs ?? [], st?.branch ?? w.branch, w.createdAt)
  return { list, pr, stack: pr ? stackOf(list!.prs, pr) : null }
}

// Main view on a workspace row: what the tree knows about it, then workspace.status once loaded, and the workspace.git
// op running on it (f P U). err: the status read's failure; with a kept status, that one may be stale.
export function WsInfo({
  h,
  w,
  st,
  err,
  arts,
}: {
  h: HostState
  w: Workspace
  st: WorkspaceStatus | null
  err?: string
  arts?: Artifact[] // its artifacts (workspace.artifacts), newest first
}) {
  const ss = h.sessions.filter((s) => s.workspace.id === w.id)
  const busy = useGitBusy(h.name, w.id)
  // its listening ports (hostd host.ports), read while this shows; none listening: its own port (DUCKDOCK_PORT)
  const ports = usePorts(h.name, w.id, h.connected)
  const line = (k: string, v: string) => (
    <text
      key={k}
      fg={C.text}
      flexShrink={0}
    >
      <span fg={C.dim}>{k}: </span>
      {v}
    </text>
  )
  const { list, pr, stack } = wsStack(h, w, st)
  const hold = pr && stackGate(stack, pr)?.hold
  const top = stack?.toReversed() ?? [],
    merged = top.filter((p) => p.state === 'merged' && p !== pr)
  const holder = (p: PullRequest) => {
    const x = holderOf(p, w.projectId, h.workspaces, w.id)
    return x?.id === w.id ? undefined : x
  }
  // a stack sync under way (client/stack-sync.ts): its place, and the layer whose workspace moves it now
  const sync = useStackSync(syncKey(h.name, stack ?? [])),
    // the workspaces a layer Rebase runs in, as one string: the panel draws again only when that set changes
    rebasing = useDomainValue('gitOps', (s) =>
      Object.keys(s.by)
        .filter((k) => s.by[k] === 'stackRebase')
        .join('\n'),
    ).split('\n')
  const moving = (p: PullRequest) => {
    const x = holderOf(p, w.projectId, h.workspaces, w.id)
    return !!x && rebasing.includes(key(h.name, x.id))
  }
  return (
    <box flexDirection="column">
      {line(t('common.host'), h.name)}
      {err ? (
        <text
          fg={C.err}
          flexShrink={0}
        >
          {st ? `${t('panel.stale')} ` : ''}
          {err}
        </text>
      ) : null}
      {w.branch ? line(t('common.branch'), w.branch + (st?.upstream ? ` → ${st.upstream}` : '')) : null}
      {st && st.branch !== null && st.upstream !== undefined ? (
        <text
          fg={st.sync && !(st.sync.ahead && st.sync.behind) ? C.text : C.warn}
          flexShrink={0}
        >
          <span fg={C.dim}>{t('git.sync')}: </span>
          {st.sync ? `↑${st.sync.ahead} ↓${st.sync.behind} ` : ''}
          {syncState(st)}
          {st.origin ? (
            <span fg={C.dim}>
              {' '}
              · {t('git.fetched')} {st.fetchedAt ? ago(Date.now() - st.fetchedAt) : t('git.never')}
            </span>
          ) : null}
        </text>
      ) : null}
      {busy ? (
        <text
          fg={C.accentText}
          flexShrink={0}
        >
          {gitOpWord(busy)}
        </text>
      ) : null}
      {st?.op ? (
        <text
          fg={C.warn}
          flexShrink={0}
        >
          {t(st.conflicts?.length ? 'git.opConflicts' : 'git.op', { op: st.op, n: st.conflicts?.length ?? 0 })}
        </text>
      ) : null}
      {line(t('common.path'), w.dir)}
      {ports.length
        ? line(t('tui.portLabel'), ports.map((p) => `:${p.port} ${p.name} · ${portWho(p)}`).join(', '))
        : w.port === undefined
          ? null
          : line(t('tui.portLabel'), String(w.port))}
      {line(t('dock.setup'), setupText(w.setup))}
      {st && (st.baseBranch ?? st.baseSha)
        ? line(
            t('tui.base'),
            `${st.baseBranch ?? st.baseSha!.slice(0, 8)}${st.ahead === null ? '' : ` ↑${st.ahead} ↓${st.behind ?? 0}`}`,
          )
        : null}
      {st?.dirty ? (
        <text
          fg={C.warn}
          flexShrink={0}
        >
          {t('tui.dirty', { n: st.dirty })}
        </text>
      ) : null}
      {w.archivedAt ? (
        <text
          fg={C.warn}
          flexShrink={0}
        >
          {t('side.archivedNote')}
        </text>
      ) : null}
      {list?.error && w.branch ? (
        <text
          fg={C.err}
          flexShrink={0}
        >
          {t('panel.tab.pr')}: {prsError(list.error, h.projects.find((p) => p.id === w.projectId)?.forge)}
        </text>
      ) : null}
      {pr ? (
        <text
          fg={C.text}
          flexShrink={0}
          wrapMode="none"
        >
          <span fg={C.dim}>{t('panel.tab.pr')}:</span>
          {prChip(pr)}
          {pr.title}{' '}
          <span fg={C.dim}>
            {[
              hold ? holdWords(hold) : prWords(pr),
              pr.review === 'approved' && t('pr.review.approved'), // the others are statuses
            ]
              .filter(Boolean)
              .join(' · ')}
          </span>
        </text>
      ) : null}
      {pr ? (
        <text
          fg={C.dim}
          flexShrink={0}
          wrapMode="none"
        >
          {'    '}
          {pr.url}
        </text>
      ) : null}
      {pr && stack ? (
        <text
          fg={C.dim}
          marginTop={1}
          flexShrink={0}
        >
          {t('pr.stackOf', stackPlace(stack, pr))} · {sync ? syncPlace(sync) : stackSum(stack)}
          {pr.state === 'merged' ? '' : ' · [ ]'}
        </text>
      ) : null}
      {top
        .filter((p) => !merged.includes(p))
        .map((p) => {
          const other = p === pr ? undefined : holder(p)
          return (
            <text
              key={p.number}
              fg={p === pr ? C.accentText : C.text}
              flexShrink={0}
              wrapMode="none"
            >
              {p === pr ? '›' : ' '}
              {prChip(p)}
              {p.title}
              {p.state === 'open' && p.behind ? <span fg={C.warn}> ⚠</span> : ''}{' '}
              <span fg={C.dim}>
                {moving(p)
                  ? t('pr.syncMoving')
                  : p === pr
                    ? t('pr.here')
                    : other
                      ? t('pr.inWs', { name: other.name })
                      : p.head}
              </span>
            </text>
          )
        })}
      {merged.length ? (
        <text
          fg={C.dim}
          flexShrink={0}
          wrapMode="none"
        >
          {'  '}
          {tn('pr.stackMerged', merged.length)}: {merged.map((p) => `#${p.number}`).join(', ')}
        </text>
      ) : null}
      {stack ? (
        <text
          fg={C.dim}
          flexShrink={0}
        >
          {'  └ '}
          {pr ? stackBase(stack, pr) : stack[0]!.base}
        </text>
      ) : null}
      <text
        fg={C.dim}
        marginTop={1}
        flexShrink={0}
      >
        {tn('count.chats', ss.length)}
      </text>
      {ss.map((s) => {
        const cost = st?.sessions.find((x) => x.id === s.id)?.costUsd,
          m = chatMark(h.name, s),
          [g, fg] = s.status === 'released' ? [RELEASED_GLYPH, C.dim] : m ? MARK(m, askOf(s)) : ['○', C.dim]
        return (
          <text
            key={s.id}
            fg={C.text}
            flexShrink={0}
          >
            {'  '}
            <span fg={fg}>{g}</span> {s.id} {s.title}{' '}
            <span fg={C.dim}>
              {AGENT_NAME[s.agent]}
              {cost ? ` · ${usd(cost)}` : ''}
            </span>
          </text>
        )
      })}
      {arts?.length ? (
        <text
          fg={C.dim}
          marginTop={1}
          flexShrink={0}
        >
          {t('panel.tab.artifacts')}
        </text>
      ) : null}
      {arts?.map((a) => (
        <text
          key={a.path}
          fg={C.text}
          flexShrink={0}
          wrapMode="none"
        >
          {'  '}
          <span fg={a.kind === 'auto' ? C.dim : C.accentText}>
            {a.kind === 'doc' ? '↗' : a.kind === 'published' ? '●' : '○'}
          </span>{' '}
          {artName(a)}{' '}
          <span fg={C.dim}>
            {a.path} · {ago(Date.now() - a.at)}
          </span>
        </text>
      ))}
    </box>
  )
}
