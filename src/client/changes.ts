// The changes view's files, shared by the TUI and the app: workspace.diff's patch cut into files, each with its
// status, name and dir, +/- and its own patch; a folder tree over them; when the diff on screen is stale.
import { t } from '../i18n/index.ts'
import type { DiffCommit, DiffStat, Session, SessionId } from '../protocol.ts'
import { state } from './store.ts'
import type { Client } from './types.ts'

type FileStatus = 'A' | 'M' | 'D' | 'R'
export interface ChangedFile {
  path: string
  name: string // the last part of path
  dir: string // the rest, "" at the root
  status: FileStatus
  prev?: string // a rename's old path
  added: number
  removed: number
  patch: string // this file's part of the patch, from its "diff --git" line
  hunks: number // 0: binary, a pure rename, a mode change, or cut
  revertable?: boolean
  cut?: boolean // too large: hostd sent its header alone
}

// A changes view's pick (the app's chip, the TUI's [ ]): "" the whole branch, "b:<branch>" it vs that base, "u"
// what is not committed, "c:<sha>" one commit, "t:<n>" the chat's turn n, "p:<n>" merged PR n's own changes; as
// workspace.diff params.
// Why a file shows no hunks: renamed from, too large, a pure rename, else binary ("" when it has hunks).
export const fileNote = (f: ChangedFile) =>
  f.hunks
    ? ''
    : `${f.prev ? `${t('diff.renamedFrom', { name: f.prev })}: ` : ''}${f.cut ? t('diff.tooLarge') : f.status === 'R' ? t('diff.noContent') : t('diff.binary')}`
export const diffParams = (pick: string, chat?: SessionId) =>
  pick.startsWith('b:')
    ? { base: pick.slice(2) }
    : pick === 'u'
      ? { uncommitted: true as const }
      : pick.startsWith('c:')
        ? { commit: pick.slice(2) }
        : pick.startsWith('p:')
          ? { pr: Number(pick.slice(2)) }
          : pick.startsWith('t:') && chat
            ? { sessionId: chat, turn: Number(pick.slice(2)) }
            : {}

// A chat switch drops a picked turn (it was that chat's) for the default pick; any other pick stays.
export const pickOnChatSwitch = (pick: string, def: string) => (pick.startsWith('t:') ? def : pick)

// The running turn whose files hostd names (Session.turnStat): the one a changes view can open, its key and hint live.
export const liveTurn = (s?: Session) => (s?.turnStat?.stat.length ? s.turnStat.turn : undefined)
// The picks a changes view offers, in order: a merged PR's own changes (def, client/prs/prs.ts defaultPick), the branch
// (branch: "" or one per base), what is not committed, the commits as hostd lists them, then the chat's turns: 1 to
// the last one ended, then the running one once Session.turnStat names it (hostd diffs it against its start
// checkpoint). A picked turn stays offered while its end is on its way (hostd drops turnStat before its turn_end). A
// picked commit that hostd does not list (past its 50, or none of base..HEAD: the PR tab's) stays offered too.
export function diffPicks(o: {
  def: string
  branch: string[]
  commits: DiffCommit[]
  lastEnded: number
  running?: number
  pick: string
  task?: boolean // a task's chat: its turns alone (the branches and commits are its repositories')
}) {
  const running = o.running ?? (o.pick.startsWith('t:') ? Number(o.pick.slice(2)) : undefined)
  const commits = o.commits.map((c) => `c:${c.sha}`)
  if (o.pick.startsWith('c:') && !commits.includes(o.pick)) commits.push(o.pick)
  const turns = [
    ...Array.from({ length: o.lastEnded }, (_, i) => `t:${i + 1}`),
    ...(running !== undefined && running > o.lastEnded ? [`t:${running}`] : []),
  ]
  return o.task ? turns : [...(o.def ? [o.def] : []), ...o.branch, 'u', ...commits, ...turns]
}

