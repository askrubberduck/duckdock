// The rows of the project board (sessions/board.ts decides over them), and a hub member's posts that wait for the hub.
import type { Database } from 'bun:sqlite'
import { randomUUID } from 'node:crypto'

import {
  type BoardChat,
  CHAT_NOTES,
  type Channel,
  type ChannelMember,
  THREAD_NOTES,
  type FactoryNote,
  type Notifications,
  type Post,
  type PostAuthor,
  type PostId,
  type PostTag,
  type ProjectId,
  type RelayChat,
  type SessionId,
} from '../protocol.ts'
import { asChannelId, asProjectId, asSessionId } from '../protocol/ids.ts'
import { sqlIn, table } from './schema.ts'

type PostRow = {
  id: string
  project: string
  author: string
  parent: string | null
  text: string
  depth: number
  hidden: number
  woke: string
  stopped: number
  ts: number
  call: string
  note: string
  options: string
  channel: string
}
type ChannelRow = {
  id: string
  project: string
  name: string
  purpose: string
  by_chat: string
  ts: number
  closed: number | null
}
type MemberRow = { member: string; ts: number; joined: number | null; left_at: number | null }
type TagRow = { post: string; kind: PostTag['kind']; ref: string }

const POST_COLS =
  'p.id, p.project, p.author, p.parent, p.text, p.depth, p.hidden, p.woke, p.stopped, p.ts, p.call, p.note, p.options, p.channel'
// The human's read cursor of a project's board, in board_seen beside the chats'.
const humanKey = (project: string) => `human:${project}`

