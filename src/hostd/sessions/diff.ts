// Workspace.diff, workspace.diff, workspace.log and workspace.revert.
import { lstatSync, rmSync } from 'node:fs'
import { join, relative } from 'node:path'

import { mergedPr } from '../../forges/gh.ts'
import type { Lifetime } from '../../lib/lifetime.ts'
import { errorHead } from '../../lib/redact.ts'
import { Duration } from '../../lib/time.ts'
import {
  checkBranch,
  checkpoint,
  commitsOf,
  diffCommit,
  diffRange,
  diffRefs,
  diffSize,
  diffWorking,
  git,
  statWorking,
  hasRef,
  head,
  logOf,
  pastBase,
  symRef,
  tryGit,
  unpushed,
} from '../../node/git.ts'
import {
  HostError,
  type Params,
  type Result,
  type Workspace,
  type DiffAt,
  type DiffStat,
  type LogTurn,
  type SessionId,
  type WorkspaceId,
} from '../../protocol.ts'
import { treePath } from '../path.ts'
import { MAX_READ } from './files.ts'
import { ref } from './live.ts'
import type { Ctx, Deps } from './sessions.ts'

// Workspace.diff is taken this long after an ask for it; asks meanwhile ride along (a burst of turn ends: one look).
// sweepMs: every live workspace is looked at again this often, for edits and commits made outside a chat. Mutable for
// tests; read at start.
// ponytail: a sweep runs git status in each live worktree and snapshots a changed one (git add -A to a temp index);
// watch it on hosts with many big trees.
export const diffLimits = { delayMs: 2_000, sweepMs: 2 * Duration.Minute }
// origin: the project remote's copy (settings.remote), whatever its name.
export type Base = { name: string; local: string | null; origin: string | null }

