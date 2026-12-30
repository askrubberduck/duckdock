// The host's checkpoints to each project's remote (host settings checkpoints; off by default): every `every` minutes each live
// worktree's state, its commits and its uncommitted and untracked files, saved as refs/duckdock-checkpoints/auto-<id>
// (node/git.ts checkpoint) and force-pushed to that remote under the same ref, unless it is what the last push sent. A host
// lost overnight keeps its agents' unsaved work there; a restore takes it back (archive/restore.ts restoreTrees).
import { existsSync } from 'node:fs'
import { join } from 'node:path'

import { capRedacted, redact } from '../../lib/redact.ts'
import { Duration } from '../../lib/time.ts'
import { checkpoint, gitLimits, netEnv, snapshot, tryGit } from '../../node/git.ts'
import { runFile } from '../../node/proc.ts'
import { CHECKPOINT_EVERY, type HostSettings, type WorkspaceId } from '../../protocol.ts'
import type { openDb } from '../db.ts'

export const autoRef = (w: WorkspaceId) => `refs/duckdock-checkpoints/auto-${w}`
// An archived workspace's branch tip, kept while archive deleted the branch (deleteBranchOnArchive).
export const tipRef = (w: WorkspaceId) => `refs/duckdock-checkpoints/branch-${w}`
export const restoreRef = (w: WorkspaceId) => `refs/duckdock-restore/auto-${w}` // a restore's copy of it (archive/restore.ts)
const SNAP_MS = 5 * Duration.Minute // a snapshot's git add: a hung clean filter or mount does not stop the rounds for good

// A workspace gone or archived: its checkpoint dropped here and, best effort, on its project's remote (it may hold
// untracked files). One a restore took (refs/duckdock-restore/auto-<id>, archive/restore.ts) has its checkpoint on the remote
// with no ref of this host's own: that goes too.
// env: the host env layer's, asked only when there is a ref to drop (it throws on a missing secret: hostd's env then).
export async function dropAuto(repo: string, w: WorkspaceId, env: () => Record<string, string>, remote: string) {
  const has = async (r: string) => (await tryGit(repo, ['rev-parse', '-q', '--verify', r])) !== null
  const own = await has(autoRef(w)),
    restored = await has(restoreRef(w))
  if (!own && !restored) return
  if (own) await tryGit(repo, ['update-ref', '-d', autoRef(w)])
  if (restored) await tryGit(repo, ['update-ref', '-d', restoreRef(w)])
  let e: Record<string, string> = {}
  try {
    e = env()
  } catch {}
  await runFile(['git', 'push', '-q', '--no-verify', remote, `:${autoRef(w)}`], {
    cwd: repo,
    env: netEnv(e),
    timeoutMs: gitLimits.shortMs,
  }).catch(() => {})
}

export function createCheckpoints(o: {
  db: ReturnType<typeof openDb>
  settings: () => HostSettings['checkpoints'] // the host's own, else every host's (settings/settings.ts checkpoints)
  home: string
  hostEnv: () => { env: Record<string, string>; secrets: Record<string, string> }
  log: (s: string) => void
  paused: () => boolean // a restore still adds its trees back: none snapshotted half made
}) {
  // The head and tree the last push sent, by workspace. A failed push is tried again next round: a host lost after a
  // network blip would otherwise keep its last work off the remote.
  const sent = new Map<WorkspaceId, string>()
  const failed = new Map<WorkspaceId, string>() // the last push's failure, logged once till it changes
  let last = 0,
    running = false,
    stopped = false // hostd stops: a round under way ends at its next worktree

  async function push(dir: string, w: WorkspaceId) {
    const ws = o.db.workspace(w)
    if (!ws) return
    const remote = o.db.gitRemote(ws.projectId)
    const snap = await snapshot(dir, join(o.home, 'tmp'), SNAP_MS)
    const key = snap && `${remote}:${snap.head}:${snap.tree}` // a new remote gets the tree as it is
    if (!snap || sent.get(w) === key) return
    if (!(await checkpoint(dir, `auto-${w}`, join(o.home, 'tmp'), snap))) return
    const h = o.hostEnv()
    const r = await runFile(['git', 'push', '-q', '--force', '--no-verify', remote, `${autoRef(w)}:${autoRef(w)}`], {
      cwd: dir,
      env: netEnv(h.env),
      timeoutMs: gitLimits.callMs,
    })
    if (r.code === 0) return void (sent.set(w, key!), failed.delete(w))
    const why = capRedacted(r.stderr.trim(), (s) => redact(s, h.secrets), 500, 'head') || `exit ${r.code}`
    if (failed.get(w) !== why) o.log(`checkpoint ${dir}: git push: ${why}`)
    failed.set(w, why)
  }

  return {
    stop: () => void (stopped = true),
    // Every minute (server/server.ts): a round once `every` minutes passed since the last, one round at a time.
    async tick(now = Date.now()) {
      const c = o.settings()
      if (!c?.on || running || o.paused() || now - last < (c.every ?? CHECKPOINT_EVERY) * Duration.Minute) return
      running = true
      last = now
      try {
        // The rows read before the first push: a stop closes the DB under the round.
        // A restore's half made tree (settings trees.half) is not pushed: it would replace the checkpoint it waits for.
        const ws = o.db.projects().flatMap((p) => o.db.workspaces(p.id)),
          half = new Set(o.db.settings('trees').half)
        for (const w of ws)
          if (!stopped && w.mode === 'worktree' && !w.archivedAt && !half.has(w.id) && existsSync(w.dir))
            await push(w.dir, w.id).catch((e: Error) => o.log(`checkpoint ${w.dir}: ${e.message}`))
      } finally {
        running = false
      }
    },
  }
}
