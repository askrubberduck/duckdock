// The mock's feed: its posts and channels, a chat's place in them, and the calls of agents that the mock has none for.

import { Duration } from '../../lib/time.ts'
import {
  chatNames,
  feedOffBy,
  humanIn,
  liveIn,
  outOfFeed,
  tagsIn,
  BOARD_PAGE,
  MAX_MESSAGE,
  HostError,
} from '../../protocol.ts'
import type { Channel, Post, Session } from '../../protocol.ts'
import { asChannelId } from '../../protocol/ids.ts'
import type { Ctx, Deps, Handlers } from './index.ts'
import type { Core } from './sessions-core.ts'

export function createBoard(cx: Deps, mods: () => Ctx, c: Core) {
  const { hosts, H, emit } = cx
  const { find, row } = c
  const board = new Map<string, Post[]>() // by host
  const channels = new Map<string, Channel[]>() // by host
  const openChannel = (host: string, project: string, id: string) => {
    const c = channels.get(host)?.find((x) => x.id === id)
    if (!c || c.project !== project || c.closed) throw new HostError('channel', `no open channel ${id} in this project`)
    return c
  }
  // Session.feedOff by hostd's rule (feedOffBy), again after a level moved: its chat's own flag kept here.
  const chatsOff = new Set<string>()
  const refeed = (host: string) => {
    const h = H(host),
      labs = mods().labsOn(host)
    for (const s of h.sessions) {
      const p = h.projects.find((x) => x.id === s.workspace.projectId)
      const off = feedOffBy(
        { labs, project: p?.feed !== false },
        { workspace: s.workspace, ...(chatsOff.has(s.id) && { feedOff: 'chat' as const }) },
      )
      if (off) s.feedOff = off
      else delete s.feedOff
    }
    emit({ type: 'hosts', host })
  }
  // hostd's boardChat: a quiet factory post when a chat comes or leaves (not a subchat), while it is in the feed
  const boardChat = (host: string, s: Session, note: 'hatch' | 'gone') => {
    if (s.parent || s.reviewOf || s.feedOff) return
    if (note === 'gone')
      for (const c of channels.get(host) ?? [])
        for (const m of c.members) if (m.member === s.id && m.left === undefined) m.left = Date.now() // out of its channels
    const list = board.get(host) ?? []
    const post: Post = {
      id: crypto.randomUUID(),
      project: s.workspace.projectId,
      author: { kind: 'factory' },
      parent: null,
      text: s.title,
      tags: [{ kind: 'chat', ref: s.id }],
      ts: Math.max(Date.now(), (list.at(-1)?.ts ?? 0) + 1),
      depth: 0,
      hidden: false,
      woke: [],
      stopped: false,
      note,
    }
    board.set(host, [...list, post])
    emit({ type: 'post', host, ...post, new: true })
  }
  // A board to look at: a label's task, a chat's question to the human with options, a reply that inherits its label.
  {
    const h = hosts[0]!,
      [a, b = a] = h.sessions.filter((x) => x.workspace.projectId === h.sessions[0]?.workspace.projectId)
    if (a) {
      const at = (min: number) => Date.now() - min * Duration.Minute,
        base = { project: a.workspace.projectId, depth: 0, hidden: false, woke: [], stopped: false }
      const chat = (x: Session) => ({ kind: 'chat' as const, id: x.id, title: x.title })
      board.set(h.name, [
        {
          ...base,
          id: 'bd-task',
          author: { kind: 'factory' },
          parent: null,
          text: 'duckdock factory: do the task below in this worktree.\n\n---\nDD-153: Hub claims and a member leaving',
          tags: [
            { kind: 'chat', ref: a.id },
            { kind: 'ticket', ref: 'DD-153' },
          ],
          ts: at(90),
          note: 'task',
          woke: [a.id],
        },
        {
          ...base,
          id: 'bd-ask',
          author: chat(a),
          parent: null,
          text: '@human Release the hub claim when a member leaves? Now it waits 30 minutes for the timeout.',
          tags: [{ kind: 'ticket', ref: 'DD-153' }, { kind: 'human' }],
          ts: at(20),
          options: [{ label: 'Release at once' }, { label: 'Wait 10 minutes', description: 'a member may come back' }],
        },
        {
          ...base,
          id: 'bd-re',
          author: chat(b ?? a),
          parent: 'bd-ask',
          text: 'Option 2 breaks the hub-claims test.',
          tags: [{ kind: 'ticket', ref: 'DD-153' }],
          ts: at(15),
        },
        {
          ...base,
          id: 'bd-ch',
          author: chat(b ?? a),
          parent: null,
          text: 'Channel hub-protocol: agree on op drop in hub.ask before the rebase\n@human',
          tags: [{ kind: 'human' }],
          ts: at(10),
          channel: asChannelId('ch-hub'),
        },
      ])
      channels.set(h.name, [
        {
          id: asChannelId('ch-hub'),
          project: a.workspace.projectId,
          name: 'hub-protocol',
          purpose: 'agree on op drop in hub.ask before the rebase',
          by: (b ?? a).id,
          ts: at(11),
          members: [
            { member: (b ?? a).id, ts: at(11) },
            { member: a.id, ts: at(11) },
            { member: 'human', ts: at(10) },
          ],
        },
      ])
    }
  }
  // A board's project, refused unknown as hostd refuses it.
  const known = (host: string, project: string) => {
    if (!hosts.find((x) => x.name === host)?.projects.some((x) => x.id === project))
      throw new Error(`no project ${project}`)
  }
  const api = {
    'session.peers': () => [],
    // The board: the human's posts alone (no agents here); tags are hostd's to read.
    'board.post': () => {
      throw new Error('no agents in mock mode')
    },
    'board.say': (host, p) => {
      known(host, p.project)
      if (p.text.length > MAX_MESSAGE)
        throw new Error(`post too long (${p.text.length} characters, at most ${MAX_MESSAGE})`)
      const list = board.get(host) ?? []
      const parent = p.parent === undefined ? undefined : list.find((x) => x.id === p.parent && x.project === p.project)
      if (p.parent !== undefined && !parent) throw new Error(`no post ${p.parent} in this project`)
      // hostd's: a channel's post needs the human in it, joined; a reply stays in its post's channel
      const ch = p.channel === undefined ? undefined : openChannel(host, p.project, p.channel)
      if (ch && humanIn(ch) !== 'in')
        throw new HostError('channel', `you are not in channel ${ch.name}: join it when a chat calls you`)
      if (parent && (parent.channel ?? null) !== (ch?.id ?? null))
        throw new HostError(
          'channel',
          `post ${parent.id} is ${parent.channel ? 'in another channel' : 'not in this channel'}`,
        )
      // hostd's: a tag of a chat out of the feed is refused (the Labs' off waits for its on)
      const live = H(host).sessions.filter((s) => liveIn(s, p.project))
      const out = tagsIn(p.text, chatNames(live)).flatMap((t) => {
        const s = t.kind === 'chat' ? live.find((x) => x.id === t.ref) : undefined
        return s?.feedOff && s.feedOff !== 'labs' ? [{ name: `@${s.handle ?? s.id}`, off: s.feedOff }] : []
      })
      if (out.length) throw new HostError('refused', outOfFeed(out))
      const post: Post = {
        id: crypto.randomUUID(),
        project: p.project,
        author: { kind: 'human' },
        parent: p.parent ?? null,
        text: p.text,
        tags: [],
        ts: Math.max(Date.now(), (list.at(-1)?.ts ?? 0) + 1),
        depth: 0,
        hidden: false,
        woke: [],
        stopped: false,
        ...(ch && { channel: ch.id }),
      }
      board.set(host, [...list, post])
      emit({ type: 'post', host, ...post })
      return post
    },
    // Channels: chats make them (none here: no agents); the human lists, joins one called to, closes any, as in hostd.
    'channel.create': () => {
      throw new Error('no agents in mock mode')
    },
    'channel.invite': () => {
      throw new Error('no agents in mock mode')
    },
    'channel.leave': () => {
      throw new Error('no agents in mock mode')
    },
    'channel.list': (host, p) => (
      known(host, p.project),
      (channels.get(host) ?? []).filter((c) => c.project === p.project)
    ),
    'channel.join': (host, p) => {
      const c = openChannel(host, p.project, p.channel)
      const m = c.members.find((x) => x.member === 'human' && x.left === undefined)
      if (!m) throw new HostError('channel', `no chat called you into channel ${c.name}`)
      m.joined = true
      emit({ type: 'channel', host, ...c })
      return c
    },
    'channel.close': (host, p) => {
      const c = openChannel(host, p.project, p.channel)
      c.closed = Date.now()
      emit({ type: 'channel', host, ...c })
      return c
    },
    'board.read': () => {
      throw new Error('no agents in mock mode')
    },
    // hostd's: only the joined hub's connection relays; the mock's hub calls no member's board.
    'board.relay': () => {
      throw new HostError('hub', "this host's hub is none: refused")
    },
    'board.list': (host, p) =>
      (board.get(host) ?? [])
        .filter((x) => x.project === p.project && x.ts < (p.before ?? Infinity))
        .toReversed()
        .slice(0, BOARD_PAGE),
    'board.remote': () => [], // the mock's hosts join no hub
    'board.hide': (host, p) => {
      const x = (board.get(host) ?? []).find((x) => x.id === p.id)
      if (!x) throw new Error(`no post ${p.id}`)
      x.hidden = p.hidden
      emit({ type: 'post', host, ...x })
      return {}
    },
    'board.mute': (host, p) => {
      const { s } = find(host, p.session)
      if (p.muted) s.muted = true
      else delete s.muted
      emit(row(host, s))
      return {}
    },
    'board.off': (host, p) => {
      find(host, p.session)
      if (p.off) chatsOff.add(p.session)
      else chatsOff.delete(p.session)
      refeed(host)
      return {}
    },
    'board.workspaceOff': (host, p) => {
      const w = H(host).workspaces.find((x) => x.id === p.id)
      if (!w) throw new Error(`no workspace ${p.id}`)
      if (p.off) w.feedOff = true
      else delete w.feedOff
      refeed(host) // its chats share its object
      return {}
    },
    'board.seen': (host, p) => (known(host, p.project), {}), // the mock's posts are the human's: none tags @human
    'session.start': () => {
      throw new Error('no agents in mock mode')
    },
    'session.tell': () => {
      throw new Error('no agents in mock mode')
    },
    'session.close': () => {
      throw new Error('no agents in mock mode')
    },
    'session.options': () => {
      throw new Error('no agents in mock mode')
    },
    'session.read': () => {
      throw new Error('no agents in mock mode')
    },
    'session.wait': () => {
      throw new Error('no agents in mock mode')
    },
    'session.wake': () => {
      throw new Error('no agents in mock mode')
    },
    'session.subagent': () => {
      throw new Error('no agents in mock mode')
    },
    'session.denied': () => {
      throw new Error('no agents in mock mode')
    },
    'session.review': () => {
      throw new Error('no agents in mock mode')
    },
    'session.review_read': () => {
      throw new Error('no agents in mock mode')
    },
    'artifact.publish': () => {
      throw new Error('no agents in mock mode')
    },
    'url.ask': () => {
      throw new Error('no agents in mock mode')
    },
    'artifact.threads_of': () => {
      throw new Error('no agents in mock mode')
    },
    'artifact.reply': () => {
      throw new Error('no agents in mock mode')
    },
  } satisfies Partial<Handlers>
  return { api, boardChat, refeed }
}
export type Board = ReturnType<typeof createBoard>
