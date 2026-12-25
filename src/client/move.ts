// Moving a worktree workspace or a task to another host: export on the source, the blobs relayed chunk by chunk through
// this process, import on the target, then archive on the source (see workspace.export/import/archive in
// protocol.ts). Copying a chat to another host is the same without the archive (copyChat). Runs where the client
// runs (serve, the TUI); bundle bytes never cross the browser websocket.
import {
  type BlobInfo,
  isKind,
  MAX_MOVE_BYTES,
  type Method,
  type Params,
  type Result,
  type Session,
  type SessionId,
  type TaskMeta,
  type Workspace,
  type WorkspaceId,
  type ProjectId,
} from '../protocol.ts'

export type Call = <M extends Method>(host: string, method: M, params: Params<M>) => Promise<Result<M>>
export interface MoveOpts {
  workspace: WorkspaceId // on from
  project: ProjectId // on to
  task?: true // a task: project is a plain folder there with its repositories (landRepos)
  chats?: boolean // default true
  onDiverged?: 'overwrite' | 'rename'
}
// diverged: the target's branch has commits the moved one lacks; nothing changed. Retry with onDiverged.
// envDropped: chat env names left behind (literal values; ${secret:…} references go).
export type MoveResult = { workspace: Workspace; missingSecrets: string[]; envDropped: string[] } | { diverged: string }

const MiB = 1 << 20
const mib = (n: number) => (n / MiB).toFixed(1)
// serve runs this too: the UI store's msg would load the store with it
const msg = (e: unknown) => String((e as Error)?.message ?? e)

export const moveLimits = { landedMs: 30_000 }
const live = (call: Call, to: string) => call(to, 'workspace.list', {}).then((ws) => ws.filter((w) => !w.archivedAt))

// After a lost import reply: whether to shows a copy within landedMs (it may be mid-import, or reconnecting): a
// workspace live there now and not before (was) that came from x's, or is the one x came from (revived). Only a hint:
// any such copy counts, even one restored meanwhile, so the source is never archived on it. An unanswered or
// disconnected check is "not yet"; any other error from to is thrown.
async function landed(call: Call, to: string, x: { meta: TaskMeta }, was: Set<string>) {
  const end = Date.now() + moveLimits.landedMs,
    left = () => Math.max(0, end - Date.now())
  while (left()) {
    const p = live(call, to)
    p.catch(() => {}) // outlived by the deadline
    const ws = await Promise.race([p, Bun.sleep(left()).then(() => [])]).catch((e) => {
      if (isKind(e, 'disconnected')) return []
      throw e
    })
    if (
      ws.some(
        (w) => !was.has(w.id) && (w.movedFrom?.workspace === x.meta.workspace || w.id === x.meta.movedFrom?.workspace),
      )
    )
      return true
    await Bun.sleep(Math.min(1000, left()))
  }
  return false
}

// Each write waits for its reply before the next read: that is the backpressure.
export async function relay(
  call: Call,
  from: string,
  to: string,
  b: BlobInfo,
  what: string,
  log: (s: string) => void,
): Promise<BlobInfo> {
  let token: string | undefined
  let offset = 0
  for (let eof = false; !eof;) {
    const r = await call(from, 'blob.read', { token: b.token, offset })
    ;({ token } = await call(to, 'blob.write', { token, offset, data: r.data }))
    offset += (r.data.length / 4) * 3 - (r.data.endsWith('==') ? 2 : r.data.endsWith('=') ? 1 : 0)
    eof = r.eof
    if (b.size > MiB) log(`${what} ${mib(offset)}/${mib(b.size)} MiB`)
  }
  return { ...b, token: token! }
}

