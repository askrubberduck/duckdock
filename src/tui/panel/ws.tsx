import { untilText } from '../../client/away.ts'
import { rowless } from '../../client/chat/children.ts'
import { hostLook, RELEASED_GLYPH, TRUST_LOOK } from '../../client/look.ts'
import { prOf } from '../../client/prs/prs.ts'
import { peekPrs } from '../../client/scope.ts'
import { archivedRows, type AwayRow, hostProjects, putAwayRows, putAwayWs, wsOrder } from '../../client/sidebar.ts'
import {
  changed,
  askOf,
  chatMark,
  factoryKind,
  fuzzy,
  isUnread,
  key,
  lastActive,
  marksOf,
  state,
  wsActive,
  wsLabel,
} from '../../client/store.ts'
import { mergedSum, taskTrees, type TaskRepo } from '../../client/task-folder.ts'
import { ago } from '../../client/time.ts'
import type { HostState } from '../../client/types.ts'
import { t } from '../../i18n/index.ts'
import { VERSION, type Project, type Session, type Workspace } from '../../protocol.ts'
import { cut, shortVer } from '../keys.ts'
import { chatId, chatsIn, wsId } from '../nav.ts'
import { MarkText, C, type Row, bg, mark, prChip, TextLine } from '../views.tsx'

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

// Folded or opened by the human (enter), this run only: a project row (p:host/id) and a host's shelves, of its snoozed
// chats (s:host/), done ones (d:host/) and archive (a:host/).
// Unset: a project open (the keys walk every row; the app folds a quiet one), a shelf folded.
const folds = new Map<string, boolean>()
const rowOpen = (id: string) => folds.get(id) ?? id.startsWith('p:')
const fold = (id: string, can = true) => (!can ? '  ' : rowOpen(id) ? '▾ ' : '▸ ')
type ChatRow = ReturnType<typeof chatsIn>[number]
// A row with something to fold: a project with a live workspace (the chats layout: a chat), a host's shelf with a row.
function foldable(id: string) {
  const i = id.lastIndexOf('/'),
    h = state.hosts.find((x) => x.name === id.slice(2, i))
  if (id.startsWith('a:')) return !!h && archivedOf(h).length > 0
  if (id.startsWith('s:') || id.startsWith('d:')) return putAwayRows(h)[id[0] === 's' ? 'later' : 'done'].length > 0
  const p = id.startsWith('p:') ? h?.projects.find((x) => x.id === id.slice(i + 1)) : undefined
  if (!h || !p) return false
  return p.layout === 'chats'
    ? chatsIn(h, p).length > 0
    : h.workspaces.some((w) => w.projectId === p.id && !w.archivedAt && !rowless(h, w) && !putAwayWs(h, w))
}
// false: nothing to fold there
export const toggleRow = (id: string) => foldable(id) && (folds.set(id, !rowOpen(id)), changed(), true)
// A workspace or chat picked or selected elsewhere (search, a ticket, a move) shows its row: its project or shelf opens.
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
  // a task's repository: under its task's row
  const of = w?.parent ? h?.workspaces.find((x) => x.id === w.parent) : w
  const shelf = archived ? 'a' : s?.away && (s.away.until === undefined ? 'd' : 's')
  if (of) folds.set(shelf ? `${shelf}:${host}/` : `p:${host}/${of.projectId}`, true)
}
// A host's archive row's rows (client/sidebar.ts archivedRows): its archived workspaces and chats, latest first.
const archivedOf = (h: HostState) => archivedRows(h.projects.map((p) => ({ key: p.id, name: p.name, on: [{ h, p }] })))

