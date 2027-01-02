// A workspace's files: its diff, what it reads, and its documents with their threads.
import { Duration } from '../../lib/time.ts'
import {
  byteType,
  canThread,
  chatNames,
  isDoc,
  isPage,
  mergeArtifacts,
  pageOf,
  tagsIn,
  threadMessage,
} from '../../protocol.ts'
import type { Artifact, ArtifactThread } from '../../protocol.ts'
import type { Ctx, Deps, Handlers } from './index.ts'
import { expand, FILES, OUTSIDE, PATCH_BRANCH, PATCH_TURN, stat } from './seed.ts'
import type { Rows } from './workspaces-core.ts'

// A 1×1 png: what the mock's logo.png reads as bytes.
const PIXEL = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='

export function createFiles(cx: Deps, mods: () => Ctx, { chatsIn }: Rows) {
  const { H, ws } = cx
  const threads = new Map<string, ArtifactThread>() // artifact.comment's, by id, as hostd keeps them
  const gitName = (path: string) => (isPage(path) ? pageOf(path) : path.replace(/^(\.\/)+/, '')) // as hostd names a file (./a.md is a.md) or a page
  const commitsNow = () => [
    { sha: 'c2'.padEnd(40, '0'), subject: 'wire the panel', at: Date.now() - Duration.Minute },
    { sha: 'c1'.padEnd(40, '0'), subject: 'start', at: Date.now() - Duration.Hour },
  ]
  const api = {
    'workspace.diff': (host, p) => {
      const { branch } = ws(host, p.id)
      const written = chatsIn(host, p.id).flatMap((s) => {
        const evs = mods().events(s.id)
        return evs.flatMap((e) =>
          e.type === 'tool_call' && e.id.startsWith('mw') && evs.some((r) => r.type === 'tool_result' && r.id === e.id)
            ? [(e.input as { file_path: string }).file_path]
            : [],
        )
      })
      // written first: a refresh lists them before the file picked. A stack's lower PR as base: only this PR's own part.
      const patch =
        written
          .map(
            (f) =>
              `diff --git a/${f} b/${f}\nnew file mode 100644\n--- /dev/null\n+++ b/${f}\n@@ -0,0 +1 @@\n+written\n`,
          )
          .join('')
        + (p.turn === undefined && p.commit === undefined && !p.uncommitted && (!p.base || p.base === 'main')
          ? PATCH_BRANCH
          : PATCH_TURN)
      const commits = commitsNow()
      if (p.turn !== undefined || p.commit !== undefined || p.uncommitted || p.pr !== undefined)
        return { patch, stat: stat(patch), commits }
      return {
        patch,
        stat: stat(patch).map((x) => ({ ...x, revertable: true })),
        at: { base: '0000000', head: '1111111', branch },
        commits,
      }
    },
    // The chats' turns with files, as hostd's; the newest commit is the newest ended turn's, the other one is no turn's.
    'workspace.log': (host, p) => {
      const w = ws(host, p.id)
      const turns = chatsIn(host, w.parent ?? w.id)
        .flatMap((s) => {
          const evs = mods().events(s.id)
          return evs.flatMap((e, i) => {
            if (e.type !== 'turn_end' || !e.diffstat?.length) return []
            const sum = (k: 'added' | 'removed') => e.diffstat!.reduce((n, f) => n + f[k], 0)
            const u = evs.slice(0, i).findLast((x) => x.type === 'user')
            return [
              {
                session: s.id,
                turn: e.turn,
                at: u?.ts ?? e.ts,
                text: u?.type === 'user' ? u.text.trim().split('\n')[0]!.slice(0, 200) : '',
                added: sum('added'),
                removed: sum('removed'),
              },
            ]
          })
        })
        .sort((a, b) => b.at - a.at)
      const [last, first] = commitsNow(),
        by = turns[0]
      return {
        commits: [
          { ...last!, unpushed: true as const, ...(by && { turn: { session: by.session, turn: by.turn } }) },
          first!,
        ],
        turns,
      }
    },
    // The mock's diffs name no trees (no git here, as hostd outside one), so no tree has the file.
    'workspace.blob': (host, p) => {
      ws(host, p.id)
      throw new Error(`no file ${p.path} in ${p.tree.slice(0, 7)}`)
    },
    'workspace.artifacts': (host, p): Artifact[] => {
      ws(host, p.id)
      // The branch's changed documents, as hostd lists them; the mock's files have no mtime: its last commit's.
      const auto = api['workspace.diff'](host, { id: p.id })
        .stat.filter(({ path }) => isDoc(path))
        .map(({ path }) => ({ path, kind: 'auto' as const, at: Date.now() - Duration.Minute }))
      const published = chatsIn(host, p.id).flatMap((s) =>
        mods()
          .events(s.id)
          .flatMap((e) => (e.type === 'artifact' ? [{ e, session: s.id }] : [])),
      )
      return mergeArtifacts(auto, published)
    },
    'artifact.threads': (host, p): ArtifactThread[] => (
      ws(host, p.id),
      [...threads.values()].filter((t) => t.ws === p.id && (p.path === undefined || t.path === gitName(p.path)))
    ),
    // hostd's checks and order (sent, then stored); the mock keeps no Labs state of its own (settings.labs).
    'artifact.comment': (host, p): ArtifactThread => {
      const w = ws(host, p.id)
      const path = gitName(p.path)
      if (!isPage(path) && !FILES.includes(path)) throw new Error(`not a file: ${p.path}`)
      const note = { by: 'human' as const, text: p.text, at: Date.now() }
      const was = p.thread ? threads.get(p.thread) : undefined
      if (p.thread && !was) throw new Error(`no thread ${p.thread}`)
      if (was && (was.ws !== w.id || was.path !== path)) throw new Error(`thread ${p.thread} is not on ${path}`)
      const to = was?.session ?? p.session
      if (!to) throw new Error('a new thread needs its chat (session)')
      const s = H(host).sessions.find((x) => x.id === to)
      if (!s) throw new Error(`no session ${to}`)
      if (s.workspace.id !== w.id) throw new Error(`chat ${s.id} is not in workspace ${w.name}`)
      const project = s.workspace.projectId,
        names = chatNames(H(host).sessions.filter((c) => canThread(c, project))),
        tags = tagsIn(p.text, names).flatMap((x) => (x.kind === 'chat' ? [x.ref] : [])),
        own = was?.session ?? tags[0] ?? s.id,
        chats = [...new Set([...(was?.chats ?? []), ...tags])].filter((id) => id !== own),
        called = chats.length ? { chats } : {}
      const t: ArtifactThread = was
        ? { ...was, ...called, state: 'open', notes: [...was.notes, note] }
        : {
            id: `t${threads.size + 1}`,
            ws: w.id,
            path,
            ...(p.quote && { quote: p.quote }),
            ...(p.pin && { pin: p.pin }),
            session: own,
            ...called,
            state: 'open',
            at: note.at,
            notes: [note],
          }
      for (const session of tags.length ? tags : [own])
        cx.call(host, 'session.send', { session, text: threadMessage(t, p.text) })
      threads.set(t.id, t)
      return t
    },
    'artifact.resolve': (_host, p): ArtifactThread => {
      const t = threads.get(p.thread)
      if (!t) throw new Error(`no thread ${p.thread}`)
      const next = { ...t, state: p.open ? ('open' as const) : ('resolved' as const) }
      threads.set(t.id, next)
      return next
    },
    'workspace.files': (host, p) => (ws(host, p.id), { files: FILES, truncated: false }),
    'workspace.read': (host, p) => {
      ws(host, p.id)
      const abs = expand(host, p.path),
        real = abs.startsWith('/') ? abs : undefined
      if (real ? !OUTSIDE.some((f) => expand(host, f) === real) : !FILES.includes(p.path))
        throw new Error(`no such file: ${p.path}`)
      // The mock's one bytes file is logo.png: PIXEL's own type.
      if (p.as === 'bytes' && byteType(p.path))
        return { path: p.path, size: 68, binary: true, truncated: false, text: null, data: PIXEL }
      if (real) {
        const text = `# ${p.path}\n\nmock contents\n`
        return { path: p.path, real, size: text.length, binary: false, truncated: false, text }
      }
      if (p.path.endsWith('.png')) return { path: p.path, size: 4096, binary: true, truncated: false, text: null }
      const big = p.path.endsWith('.log')
      const text = big ? 'line\n'.repeat(2000) : `// mock contents of ${p.path}\nexport const x = 1;\n`
      return { path: p.path, size: big ? 3 << 20 : text.length, binary: false, truncated: big, text }
    },
  } satisfies Partial<Handlers>
  return { api }
}
