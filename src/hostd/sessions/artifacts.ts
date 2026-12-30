import { realpathSync, statSync } from 'node:fs'
import { appendFile, readFile } from 'node:fs/promises'
import { join, relative, resolve } from 'node:path'

import { sha256 } from '../../kits/kit.ts'
import { gitDirs, gitNames } from '../../node/git.ts'
import {
  type ArtifactThread,
  ARTIFACT_COPY,
  ARTIFACT_DIR,
  canThread,
  chatNames,
  COMMENT_WAKE,
  isDoc,
  isPage,
  mergeArtifacts,
  pageOf,
  type Params,
  type Result,
  type ScreenPin,
  type Session,
  type SessionId,
  tagsIn,
  threadMessage,
  type Workspace,
} from '../../protocol.ts'
import { unfence } from '../../protocol/handoff.ts'
import type { Ctx, Deps } from './sessions.ts'
import { createThreadStore } from './thread-store.ts'

const MAX_NOTES = 200, // a thread's notes: an agent in a loop stops here
  BEFORE_MAX = 8000 // characters of the notes that a chat called in gets

// A chat's results for the human: artifact.publish, url.ask, workspace.artifacts and the files' comment threads.
export function createArtifacts(cx: Deps, mods: () => Ctx) {
  const { db, must, redact, settings } = cx
  const threads = createThreadStore(db.raw)
  const labOn = () => {
    if (!settings.artifactsOn()) throw new Error('artifacts are off: turn them on in Settings, Artifacts')
  }
  // Threads are on files (artifacts) and on pages (the screen): each by its own lab.
  const onHere = (path: string) => (isPage(path) ? settings.screenOn() : settings.artifactsOn())
  const threadsOn = (path?: string) => {
    if (path === undefined ? settings.screenOn() : onHere(path)) return
    if (path !== undefined && isPage(path)) throw new Error('the screen is off: turn it on in Settings, Screen')
    labOn()
  }
  // A secret that the page shows is not kept: the key it stands in goes, and the pin finds its element by the others.
  const cleanPin = (pin: ScreenPin, secrets: Record<string, string>): ScreenPin => {
    const out = { ...pin }
    for (const k of ['testid', 'id', 'role', 'name', 'text'] as const)
      if (pin[k] !== undefined && redact(pin[k], secrets) !== pin[k]) delete out[k]
    return { ...out, only: pin.only.filter((k) => out[k] !== undefined && (k !== 'name' || out.role === pin.role)) }
  }
  const mustThread = (id: string) => {
    const t = threads.get(id)
    if (!t) throw new Error(`no thread ${id}`)
    return t
  }
  // The chats of s's project that text calls by @<name>, but not.
  const called = (text: string, s: Session, not?: SessionId) => {
    const project = s.workspace.projectId
    const names = chatNames(db.inProject(project).filter((c) => canThread(c, project) && c.id !== not))
    return tagsIn(text, names).flatMap((x) => (x.kind === 'chat' ? [x.ref] : []))
  }
  const who = (id: SessionId) => ((c) => (c?.handle ? `@${c.handle}` : id))(db.get(id))
  const isIn = (t: ArtifactThread, id: SessionId) => t.session === id || !!t.chats?.includes(id)
  // The picture of a thread, while its chat still has it.
  const picture = (t: ArtifactThread) => {
    try {
      return t.shot && mods().imageOf(t.session, t.shot).data
    } catch {
      return undefined
    }
  }
  // w's name for a chat of another workspace; '' for one of its own.
  const elsewhere = (w: Workspace, s: Session) => (s.workspace.id === w.id ? '' : (w.label ?? w.name))
  // The notes as a chat that comes later gets them, the newest whole. Other agents wrote some: fenced as untrusted, and
  // a line of a note never looks like a note of its own.
  const before = (t: ArtifactThread) => {
    const out: string[] = []
    let size = 0
    for (const n of t.notes.toReversed()) {
      const line = `- ${n.by === 'human' ? 'the human' : who(n.session ?? t.session)}: ${n.text.replaceAll('\n', '\n  ')}`
      if ((size += line.length) > BEFORE_MAX) break
      out.unshift(line)
    }
    return `<duckdock-message>\n${unfence(out.join('\n'))}\n</duckdock-message>`
  }
  // A file of w as git names it (./a.md is a.md; a link in the tree keeps its own); fileIn refuses one out of the tree.
  const inTree = (w: Workspace, path: string) => {
    const { root } = mods().fileIn(w, path)
    return relative(root, resolve(root, path))
  }
  // The same name for a path that need not exist (a file gone keeps its threads).
  const named = (w: Workspace, path: string) => {
    if (isPage(path)) return pageOf(path)
    const root = mods().dirOf(w)
    return relative(root, resolve(root, path))
  }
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
    const common = gitDirs(root)?.common // a worktree's excludes are the common dir's
    if (!common) return // a folder workspace: no git, or a parent repo's
    const file = join(common, 'info/exclude')
    const line = `/${dir}/`
    const has = await readFile(file, 'utf8').catch(() => '')
    if (!has.split('\n').includes(line)) await appendFile(file, `${has && !has.endsWith('\n') ? '\n' : ''}${line}\n`)
  }

  // At an agent's start (sessions/agent.ts MCP spec): the Labs' artifacts off, none; on, its Claude Doc copies' folder
  // unless artifactCopy is off.
  function artifactsFor(s: Session): false | { copy?: string } {
    if (!settings.artifactsOn()) return false
    const e = settings.effective(s.workspace.projectId)
    if (!(e.artifactCopy ?? ARTIFACT_COPY)) return {}
    const copy = e.artifactDir ?? ARTIFACT_DIR
    // off the start's path (its order of events holds); a read-only .git: the copies show as changed, nothing breaks
    void exclude(s.workspace, copy).catch(() => {})
    return { copy }
  }

  const api = {
    artifactPublish(p: Params<'artifact.publish'>): Result<'artifact.publish'> {
      labOn()
      const s = must(mods().chatCaller(p.token)) // a line's chat talks to the line alone
      const w = mods().mustWs(s.workspace.id)
      const path = inTree(w, p.path) // its refusal says why
      if (mtime(w, p.path) === null) throw new Error(`not a file: ${p.path}`)
      mods().append(s.id, {
        type: 'artifact',
        path,
        ...(p.title && { title: p.title }),
        ...(p.note && { note: p.note }),
        ...(p.url && { url: p.url }),
      })
      return {}
    },

    // The agent's or its command's link for the human (open_ask): a card on its chat, opened by the human's click alone.
    urlAsk(p: Params<'url.ask'>): Result<'url.ask'> {
      const s = must(mods().chatCaller(p.token))
      mods().append(s.id, { type: 'open_ask', url: p.url, by: p.by ?? 'agent', ...(p.note && { note: p.note }) })
      return {}
    },

    // A workspace's threads whose chat is still there (a removed chat's stay out of sight); a file gone keeps its own.
    artifactThreads(p: Params<'artifact.threads'>): Result<'artifact.threads'> {
      const w = mods().mustWs(p.id)
      return threads.list(w.id, p.path === undefined ? undefined : named(w, p.path)).filter((t) => db.get(t.session))
    },

    // The human's note goes to the thread's chat as a message: at once as the human's send goes (it may steer), or
    // after the turn (commentWake idle). It is stored once the send took it: a refused send (an archived chat, a full
    // queue) stores nothing.
    async artifactComment(p: Params<'artifact.comment'>): Promise<Result<'artifact.comment'>> {
      threadsOn(p.path)
      const w = mods().mustWs(p.id),
        page = isPage(p.path) ? pageOf(p.path) : undefined
      if (page === '') throw new Error('path must be a file or a page')
      const path = page ?? inTree(w, p.path)
      if (!page && mtime(w, p.path) === null) throw new Error(`not a file: ${p.path}`)
      const note = { by: 'human' as const, text: p.text, at: Date.now() }
      const was = p.thread ? mustThread(p.thread) : undefined
      if (was && (was.ws !== w.id || was.path !== path)) throw new Error(`thread ${p.thread} is not on ${path}`)
      if (was && was.notes.length >= MAX_NOTES) throw new Error(`thread ${was.id} is full (${MAX_NOTES} notes)`)
      const from = was?.session ?? p.session
      if (!from) throw new Error('a new thread needs its chat (session)')
      const own = must(from)
      if (!was && own.workspace.id !== w.id) throw new Error(`chat ${own.id} is not in workspace ${w.name}`)
      // @<name> sends the note to those chats alone; a new thread is then the first one's that takes it
      const tags = called(p.text, own),
        to = tags.length ? tags : [own.id]
      // an agent reads no secret of its chat off a page
      const secrets: Record<string, string> = Object.assign({}, ...to.map((id) => mods().liveSecrets(id))),
        quote = page && p.quote ? redact(p.quote, secrets) : p.quote,
        shot = was || !page ? undefined : p.shot
      const t = was ?? {
        id: threads.newId(),
        ws: w.id,
        path,
        ...(quote && { quote }),
        ...(page && p.pin && { pin: cleanPin(p.pin, secrets) }),
        ...(shot && { shot: sha256(Buffer.from(shot, 'base64')) }), // the id that the chat keeps it by (node/images.ts)
      }
      const calm = (settings.effective(w.projectId).commentWake ?? COMMENT_WAKE) === 'idle'
      let stored: ArtifactThread | undefined
      const missed: { chat: SessionId; why: unknown }[] = []
      for (const id of to) {
        const late = !!was && !isIn(was, id)
        try {
          const pic = shot ?? (late ? picture(was) : undefined),
            from = elsewhere(w, must(id))
          await mods().api.send(
            {
              session: id,
              text: threadMessage(
                { ...t, path: from && !page ? `${path} (workspace ${from})` : path },
                p.text,
                late ? before(was) : '',
              ),
              ...(pic && { images: [{ mime: 'image/jpeg' as const, data: pic }] }),
            },
            { queue: true, ...(calm && { calm }) },
          )
        } catch (why) {
          missed.push({ chat: id, why })
          continue
        }
        // at once, on the thread as it is by now: its agent may answer before the next chat has the note
        if (!stored)
          stored = was ? threads.note(mustThread(was.id), note, 'open') : threads.open({ ...t, session: id }, note)
        threads.call(mustThread(t.id), [id])
      }
      if (!stored) throw missed[0]!.why
      return {
        ...mustThread(t.id),
        ...(missed.length && {
          missed: missed.map((m) => `${who(m.chat)}: ${m.why instanceof Error ? m.why.message : String(m.why)}`),
        }),
      }
    },

    artifactResolve: (p: Params<'artifact.resolve'>): Result<'artifact.resolve'> =>
      threads.note(mustThread(p.thread), null, p.open ? 'open' : 'resolved'),

    // The agent's: the open threads its chat is in, and its answer in one of them. An @<name> in it calls that chat by a
    // post of the feed, whose limits hold: who wakes whom is the feed's rule alone.
    artifactThreadsOf(p: Params<'artifact.threads_of'>): Result<'artifact.threads_of'> {
      threadsOn(p.path)
      const s = must(mods().chatCaller(p.token))
      const w = mods().mustWs(s.workspace.id)
      const path = p.path === undefined ? undefined : named(w, p.path)
      return threads
        .openOf(s.id)
        .filter((t) => (path === undefined || t.path === path) && onHere(t.path))
        .map((t) => {
          const from = t.ws !== w.id && db.workspace(t.ws)
          return from ? { ...t, workspace: from.label ?? from.name } : t
        })
    },
    artifactReply(p: Params<'artifact.reply'>): Result<'artifact.reply'> {
      const s = must(mods().chatCaller(p.token))
      const t = mustThread(p.thread)
      threadsOn(t.path)
      if (!isIn(t, s.id)) throw new Error(`thread ${p.thread} belongs to another chat`)
      if (!p.text && !p.resolve) throw new Error('give text, resolve or both')
      if (p.text && t.notes.length >= MAX_NOTES) throw new Error(`thread ${t.id} is full (${MAX_NOTES} notes)`)
      // other chats read it: without the secrets of this one
      const text = p.text && redact(p.text, mods().liveSecrets(s.id))
      const note = text ? { by: 'agent' as const, session: s.id, text, at: Date.now() } : null
      const calls = text ? called(text, s, s.id) : []
      if (text && calls.length) {
        const ws = db.workspace(t.ws)
        // its refusal says why (the feed is off): the note then stays unsaid too
        mods().boardAs(
          s,
          `${text}\n\n[duckdock: comment thread ${t.id} on ${t.path}${ws && !isPage(t.path) ? ` (workspace ${ws.label ?? ws.name})` : ''}; artifact_threads shows it, answer in it with artifact_reply]`,
        )
        threads.call(t, calls)
      }
      return threads.note(t, note, p.resolve ? 'resolved' : t.state)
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
        .filter(({ e }) => e.doc || mtime(w, e.path) !== null) // gone, or now a link out of the tree; a doc has no file
      return mergeArtifacts(auto, published)
    },
  }
  return { api, artifactsFor }
}
