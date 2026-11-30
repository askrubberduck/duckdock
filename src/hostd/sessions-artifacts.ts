import { realpathSync, statSync } from 'node:fs'
import { appendFile, readFile } from 'node:fs/promises'
import { relative, resolve } from 'node:path'

import {
  ARTIFACT_DIR,
  isDoc,
  mergeArtifacts,
  type Params,
  type Result,
  type Session,
  type Workspace,
} from '../protocol.ts'
import { gitNames, toplevel, tryGit } from './git.ts'
import type { Ctx, Deps } from './sessions.ts'

// A chat's results for the human: artifact.publish and workspace.artifacts.
export function createArtifacts(cx: Deps, mods: () => Ctx) {
  const { db, must, settings } = cx
  // A file of w's tree as workspace.read would take it: its mtime; null when gone, not a file or out of the tree.
  const mtime = (w: Workspace, path: string) => {
    try {
      const st = statSync(mods().fileIn(w, path).real)
      return st.isFile() ? st.mtimeMs : null
    } catch {
      return null
    }
  }

  // The workspace's .git/info/exclude names dir: the agent's copies stay out of its commits and the auto list.
  async function exclude(w: Workspace, dir: string) {
    const root = realpathSync(mods().dirOf(w))
    if ((await toplevel(root)) !== root) return // a folder workspace: no git, or a parent repo's
    const file = await tryGit(root, ['rev-parse', '--git-path', 'info/exclude'], {}, 5000) // a worktree's: the common dir's
    if (!file) return
    const line = `/${dir}/`
    const has = await readFile(resolve(root, file), 'utf8').catch(() => '')
    if (!has.split('\n').includes(line))
      await appendFile(resolve(root, file), `${has && !has.endsWith('\n') ? '\n' : ''}${line}\n`)
  }

  // At an agent's start (sessions-turns' MCP spec): the Labs' artifacts off, none; on, its Claude Doc copies' folder
  // unless artifactCopy is off.
  function artifactsFor(s: Session): false | { copy?: string } {
    if (!settings.artifactsOn()) return false
    const e = settings.effective(s.workspace.projectId)
    if (e.artifactCopy === false) return {}
    const copy = e.artifactDir ?? ARTIFACT_DIR
    // off the start's path (its order of events holds); a read-only .git: the copies show as changed, nothing breaks
    void exclude(s.workspace, copy).catch(() => {})
    return { copy }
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
      const [base, untracked] = await Promise.all([
        mods().ownBase(w),
        gitNames(dir, ['ls-files', '--others', '--exclude-standard']),
      ])
      const changed = (await gitNames(dir, ['diff', '--name-only', base ?? 'HEAD', '--'])) ?? []
      const auto = [...changed, ...(untracked ?? [])].flatMap((path) => {
        const at = isDoc(path) && mtime(w, path)
        return at ? [{ path, kind: 'auto' as const, at }] : []
      })
      const published = mods()
        .chatsIn(w.id)
        .flatMap((s) => db.eventsOf(s.id, 'artifact').map((e) => ({ e, session: s.id })))
        .filter(({ e }) => mtime(w, e.path) !== null) // gone, or now a link out of the tree
      return mergeArtifacts(auto, published)
    },
  }
  return { api, artifactsFor }
}