// Workspaces panel: host > project (p:host/id) > workspace (w:host/id), the main first, or in the chats layout its
// chats (c:host/id); then the host's shelves: the chats put away, snoozed (s:host/) and done (d:host/), and the archived
// workspaces and chats (a:host/). A filter keeps matching
// workspaces (chats: by title and branch) and their project, every row open.
// A workspace of subchats alone (rowless) has a row only while a filter matches it or it is the picked one (pick: its
// row's id): a chat shows through its workspace's row. The picked task's repositories are rows under its own.
export function wsRows(q: string, pick?: string): Row[] {
  return state.hosts.flatMap((h) => {
    const on = h.connected
    const at = pick?.startsWith('c:')
      ? h.sessions.find((s) => chatId(h.name, s.id) === pick)?.workspace.id
      : h.workspaces.find((w) => wsId(h.name, w.id) === pick)?.id
    const task = h.workspaces.find((w) => w.id === (h.workspaces.find((x) => x.id === at)?.parent ?? at))
    const repos = (w: Workspace) =>
      (w.id === task?.id ? taskTrees(h, w) : []).flatMap((x) => {
        const p = h.projects.find((y) => y.id === x.w.projectId)
        return p ? [wsRow(h, p, x.w, x)] : []
      })
    const hit = (p: Project, w: Workspace) =>
      w.projectId === p.id && (!q || fuzzy(q, `${h.name} ${p.name} ${wsLabel(w)} ${w.name} ${w.branch ?? ''}`))
    const projects = hostProjects(h)
      .map((p) => {
        if (p.layout === 'chats') {
          const cs = chatsIn(h, p).filter(
            (r) => !q || fuzzy(q, `${h.name} ${p.name} ${chatTitle(r.s)} ${r.w.branch ?? ''}`),
          )
          // the repositories go under the task's open chat, else its first
          const mine = cs.filter((r) => r.w.id === task?.id),
            under = mine.find((r) => r.key === state.selected) ?? mine[0]
          const rows = () => cs.flatMap((r) => [chatRow(r), ...(r === under ? repos(r.w) : [])])
          return { p, n: cs.length, rows: () => (cs.length ? rows() : [noChats(p)]) }
        }
        const wss = h.workspaces
          .filter(
            (w) =>
              !w.archivedAt
              && !w.parent
              && hit(p, w)
              && (!!q || pick === wsId(h.name, w.id) || !(rowless(h, w) || putAwayWs(h, w))),
          )
          .sort(wsOrder)
        return { p, n: wss.length, rows: () => wss.flatMap((w) => [wsRow(h, p, w), ...repos(w)]) }
      })
      .filter(({ p, n }) => !q || n || fuzzy(q, `${h.name} ${p.name}`))
    const archived = archivedOf(h).filter(({ p, w, s }) =>
      s ? !q || fuzzy(q, `${h.name} ${p.name} ${chatTitle(s)} ${w.branch ?? ''}`) : hit(p, w),
    )
    const away = putAwayRows(h),
      hits = (xs: AwayRow[]) =>
        xs.filter(({ p, w, s }) => !q || fuzzy(q, `${h.name} ${p.name} ${chatTitle(s)} ${w.branch ?? ''}`)),
      later = hits(away.later),
      done = hits(away.done)
    if (q && !projects.length && !archived.length && !later.length && !done.length) return []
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
    const chat = ({ p, w, s, away: x }: Pick<AwayRow, 'p' | 'w' | 's'> & Partial<Pick<AwayRow, 'away'>>) =>
      chatRow({ h, p, w, s, key: key(h.name, s.id), folder: w.mode === 'folder' }, x)
    // A shelf: its row, and under it, open, its own.
    const shelf = (id: string, text: string, rows: Row[]): Row[] =>
      rows.length
        ? [
            {
              id,
              node: (sel, f) => (
                <box
                  key={id}
                  backgroundColor={bg(sel, f)}
                  flexDirection="row"
                  height={1}
                  flexShrink={0}
                >
                  <text
                    fg={C.dim}
                    wrapMode="none"
                  >
                    {mark(sel)} {q ? '' : fold(id)}
                    {text}
                  </text>
                </box>
              ),
            },
            ...(q || rowOpen(id) ? rows : []),
          ]
        : []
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
      ...shelf(`s:${h.name}/`, t('away.laterN', { n: later.length }), later.map(chat)),
      ...shelf(`d:${h.name}/`, t('away.doneN', { n: done.length }), done.map(chat)),
      ...shelf(
        `a:${h.name}/`,
        t('side.archived', { n: archived.length }),
        archived.map(({ p, w, s }) => (s ? chat({ p, w, s }) : wsRow(h, p, w))),
      ),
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
// away: a chat put away, dim, a snoozed one's term in place of the age.
function chatRow({ h, p, w, s, key: k, folder }: ChatRow, away?: AwayRow['away']): Row {
  const on = h.connected
  return {
    id: chatId(h.name, s.id),
    node: (sel, f) => {
      const pr = folder ? undefined : prOf(peekPrs(h.name, p.id)?.prs ?? [], w.branch, w.createdAt),
        trees = taskTrees(h, w),
        sum = mergedSum(trees)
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
            m={chatMark(h.name, s) ?? (s.back ? 'back' : undefined)}
            ask={askOf(s)}
            on={on}
            none={s.status === 'released' ? RELEASED_GLYPH : ' '}
            pre={`${mark(sel)} `}
            post=" "
          />
          <text
            fg={on && !away ? C.text : C.dim}
            flexGrow={1}
            wrapMode="none"
          >
            {isUnread(k) ? <b>{title}</b> : title}
          </text>
          {s.movedTo && (
            <text
              fg={C.dim}
              flexShrink={0}
            >
              {' '}
              {t('move.movedTo', { host: s.movedTo.host })}
            </text>
          )}
          {folder || sum ? null : (
            <text
              fg={C.dim}
              flexShrink={0}
              wrapMode="none"
            >
              {' '}
              {cut(trees[0]?.w.branch ?? w.branch ?? wsLabel(w), 16)}
            </text>
          )}
          {gear([s])}
          {sum ? <Merged x={sum} /> : null}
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
            {away?.until !== undefined ? untilText(away.until) : ago(Date.now() - at)}
          </text>
        </box>
      )
    },
  }
}
// A task's row: how many of its PRs are merged.
const Merged = ({ x }: { x: NonNullable<ReturnType<typeof mergedSum>> }) => (
  <text
    fg={C[x.role]}
    flexShrink={0}
    wrapMode="none"
  >
    {' '}
    {x.text}
  </text>
)
// A chats-layout project with none: a note under it (n starts one).
const noChats = (p: Project): Row => ({
  node: () => (
    <TextLine
      key={`${p.id}/none`}
      fg={C.dim}
    >
      {`    ${t('side.noChats')} · n ${t('side.newChatBtn')}`}
    </TextLine>
  ),
})

// A workspace row: its chats' mark, label (bold while unread), and at its end the PR (an archived one: its project,
// or the host it moved to), setup failed, scripts running, unread count, age.
// repo: a task's repository, by its folder, set under the task.
function wsRow(h: HostState, p: Project, w: Workspace, repo?: TaskRepo): Row {
  const on = h.connected
  return {
    id: `w:${h.name}/${w.id}`,
    node: (sel, f) => {
      const ss = h.sessions.filter((s) => s.workspace.id === w.id)
      const { mark: m, unread, ask } = marksOf([{ host: h.name, sessions: ss }])
      const pr = prOf(peekPrs(h.name, p.id)?.prs ?? [], w.branch, w.createdAt),
        sum = mergedSum(taskTrees(h, w))
      const label = repo?.path ?? wsLabel(w),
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
            m={m ?? (ss.some((s) => s.back) ? 'back' : undefined)}
            ask={ask}
            on={on}
            none={ss.length ? ' ' : '·'}
            pre={`${mark(sel)} ${repo ? '  ' : ''}`}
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
          ) : sum ? (
            <Merged x={sum} />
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
