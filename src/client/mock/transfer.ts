// A workspace's move or a chat's copy to another host, the blobs it goes in, and the archive, empty on a mock host.
import { appendFileSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { asSessionId, asWorkspaceId } from '../../ids.ts'
import { AGENTS, agentOn, HostError, landRepos, liveEvents, midTurn, originKey, secretNames } from '../../protocol.ts'
import type { AgentKind, BlobInfo, MovedChat, Session, SessionEvent, TaskMeta, Workspace } from '../../protocol.ts'
import type { Ctx, Deps, Handlers } from './index.ts'
import { rid, session, workspace } from './seed.ts'
import { isWorktree, notArchived, type Rows } from './workspaces-core.ts'

const blob = (token: string) => join(tmpdir(), `dd-mock-blob-${token.replace(/[^\w-]/g, '')}`) // a file: the TUI's ticket edit opens it in $VISUAL
const blobOf = (token: string) => {
  try {
    return readFileSync(blob(token))
  } catch {
    throw new Error('no such blob')
  }
}
const blobHold = (data: Buffer | string) => {
  const token = rid()
  writeFileSync(blob(token), data)
  return token
}
// A message's attachments' blobs, as hostd's blobs.reader.
const blobReader = (tokens: string[]) => {
  const read = new Set<string>(tokens)
  return {
    take(token: string, at: number, size: number, max: number) {
      const buf = blobOf(token)
      read.add(token)
      if (size > max) return null
      if (at + size > buf.length) throw new Error('an attachment runs past its blob')
      return buf.subarray(at, at + size)
    },
    done: () => read.forEach((t) => rmSync(blob(t), { force: true })),
  }
}

const made = (text: string): BlobInfo => ({ token: blobHold(text), size: text.length, sha256: 'mock' })

export function createTransfer(cx: Deps, mods: () => Ctx, { chatsIn, treesOf, wsRow, termsWhy, busyWhy }: Rows) {
  const { H, ws, proj } = cx
  // A worktree's state in an export's meta.
  const gitOut = (w: Workspace, origin: string | null) => ({
    branch: w.branch!,
    baseBranch: w.baseBranch,
    headSha: 'abc1234',
    checkpoint: 'def5678',
    tree: '0123abc',
    ownsBranch: true,
    origin,
  })
  // An export's meta of the workspace itself.
  const metaOut = (host: string, w: Workspace) => ({
    workspace: w.id,
    name: w.name,
    ...(w.ticket && { ticket: w.ticket }),
    ...(w.label && { label: w.label }),
    secretNames: secretNames(mods().hostOf(host) ?? {}),
    envDropped: [],
    lastSeqs: Object.fromEntries(chatsIn(host, w.id).map((s) => [s.id, s.lastSeq])),
  })
  // What an imported row takes from it.
  const rowIn = (m: TaskMeta, fromHost: string) => ({
    name: m.name,
    ticket: m.ticket ?? null,
    ...(m.label && { label: m.label }),
    movedFrom: { host: fromHost, workspace: m.workspace },
  })
  const movedChat = (
    s: Session,
    o: Pick<MovedChat, 'title' | 'events'> = { title: s.title, events: mods().events(s.id) },
  ) => ({
    id: s.id,
    agent: s.agent,
    permission: s.permission,
    createdAt: s.createdAt,
    opts: { ...(s.parent && { parent: s.parent }) },
    ...o,
  })
  function landChats(host: string, w: Workspace, chats: MovedChat[], fromHost: string) {
    const ids = new Map(chats.map((c) => [c.id, asSessionId(rid())]))
    for (const c of chats) {
      const parent = c.opts.parent && ids.get(c.opts.parent)
      const s: Session = {
        ...session(ids.get(c.id)!, c.agent, 'idle', c.title, w),
        agentSessionId: null,
        ...(parent && { parent }),
        movedFrom: { host: fromHost, session: c.id },
      }
      H(host).sessions.push(s)
      // Not push: a live event for a chat no one subscribed to yet would make the app subscribe past its history.
      s.lastSeq = (c.events.at(-1)?.seq ?? 0) + 1
      mods().setEvents(s.id, [
        ...c.events.map((e) => ({ ...e, session: s.id })),
        { type: 'moved', fromHost, session: s.id, seq: s.lastSeq, ts: Date.now() },
      ])
    }
    return ids
  }
  const api = {
    // Mock blobs are a single chunk each: read returns all of it.
    // A fake bundle; the chats blob is real.
    // copy: that chat up to seq (hostd's), mid-turn too, a folder workspace in git too.
    'workspace.export': (host, p) => {
      const w = ws(host, p.id)
      const cut = p.copy?.seq
      const src = p.copy && mods().find(host, p.copy.session).s
      if (src && src.workspace.id !== w.id) throw new Error(`chat ${src.title} is not in workspace ${w.name}`)
      if (src && !proj(host, w.projectId).git)
        throw new Error(`workspace ${w.name} is not in git; a copy to another host takes a git repository`)
      if (!src) isWorktree(w)
      notArchived(w)
      const chats = src ? [src] : chatsIn(host, w.id)
      const why = src ? null : busyWhy(host, w, termsWhy(host, w.id))
      if (why) throw new HostError('busy', why)
      const copied =
        src
        && mods()
          .events(src.id)
          .filter((e) => e.seq <= cut!)
      if (copied && !copied.some((e) => e.seq === cut)) throw new Error(`seq must be an event of session ${src.id}`)
      if (copied && !liveEvents(copied).some((e) => e.seq === cut))
        throw new Error(`event ${cut} of session ${src.id} was rewound away`) // hostd's eventAt
      const moved: MovedChat[] =
        p.chats === false
          ? []
          : chats.map((s) =>
              movedChat(s, {
                title: src && !s.title.endsWith(' · fork') ? `${s.title} · fork` : s.title,
                events: copied ?? mods().events(s.id),
              }),
            )
      return {
        bundle: made('bundle'),
        chats: made(JSON.stringify(moved)),
        meta: {
          ...metaOut(host, w),
          ...gitOut(w, proj(host, w.projectId).origin),
          ...(src && { lastSeqs: {} }),
          ...(src
            && copied && {
              fork: {
                session: src.id,
                at: cut!,
                agent: src.agent,
                // hostd's modelOf: the chat's layer, else the model its last turn ran
                model:
                  src.model
                  ?? copied.findLast(
                    (e): e is Extract<SessionEvent, { type: 'turn_end' }> => e.type === 'turn_end' && !!e.model,
                  )?.model,
                title: src.title,
              },
            }),
        },
      }
    },
    // Diverged: the project here has a workspace on that branch (live: overwrite is refused as checked out). No revive.
    'workspace.import': (host, p) => {
      const h = H(host)
      const x = proj(host, p.project)
      let text = ''
      try {
        text = readFileSync(blob(p.chats.token), 'utf8')
      } catch {}
      const chats = JSON.parse(text || '[]') as MovedChat[]
      rmSync(blob(p.bundle.token), { force: true })
      rmSync(blob(p.chats.token), { force: true })
      // hostd's rule: the project's approved origin, as project.match
      if (p.meta.origin && x.approvedOrigin && originKey(p.meta.origin) !== originKey(x.approvedOrigin))
        throw new Error(
          `project ${x.name} here is ${x.approvedOrigin}, not ${p.meta.origin}; pick the project of that origin`,
        )
      const f = p.meta.fork
      // A copy (hostd's copyIn): a new workspace (workspace.create's name and branch), its chat made as session.create
      // (this host's default permission), then the events, unresolved messages closed, and a forked event naming the
      // source; the source's agent where it is on here, else the first one on.
      if (f) {
        const c = chats[0]
        if (chats.length !== 1 || c!.id !== f.session) throw new Error('a copy carries its one chat')
        const on = (a: AgentKind) => agentOn(mods().hostOf(host), a)
        const agent = on(c!.agent) ? c!.agent : AGENTS.find(on)
        if (!agent) throw new HostError('refused', 'every agent is turned off on this host') // before a workspace is made
        const w = cx.call(host, 'workspace.create', { project: x.id, mode: 'worktree' })
        let s: Session
        try {
          s = cx.call(host, 'session.create', { workspace: w.id, agent })
          delete s.keepWarm // hostd's copy: none
        } catch (e) {
          cx.call(host, 'workspace.remove', { id: w.id, undoImport: true, force: true }) // hostd's rollback
          throw e
        }
        s.title = c!.title
        mods().setEvents(
          s.id,
          c!.events.map((e) => ({ ...e, session: s.id })),
        )
        s.lastSeq = c!.events.at(-1)?.seq ?? 0
        const closed = new Set(c!.events.flatMap((e) => (e.type === 'message_resolved' ? [e.id] : [])))
        for (const e of c!.events)
          if (e.type === 'message' && !closed.has(e.id))
            mods().push(host, s.id, { type: 'message_resolved', id: e.id, delivered: false })
        mods().push(host, s.id, {
          type: 'forked',
          from: f.session,
          at: f.at,
          agent: f.agent,
          ...(f.model && { model: f.model }),
          fromHost: p.fromHost,
          title: f.title,
        })
        return w
      }
      let branch = p.meta.branch
      const there = h.workspaces.find((w) => w.projectId === x.id && w.branch === branch)
      if (there && !p.onDiverged)
        throw new HostError('diverged', `diverged: branch ${branch} here has commits the moved one lacks`)
      if (there && p.onDiverged === 'overwrite' && !there.archivedAt)
        throw new Error(`branch ${branch} is checked out in another worktree here`)
      if (there && p.onDiverged === 'rename') branch = `${branch}-moved-1`
      const w: Workspace = {
        ...workspace(rid(), x, branch),
        ...rowIn(p.meta, p.fromHost),
      }
      h.workspaces.push(w)
      landChats(host, w, chats, p.fromHost)
      wsRow(host, w)
      return w
    },
    // hostd's refusals (sessions-transfer.ts movable), then the archive.
    'session.export': (host, p) => {
      const { s } = mods().find(host, p.session),
        w = s.workspace
      if (s.archivedAt) throw new Error(`chat ${s.title} is archived; restore it first`)
      if (w.mode !== 'folder')
        throw new Error(`chat ${s.title} is in a ${w.mode} workspace; move the workspace ${w.name} instead`)
      if (s.parent) throw new Error(`chat ${s.title} is a subchat; move its parent instead`)
      const list = [s, ...H(host).sessions.filter((c) => c.parent === s.id && !c.archivedAt && !c.workspace.archivedAt)]
      const away = list.find((c) => c.workspace.id !== w.id)
      if (away)
        throw new Error(
          `subchat ${away.title} is in workspace ${away.workspace.name}; move or archive that workspace first`,
        )
      for (const c of list) {
        const why = midTurn(c.status)
          ? 'is working'
          : c.bg
            ? 'has background tasks'
            : c.queue?.length
              ? 'has queued messages'
              : null
        if (why) throw new HostError('busy', `chat ${c.title} ${why}`)
      }
      cx.call(host, 'session.archive', { session: s.id })
      for (const c of list) c.movedTo = { host: p.to }
      cx.emit({ type: 'hosts', host })
      return { chats: made(JSON.stringify(list.map((c) => movedChat(c)))), meta: metaOut(host, w) }
    },
    // No revive.
    'session.land': (host, p) => {
      const x = proj(host, p.project)
      const chats = JSON.parse(blobOf(p.chats.token).toString()) as MovedChat[]
      rmSync(blob(p.chats.token), { force: true })
      const root = chats.find((c) => !c.opts.parent)
      if (!root) throw new Error('the move carries no chat')
      const w =
        H(host).workspaces.find((y) => y.projectId === x.id && y.mode === 'folder')
        ?? cx.call(host, 'workspace.create', { project: x.id, mode: 'folder' })
      const id = landChats(host, w, chats, p.fromHost).get(root.id)!
      wsRow(host, w)
      return mods().find(host, id).s
    },
    // The chats and the rows of a task; its trees' bundles are fake too.
    'workspace.exportTask': (host, p) => {
      const w = ws(host, p.id)
      if (w.mode !== 'task') throw new Error(`workspace ${w.name} is a ${w.mode} workspace; this takes a task`)
      notArchived(w)
      const why = busyWhy(host, w, termsWhy(host, w.id))
      if (why) throw new HostError('busy', why)
      const chats = p.chats === false ? [] : chatsIn(host, w.id)
      return {
        trees: treesOf(host, w.id).map((x) => ({
          workspace: x.id,
          path: x.dir.slice(w.dir.length + 1),
          bundle: made('bundle'),
          ...gitOut(x, proj(host, x.projectId).origin),
        })),
        chats: made(JSON.stringify(chats.map((s) => movedChat(s)))),
        meta: metaOut(host, w),
      }
    },
    // hostd's refusals; no revive.
    'workspace.importTask': (host, p) => {
      const h = H(host),
        x = proj(host, p.project),
        at = landRepos(x, h.projects, p.trees),
        none = p.trees.filter((_, i) => !at[i])
      if (none.length)
        throw new HostError(
          'refused',
          `project ${x.name} here has no repository for ${none.map((t) => (t.origin ? `${t.path} (${t.origin})` : t.path)).join(', ')}; add it there first`,
        )
      const id = asWorkspaceId(rid()),
        dir = `${x.path}/.duckdock/${id}`
      const task: Workspace = { ...workspace(id, x, null), ...rowIn(p.meta, p.fromHost), dir, mode: 'task' }
      const trees = p.trees.map((t, i): Workspace => {
        const y = at[i]!,
          there = h.workspaces.find((w) => w.projectId === y.id && w.branch === t.branch)
        if (there && p.onDiverged !== 'rename')
          throw new HostError('diverged', `diverged: branch ${t.branch} here has commits the moved one lacks`)
        return {
          ...workspace(rid(), y, there ? `${t.branch}-moved-1` : t.branch),
          name: p.meta.name,
          dir: dir + y.path.slice(x.path.length),
          parent: id,
          movedFrom: { host: p.fromHost, workspace: t.workspace },
        }
      })
      h.workspaces.push(task, ...trees)
      const chats = JSON.parse(blobOf(p.chats.token).toString()) as MovedChat[]
      for (const b of [p.chats, ...p.trees.map((t) => t.bundle)]) rmSync(blob(b.token), { force: true })
      landChats(host, task, chats, p.fromHost)
      for (const w of [task, ...trees]) wsRow(host, w)
      return task
    },
    'blob.read': (_, p) => {
      const data = blobOf(p.token).toString('base64')
      rmSync(blob(p.token), { force: true })
      return { data, eof: true }
    },
    'blob.write': (_, p) => {
      const token = p.token ?? rid()
      appendFileSync(blob(token), Buffer.from(p.data, 'base64'))
      return { token, path: blob(token) }
    },
    // The mock's hosts keep no files: an empty set, so nothing is in it to read.
    'archive.list': () => ({ files: [], list: '1', roots: [] }),
    'archive.read': (_, p) => {
      throw new Error(`${p.path} is not in the archive set`)
    },
    // No mock host pulls its members: a hub's archive is empty.
    'archive.status': () => ({ hosts: {}, root: '/home/mock/.duckdock/archive' }),
    'archive.now': (_, p) => {
      throw new Error(`${p.host} is no member of this hub`)
    },
    'archive.restoreTo': (_, p) => {
      throw new Error(`${p.to} is no connected member`)
    },
    'archive.write': () => ({ skipped: true }), // the mock's hosts keep no files
    'archive.clean': () => ({ files: 0, bytes: 0 }),
    'archive.restore': (_, p) => {
      throw new Error(`restore ${p.stamp}: its state.db is not written`)
    },
  } satisfies Partial<Handlers>
  return { api, blobReader, blobHold }
}