// hostd takes the patch and the numstat from one git diff, so stat[i] is the patch's file i (its paths unquoted).
export function changedFiles(patch: string, stat: DiffStat[]): ChangedFile[] {
  return patch
    .split(/^(?=diff --git )/m)
    .filter((p) => p.startsWith('diff --git '))
    .map((p, i) => {
      const s = stat[i],
        at = p.search(/^@@/m),
        head = at < 0 ? p : p.slice(0, at)
      const status: FileStatus = /^new file mode/m.test(head)
        ? 'A'
        : /^deleted file mode/m.test(head)
          ? 'D'
          : /^rename from /m.test(head)
            ? 'R'
            : 'M'
      const path = s?.path ?? p.match(/^diff --git a\/.+ b\/(.+)$/m)?.[1] ?? '?'
      const prev = s?.from ?? head.match(/^rename from (.+)$/m)?.[1]
      const lines = p.split('\n').filter((l) => !/^(\+\+\+|---) /.test(l))
      const cut = path.lastIndexOf('/')
      return {
        path,
        name: path.slice(cut + 1),
        dir: cut < 0 ? '' : path.slice(0, cut),
        status,
        ...(prev !== undefined && { prev }),
        added: s?.added ?? lines.filter((l) => l[0] === '+').length,
        removed: s?.removed ?? lines.filter((l) => l[0] === '-').length,
        patch: p,
        hunks: p.match(/^@@/gm)?.length ?? 0,
        ...(s?.revertable && { revertable: true }),
        ...(s?.cut && { cut: true }),
      }
    })
}

// The files as a folder tree: a folder's subfolders, then its files, by name; a folder holding only one folder is
// shown with it as one row ("src/app"). i: the file's index in files; path: the folder's whole path.
type TreeRow = { kind: 'dir'; name: string; path: string; depth: number } | { kind: 'file'; i: number; depth: number }
interface Node {
  dirs: Map<string, Node>
  files: number[]
}
export function changeTree(files: ChangedFile[]): TreeRow[] {
  const root: Node = { dirs: new Map(), files: [] }
  files.forEach((f, i) => {
    let n = root
    for (const part of f.dir ? f.dir.split('/') : [])
      n = n.dirs.get(part) ?? (n.dirs.set(part, { dirs: new Map(), files: [] }), n.dirs.get(part)!)
    n.files.push(i)
  })
  const out: TreeRow[] = []
  const walk = (n: Node, depth: number, at: string) => {
    for (const [name, d] of [...n.dirs].sort(([a], [b]) => a.localeCompare(b))) {
      let label = name,
        c = d
      while (!c.files.length && c.dirs.size === 1) {
        const [next, cc] = [...c.dirs][0]!
        ;((label += `/${next}`), (c = cc))
      }
      out.push({ kind: 'dir', name: label, path: at + label, depth })
      walk(c, depth + 1, `${at}${label}/`)
    }
    for (const i of [...n.files].sort((a, b) => files[a]!.name.localeCompare(files[b]!.name)))
      out.push({ kind: 'file', i, depth })
  }
  walk(root, 0, '')
  return out
}

// The files' order on screen: as git lists them, or the tree's.
export const fileOrder = (files: ChangedFile[], tree: boolean) =>
  tree ? changeTree(files).flatMap((r) => (r.kind === 'file' ? [r.i] : [])) : files.map((_, i) => i)

// A diff on screen goes stale as the workspace's chats work: any tool result there (an edit, a write, or a command
// that wrote) calls stale, at most once per wait. Not a turn's end: its edits came as tool results (and the app's tick
// moves on it already).
// ponytail: every tool result, not only edits; a read costs one git diff a second at most.
export function watchEdits(client: Client, host: string, ws: string, stale: () => void, wait = 1000) {
  let timer: ReturnType<typeof setTimeout> | undefined
  const off = client.on((u) => {
    if (u.type !== 'event' || u.host !== host || u.event.type !== 'tool_result') return
    const s = state.hosts.find((h) => h.name === host)?.sessions.find((x) => x.id === u.event.session)
    if (s?.workspace.id === ws) timer ??= setTimeout(() => ((timer = undefined), stale()), wait)
  })
  return () => (off(), clearTimeout(timer))
}
