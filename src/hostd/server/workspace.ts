import { HostError, type Params, type ProjectId } from '../../protocol.ts'
import type { createAgentCatalog } from '../agents/catalog.ts'
import type { createFactory } from '../factory/factory.ts'
import type { createPrs } from '../prs/prs.ts'
import type { createReview } from '../review.ts'
import type { Scripts } from '../scripts.ts'
import type { Sessions } from '../sessions/sessions.ts'
import type { Settings } from '../settings/settings.ts'
import type { Handlers } from './requests.ts'

type WorkspaceDeps = Pick<ReturnType<typeof createAgentCatalog>, 'checkModel'> & {
  settings: Settings
  sessions: Sessions
  scripts: Scripts
  line: ReturnType<typeof createFactory>
  review: ReturnType<typeof createReview>
  prs: ReturnType<typeof createPrs>
  trusted: <T>(project: ProjectId, r: T) => T
}

// Projects, workspaces and what is in them: artifacts, scripts and PRs.
export function workspaceHandlers({
  settings,
  sessions,
  scripts,
  line,
  review,
  prs,
  trusted,
  checkModel,
}: WorkspaceDeps) {
  // An archive asks while the line works in the worktree, a remove till its item leaves the line; a move (movedTo) made
  // its copy already.
  const ofLine = (p: Params<'workspace.archive'> | Params<'workspace.remove'>, to: 'archive' | 'remove') => {
    const held = to === 'archive' ? line.needsTree : line.busy
    if (!p.force && !('movedTo' in p && p.movedTo) && held(p.id))
      throw new HostError('busy', `workspace busy: a factory item works in it; pass force to ${to} anyway`)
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
    'workspace.list': sessions.workspaceList,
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
    'workspace.log': sessions.workspaceLog,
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
    'box.run': sessions.boxRun,
    'workspace.status': sessions.workspaceStatus,
    'workspace.review': (p) => review.start(p),
    'workspace.review_dismiss': (p) => review.dismiss(p),
    'workspace.git': sessions.workspaceGit,
    'workspace.history': sessions.workspaceHistory,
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
