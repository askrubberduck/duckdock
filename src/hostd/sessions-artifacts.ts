import { statSync } from 'node:fs'
import { relative, resolve } from 'node:path'

import { type Artifact, DOC_TYPES, type Params, type Result, type Workspace } from '../protocol.ts'
import { git } from './git.ts'
import type { Ctx, Deps } from './sessions.ts'

// A chat's results for the human: artifact.publish and workspace.artifacts.
export function createArtifacts(cx: Deps, mods: () => Ctx) {
  const { db, must, settings } = cx
  // NUL-separated git output, untrimmed (a name may end in a space); null outside git or without a HEAD. -z goes
  // right after the command: after a -- it is a pathspec.
  const names = (dir: string, [cmd, ...args]: [string, ...string[]]) =>
    git(dir, [cmd, '-z', ...args])
      .then((o) => o.split('\0').filter(Boolean))
      .catch(() => null)
  // A file of w's tree as workspace.read would take it: its mtime; null when gone, not a file or out of the tree.
  const mtime = (w: Workspace, path: string) => {
    try {
      const st = statSync(mods().fileIn(w, path).real)
      return st.isFile() ? st.mtimeMs : null
    } catch {
      return null
    }
  }

  const api = {
    artifactPublish(p: Params<'artifact.publish'>): Result<'artifact.publish'> {
      if (!settings.artifactsOn()) throw new Error('artifacts are off: turn them on in Labs')
      const s = must(mods().chatCaller(p.token)) // a line's chat talks to the line alone
      const w = mods().mustWs(s.workspace.id)
      const { root } = mods().fileIn(w, p.path) // its refusal says why
      if (mtime(w, p.path) === null) throw new Error(`not a file: ${p.path}`)
      mods().append(s.id, {
        type: 'artifact',
        path: relative(root, resolve(root, p.path)), // as git names it (./a.md is a.md); a link in the tree keeps its own
        ...(p.title && { title: p.title }),
        ...(p.note && { note: p.note }),
        ...(p.url && { url: p.url }),
      })
      return {}
    },

    async workspaceArtifacts(p: Params<'workspace.artifacts'>): Promise<Result<'workspace.artifacts'>> {
      const w = mods().mustWs(p.id)
      const dir = mods().dirOf(w)
      const out = new Map<string, Artifact>()
      const [base, untracked] = await Promise.all([
        mods().ownBase(w),
        names(dir, ['ls-files', '--others', '--exclude-standard']),
      ])
      const changed = (await names(dir, ['diff', '--name-only', base ?? 'HEAD', '--'])) ?? []
      for (const path of [...changed, ...(untracked ?? [])]) {
        const at = DOC_TYPES.test(path) && mtime(w, path)
        if (at) out.set(path, { path, kind: 'auto', at })
      }
      // A published one wins over its path changed, the newest publish over an older (a fork carries its source's).
      const published = mods()
        .chatsIn(w.id)
        .flatMap((s) => db.eventsOf(s.id, 'artifact').map((e) => ({ e, session: s.id })))
        .sort((a, b) => a.e.ts - b.e.ts)
      for (const { e, session } of published) {
        if (mtime(w, e.path) === null) continue // gone, or now a link out of the tree
        const was = out.get(e.path)
        if (was?.kind === 'published' && was.at === e.ts) continue // a fork's copy: its source published it
        out.set(e.path, {
          path: e.path,
          kind: 'published',
          at: e.ts,
          session,
          ...(e.title && { title: e.title }),
          ...(e.note && { note: e.note }),
          ...(e.url && { url: e.url }),
        })
      }
      return [...out.values()].sort((a, b) => b.at - a.at)
    },
  }
  return { api }
}
