import { HostError, type Params, type ProjectId, type Workspace, type WorkspaceId } from '../protocol.ts'
import type { createAgentCatalog } from './agent-catalog.ts'
import type { Db } from './db.ts'
import type { createFactory } from './factory.ts'
import type { createPrs } from './prs.ts'
import type { createReview } from './review.ts'
import type { Scripts } from './scripts.ts'
import type { Handlers } from './server.ts'
import type { Sessions } from './sessions.ts'
import type { Settings } from './settings.ts'
import type { Views } from './views.ts'

type WorkspaceDeps = Pick<ReturnType<typeof createAgentCatalog>, 'checkModel'> & {
  db: Db
  settings: Settings
  sessions: Sessions
  scripts: Scripts
  views: Views
  line: ReturnType<typeof createFactory>
  review: ReturnType<typeof createReview>
  prs: ReturnType<typeof createPrs>
  withViews: (w: Workspace) => Workspace
  trusted: <T>(project: ProjectId, r: T) => T
}

// Projects, workspaces and what is in them: artifacts, scripts, views and PRs.
export function workspaceHandlers({
  db,
  settings,
  sessions,
  scripts,
  views,
  line,
  review,
  prs,
  withViews,
  trusted,
  checkModel,
}: WorkspaceDeps) {
  // The line still needs the worktree until its item merges; a move (movedTo) made its copy already.
  const ofLine = (p: Params<'workspace.archive'> | Params<'workspace.remove'>, to: 'archive' | 'remove') => {
    if (!p.force && !('movedTo' in p && p.movedTo) && line.busy(p.id))
      throw new HostError('busy', `workspace busy: a factory item works in it; pass force to ${to} anyway`)
  }
  // A workspace's view: in its dir, stage manual; port its last.
  const wsView = (id: WorkspaceId) => {
    const w = db.workspace(id),
      main = w && db.project(w.projectId)?.path
    if (!w || !main || w.archivedAt) throw new Error(`no workspace ${id}`)
    return {
      w,
      main,
      // its end told once, by the call that started it (one joined is the starter's to tell)
      build: (name: string) => {
        let started = false
        return views
          .run(w.projectId, main, w.dir, name, { ticket: '', range: '', stage: 'manual' }, () => (started = true))
          .then((v) => (started && views.ended({ at: { workspace: w.id }, v, ws: w.id }), v))
      },
    }
  }
  return {
    'project.add': sessions.projectAdd,
    'project.match': sessions.projectMatch,
    'project.clone': sessions.projectClone,
    'project.create': sessions.projectCreate,
    'project.list': sessions.projectList,
    'project.remove': sessions.projectRemove,
    'project.rename': sessions.projectRename,
    'project.order': sessions.projectOrder,
    'workspace.order': sessions.workspaceOrder,
    'project.setTrust': (p: Params<'project.setTrust'>) => trusted(p.project, settings.setTrust(p)),
    'project.branches': sessions.projectBranches,
    'project.setRemote': (p: Params<'project.setRemote'>) => settings.setRemote(p),
    'workspace.create': sessions.workspaceCreate,
    'workspace.list': async (p) => (await sessions.workspaceList(p)).map(withViews),
    'workspace.setTicket': sessions.workspaceSetTicket,
    'workspace.rename': sessions.workspaceRename,
    'workspace.remove': (p) => (ofLine(p, 'remove'), sessions.workspaceRemove(p)),
    'workspace.archive': (p) => (ofLine(p, 'archive'), sessions.workspaceArchive(p)),
    'workspace.restore': sessions.workspaceRestore,
    'workspace.switch': sessions.workspaceSwitch,
    'workspace.export': sessions.workspaceExport,
    'workspace.import': (p) => sessions.workspaceImport(p, checkModel),
    'workspace.exportTask': sessions.workspaceExportTask,
    'workspace.importTask': sessions.workspaceImportTask,
    'workspace.diff': sessions.workspaceDiff,
    'workspace.revert': sessions.workspaceRevert,
    'workspace.files': sessions.workspaceFiles,
    'workspace.read': sessions.workspaceRead,
    'workspace.blob': sessions.workspaceBlob,
    'workspace.artifacts': sessions.workspaceArtifacts,
    'artifact.threads': sessions.artifactThreads,
    'artifact.comment': sessions.artifactComment,
    'artifact.resolve': sessions.artifactResolve,
    'artifact.publish': sessions.artifactPublish,
    'artifact.threads_of': sessions.artifactThreadsOf,
    'artifact.reply': sessions.artifactReply,
    'url.ask': sessions.urlAsk,
    'workspace.status': sessions.workspaceStatus,
    'workspace.review': (p) => review.start(p),
    'workspace.review_dismiss': (p) => review.dismiss(p),
    'workspace.git': sessions.workspaceGit,
    'workspace.history': sessions.workspaceHistory,
    'view.run': (p) =>
      p.workspace
        ? wsView(p.workspace).build(p.name)
        : line.viewRun({ project: p.project!, key: p.key!, name: p.name }),
    'view.open': async (p) => {
      if (!p.workspace) return line.viewOpen({ project: p.project!, key: p.key!, name: p.name })
      const { w, build } = wsView(p.workspace)
      if (views.state(w.dir, p.name)?.state !== 'ready') {
        const s = await build(p.name)
        if (s.state === 'failed') throw new Error(`${p.name} failed: ${s.log ?? ''}`)
      }
      return { port: await views.serve(w.projectId, w.dir, p.name, w.port !== undefined ? w.port + 9 : undefined) }
    },
    'script.run': sessions.runScript,
    'script.stop': scripts.stop,
    'script.list': scripts.list,
    'script.log': scripts.log,
    'pr.list': prs.list,
    'pr.view': prs.view,
    'pr.ready': prs.ready,
    'pr.merge': prs.merge,
    'pr.mergeStack': prs.mergeStack,
    'pr.edit': prs.edit,
    'pr.comment': prs.comment,
    'pr.noteEdit': prs.noteEdit,
    'pr.noteDelete': prs.noteDelete,
    'pr.reply': prs.reply,
    'pr.resolve': prs.resolve,
    'pr.updateBranch': prs.updateBranch,
    'pr.close': prs.close,
    'pr.checkLog': prs.checkLog,
    'pr.rerun': prs.rerun,
  } satisfies Partial<Handlers>
}
