import { realpathSync, statSync } from 'node:fs'
import { isAbsolute, relative, resolve, sep } from 'node:path'

import {
  askText,
  chatTag,
  HostError,
  originKey,
  refsFit,
  shelved,
  type MessageRef,
  type ProjectId,
  type RefSnapshot,
  type Session,
  type WorkspaceId,
} from '../protocol.ts'
import { capRedacted } from './redact.ts'
import type { Ctx, Deps } from './sessions.ts'

const SNAPSHOT_TEXT = 1_000
const SNAPSHOT_CHATS = 12
const stale = () => new HostError('stale', 'a reference target is unavailable')
type Target = MessageRef['target']
// What a send reads before its commit (readRefs): a ticket's text by key, a workspace's diffstat by id.
type Read = { tickets: ReadonlyMap<string, string>; diffs: ReadonlyMap<WorkspaceId, string> }

export function createReferences({ db, settings, redact, mcp }: Deps, mods: () => Ctx) {
  const liveChats = (project: ProjectId, workspace?: WorkspaceId) =>
    db
      .list()
      .filter((s) => !shelved(s) && s.workspace.projectId === project && (!workspace || s.workspace.id === workspace))
  const chatList = (chats: Session[]) =>
    chats
      .slice(0, SNAPSHOT_CHATS)
      .map((s) => `${s.handle ? `@${s.handle} ` : ''}${s.title} [${s.id}]`)
      .join('\n')

  const ticketOrigin = (project: ProjectId, target: Extract<Target, { kind: 'ticket' }>) => {
    const p = db.project(project)
    const origin = p && settings.approvedOrigin(p)
    if (!origin || originKey(origin) !== originKey(target.origin)) throw stale()
  }
  // A local chat's or workspace's workspace, for its diffstat.
  const workspaceOf = (t: Target) =>
    t.kind === 'workspace' ? t.workspace : t.kind === 'session' && !t.host ? db.get(t.session)?.workspace.id : undefined
  // An ask's target as its post tags it.
  const askTag =
    (source: Session) =>
    ({ target: t }: MessageRef) => {
      if (t.kind !== 'session') return ''
      if (t.host) return `@${mods().boardRemote(source.workspace.projectId, t.host, t.session)?.handle ?? t.session}`
      const s = db.get(t.session)
      return s ? chatTag(s, source.workspace.projectId) : `@${t.session}`
    }
  // A message's ask as its feed post: what askCheck refuses and boardAsk posts.
  const askPost = (source: Session, text: string, refs: readonly MessageRef[]) => askText(text, refs, askTag(source))
  // The async reads of a send's refs, before its commit: each ticket (tracker), each workspace's diffstat.
  const readRefs = async (project: ProjectId, refs: MessageRef[] = []): Promise<Read> => {
    const keys = new Set<string>(),
      ws = new Set<WorkspaceId>()
    for (const { target } of refs) {
      if (target.kind === 'ticket') (ticketOrigin(project, target), keys.add(target.key))
      const w = workspaceOf(target)
      if (w) ws.add(w)
    }
    const [tickets, diffs] = await Promise.all([
      Promise.all(
        [...keys].map(async (key) => {
          const ticket = await mcp?.get?.(project, key)
          if (!ticket) throw stale()
          return [key, `${ticket.ticket.title}\n${ticket.body}`] as const
        }),
      ),
      Promise.all(
        [...ws].map(async (id) => {
          const stat = await mods()
            .workspaceDiff({ id })
            .then(
              (d) => d.stat,
              () => null,
            )
          const text = stat
            ? `${stat.length} files changed, +${stat.reduce((n, x) => n + x.added, 0)} -${stat.reduce((n, x) => n + x.removed, 0)}`
            : 'diff unavailable'
          return [id, text] as const
        }),
      ),
    ])
    return { tickets: new Map(tickets), diffs: new Map(diffs) }
  }
  // The snapshots of a message's refs, at its commit; an ask's target is checked here, so a refused one stores nothing.
  const resolveRefs = (source: Session, text: string, refs: MessageRef[] = [], read?: Read): RefSnapshot[] => {
    if (!refsFit(text, refs)) throw new HostError('refused', 'reference positions do not match the message')
    const ask = (target?: Session) => {
      mods().checkAsk(source, target)
      if (!text.trim()) throw new HostError('refused', 'this question cannot reach its chat')
    }
    // the ask's post as write() gets it: never cut, so its redaction and its tags see it whole
    if (refs.some((r) => r.mode === 'ask')) mods().askCheck(source, askPost(source, text, refs))
    const secrets = mods().liveSecrets(source.id)
    return refs.map((ref) => {
      const { target } = ref
      let context: string
      if (target.kind === 'ticket') {
        ticketOrigin(source.workspace.projectId, target)
        context = `Ticket ${target.key}. Read it with ticket_get.\n${read?.tickets.get(target.key) ?? ''}`
      } else if (target.kind === 'session' && target.host) {
        const r = mods().boardRemote(source.workspace.projectId, target.host, target.session)
        if (!r) throw stale()
        if (ref.mode === 'ask') ask()
        const tag = `@${r.handle ?? r.id}`
        context = `Chat ${tag} ${r.title} [${r.id}] on host ${r.host}\nAsk it with feed_post ${tag}.`
      } else if (target.kind === 'session') {
        const s = db.get(target.session)
        if (!s || shelved(s)) throw stale()
        if (ref.mode === 'ask') ask(s)
        const tag = chatTag(s, source.workspace.projectId)
        const result = mods().peerResult(s.id, source.id)
        context = [
          `Chat ${tag} ${s.title} [${s.id}] in ${s.workspace.label ?? s.workspace.name} (${s.status})`,
          `Branch: ${s.workspace.branch ?? 'none'}. ${read?.diffs.get(s.workspace.id) ?? ''}`,
          `Read it with session_read ${s.id}; ask it with feed_post ${tag}.`,
          result ?? '',
        ].join('\n')
      } else if (target.kind === 'project') {
        const p = db.project(target.project)
        if (!p) throw stale()
        context = `Project ${p.name}\n${chatList(liveChats(p.id))}`
      } else {
        const w = db.workspace(target.workspace)
        if (!w || w.archivedAt) throw stale()
        if (target.kind === 'workspace') {
          context = `Workspace ${w.label ?? w.name}${w.branch ? ` (${w.branch})` : ''}. ${read?.diffs.get(w.id) ?? ''}\n${chatList(liveChats(w.projectId, w.id))}`
        } else {
          try {
            if (isAbsolute(target.path)) throw stale()
            const root = realpathSync(mods().dirOf(w))
            const path = realpathSync(resolve(root, target.path))
            const rel = relative(root, path)
            if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel) || !statSync(path).isFile())
              throw stale()
            context = `File ${target.path} in workspace ${w.label ?? w.name}: ${path}`
          } catch {
            throw stale()
          }
        }
      }
      return { ref, context: capRedacted(context, (x) => redact(x, secrets), SNAPSHOT_TEXT, 'head') }
    })
  }
  // In the user event's transaction: the grants of its local chats (each chat of a workspace or project), then its asks.
  // A @chat's grant goes both ways (the target answers and reads back); a workspace's or project's goes one way.
  // text: the message as sent, which the snapshots' positions are in.
  const recordRefs = (source: Session, text: string, snapshots: RefSnapshot[]) => {
    for (const { ref } of snapshots) {
      const { target: t } = ref
      if (t.kind === 'session' && !t.host && t.session !== source.id) db.grantRef(t.session, source.id)
      const w = t.kind === 'workspace' ? db.workspace(t.workspace) : undefined
      const chats =
        t.kind === 'session' && !t.host
          ? [t.session]
          : w
            ? liveChats(w.projectId, w.id).map((s) => s.id)
            : t.kind === 'project'
              ? liveChats(t.project).map((s) => s.id)
              : []
      for (const id of chats) if (id !== source.id) db.grantRef(source.id, id)
    }
    if (!snapshots.some(({ ref }) => ref.mode === 'ask')) return
    mods().boardAsk(
      source,
      askPost(
        source,
        text,
        snapshots.map((x) => x.ref),
      ),
    )
  }
  return { readRefs, resolveRefs, recordRefs }
}