// How a workspace and a task differ in a move: their exports (bundles: x's), and what an import or an archive gets of x.
interface Kind<X> {
  exp: (full: { full?: true }) => Promise<X>
  bundles: (x: X) => BlobInfo[]
  imp: (x: X, bundles: BlobInfo[], chats: BlobInfo) => Promise<Workspace & { revived?: true }>
  branches: (x: X) => string[]
  expect: (x: X) => Pick<Params<'workspace.archive'>, 'expectTree' | 'expectHead' | 'expectTrees'>
}
// A move's and a copy's shared part: export on from (exp), relay the blobs, then imp on to. Once more with the whole
// history when to lacks the commits a bundle builds on (imp's error of kind bundle).
async function carry<X extends { chats: BlobInfo; meta: TaskMeta }, T>(
  call: Call,
  from: string,
  to: string,
  what: 'move' | 'copy',
  k: Pick<Kind<X>, 'exp' | 'bundles'> & { imp: (x: X, bundles: BlobInfo[], chats: BlobInfo) => Promise<T> },
  log: (s: string) => void,
) {
  const have = new Set((await call(to, 'secret.list', {})).map((s) => s.name))
  for (let full = false; ; full = true) {
    log(`exporting from ${from}…`)
    const x = await k.exp(full ? { full } : {})
    const missingSecrets = x.meta.secretNames.filter((n) => !have.has(n))
    if (missingSecrets.length) log(`missing on ${to}: ${missingSecrets.join(', ')}`)
    if (x.meta.envDropped.length) log(`env not carried: ${x.meta.envDropped.join(', ')}`)
    const size = [...k.bundles(x), x.chats].reduce((n, b) => n + b.size, 0)
    if (size > MAX_MOVE_BYTES)
      throw new Error(
        `the ${what} is ${mib(size)} MiB, over ${mib(MAX_MOVE_BYTES)} MiB${k.bundles(x).length ? `; push the branch, then retry the ${what}` : ''}`,
      )
    const bundles: BlobInfo[] = []
    for (const b of k.bundles(x)) bundles.push(await relay(call, from, to, b, 'bundle', log))
    const chats = await relay(call, from, to, x.chats, 'chats', log)
    log(`importing on ${to}…`)
    try {
      return { x, missingSecrets, w: await k.imp(x, bundles, chats) }
    } catch (e) {
      if (isKind(e, 'bundle') && !full) {
        log(`${to} lacks commits the bundle builds on; sending the whole history`)
        continue
      }
      throw e
    }
  }
}

export async function moveWorkspace(
  call: Call,
  from: string,
  to: string,
  o: MoveOpts,
  log: (s: string) => void = () => {},
): Promise<MoveResult> {
  if (from === to) throw new Error('the workspace is on that host already')
  const exp = { id: o.workspace, chats: o.chats ?? true },
    imp = { project: o.project, fromHost: from, ...(o.onDiverged && { onDiverged: o.onDiverged }) }
  const one: Kind<Result<'workspace.export'>> = {
    exp: (full) => call(from, 'workspace.export', { ...exp, ...full }),
    bundles: (x) => [x.bundle],
    imp: (x, [bundle], chats) => call(to, 'workspace.import', { ...imp, bundle: bundle!, chats, meta: x.meta }),
    branches: (x) => [x.meta.branch],
    expect: (x) => ({ expectTree: x.meta.tree, expectHead: x.meta.headSha }),
  }
  const task: Kind<Result<'workspace.exportTask'>> = {
    exp: (full) => call(from, 'workspace.exportTask', { ...exp, ...full }),
    bundles: (x) => x.trees.map((t) => t.bundle),
    imp: (x, bundles, chats) =>
      call(to, 'workspace.importTask', {
        ...imp,
        trees: x.trees.map((t, i) => ({ ...t, bundle: bundles[i]! })),
        chats,
        meta: x.meta,
      }),
    branches: (x) => [...new Set(x.trees.map((t) => t.branch))],
    expect: (x) => ({
      expectTrees: Object.fromEntries(x.trees.map((t) => [t.workspace, { tree: t.tree, head: t.headSha }])),
    }),
  }
  return o.task ? move(call, from, to, o, task, log) : move(call, from, to, o, one, log)
}
async function move<X extends { chats: BlobInfo; meta: TaskMeta }>(
  call: Call,
  from: string,
  to: string,
  o: MoveOpts,
  k: Kind<X>,
  log: (s: string) => void,
): Promise<MoveResult> {
  const { x, missingSecrets, w } = await carry(
    call,
    from,
    to,
    'move',
    {
      ...k,
      imp: async (x: X, bundles, chats) => {
        const was = new Set((await live(call, to)).map((w) => w.id))
        try {
          return await k.imp(x, bundles, chats)
        } catch (e) {
          if (isKind(e, 'diverged')) return { diverged: k.branches(x).join(', ') }
          if (!isKind(e, 'disconnected')) throw e
          // A lost reply may hide an import that happened, or is still running: the source stays, whatever to shows.
          const name = x.meta.label || x.meta.name
          if (await landed(call, to, x, was))
            throw new Error(`${to} now has a copy of ${name}; check it there, then archive it here`)
          throw new Error(
            `${to} did not show ${name} within ${moveLimits.landedMs / 1000} s; check ${to} before retrying`,
          )
        }
      },
    },
    log,
  )
  if ('diverged' in w) return w
  log(`archiving on ${from}…`)
  try {
    await call(from, 'workspace.archive', {
      id: o.workspace,
      ...k.expect(x),
      expectSeqs: x.meta.lastSeqs,
      movedTo: { host: to, workspace: w.id },
    })
  } catch (e) {
    // A lost reply may hide an archive that happened: keep both copies rather than guess.
    if (isKind(e, 'disconnected'))
      throw new Error(`moved to ${to}, but ${from} did not confirm archiving the original (${msg(e)}); check both`)
    // Refused (edited meanwhile, a chat went on): the source stays as it is and the copy goes, its branch back where
    // it was; a revived one is archived again (its branch stays: its saved work builds on it).
    await (
      w.revived
        ? call(to, 'workspace.archive', { id: w.id, force: true, movedTo: { host: from, workspace: o.workspace } })
        : call(to, 'workspace.remove', { id: w.id, undoImport: true, force: true })
    ).catch(() => {})
    throw new Error(`${from} kept the workspace: ${msg(e)}`)
  }
  return { workspace: w, missingSecrets, envDropped: x.meta.envDropped }
}

