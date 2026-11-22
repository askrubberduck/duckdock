// Moving a worktree workspace to another host: export on the source, the blobs relayed chunk by chunk through
// this process, import on the target, then archive on the source (see workspace.export/import/archive in
// protocol.ts). Runs where the client runs (serve, the TUI); bundle bytes never cross the browser websocket.
import {
  type BlobInfo,
  isKind,
  MAX_MOVE_BYTES,
  type Method,
  type Params,
  type Result,
  type Workspace,
  type WorkspaceId,
  type ProjectId,
} from '../protocol.ts'

export type Call = <M extends Method>(host: string, method: M, params: Params<M>) => Promise<Result<M>>
export interface MoveOpts {
  workspace: WorkspaceId // on from
  project: ProjectId // on to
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
async function landed(call: Call, to: string, x: Result<'workspace.export'>, was: Set<string>) {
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

export async function moveWorkspace(
  call: Call,
  from: string,
  to: string,
  o: MoveOpts,
  log: (s: string) => void = () => {},
): Promise<MoveResult> {
  if (from === to) throw new Error('the workspace is on that host already')
  const have = new Set((await call(to, 'secret.list', {})).map((s) => s.name))
  for (let full = false; ; full = true) {
    log(`exporting from ${from}…`)
    const x = await call(from, 'workspace.export', { id: o.workspace, chats: o.chats ?? true, ...(full && { full }) })
    const missingSecrets = x.meta.secretNames.filter((n) => !have.has(n))
    if (missingSecrets.length) log(`missing on ${to}: ${missingSecrets.join(', ')}`)
    if (x.meta.envDropped.length) log(`env not carried: ${x.meta.envDropped.join(', ')}`)
    const size = x.bundle.size + x.chats.size
    if (size > MAX_MOVE_BYTES)
      throw new Error(
        `the move is ${mib(size)} MiB, over ${mib(MAX_MOVE_BYTES)} MiB; push the branch, then retry the move`,
      )
    const bundle = await relay(call, from, to, x.bundle, 'bundle', log)
    const chats = await relay(call, from, to, x.chats, 'chats', log)
    log(`importing on ${to}…`)
    const was = new Set((await live(call, to)).map((w) => w.id))
    let w: Result<'workspace.import'>
    try {
      w = await call(to, 'workspace.import', {
        project: o.project,
        bundle,
        chats,
        meta: x.meta,
        fromHost: from,
        ...(o.onDiverged && { onDiverged: o.onDiverged }),
      })
    } catch (e) {
      if (isKind(e, 'bundle') && !full) {
        log(`${to} lacks commits the bundle builds on; sending the whole history`)
        continue
      }
      if (isKind(e, 'diverged')) return { diverged: x.meta.branch }
      if (!isKind(e, 'disconnected')) throw e
      // A lost reply may hide an import that happened, or is still running: the source stays, whatever to shows.
      const name = x.meta.label || x.meta.name
      if (await landed(call, to, x, was))
        throw new Error(`${to} now has a copy of ${name}; check it there, then archive it here`)
      throw new Error(`${to} did not show ${name} within ${moveLimits.landedMs / 1000} s; check ${to} before retrying`)
    }
    log(`archiving on ${from}…`)
    try {
      await call(from, 'workspace.archive', {
        id: o.workspace,
        expectTree: x.meta.tree,
        expectHead: x.meta.headSha,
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
}