export function createDiff(cx: Deps, mods: () => Ctx) {
  const { db, home, settings, must, redact, broadcast } = cx
  // A workspace's base branch and its full refs that exist here (a tag named like it would win a short name): its
  // baseBranch; else (null, or gone) the repo's default: origin/HEAD's, else main or master, else the project path's.
  async function baseOf(w: Workspace): Promise<Base | null> {
    const o = settings.remote(w.projectId)
    const [def, here] = await Promise.all([
      symRef(w.dir, `refs/remotes/${o}/HEAD`).then((r) => r?.slice(`refs/remotes/${o}/`.length)),
      mods().checkedOut(w.repoPath),
    ])
    const names = [w.baseBranch, def, 'main', 'master', here].filter((n): n is string => !!n)
    const ref = async (r: string) => ((await hasRef(w.dir, r)) ? r : null)
    for (const name of names) {
      const local = await ref(`refs/heads/${name}`),
        origin = await ref(`refs/remotes/${o}/${name}`)
      if (local || origin) return { name, local, origin }
    }
    return null
  }
  // A workspace's own base (protocol.ts workspace.diff), never stored: where HEAD (on branch b, else detached) left its
  // base branch, the nearer of its local and origin copies (a local main's unpushed commits are not the workspace's);
  // null on the base branch itself or outside git.
  async function ownBase(w: Workspace, b?: string | null, base?: Base | null) {
    ;[b, base] = await Promise.all([
      b === undefined ? mods().checkedOut(w.dir) : b,
      base === undefined ? baseOf(w) : base,
    ])
    if (!base || b === base.name) return null
    return tryGit(w.dir, ['merge-base', 'HEAD', ...[base.local, base.origin].filter((r) => r !== null)])
  }

  // workspace.diff's base: a branch is where HEAD left it (origin's copy first: what its PR shows), else the own base.
  // own: ownBase(w) when the caller has it already.
  async function diffBase(w: Workspace, base: unknown, own?: string | null) {
    if (base === undefined) return (own === undefined ? await ownBase(w) : own) ?? head(w.dir)
    const b = await checkBranch(w.repoPath, base)
    const o = settings.remote(w.projectId)
    for (const r of [`refs/remotes/${o}/${b}`, `refs/heads/${b}`]) {
      if (await hasRef(w.dir, r)) {
        const mb = await tryGit(w.dir, ['merge-base', 'HEAD', r])
        if (mb) return mb
      }
    }
    throw new Error(`no branch ${b} here or on ${o}`)
  }

  // Workspace.diff: workspace.diff's default view in lines, one workspace at a time (one git snapshot + numstat each).
  // id -> asked by the sweep alone: an ask from anywhere else looks whatever the sweep's state says.
  const diffAsked = new Map<string, boolean>()
  let diffs = Promise.resolve()
  function queueDiff(id: WorkspaceId, sweep = false) {
    if (!sweep) for (const t of db.treesOf(id)) queueDiff(t.id) // a task's turn edits its worktrees
    if (diffAsked.has(id)) {
      if (!sweep) diffAsked.set(id, false)
      return
    }
    diffAsked.set(id, sweep)
    setTimeout(() => {
      const s = diffAsked.get(id)
      diffAsked.delete(id)
      // Checked when its turn comes, not when queued: stopAll waits for the chain, and the DB closes after it.
      diffs = diffs.then(() => (cx.down ? undefined : lookDiff(id, s))).catch(() => {})
    }, diffLimits.delayMs).unref()
  }
  // What a look reads, in two gits instead of its ten: HEAD and the branch, each changed or untracked path with its
  // lstat (a second edit of a dirty file changes no status line), and the refs baseOf picks from (a fetch moves the
  // merge-base; %(worktreepath) is the main checkout's branch). null: look anyway.
  async function stateOf(w: Workspace) {
    const o = settings.remote(w.projectId)
    const [st, refs] = await Promise.all([
      git(
        w.dir,
        ['status', '-z', '--porcelain=v2', '--branch', '--untracked-files=all'],
        { GIT_OPTIONAL_LOCKS: '0' }, // never writes the index under an agent
      ).catch(() => null),
      tryGit(w.dir, [
        'for-each-ref',
        '--format=%(refname)%00%(objectname)%00%(symref)%00%(worktreepath)',
        'refs/heads',
        `refs/remotes/${o}`,
      ]),
    ])
    if (st === null || refs === null) return null
    const files: string[] = []
    const recs = st.split('\0')
    for (let i = 0; i < recs.length; i++) {
      const r = recs[i]!
      // "1 XY sub mH mI mW hH hI path", "2 … Xscore path" then its old path, "u … h3 path", "? path"
      const cut = ({ '1': 8, '2': 9, u: 10, '?': 1 } as Record<string, number>)[r[0] ?? '']
      if (cut === undefined) continue
      if (r[0] === '2') i++
      try {
        const s = lstatSync(join(w.dir, r.split(' ').slice(cut).join(' ')))
        files.push(`${s.mtimeMs} ${s.ctimeMs} ${s.size}`)
      } catch {
        if (r[0] === '?' || (r[2] !== 'D' && r[3] !== 'D')) return null // a dir below the repo's root: paths are the root's
        files.push('-')
      }
    }
    const rows = refs.split('\n').map((l) => l.split('\0'))
    const originHead = `refs/remotes/${o}/HEAD`
    const def = rows.find((r) => r[0] === originHead)?.[2]?.slice(`refs/remotes/${o}/`.length)
    const here = rows.find((r) => r[3] === w.repoPath)?.[0]?.replace(/^refs\/heads\//, '')
    const names = [w.baseBranch, def, 'main', 'master', here]
    // the main checkout detached, or its path spelled otherwise: every ref counts
    const kept =
      here === undefined
        ? rows
        : rows.filter(
            (r) =>
              r[0] === originHead || names.some((n) => r[0] === `refs/heads/${n}` || r[0] === `refs/remotes/${o}/${n}`),
          )
    return JSON.stringify([w.dir, w.branch, w.baseBranch, o, st, files, kept])
  }
  // The last state a look saw, per workspace: the sweep skips a look while it holds.
  const looked = new Map<WorkspaceId, string>()
  async function lookDiff(id: WorkspaceId, sweep = false) {
    const w = db.workspace(id)
    if (!w || w.archivedAt) return void looked.delete(id)
    mods().holdsHome(w) // its snapshot would take duckdock's own files into the repo
    const state = sweep ? await stateOf(w) : null
    if (state !== null && looked.get(id) === state) return
    looked.delete(id)
    const b = await mods().checkedOut(w.dir)
    mods().syncBranch(w, b)
    const own = await ownBase(w, b),
      base = own ?? (await head(w.dir))
    const size = base ? await diffSize(w.dir, base, join(home, 'tmp')) : undefined
    if (size === null) return // mid merge/rebase: the last one stays
    const d = size && {
      ...size,
      ahead: own ? Number((await tryGit(w.dir, ['rev-list', '--count', `${own}..HEAD`])) ?? 0) : 0,
    }
    if (state !== null) looked.set(id, state) // taken before the look: a change during it shows next sweep
    const now = db.workspace(id)
    if (!now || now.archivedAt || JSON.stringify(now.diff) === JSON.stringify(d)) return
    db.setDiff(id, d ?? null)
    mods().wsChanged(id)
  }

  const NOT_TRACKED = (x: string) => `${x} is not tracked by git; only tracked files can be reverted`

  // Why each path can't go back to base through git restore, or null. Anything on disk at the path must be in the
  // index (an untracked or ignored file there would be overwritten, and no checkpoint holds it); with nothing on
  // disk, the index or the base must have it. Never a directory or submodule on either side, and every parent must
  // be a real directory or absent (restore unlinks a file or link in the way to mkdir). These lstats and the restore
  // are not atomic against writers outside hostd's lock (a user's own shell); git's verify_path refuses .git
  // aliases too, the check here is defence in depth.
  async function revertBlock(dir: string, base: string, paths: string[]) {
    const out = new Map<string, string | null>()
    const ok = paths.filter((x) =>
      treePath(x) ? true : (out.set(x, 'path must be relative to the workspace, outside .git'), false),
    )
    const inBase = new Map<string, string>(),
      inIndex = new Map<string, string>() // path -> object type / mode
    for (let i = 0; i < ok.length; i += 200) {
      const specs = ok.slice(i, i + 200).map((x) => `:(literal)${x}`)
      // "<mode> <type> <object>\t<path>" and "<mode> <object> <stage>\t<path>": exact paths only (a directory is
      // one tree entry, unrecursed; -t keeps it when a path under it is asked too; a case alias does not match).
      const [tree, index] = await Promise.all([
        git(dir, ['ls-tree', '-t', '-z', base, '--', ...specs]),
        git(dir, ['ls-files', '-z', '-s', '--', ...specs]),
      ])
      for (const l of tree.split('\0')) if (l) inBase.set(l.slice(l.indexOf('\t') + 1), l.split(' ')[1]!)
      for (const l of index.split('\0')) if (l) inIndex.set(l.slice(l.indexOf('\t') + 1), l.split(' ')[0]!)
    }
    for (const x of ok) {
      const b = inBase.get(x),
        m = inIndex.get(x)
      let st: ReturnType<typeof lstatSync> | null = null
      try {
        st = lstatSync(join(dir, x))
      } catch {}
      const parts = x.split('/')
      const blocked = parts
        .slice(1)
        .map((_, i) => parts.slice(0, i + 1).join('/'))
        .find((pre) => {
          try {
            return !lstatSync(join(dir, pre)).isDirectory()
          } catch {
            return false
          }
        })
      out.set(
        x,
        blocked
          ? `${blocked} is a file or link here; move it first`
          : b === 'commit' || m === '160000'
            ? "submodules can't be reverted here; use git inside the submodule"
            : st?.isDirectory()
              ? `${x} is a directory here; revert its files one by one`
              : b && b !== 'blob'
                ? `${x} is a directory at the base; revert its files one by one`
                : st && m === undefined
                  ? NOT_TRACKED(x)
                  : !st && m === undefined && !b
                    ? NOT_TRACKED(x)
                    : null,
      )
    }
    return out
  }
  const diffAt = async (dir: string, base: string): Promise<DiffAt> => {
    const [h, branch] = await Promise.all([head(dir), mods().checkedOut(dir)])
    return { base, head: h, branch }
  }

  // A branch view: the diff, what it was taken against, and per file whether workspace.revert takes it.
  async function branchDiff(dir: string, base: string | null) {
    const [at, d] = await Promise.all([base ? diffAt(dir, base) : null, diffWorking(dir, base, join(home, 'tmp'))])
    if (!at) return d
    const why = await revertBlock(
      dir,
      at.base,
      d.stat.flatMap((x) => (x.from ? [x.path, x.from] : [x.path])),
    )
    return {
      ...d,
      at,
      stat: d.stat.map((x) => ({ ...x, revertable: !why.get(x.path) && (!x.from || !why.get(x.from)) })),
    }
  }

  // A chat's turn n: its own edits, without what a rebase or merge onto its moved base brought in (node/git.ts diffRefs).
  // Its running turn (no end checkpoint yet): its start against the working tree, what it changed so far, less the same.
  // A task's: its repositories' one after another, no sides (each tree is another repository's).
  async function turnDiff(w: Workspace, id: SessionId, n: number): Promise<Awaited<ReturnType<typeof diffRefs>>> {
    if (w.mode !== 'task') return treeTurn(w, id, n)
    const all = await Promise.all(partsOf(w).map((x) => treeTurn(x.w, id, n, x.at)))
    return { patch: all.map((d) => d.patch).join(''), stat: all.flatMap((d) => d.stat) }
  }
  async function treeTurn(w: Workspace, id: SessionId, n: number, at?: string) {
    const from = await runningFrom(w, id, n)
    if (from) return diffWorking(w.dir, from, join(home, 'tmp'), at)
    return diffRefs(w.dir, ref(id, n, 'start'), ref(id, n, 'end'), () => baseRefs(w), at)
  }
  // The base branch's refs, whose moves a turn's diff leaves out; none on the base branch itself: what a turn merges there is
  // its work, pushed or not, and a pull's files count too.
  async function baseRefs(w: Workspace) {
    const [b, base] = await Promise.all([mods().checkedOut(w.dir), baseOf(w)])
    return base && b !== base.name ? [base.local, base.origin].filter((r) => r !== null) : []
  }
  // The trees a chat of w edits: a task's repositories, each path under its folder there (at), else w itself.
  const partsOf = (w: Workspace) =>
    w.mode === 'task' ? db.treesOf(w.id).map((x) => ({ w: x, at: `${relative(w.dir, x.dir)}/` })) : [{ w, at: '' }]
  // A checkpoint of each; null: none was taken.
  async function checkpointAll(w: Workspace, name: string) {
    const all = await Promise.all(partsOf(w).map((x) => checkpoint(x.w.dir, name, join(home, 'tmp'))))
    return all.find((c) => c) ?? null
  }
  // What running turn n's files are diffed against (node/git.ts pastBase); null: n is not the chat's running turn, as its live
  // chat says (a cut turn is none), or its start checkpoint was not taken.
  async function runningFrom(w: Workspace, id: SessionId, n: number) {
    const start = `refs/duckdock-checkpoints/${ref(id, n, 'start')}`
    if (mods().runningTurn(id) !== n || !(await hasRef(w.dir, start))) return null
    return pastBase(w.dir, start, await head(w.dir), () => baseRefs(w))
  }

  // Session.turnStat: the running turn's files so far, read again 2 s after an edit or a shell call of the agent's (one
  // read at a time, in the workspaces' chain); its end drops it, the turn's own diffstat then on its turn_end.
  // ponytail: a background shell's later writes show at the next call or the turn's end; a watcher, if that falls short.
  const live = new Map<SessionId, { turn: number; stat: DiffStat[] }>()
  const liveAsked = new Map<SessionId, number>()
  function turnEdited(id: SessionId, n: number) {
    if (liveAsked.has(id)) return
    liveAsked.set(id, n)
    setTimeout(() => {
      liveAsked.delete(id)
      diffs = diffs
        .then(async () => {
          if (cx.down || !db.has(id)) return
          const w = must(id).workspace
          const all = await Promise.all(
            partsOf(w).map(async (x) => {
              const from = await runningFrom(x.w, id, n)
              return from
                ? (await statWorking(x.w.dir, from, join(home, 'tmp')))?.map((f) => ({ ...f, path: x.at + f.path }))
                : undefined
            }),
          )
          const stat = all.some((x) => x) && all.flatMap((x) => x ?? [])
          // the turn may have ended during the read: its numbers never reach the next one
          if (
            !stat
            || mods().runningTurn(id) !== n
            || JSON.stringify(live.get(id)) === JSON.stringify({ turn: n, stat })
          )
            return
          live.set(id, { turn: n, stat })
          broadcast('session', must(id))
        })
        .catch(() => {})
    }, diffLimits.delayMs).unref()
  }
  const turnEnded = (id: SessionId) => void (live.delete(id), liveAsked.delete(id))
  const turnStatOf = (id: SessionId) => live.get(id)

  // how many commits are listed: the branch's own, else the last of the base branch itself
  const listed = (own: string | null) => (own ? 50 : 20)

  // The turns of the chats that edit w, each with its span and the lines it changed there. Not a turn with no diff to
  // open: one that a fork copied from its source, or one cut with no end (a restart of hostd). A reviewer's and an aside's only read.
  function turnsOf(w: Workspace) {
    const task = w.parent ? db.workspace(w.parent) : null,
      at = task ? `${relative(task.dir, w.dir)}/` : ''
    return mods()
      .chatsIn(task?.id ?? w.id)
      .filter((s) => !s.reviewOf && !s.readOnly)
      .flatMap((s) => {
        const starts = db.eventsOf(s.id, 'turn_start'),
          ends = new Map(db.eventsOf(s.id, 'turn_end').map((e) => [e.turn, e])),
          said = db.eventsOf(s.id, 'user'),
          now = mods().runningTurn(s.id),
          copied = db.lastEvent(s.id, 'forked')?.seq ?? 0
        return starts.flatMap((e, i) => {
          const end = ends.get(e.turn),
            running = !end && now === e.turn
          if (e.seq <= copied || (!end && !running)) return []
          const files = (end?.diffstat ?? (running ? turnStatOf(s.id)?.stat : undefined) ?? []).filter((f) =>
            f.path.startsWith(at),
          )
          // its message comes just before it; a turn the agent began itself has none
          const text = said.findLast((u) => u.seq < e.seq && u.seq > (starts[i - 1]?.seq ?? 0))?.text ?? ''
          return {
            files: files.length,
            until: end?.ts ?? Infinity,
            row: {
              session: s.id,
              turn: e.turn,
              at: e.ts,
              text: text.trim().split('\n')[0]!.slice(0, 200),
              added: files.reduce((n, f) => n + f.added, 0),
              removed: files.reduce((n, f) => n + f.removed, 0),
              ...(running && { running }),
            } satisfies LogTurn,
          }
        })
      })
      .sort((a, b) => b.row.at - a.row.at)
  }

  // The turn that wrote a commit: the one at work then. Of several chats at work, the one that ran a git commit then.
  function writerOf(turns: ReturnType<typeof turnsOf>, wrote: number) {
    // git keeps whole seconds
    const then = turns.filter((x) => wrote + 999 >= x.row.at && wrote <= x.until)
    if (then.length < 2) return then[0]?.row
    const ran = then.filter(({ row }) =>
      db
        .eventsOf(row.session, 'tool_call')
        .some((e) => e.ts >= row.at && e.ts <= wrote + 999 && /\bgit\b.*\bcommit\b/s.test(JSON.stringify(e.input))),
    )
    return ran.length === 1 ? ran[0]!.row : undefined
  }

  async function workspaceLog(p: Params<'workspace.log'>): Promise<Result<'workspace.log'>> {
    const w = mods().mustWs(p.id)
    mods().holdsHome(w)
    const dir = mods().dirOf(w),
      own = await ownBase(w)
    const [log, local] = await Promise.all([logOf(dir, own, listed(own)), unpushed(dir, settings.remote(w.projectId))])
    const turns = turnsOf(w),
      made = new Set<LogTurn>()
    const commits = log.map(({ sha, subject, wrote }) => {
      const by = writerOf(turns, wrote)
      if (by) made.add(by)
      return {
        sha,
        subject,
        at: wrote,
        ...(local?.has(sha) && { unpushed: true as const }),
        ...(by && { turn: { session: by.session, turn: by.turn } }),
      }
    })
    const shown = turns.filter((x) => x.files || made.has(x.row)).map((x) => x.row)
    // a commit's turn is never cut
    return { commits, turns: shown.filter((x, i) => i < 50 || made.has(x)) }
  }

  async function workspaceDiff(p: Params<'workspace.diff'>): Promise<Result<'workspace.diff'>> {
    const w = mods().mustWs(p.id)
    mods().holdsHome(w)
    if ([p.base, p.commit, p.uncommitted, p.turn, p.pr].filter((x) => x !== undefined).length > 1)
      throw new Error('one of base, commit, uncommitted, turn and pr at most')
    if (p.sessionId !== undefined && must(p.sessionId).workspace.id !== w.id)
      throw new Error(`session ${p.sessionId} is not in workspace ${w.id}`)
    const dir = mods().dirOf(w)
    if (w.mode === 'task' && p.turn !== undefined && p.sessionId)
      return { ...(await turnDiff(w, p.sessionId, p.turn)), commits: [] }
    const own = await ownBase(w)
    const commitsP = commitsOf(dir, own, listed(own)) // never rejects (tryGit); runs alongside the diff
    if (p.uncommitted !== undefined) {
      return { ...(await diffWorking(dir, await head(dir), join(home, 'tmp'))), commits: await commitsP }
    }
    if (p.commit !== undefined) {
      const c = /^[0-9a-f]{4,64}$/.test(p.commit)
        ? await tryGit(dir, ['rev-parse', '-q', '--verify', `${p.commit}^{commit}`])
        : null
      if (!c || (await tryGit(dir, ['merge-base', '--is-ancestor', c, 'HEAD'])) === null)
        throw new Error(`no commit ${JSON.stringify(p.commit)} on this branch`)
      return { ...(await diffCommit(dir, c)), commits: await commitsP }
    }
    if (p.pr !== undefined) {
      const h = settings.hostEnv()
      const { f, cx } = settings.forge(w.projectId, w.repoPath, h.env)
      const m = await mergedPr(f, cx, p.pr, settings.remote(w.projectId)).catch((e: Error) => {
        throw new Error(errorHead(e, (x) => redact(x, h.secrets)))
      })
      const from = await tryGit(dir, ['merge-base', m.head, `${m.merge}^1`])
      if (!from) throw new Error(`PR #${p.pr}: its head and merge commit share no history here`)
      return { ...(await diffRange(dir, from, m.head)), commits: await commitsP }
    }
    if (p.turn === undefined)
      return { ...(await branchDiff(dir, await diffBase(w, p.base, own))), commits: await commitsP }
    if (!p.sessionId) throw new Error(`a turn diff needs a session of workspace ${w.id}`)
    return {
      ...(await turnDiff(w, p.sessionId, p.turn)),
      commits: await commitsP,
    }
  }

  // Started by createSessions once the startup cleanup ran.
  const diffSweep = (life: Lifetime) =>
    life.every(
      diffLimits.sweepMs,
      () => {
        for (const w of db.workspaces()) if (!w.archivedAt) queueDiff(w.id, true)
      },
      { unref: true, name: 'timer diffs' },
    )

  const api = {
    workspaceDiff,
    workspaceLog,
    // Only through git restore from the base: it writes or (no-overlay) removes the path and never goes through a
    // symlinked parent. git rm does (2.56 unlinks through a parent swapped for a link), so it is not used. What it
    // may take: revertBlock. The repo's own git filter drivers run in the checkpoint and the restore whatever the
    // project's trust in duckdock (they come from its git config), as they do for any git command there.
    workspaceRevert(p: Params<'workspace.revert'>) {
      if (!treePath(p.path) || (p.from !== undefined && !treePath(p.from)))
        throw new Error('path must be relative to the workspace, outside .git')
      const paths = [...new Set([p.path, p.from ?? p.path])],
        at = p.at
      return mods().serial(p.id, async () => {
        const w = mods().opWs(p.id, true)
        if (w.archivedAt) throw new Error(`workspace ${w.name} is archived; restore it first`)
        const dir = mods().dirOf(w)
        mods().holdsHome(w)
        const why = mods().busyWhy(w.id)
        if (why) throw new HostError('busy', why)
        // Reads that don't depend on each other run together (each is a git spawn); their errors keep this order.
        const busy = mods().notBusy(dir, w.dir),
          baseP = diffBase(w, p.base)
        baseP.catch(() => {})
        await busy
        const base = await baseP
        if (!base) throw new Error(`workspace ${w.name} has no base to revert to`)
        const [now, blocks] = await Promise.all([diffAt(dir, base), revertBlock(dir, base, paths)])
        if (now.base !== at.base || now.head !== at.head || now.branch !== at.branch)
          throw new Error('the changes list is out of date; refresh')
        const no = paths.map((x) => blocks.get(x)).find(Boolean)
        if (no) throw new Error(no)
        const name = `revert-${w.id}-${Date.now()}`,
          specs = paths.map((x) => `:(literal)${x}`)
        const [cp, ls] = await Promise.all([
          checkpoint(dir, name, join(home, 'tmp')),
          git(dir, ['ls-files', '-z', '-s', '--', ...specs]),
        ])
        if (!cp) throw new Error('could not save a checkpoint first; nothing reverted')
        const staged = ls.split('\0').filter(Boolean)
        try {
          await git(dir, ['restore', `--source=${base}`, '--staged', '--worktree', '--', ...specs])
        } catch (e) {
          // A restore that fails midway (a filter erroring) can leave one path gone and the other not back: put
          // both back as they were, files from the checkpoint and index entries as listed just before.
          const err = (e instanceof Error ? e.message : String(e)).trimEnd()
          try {
            const inCp = new Set(
              (await git(dir, ['ls-tree', '-z', '--name-only', cp, '--', ...specs])).split('\0').filter(Boolean),
            )
            if (inCp.size)
              await git(dir, [
                'restore',
                `--source=${cp}`,
                '--worktree',
                '--',
                ...[...inCp].map((x) => `:(literal)${x}`),
              ])
            for (const x of paths) if (!inCp.has(x)) rmSync(join(dir, x), { force: true })
            for (const x of paths) await git(dir, ['update-index', '--force-remove', '--', x])
            for (const l of staged) {
              const [mode, sha] = l.split(' ')
              await git(dir, ['update-index', '--add', '--cacheinfo', `${mode},${sha},${l.slice(l.indexOf('\t') + 1)}`])
            }
          } catch (e2) {
            throw new Error(
              `${err}; putting ${paths.join(' and ')} back failed too (${e2 instanceof Error ? e2.message : e2}): they are in refs/duckdock-checkpoints/${name}`,
            )
          }
          throw new Error(`${err}; nothing reverted`)
        }
        queueDiff(w.id)
        return {}
      })
    },
    // A file of a diff's side, whole (protocol.ts workspace.blob): the lines around a change. The tree is one that
    // workspace.diff named; the path is checked as workspace.revert's, so no .git and nothing outside.
    async workspaceBlob(p: Params<'workspace.blob'>): Promise<Result<'workspace.blob'>> {
      if (!treePath(p.path)) throw new Error('path must be relative to the workspace, outside .git')
      const w = mods().mustWs(p.id)
      mods().holdsHome(w)
      const dir = mods().dirOf(w),
        spec = `${p.tree}:${p.path}`
      if ((await tryGit(dir, ['cat-file', '-t', spec])) !== 'blob')
        throw new Error(`no file ${p.path} in ${p.tree.slice(0, 7)}`)
      if (Number(await tryGit(dir, ['cat-file', '-s', spec])) > MAX_READ) return { text: null }
      // as the patch shows it: a textconv driver's text (a .docx as words), else the bytes
      const text = await git(dir, ['cat-file', '--textconv', spec])
      return { text: text.includes('\0') ? null : text }
    },
  }
  return {
    queueDiff,
    ownBase,
    baseOf,
    turnDiff,
    checkpointAll,
    partsOf,
    turnEdited,
    turnEnded,
    turnStatOf,
    workspaceDiff,
    diffSweep,
    diffsDone: () => diffs,
    api,
  }
}