// The project board's rows (sessions/board.ts decides): posts, their tags, read cursors (each chat's, the human's per
// project) and each chat's chain depth. A chat's mute is its sessions row's (db.ts).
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
      woke TEXT NOT NULL DEFAULT '[]',
      dropped TEXT NOT NULL DEFAULT '[]',
      stopped INTEGER NOT NULL DEFAULT 0,
      ts INTEGER NOT NULL,
      call TEXT NOT NULL DEFAULT '',
      note TEXT NOT NULL DEFAULT '',
      tool INTEGER NOT NULL DEFAULT 0,
      options TEXT NOT NULL DEFAULT '',
      channel TEXT NOT NULL DEFAULT ''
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
  // A project's private channels (DD-224) and who is in each: a chat, or the human (joined once it took the call).
  table(
    raw,
    `
    CREATE TABLE IF NOT EXISTS channels (
      id TEXT PRIMARY KEY,
      project TEXT NOT NULL,
      name TEXT NOT NULL,
      purpose TEXT NOT NULL DEFAULT '',
      by_chat TEXT NOT NULL,
      ts INTEGER NOT NULL,
      closed INTEGER
    )
  `,
  )
  table(
    raw,
    `
    CREATE TABLE IF NOT EXISTS channel_members (
      channel TEXT NOT NULL,
      member TEXT NOT NULL,
      ts INTEGER NOT NULL,
      joined INTEGER,
      left_at INTEGER
    )
  `,
  )
  // A chat's wakes since the human last sent to it: its posts carry it as their depth.
  table(raw, 'CREATE TABLE IF NOT EXISTS board_chain (session TEXT PRIMARY KEY, depth INTEGER NOT NULL)')
  // The chats of the project's origin on other hosts (DD-236), as their relayed hatch named them; gone: left since.
  table(
    raw,
    `
    CREATE TABLE IF NOT EXISTS board_remote (
      chat TEXT PRIMARY KEY,
      project TEXT NOT NULL,
      host TEXT NOT NULL,
      json TEXT NOT NULL,
      gone INTEGER NOT NULL DEFAULT 0
    )
  `,
  )
  raw.run('CREATE INDEX IF NOT EXISTS posts_project_ts ON posts (project, ts)')
  raw.run('CREATE INDEX IF NOT EXISTS post_tags_post ON post_tags (post)')
  raw.run('CREATE INDEX IF NOT EXISTS post_tags_ref ON post_tags (kind, ref)')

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
    woke: (JSON.parse(r.woke) as string[]).map(asSessionId),
    stopped: !!r.stopped,
    ...(r.call && { call: JSON.parse(r.call) as NonNullable<Post['call']> }),
    ...(r.note && { note: r.note as FactoryNote }),
    ...(r.options && { options: JSON.parse(r.options) as NonNullable<Post['options']> }),
    ...(r.channel && { channel: asChannelId(r.channel) }),
  })
  const membersOf = (channel: string) =>
    raw
      .query<MemberRow, [string]>(
        'SELECT member, ts, joined, left_at FROM channel_members WHERE channel = ? ORDER BY rowid',
      )
      .all(channel)
      .map((m): ChannelMember => ({
        member: m.member === 'human' ? 'human' : asSessionId(m.member),
        ts: m.ts,
        ...(m.joined !== null && { joined: true }),
        ...(m.left_at !== null && { left: m.left_at }),
      }))
  const channelOf = (r: ChannelRow): Channel => ({
    id: asChannelId(r.id),
    project: asProjectId(r.project),
    name: r.name,
    purpose: r.purpose,
    by: asSessionId(r.by_chat),
    ts: r.ts,
    ...(r.closed !== null && { closed: r.closed }),
    members: membersOf(r.id),
  })
  const CHANNEL_COLS = 'id, project, name, purpose, by_chat, ts, closed'
  const MEMBER_OF = 'SELECT channel FROM channel_members WHERE member = ? AND left_at IS NULL'
  // Called in once: a member who left comes back as a new row.
  const addMember = (channel: string, member: string, ts: number) =>
    raw
      .query<{ n: number }, [string, string]>(
        'SELECT COUNT(*) AS n FROM channel_members WHERE channel = ? AND member = ? AND left_at IS NULL',
      )
      .get(channel, member)!.n
    || void raw.query('INSERT INTO channel_members (channel, member, ts) VALUES (?, ?, ?)').run(channel, member, ts)
  // A post's ts is unique in its project and grows: a cursor at one ts never skips a post written in the same ms.
  const nextTs = (project: string) =>
    Math.max(
      Date.now(),
      (raw.query<{ ts: number | null }, [string]>('SELECT MAX(ts) AS ts FROM posts WHERE project = ?').get(project)?.ts
        ?? 0) + 1,
    )

  return {
    // id: a relayed post's own (board.relay), kept so its replies and a second relay find it.
    insert(p: Omit<Post, 'id' | 'ts' | 'hidden' | 'woke' | 'stopped'> & { tool?: true; id?: PostId }): Post {
      const id = p.id ?? randomUUID()
      raw.transaction(() => {
        raw
          .query(
            'INSERT INTO posts (id, project, author, by_chat, parent, text, depth, ts, call, note, tool, options, channel) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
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
            p.call ? JSON.stringify(p.call) : '',
            p.note ?? '',
            p.tool ? 1 : 0,
            p.options?.length ? JSON.stringify(p.options) : '',
            p.channel ?? '',
          )
        for (const t of p.tags)
          raw.query('INSERT INTO post_tags (post, kind, ref) VALUES (?, ?, ?)').run(id, t.kind, 'ref' in t ? t.ref : '')
      })()
      return this.get(id)!
    },
    // A builder chat's review thread on the board: the factory's newest top-level task or rework to it (THREAD_NOTES).
    threadOf(project: ProjectId, chat: SessionId): Post | null {
      const sql = `
        SELECT ${POST_COLS} FROM posts p
        WHERE p.project = ? AND p.parent IS NULL AND json_extract(p.author, '$.kind') = 'factory'
          AND p.note IN (${sqlIn(THREAD_NOTES)})
          AND EXISTS (SELECT 1 FROM post_tags t WHERE t.post = p.id AND t.kind = 'chat' AND t.ref = ?)
        ORDER BY p.ts DESC
        LIMIT 1
      `
      const r = raw.query<PostRow, [string, string]>(sql).get(project, chat)
      return r ? postOf(r) : null
    },
    // The ts of the factory's newest post to the chat, and of its own newest factory_* call (0: none).
    lastPut: (chat: SessionId) =>
      raw
        .query<{ ts: number | null }, [string]>(
          `SELECT MAX(p.ts) AS ts FROM posts p JOIN post_tags t ON t.post = p.id WHERE t.kind = 'chat' AND t.ref = ? AND json_extract(p.author, '$.kind') = 'factory' AND p.note NOT IN (${sqlIn(CHAT_NOTES)})`,
        )
        .get(chat)?.ts ?? 0,
    // The handles the project's chat posts since ts carry, but notBy's.
    handles: (project: ProjectId, since: number, notBy = '') =>
      raw
        .query<{ h: string }, [string, number, string]>(
          "SELECT DISTINCT json_extract(author, '$.handle') AS h FROM posts WHERE project = ? AND ts > ? AND by_chat != ? AND h IS NOT NULL",
        )
        .all(project, since, notBy)
        .map((r) => r.h),
    lastCall: (chat: SessionId) =>
      raw
        .query<{ ts: number | null }, [string]>('SELECT MAX(ts) AS ts FROM posts WHERE by_chat = ? AND tool = 1')
        .get(chat)?.ts ?? 0,
    get(id: PostId): Post | null {
      const r = raw.query<PostRow, [string]>(`SELECT ${POST_COLS} FROM posts p WHERE p.id = ?`).get(id)
      return r ? postOf(r) : null
    },
    // What others answered to the chat's own posts after a ts, the newest first.
    replies: (chat: SessionId, after: number, limit: number): Post[] =>
      raw
        .query<PostRow, [string, number, string, number]>(
          `SELECT ${POST_COLS} FROM posts p JOIN posts o ON o.id = p.parent
          WHERE o.by_chat = ? AND p.ts > ? AND p.by_chat != ? AND p.hidden = 0 AND p.channel = '' ORDER BY p.ts DESC LIMIT ?`,
        )
        .all(chat, after, chat, limit)
        .map(postOf),
    // The human's page: newest first, hidden ones too.
    page(project: ProjectId, before = Number.MAX_SAFE_INTEGER, limit = 100): Post[] {
      return raw
        .query<PostRow, [string, number, number]>(
          `SELECT ${POST_COLS} FROM posts p WHERE p.project = ? AND p.ts < ? ORDER BY p.ts DESC LIMIT ?`,
        )
        .all(project, before, limit)
        .map(postOf)
    },
    // An agent's read: oldest first after a ts, hidden ones left out; ticket, mention: only posts tagging it; newest: the
    // limit keeps the newest ones, not the oldest.
    since(
      project: ProjectId,
      after: number,
      // reader: a chat's read, the channels it is in alone (none: the human's, or a redrive's, every channel)
      f: {
        ticket?: string
        mention?: SessionId
        notBy?: SessionId
        reader?: SessionId
        newest?: boolean
        limit: number
      },
    ): Post[] {
      const tag = f.ticket !== undefined ? ['ticket', f.ticket] : f.mention ? ['chat', f.mention] : null
      const sql = `
        SELECT ${POST_COLS} FROM posts p
        WHERE p.project = ? AND p.ts > ? AND p.hidden = 0 AND p.by_chat != ? AND p.note NOT IN (${sqlIn(CHAT_NOTES)})
        ${tag ? 'AND EXISTS (SELECT 1 FROM post_tags t WHERE t.post = p.id AND t.kind = ? AND t.ref = ?)' : ''}
        ${f.reader ? `AND (p.channel = '' OR p.channel IN (${MEMBER_OF}))` : ''}
        ORDER BY p.ts ${f.newest ? 'DESC' : ''}
        LIMIT ?
      `
      const rows = raw
        .query<PostRow, (string | number)[]>(sql)
        .all(project, after, f.notBy ?? '\u0000', ...(tag ?? []), ...(f.reader ? [f.reader] : []), f.limit)
      return (f.newest ? rows.toReversed() : rows).map(postOf)
    },
    channel: (id: string) =>
      ((r) => (r ? channelOf(r) : null))(
        raw.query<ChannelRow, [string]>(`SELECT ${CHANNEL_COLS} FROM channels WHERE id = ?`).get(id),
      ),
    // A project's open channel of that name.
    channelNamed: (project: ProjectId, name: string) =>
      ((r) => (r ? channelOf(r) : null))(
        raw
          .query<ChannelRow, [string, string]>(
            `SELECT ${CHANNEL_COLS} FROM channels WHERE project = ? AND name = ? AND closed IS NULL`,
          )
          .get(project, name),
      ),
    channels: (project: ProjectId) =>
      raw
        .query<ChannelRow, [string]>(`SELECT ${CHANNEL_COLS} FROM channels WHERE project = ? ORDER BY ts`)
        .all(project)
        .map(channelOf),
    // The open channels a chat is in.
    channelsOf: (chat: SessionId) =>
      raw
        .query<ChannelRow, [string]>(
          `SELECT ${CHANNEL_COLS} FROM channels WHERE closed IS NULL AND id IN (${MEMBER_OF}) ORDER BY ts`,
        )
        .all(chat)
        .map(channelOf),
    addChannel(c: { project: ProjectId; name: string; purpose: string; by: SessionId }, members: string[]) {
      const id = randomUUID(),
        ts = Date.now()
      raw.transaction(() => {
        raw
          .query('INSERT INTO channels (id, project, name, purpose, by_chat, ts) VALUES (?, ?, ?, ?, ?, ?)')
          .run(id, c.project, c.name, c.purpose, c.by, ts)
        for (const m of [c.by, ...members]) addMember(id, m, ts)
      })()
      return this.channel(id)!
    },
    addMember: (channel: string, member: string) => addMember(channel, member, Date.now()),
    leave: (channel: string, member: string) =>
      void raw
        .query('UPDATE channel_members SET left_at = ? WHERE channel = ? AND member = ? AND left_at IS NULL')
        .run(Date.now(), channel, member),
    join: (channel: string) =>
      void raw
        .query("UPDATE channel_members SET joined = ? WHERE channel = ? AND member = 'human' AND left_at IS NULL")
        .run(Date.now(), channel),
    close: (channel: string) =>
      void raw.query('UPDATE channels SET closed = ? WHERE id = ? AND closed IS NULL').run(Date.now(), channel),
    seen: (session: SessionId | string) =>
      raw.query<{ ts: number }, [string]>('SELECT ts FROM board_seen WHERE session = ?').get(session)?.ts ?? 0,
    setSeen: (session: SessionId | string, ts: number) =>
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
    // A chat the post will never wake (the wake cap, a muted author): kept so a hostd restart does not queue it again.
    drop: (id: PostId, chat: SessionId) =>
      void raw.query("UPDATE posts SET dropped = json_insert(dropped, '$[#]', ?) WHERE id = ?").run(chat, id),
    dropped: (id: PostId) =>
      (
        JSON.parse(
          raw.query<{ dropped: string }, [string]>('SELECT dropped FROM posts WHERE id = ?').get(id)?.dropped ?? '[]',
        ) as string[]
      ).map(asSessionId),
    // A chat the post woke: its woke list gains it.
    woke(id: PostId, chat: SessionId): Post | null {
      raw.query("UPDATE posts SET woke = json_insert(woke, '$[#]', ?) WHERE id = ?").run(chat, id)
      return this.get(id)
    },
    stop(id: PostId): Post | null {
      raw.query('UPDATE posts SET stopped = 1 WHERE id = ?').run(id)
      return this.get(id)
    },
    // A remote chat came (hatch) or went (gone), as its host's relayed note says.
    remote: (project: ProjectId, host: string, chat: RelayChat, gone: boolean) =>
      void raw
        .query('INSERT OR REPLACE INTO board_remote (chat, project, host, json, gone) VALUES (?, ?, ?, ?, ?)')
        .run(chat.id, project, host, JSON.stringify(chat), gone ? 1 : 0),
    remoteChats: (project: ProjectId): BoardChat[] =>
      raw
        .query<{ host: string; json: string }, [string]>(
          'SELECT host, json FROM board_remote WHERE project = ? AND gone = 0 ORDER BY rowid',
        )
        .all(project)
        .map((r) => ({ ...(JSON.parse(r.json) as RelayChat), host: r.host })),
    // At the project's newest post at least: a post's ts may run ahead of the clock (nextTs).
    humanSeen: (project: ProjectId) =>
      void raw
        .query(
          'INSERT INTO board_seen (session, ts) VALUES (?, ?) ON CONFLICT (session) DO UPDATE SET ts = excluded.ts',
        )
        .run(humanKey(project), Math.max(Date.now(), nextTs(project) - 1)),
  }
}