export interface MoveChatOpts {
  session: SessionId // on from, in its project's folder workspace
  project: ProjectId // on to
}
export type MoveChatResult = { session: Session; missingSecrets: string[]; envDropped: string[] }

// A chat of a folder workspace, with its subchats and without the folder's files, to another host's project. from
// archives it before anything is sent (session.export), so it cannot go on meanwhile; a move that fails restores it.
export async function moveChat(
  call: Call,
  from: string,
  to: string,
  o: MoveChatOpts,
  log: (s: string) => void = () => {},
): Promise<MoveChatResult> {
  if (from === to) throw new Error('the chat is on that host already')
  const old = (host: string) => (e: unknown) => {
    throw isKind(e, 'unknown_method') ? new Error(`duckdock on ${host} is too old for this move; update it`) : e
  }
  let archived = false,
    lost = false
  try {
    const { x, missingSecrets, w } = await carry(
      call,
      from,
      to,
      'move',
      {
        exp: async () => {
          const x = await call(from, 'session.export', { session: o.session, to }).catch((e) => {
            if (isKind(e, 'disconnected'))
              throw new Error(`${from} did not confirm the export (${msg(e)}); the chat may be in the archive there`)
            return old(from)(e)
          })
          archived = true
          return x
        },
        bundles: () => [],
        imp: (_, __, chats) =>
          call(to, 'session.land', { project: o.project, chats, fromHost: from }).catch((e) => {
            lost = isKind(e, 'disconnected')
            return old(to)(e)
          }),
      },
      log,
    )
    return { session: w, missingSecrets, envDropped: x.meta.envDropped }
  } catch (e) {
    // A lost reply may hide a chat that landed: it stays archived here rather than live on both.
    if (lost)
      throw new Error(`${to} did not confirm the move (${msg(e)}); check ${to}. The chat is in the archive on ${from}`)
    if (archived)
      await call(from, 'session.restore', { session: o.session }).catch(() => {
        throw new Error(`${msg(e)}. The chat is in the archive on ${from}; restore it there`)
      })
    throw e
  }
}

export interface CopyOpts {
  workspace: WorkspaceId // on from
  session: SessionId // on from, in workspace
  seq: number // its event to fork at
  project: ProjectId // on to
}
export type CopyResult = { session: Session; missingSecrets: string[]; envDropped: string[] }

// A chat up to seq, copied with its workspace's files into a new workspace on another host: a move that keeps the
// source (no archive, no movedTo). The copy's first send carries the transcript as text.
export async function copyChat(
  call: Call,
  from: string,
  to: string,
  o: CopyOpts,
  log: (s: string) => void = () => {},
): Promise<CopyResult> {
  if (from === to) throw new Error('the chat is on that host already')
  const { x, missingSecrets, w } = await carry(
    call,
    from,
    to,
    'copy',
    {
      exp: (full) =>
        call(from, 'workspace.export', { id: o.workspace, copy: { session: o.session, seq: o.seq }, ...full }),
      bundles: (x) => [x.bundle],
      imp: (x, [bundle], chats) =>
        call(to, 'workspace.import', {
          project: o.project,
          bundle: bundle!,
          chats,
          meta: x.meta,
          fromHost: from,
        }).catch((e) => {
          // A lost reply may hide a copy made there: nothing here changed, so check there rather than copy again.
          if (isKind(e, 'disconnected'))
            throw new Error(`${to} did not confirm the copy (${msg(e)}); check ${to} before retrying`)
          throw e
        }),
    },
    log,
  )
  const session = (await call(to, 'session.list', {})).find((s) => s.workspace.id === w.id)
  if (!session) throw new Error(`${to} made the workspace ${w.name}, but not its chat`)
  return { session, missingSecrets, envDropped: [...x.meta.envDropped, ...(w.envDropped ?? [])].sort() }
}
