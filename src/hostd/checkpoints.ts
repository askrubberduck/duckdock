// The host's checkpoints to origin (host settings checkpoints; off by default): every `every` minutes each live
// worktree's state, its commits and its uncommitted and untracked files, saved as refs/duckdock-checkpoints/auto-<id>
// (git.ts checkpoint) and force-pushed to origin under the same ref, unless it is what the last push sent. A host
// lost overnight keeps its agents' unsaved work there; a restore takes it back (restore.ts restoreTrees).
import { existsSync } from 'node:fs'
import { join } from 'node:path'

import { CHECKPOINT_EVERY, type WorkspaceId } from '../protocol.ts'
import type { openDb } from './db.ts'
import { checkpoint, snapshot } from './git.ts'
import { runFile } from './proc.ts'
import { redact } from './redact.ts'

export const autoRef = (w: WorkspaceId) => `refs/duckdock-checkpoints/auto-${w}`

export function createCheckpoints(o: {
  db: ReturnType<typeof openDb>
  home: string
  hostEnv: () => { env: Record<string, string>; secrets: Record<string, string> }
  log: (s: string) => void
}) {
  const sent = new Map<WorkspaceId, string>() // the head and tree the last push sent, by workspace
  const failed = new Map<WorkspaceId, string>() // the last push's failure, logged once till it changes
  let last = 0,
    running = false

  async function push(dir: string, w: WorkspaceId) {
    const snap = await snapshot(dir, join(o.home, 'tmp'))
    if (!snap || sent.get(w) === `${snap.head}:${snap.tree}`) return
    if (!(await checkpoint(dir, `auto-${w}`, join(o.home, 'tmp')))) return
    const h = o.hostEnv()
    const r = await runFile(['git', 'push', '-q', '--force', '--no-verify', 'origin', `${autoRef(w)}:${autoRef(w)}`], {
      cwd: dir,
      env: { ...h.env, GIT_TERMINAL_PROMPT: '0' },
      timeoutMs: 60_000,
    })
    if (r.code === 0) {
      sent.set(w, `${snap.head}:${snap.tree}`)
      failed.delete(w)
      return
    }
    const why = redact(r.stderr.trim().slice(0, 500), h.secrets) || `exit ${r.code}`
    if (failed.get(w) !== why) o.log(`checkpoint ${dir}: git push: ${why}`)
    failed.set(w, why)
  }

  return {
    // Every minute (server.ts): a round once `every` minutes passed since the last, one round at a time.
    async tick(now = Date.now()) {
      const c = o.db.settings('host').checkpoints
      if (!c?.on || running || now - last < (c.every ?? CHECKPOINT_EVERY) * 60_000) return
      running = true
      last = now
      try {
        for (const p of o.db.projects())
          for (const w of o.db.workspaces(p.id))
            if (w.mode === 'worktree' && !w.archivedAt && existsSync(w.dir))
              await push(w.dir, w.id).catch((e: Error) => o.log(`checkpoint ${w.dir}: ${e.message}`))
      } finally {
        running = false
      }
    },
  }
}