// A member's posts for its hub (hub.post, DD-236), oldest first, kept till sent on the hub's connection: a post written
// while the hub is away goes at its next join.
export function createOutbox(raw: Database) {
  table(raw, 'CREATE TABLE IF NOT EXISTS board_outbox (seq INTEGER PRIMARY KEY, json TEXT NOT NULL)')
  return {
    add: (p: Omit<Notifications['hub.post'], 'epoch'>) =>
      void raw.query('INSERT INTO board_outbox (json) VALUES (?)').run(JSON.stringify(p)),
    all: () =>
      raw
        .query<{ seq: number; json: string }, []>('SELECT seq, json FROM board_outbox ORDER BY seq')
        .all()
        .map((r) => ({ seq: r.seq, p: JSON.parse(r.json) as Omit<Notifications['hub.post'], 'epoch'> })),
    drop: (seq: number) => void raw.query('DELETE FROM board_outbox WHERE seq = ?').run(seq),
    clear: () => void raw.run('DELETE FROM board_outbox'),
  }
}
export type Outbox = ReturnType<typeof createOutbox>

// Project.boardYou: posts tagging @human since the human last opened the project's board, hidden ones left out.
export const boardYou = (raw: Database, project: ProjectId) =>
  raw
    .query<{ n: number }, [string, string, string]>(
      `
      SELECT count(*) AS n FROM posts p
      WHERE p.project = ? AND p.hidden = 0 AND p.ts > coalesce((SELECT ts FROM board_seen WHERE session = ?), 0)
        AND EXISTS (SELECT 1 FROM post_tags t WHERE t.post = p.id AND t.kind = 'human' AND t.ref = ?)
    `,
    )
    .get(project, humanKey(project), '')!.n
