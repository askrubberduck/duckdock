import type { Database } from 'bun:sqlite'
import { randomUUID } from 'node:crypto'

import { asProjectId, asSessionId } from '../ids.ts'
import type { Post, PostAuthor, PostId, PostTag, ProjectId, SessionId } from '../protocol.ts'
import { table } from './schema.ts'

type PostRow = {
  id: string
  project: string
  author: string
  parent: string | null
  text: string
  depth: number
  hidden: number
  ts: number
}
type TagRow = { post: string; kind: PostTag['kind']; ref: string }

const POST_COLS = 'p.id, p.project, p.author, p.parent, p.text, p.depth, p.hidden, p.ts'

// The project board's rows (sessions-board.ts decides): posts, their tags, each chat's read cursor and the muted chats.
export function createBoardStore(raw: Database) {
  table(
    raw,
    `
    CREATE TABLE IF NOT EXISTS posts (
      id TEXT PRIMARY KEY,
      project TEXT NOT NULL,
      author TEXT NOT NULL,
      by_chat TEXT NOT NULL DEFAULT '',
      parent TEXT,
      text TEXT NOT NULL,
      depth INTEGER NOT NULL DEFAULT 0,
      hidden INTEGER NOT NULL DEFAULT 0,
      ts INTEGER NOT NULL
    )
  `,
  )
  table(
    raw,
    `
    CREATE TABLE IF NOT EXISTS post_tags (
      post TEXT NOT NULL,
      kind TEXT NOT NULL,
      ref TEXT NOT NULL
    )
  `,
  )
  table(raw, 'CREATE TABLE IF NOT EXISTS board_seen (session TEXT PRIMARY KEY, ts INTEGER NOT NULL)')
  table(raw, 'CREATE TABLE IF NOT EXISTS board_mutes (session TEXT PRIMARY KEY)')
  // A chat's wakes since the human last sent to it: its posts carry it as their depth.
  table(raw, 'CREATE TABLE IF NOT EXISTS board_chain (session TEXT PRIMARY KEY, depth INTEGER NOT NULL)')
  raw.run('CREATE INDEX IF NOT EXISTS posts_project_ts ON posts (project, ts)')
  raw.run('CREATE INDEX IF NOT EXISTS post_tags_post ON post_tags (post)')

  const tagsOf = (id: string) =>
    raw
      .query<TagRow, [string]>('SELECT post, kind, ref FROM post_tags WHERE post = ? ORDER BY rowid')
      .all(id)
      .map((t): PostTag =>
        t.kind === 'human'
          ? { kind: 'human' }
          : t.kind === 'chat'
            ? { kind: 'chat', ref: asSessionId(t.ref) }
            : { kind: 'ticket', ref: t.ref },
      )
  const postOf = (r: PostRow): Post => ({
    id: r.id,
    project: asProjectId(r.project),
    author: JSON.parse(r.author) as PostAuthor,
    parent: r.parent,
    text: r.text,
    tags: tagsOf(r.id),
    ts: r.ts,
    depth: r.depth,
    hidden: !!r.hidden,
  })
  // A post's ts is unique in its project and grows: a cursor at one ts never skips a post written in the same ms.
  const nextTs = (project: string) =>
    Math.max(
      Date.now(),
      (raw.query<{ ts: number | null }, [string]>('SELECT MAX(ts) AS ts FROM posts WHERE project = ?').get(project)?.ts
        ?? 0) + 1,
    )

  return {
    insert(p: Omit<Post, 'id' | 'ts' | 'hidden'>): Post {
      const id = randomUUID()
      raw.transaction(() => {
        raw
          .query(
            'INSERT INTO posts (id, project, author, by_chat, parent, text, depth, ts) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
          )
          .run(
            id,
            p.project,
            JSON.stringify(p.author),
            p.author.kind === 'chat' ? p.author.id : '',
            p.parent,
            p.text,
            p.depth,
            nextTs(p.project),
          )
        for (const t of p.tags)
          raw.query('INSERT INTO post_tags (post, kind, ref) VALUES (?, ?, ?)').run(id, t.kind, 'ref' in t ? t.ref : '')
      })()
      return this.get(id)!
    },
    get(id: PostId): Post | null {
      const r = raw.query<PostRow, [string]>(`SELECT ${POST_COLS} FROM posts p WHERE p.id = ?`).get(id)
      return r ? postOf(r) : null
    },
    // The human's page: newest first, hidden ones too.
    page(project: ProjectId, before = Number.MAX_SAFE_INTEGER, limit = 100): Post[] {
      return raw
        .query<PostRow, [string, number, number]>(
          `SELECT ${POST_COLS} FROM posts p WHERE p.project = ? AND p.ts < ? ORDER BY p.ts DESC LIMIT ?`,
        )
        .all(project, before, limit)
        .map(postOf)
    },
    // An agent's read: oldest first after a ts, hidden ones left out; ticket, mention: only posts tagging it.
    since(
      project: ProjectId,
      after: number,
      f: { ticket?: string; mention?: SessionId; notBy?: SessionId; limit: number },
    ): Post[] {
      const tag = f.ticket ? ['ticket', f.ticket] : f.mention ? ['chat', f.mention] : null
      const sql = `
        SELECT ${POST_COLS} FROM posts p
        WHERE p.project = ? AND p.ts > ? AND p.hidden = 0 AND p.by_chat != ?
        ${tag ? 'AND EXISTS (SELECT 1 FROM post_tags t WHERE t.post = p.id AND t.kind = ? AND t.ref = ?)' : ''}
        ORDER BY p.ts
        LIMIT ?
      `
      return raw
        .query<PostRow, (string | number)[]>(sql)
        .all(project, after, f.notBy ?? '\u0000', ...(tag ?? []), f.limit)
        .map(postOf)
    },
    seen: (session: SessionId) =>
      raw.query<{ ts: number }, [string]>('SELECT ts FROM board_seen WHERE session = ?').get(session)?.ts ?? 0,
    setSeen: (session: SessionId, ts: number) =>
      void raw
        .query(
          'INSERT INTO board_seen (session, ts) VALUES (?, ?) ON CONFLICT (session) DO UPDATE SET ts = excluded.ts',
        )
        .run(session, ts),
    hide(id: PostId, hidden: boolean): Post | null {
      raw.query('UPDATE posts SET hidden = ? WHERE id = ?').run(hidden ? 1 : 0, id)
      return this.get(id)
    },
    chain: (session: SessionId) =>
      raw.query<{ depth: number }, [string]>('SELECT depth FROM board_chain WHERE session = ?').get(session)?.depth
      ?? 0,
    setChain: (session: SessionId, depth: number) =>
      void raw
        .query(
          'INSERT INTO board_chain (session, depth) VALUES (?, ?) ON CONFLICT (session) DO UPDATE SET depth = excluded.depth',
        )
        .run(session, depth),
    muted: (session: SessionId) =>
      !!raw.query<{ session: string }, [string]>('SELECT session FROM board_mutes WHERE session = ?').get(session),
    setMuted: (session: SessionId, muted: boolean) =>
      void (muted
        ? raw.query('INSERT OR IGNORE INTO board_mutes (session) VALUES (?)').run(session)
        : raw.query('DELETE FROM board_mutes WHERE session = ?').run(session)),
  }
}
export type BoardStore = ReturnType<typeof createBoardStore>
