import { createHash } from 'node:crypto'

import { AGENT_TRAITS, canSteerQueued } from '../../agents.ts'
// The demo's chats: their events, scripted turns and timers, and the session.* calls.
import { handleFor, heldHandles, renamed } from '../../ducks.ts'
import { snippetOf } from '../../hostd/chat-search.ts'
import { defaultNamed } from '../../hostd/db.ts'
import { checkFiles } from '../../hostd/files.ts'
import {
  FORKED_EARLIER,
  forkedEarlier,
  handoffText,
  handoffTitle,
  liveEvents,
  nativeCut,
  waiting,
} from '../../hostd/handoff.ts'
import { checkImages } from '../../hostd/images.ts'
import { asChannelId, asSessionId } from '../../ids.ts'
import { canSubchat, chatNames, feedOffBy, humanIn, liveIn, outOfFeed, planOn, tagsIn } from '../../protocol.ts'
import {
  ACTIVITY,
  ASIDE_REPLY,
  BOARD_PAGE,
  cleanName,
  CODEX_PLAN,
  implementPlan,
  MAX_MESSAGE,
  MAX_QUEUED,
  handOffOk,
  HostError,
  agentOffText,
  agentOn,
  midTurn,
  askText,
  chatTag,
  originKey,
  refsFit,
  canDrain,
  queueHolds,
  limitModeOf,
  type LimitMode,
  planOf,
  QUEUE_PREVIEW,
  REPLY,
  REVIEW_STOP,
  reviewVerdict,
  saidOf,
  SEARCH_BEST,
  SEARCH_PAGE,
  settled,
  shelved,
  stopOf,
} from '../../protocol.ts'
import type {
  Channel,
  AgentEvent,
  AskReview,
  FileRef,
  ImageMime,
  ImageRef,
  MessageHit,
  MessageRef,
  RefSnapshot,
  Post,
  ProjectId,
  Params,
  Risk,
  Session,
  SessionEvent,
  SessionId,
} from '../../protocol.ts'
import { commandOf, decide, ruleText } from '../../rules.ts'
import type { Ctx, Deps, Handlers, Seed } from './index.ts'
import {
  demoPlays,
  h1stEvents,
  mockLimits,
  MODELS,
  PATCH_TURN,
  rid,
  session,
  stat,
  todoList,
  type Step,
} from './seed.ts'

// hostd's derived fields (db.ts toSession, sessions-turns.ts withTasks), from the chat's log: an ask dies with its
// turn, a question once the chat stopped waiting.
function derive(s: Session, evs: SessionEvent[]) {
  s.replySeq = evs.findLast((e) => REPLY.has(e.type))?.seq ?? 0
  const active = evs.findLast((e) => ACTIVITY.has(e.type))?.ts,
    said = evs.findLast((e) => e.type === 'assistant_text')
  const turn = evs.slice(evs.findLastIndex((e) => e.type === 'turn_end') + 1),
    done = new Set(turn.flatMap((e) => (e.type === 'approval_resolved' || e.type === 'answered' ? [e.id] : [])))
  const open = (e: SessionEvent) => e.type === 'approval_request' && !done.has(e.id)
  const proposal =
    s.agent === 'codex' && s.status === 'needs-approval'
      ? evs
          .slice(evs.findLastIndex((e) => e.type === 'turn_start') + 1)
          .findLast((e) => e.type === 'approval_request' && e.tool === CODEX_PLAN && !done.has(e.id))
      : undefined
  const approval = proposal ?? turn.findLast(open),
    question =
      s.status === 'needs-approval'
        ? turn.flatMap((e) => (e.type === 'question' && !done.has(e.id) ? [e] : [])).at(-1)
        : undefined
  const pending = waiting(evs).length
  const agentOpen = evs.findLast((e) => e.type === 'forked' || e.type === 'user')?.type === 'forked' // hostd's
  for (const k of ['activeAt', 'said', 'reply', 'approval', 'question', 'pending', 'agentOpen'] as const) delete s[k]
  Object.assign(s, {
    ...(pending && { pending }),
    ...(agentOpen && { agentOpen: true }),
    ...(active !== undefined && { activeAt: active }),
    ...(said?.type === 'assistant_text' && { said: saidOf(said.text) }),
    ...(s.aside
      && said?.type === 'assistant_text'
      && said.seq > (evs.findLast((e) => e.type === 'forked')?.seq ?? 0) && {
        reply: { text: said.text.slice(0, ASIDE_REPLY), seq: said.seq },
      }), // its own answer, not its parent's copied before its fork (hostd's)
    ...(approval && { approval }),
    ...(question && { question }),
  })
}

export function createSessions(cx: Deps, mods: () => Ctx, { wb }: Seed) {
  const { hosts, H, ws, proj, emit } = cx
  const log = new Map<string, SessionEvent[]>()
  const gone: Session[] = [] // removed chats: workspace.history offers them back
  const turns = new Map<string, number>()
  {
    const h1st = hosts[1]!.sessions.find((x) => x.id === 'h1st')!,
      evs = h1stEvents(h1st.createdAt)
    log.set('h1st', evs)
    h1st.lastSeq = evs.length
    derive(h1st, evs)
    turns.set('h1st', 141)
  }

  const board = new Map<string, Post[]>() // by host
  const channels = new Map<string, Channel[]>() // by host
  const openChannel = (host: string, project: string, id: string) => {
    const c = channels.get(host)?.find((x) => x.id === id)
    if (!c || c.project !== project || c.closed) throw new HostError('channel', `no open channel ${id} in this project`)
    return c
  }
  // hostd's handles (sessions-turns.ts heldIn, handleIn): what a project's other chats hold, ids too; a new chat's.
  const heldIn = (host: string, project: string, but?: string) => {
    const others = H(host).sessions.filter((x) => x.id !== but && x.workspace.projectId === project)
    const held = heldHandles(others, Date.now())
    for (const x of others) held.add(x.id)
    return held
  }
  const handleOf = (host: string, w: Session['workspace']) => handleFor(w.name, heldIn(host, w.projectId))
  for (const h of hosts) for (const s of h.sessions) s.handle ??= handleOf(h.name, s.workspace) // the seed's chats too
  // Session.feedOff by hostd's rule (feedOffBy), again after a level moved: its chat's own flag kept here.
  const chatsOff = new Set<string>()
  const refeed = (host: string) => {
    const h = H(host),
      on = { labs: mods().labsOn(host), host: mods().hostOf(host)?.feed !== false }
    for (const s of h.sessions) {
      const p = h.projects.find((x) => x.id === s.workspace.projectId)
      const off = feedOffBy(
        { ...on, project: p?.feed !== false },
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
      const at = (min: number) => Date.now() - min * 60_000,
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
  const find = (host: string, id: string) => {
    const h = hosts.find((x) => x.name === host)
    const s = h?.sessions.find((x) => x.id === id)
    if (!h || !s) throw new Error(`no session ${host}/${id}`)
    return { h, s }
  }
  // hostd's rules (sessions.ts retitle, cleanName); chats share their workspace's object.
  const retitle = (host: string, s: Session, title: string) => {
    s.title = title
    const named = !s.workspace.label && defaultNamed(s.workspace)
    if (named) s.workspace.label = title
    emit(named ? { type: 'hosts', host } : row(host, s)) // a new label: the workspace and its other chats too
  }
  const row = (host: string, s: Session) => ({ type: 'hosts' as const, host, change: { session: s } })
  const subchatsOf = (host: string, id: string) =>
    hosts.find((h) => h.name === host)!.sessions.filter((s) => s.parent === id)
  // hostd's queue (sessions-queue.ts): the same rules (queueHolds, canDrain), in the same order.
  type MockQueued = {
    id: string
    text: string
    refs: ImageRef[]
    docs: FileRef[]
    mentions?: MessageRef[]
    at: number
    rid?: string
  }
  const queues = new Map<SessionId, MockQueued[]>()
  const pausedQueues = new Set<SessionId>()
  const delivering = new Map<SessionId, string>() // a steer on its way into a running turn
  const qOf = (id: SessionId) => queues.get(id) ?? []
  const syncQueue = (host: string, s: Session) => {
    const xs = qOf(s.id)
    if (!xs.length) (delete s.queue, delete s.queuePaused)
    else {
      s.queue = xs.map((q) => {
        const atts = [
          ...q.refs.map((x) => ({ ...(x.name && { name: x.name }), kind: 'image' as const })),
          ...q.docs.map((x) => ({ name: x.name, kind: 'file' as const })),
        ]
        return {
          id: q.id,
          text: q.text.slice(0, QUEUE_PREVIEW),
          ...(q.text.length > QUEUE_PREVIEW && { truncated: true as const }),
          ...(atts.length && { attachments: atts }),
          ...(q.mentions?.length && { refs: q.mentions }),
          at: q.at,
          ...(delivering.get(s.id) === q.id && { sending: true as const }),
          ...(q.rid && { rid: q.rid }),
        }
      })
      if (pausedQueues.has(s.id)) s.queuePaused = true
      else delete s.queuePaused
    }
    emit(row(host, s))
  }
  const takeQueued = (host: string, s: Session, id: string) => {
    const xs = qOf(s.id),
      q = xs.find((x) => x.id === id)
    if (q)
      (queues.set(
        s.id,
        xs.filter((x) => x !== q),
      ),
        syncQueue(host, s))
    return q
  }
  const pauseQueue = (host: string, s: Session) => {
    if (pausedQueues.has(s.id) || !qOf(s.id).length) return
    pausedQueues.add(s.id)
    syncQueue(host, s)
  }
  const clearQueue = (host: string, s: Session) => {
    pausedQueues.delete(s.id)
    delivering.delete(s.id) // its timer goes with the chat's (halt)
    if (queues.delete(s.id)) syncQueue(host, s)
  }
  const drain = (host: string, s: Session) => {
    const xs = qOf(s.id)
    const go = canDrain({
      status: s.status,
      queued: xs.length,
      paused: pausedQueues.has(s.id),
      limited: !!s.limit,
      delivering: delivering.has(s.id),
    })
    if (go && !shelved(s)) {
      const q = xs[0]!
      try {
        resolveRefs(host, s, q.text, q.mentions)
        start(host, s, takeQueued(host, s, q.id)!)
      } catch {
        pauseQueue(host, s)
      }
    }
  }
  const guesses = new Map<string, string>() // session -> the suggestion its running turn ends with
  const reviews = new Map<string, boolean[]>() // by chat: the reviewer's answers, true a deny
  const runAsks = new Set<string>() // "chat/ask id": the asks of "run <command>", left to the human
  const limitModes = new Map<string, LimitMode>()
  const limitTimers = new Map<string, ReturnType<typeof setTimeout>>()
  const clearLimit = (s: Session) => {
    clearTimeout(limitTimers.get(s.id))
    limitTimers.delete(s.id)
    limitModes.delete(s.id)
    delete s.limit
  }
  const updateLimit = (host: string, s: Session) => {
    const l = s.limit
    if (!l || l.resuming || shelved(s)) return
    clearTimeout(limitTimers.get(s.id))
    limitTimers.delete(s.id)
    const mode = limitModes.get(s.id) ?? limitModeOf(mods().dockOf(host) ?? {}, mods().hostOf(host) ?? {}, s.agent)
    l.canSchedule = l.resetAt !== null && l.resetAt > Date.now()
    l.scheduled = l.resetAt !== null && mode === 'auto'
    if (l.scheduled)
      limitTimers.set(
        s.id,
        setTimeout(
          () => {
            if (s.limit !== l || shelved(s)) return clearLimit(s)
            resumeLimit(host, s, l.seq)
          },
          Math.max(0, l.resetAt! - Date.now()),
        ),
      )
    emit(row(host, s))
  }
  const resumeLimit = (host: string, s: Session, seq: number) => {
    if (s.limit?.seq !== seq || s.limit.resuming || midTurn(s.status) || shelved(s))
      throw new HostError('busy', 'chat cannot resume after the usage limit')
    clearTimeout(limitTimers.get(s.id))
    limitTimers.delete(s.id)
    play(host, s.id, turn(host, s.id, 'Continuing the task.', false))
    clearLimit(s) // hostd's: the agent took it
    emit(row(host, s))
    return {}
  }
  const refreshLimits = (host: string) => {
    for (const s of H(host).sessions) updateLimit(host, s)
  }
  const push = (host: string, id: string, e: AgentEvent) => {
    const h = hosts.find((x) => x.name === host)
    const s = h?.sessions.find((x) => x.id === id)
    if (!h || !s) return // removed meanwhile
    const ev = { ...e, session: id, seq: ++s.lastSeq, ts: Date.now() } as SessionEvent
    const arr = log.get(id) ?? []
    arr.push(ev)
    log.set(id, arr)
    if (e.type === 'status') {
      s.status = e.status
      if (e.status === 'idle') updateLimit(host, s)
    }
    if (e.type === 'usage_limit')
      s.limit = {
        seq: ev.seq,
        resetAt: e.resetAt,
        scheduled: false,
        canSchedule: false,
      }
    if (e.type === 'todos') s.todos = e.items
    if (e.type === 'tool_call' && e.name === 'mcp__duckdock__factory_ask' && !s.asking) mods().lineAsk(s, id, e.input)
    if (e.type === 'cleared') delete s.todos
    // hostd's reviewAsk: the reviewer's answer counts as it lands, its stop with it (REVIEW_STOP)
    if (e.type === 'approval_resolved' && e.by === 'reviewer') {
      const r = (reviews.get(id) ?? []).concat(e.decision === 'deny').slice(-REVIEW_STOP.last)
      reviews.set(id, r)
      s.autoStop = stopOf(r) ?? s.autoStop
    }
    // hostd's Session.suggestion: cleared as a turn starts, the agent's guess once it ends ("suggest <text>" sends)
    if (e.type === 'turn_start') delete s.suggestion
    // hostd's Session.turnStat: the running turn's files, read again on an edit or shell call's result, gone at its end.
    // The mock's files are those the results' diffs name (hostd reads git): a shell call without one names none.
    if (e.type === 'turn_start' || e.type === 'turn_end') delete s.turnStat
    const call = e.type === 'tool_result' && arr.findLast((x) => x.type === 'tool_call' && x.id === e.id)
    const start = arr.findLast((x) => x.type === 'turn_start' || x.type === 'turn_end')
    if (
      e.type === 'tool_result'
      && e.diff
      && call
      && call.type === 'tool_call'
      && (call.kind === 'edit' || call.kind === 'shell')
      && start?.type === 'turn_start'
    ) {
      const was = s.turnStat?.turn === start.turn ? s.turnStat.stat : []
      const now = e.diff.map((f) => ({
        path: f.path,
        added: f.hunks.flatMap((h) => h.lines).filter((l) => l.startsWith('+')).length,
        removed: f.hunks.flatMap((h) => h.lines).filter((l) => l.startsWith('-')).length,
      }))
      s.turnStat = { turn: start.turn, stat: [...was.filter((x) => !now.some((y) => y.path === x.path)), ...now] }
    }
    if (e.type === 'turn_end' && guesses.has(id)) ((s.suggestion = guesses.get(id)!), guesses.delete(id))
    if (e.type === 'turn_end' && s.context)
      s.context = { ...s.context, used: Math.min(s.context.window, s.context.used + 8_000) }
    derive(s, arr)
    emit({ type: 'event', host, event: ev })
    if (e.type === 'turn_end' && host === 'local' && AGENT_TRAITS[s.agent].usage === 'plan')
      mods().liveUsage(host, s.agent)
    emit(row(host, s))
    if (e.type === 'status' && e.status === 'error') pauseQueue(host, s)
    if (e.type === 'status' && e.status === 'idle') drain(host, s)
  }
  const timers = new Map<string, Timer[]>()
  const play = (host: string, id: string, steps: Step[]) => {
    let t = 0
    const arr = timers.get(id) ?? []
    for (const [d, e] of steps) arr.push(setTimeout(() => push(host, id, e), (t += d / mockLimits.speed)))
    timers.set(id, arr)
  }
  const modelNow = (host: string, id: string) => {
    const s = H(host).sessions.find((x) => x.id === id)
    return s && (s.model ?? MODELS[s.agent].find((m) => m.isDefault)?.id)
  }
  const shells = new Map<string, (() => void)[]>() // session -> running "sleep" shells' ends
  const pics = new Map<string, { mime: ImageMime; data: string }>() // "session/id" -> a sent image
  const blobs = new Map<string, { name: string; data: string }>() // "session/id" -> a sent file
  // hostd's saidIn: a tag of a chat out of the feed is refused (the Labs' off waits for its on)
  const untagged = (host: string, project: ProjectId, text: string, me?: SessionId) => {
    const live = H(host).sessions.filter((s) => liveIn(s, project) && s.id !== me)
    const out = tagsIn(text, chatNames(live)).flatMap((t) => {
      const s = t.kind === 'chat' ? live.find((x) => x.id === t.ref) : undefined
      return s?.feedOff && s.feedOff !== 'labs' ? [{ name: `@${s.handle ?? s.id}`, off: s.feedOff }] : []
    })
    if (out.length) throw new HostError('refused', outOfFeed(out))
  }
  // hostd's askTag: an ask's chat as its post tags it.
  const askTag =
    (host: string, s: Session) =>
    ({ target: t }: MessageRef) =>
      ((c) => (c ? chatTag(c, s.workspace.projectId) : ''))(
        t.kind === 'session' ? H(host).sessions.find((x) => x.id === t.session) : undefined,
      )
  // hostd's resolveRefs (sessions-refs.ts): the same refusals. The mock's hub relays nothing: another host's chat is stale.
  const resolveRefs = (host: string, s: Session, text: string, refs: MessageRef[] = []): RefSnapshot[] => {
    if (!refsFit(text, refs)) throw new HostError('refused', 'reference positions do not match the message')
    if (refs.some((r) => r.mode === 'ask')) {
      const post = askText(text, refs, askTag(host, s))
      if (post.length > MAX_MESSAGE)
        throw new HostError('refused', `this question is too long for the feed (at most ${MAX_MESSAGE} characters)`)
      untagged(host, s.workspace.projectId, post, s.id)
    }
    const stale = () => new HostError('stale', 'a reference target is unavailable')
    return refs.map((ref) => {
      const { target } = ref
      let context: string
      if (target.kind === 'ticket') {
        const origin = proj(host, s.workspace.projectId).approvedOrigin
        if (!origin || originKey(origin) !== originKey(target.origin)) throw stale()
        context = `Ticket ${target.key}. Read it with ticket_get.`
      } else if (target.kind === 'session') {
        const chat = target.host ? undefined : H(host).sessions.find((c) => c.id === target.session)
        if (!chat || shelved(chat)) throw stale()
        const can = (x: Session) => !shelved(x) && !x.feedOff && !x.reviewOf
        if (ref.mode === 'ask' && (s.id === chat.id || !can(s) || !can(chat) || !text.trim()))
          throw new HostError('refused', 'this question cannot reach its chat')
        const tag = chatTag(chat, s.workspace.projectId)
        context = `Chat ${tag} ${chat.title} [${chat.id}] in ${chat.workspace.name} (${chat.status})\nRead it with session_read ${chat.id}; ask it with feed_post ${tag}.`
      } else if (target.kind === 'project') context = `Project ${proj(host, target.project).name}`
      else {
        const w = ws(host, target.workspace)
        if (w.archivedAt) throw stale()
        if (target.kind === 'file') {
          if (!cx.call(host, 'workspace.files', { id: w.id }).files.includes(target.path)) throw stale()
          context = `File ${target.path} in workspace ${w.name}`
        } else context = `Workspace ${w.label ?? w.name}`
      }
      return { ref, context }
    })
  }
  // hostd's boardAsk: one post of the sender in its project's feed, tagging each ask's chat. The mock wakes no chat for
  // a tag (no agents), so it marks none woken.
  const publishRefs = (host: string, s: Session, text: string, snapshots: RefSnapshot[]) => {
    const asks = snapshots.flatMap(({ ref: { mode, target } }) =>
      mode === 'ask' && target.kind === 'session' ? [target.session] : [],
    )
    if (!asks.length) return
    const list = board.get(host) ?? []
    const post: Post = {
      id: rid(),
      project: s.workspace.projectId,
      author: { kind: 'chat', id: s.id, title: s.title, ...(s.handle && { handle: s.handle }) },
      parent: null,
      text: askText(
        text,
        snapshots.map((x) => x.ref),
        askTag(host, s),
      ),
      tags: [...new Set(asks)].map((ref) => ({ kind: 'chat' as const, ref })),
      ts: Math.max(Date.now(), (list.at(-1)?.ts ?? 0) + 1),
      depth: 0,
      hidden: false,
      woke: [],
      stopped: false,
    }
    board.set(host, [...list, post])
    emit({ type: 'post', host, ...post, new: true })
  }
  // session.send; planFrom: session.create's prompt or a copy's send, a plan handed off from that chat.
  const send = (host: string, p: Params<'session.send'>, planFrom = p.planFrom) => {
    const { s } = find(host, p.session)
    if (s.status === 'released') throw new Error('session is released')
    // hostd's: a plan's mirror is the first message of the chat that continues planFrom (a copy's, else a hand-off's)
    if (planFrom) {
      const evs = log.get(s.id) ?? [],
        fk = evs.findLast((e) => e.type === 'forked'),
        said = evs.findLast((e) => e.type === 'user')
      if ((fk?.type === 'forked' ? fk.from : s.handoffFrom) !== planFrom || (said && said.seq > (fk?.seq ?? 0)))
        throw new HostError('refused', `a plan from chat ${planFrom} is not the first message of chat ${s.title}`)
    }
    if (s.workspace.archivedAt) throw new Error(`workspace ${s.workspace.name} is archived; restore it first`)
    if (s.archivedAt) throw new Error(`chat ${s.title} is archived; restore it first`)
    if (p.text.startsWith('/') && p.refs?.length) throw new Error('a slash command takes no references') // hostd's
    resolveRefs(host, s, p.text, p.refs)
    const rd = mods().blobReader([...(p.images ?? []), ...(p.files ?? [])].flatMap((x) => x.token ?? []))
    let checked: [ReturnType<typeof checkImages>, ReturnType<typeof checkFiles>]
    try {
      checked = [checkImages(p.images, rd.take), checkFiles(p.files, rd.take)]
    } finally {
      rd.done()
    }
    const refs = checked[0].map(({ mime, buf, name, n }) => {
      const ref = {
        id: createHash('sha256').update(buf).digest('hex'),
        mime,
        bytes: buf.length,
        ...(name && { name }),
        ...(n && { n }),
      }
      pics.set(`${s.id}/${ref.id}`, { mime, data: buf.toString('base64') })
      return ref
    })
    const docs = checked[1].map(({ name, buf, n }) => {
      const ref = {
        id: `${createHash('sha256').update(buf).digest('hex').slice(0, 8)}-${name}`,
        name,
        bytes: buf.length,
        ...(n && { n }),
      }
      blobs.set(`${s.id}/${ref.id}`, { name, data: buf.toString('base64') })
      return ref
    })
    // hostd's sendStatus: a plan proposal alone runs no turn, a send dismisses it
    const status = s.approval?.tool === CODEX_PLAN ? 'idle' : s.status
    if (!planFrom && queueHolds({ status, queued: qOf(s.id).length })) {
      if (qOf(s.id).length >= MAX_QUEUED)
        throw new HostError('busy', `the queue is full (at most ${MAX_QUEUED} messages)`)
      const q = { id: rid(), text: p.text, refs, docs, mentions: p.refs, at: Date.now(), ...(p.rid && { rid: p.rid }) }
      queues.set(s.id, [...qOf(s.id), q])
      pausedQueues.delete(s.id)
      syncQueue(host, s)
      // hostd's steer setting: alone in the queue, it goes into the running turn
      const steer = mods().hostOf(host)?.steer ?? mods().dockOf(host)?.steer ?? false
      if (
        steer
        && qOf(s.id).length === 1
        && !delivering.has(s.id)
        && midTurn(status)
        && canSteerQueued({ ...s, status })
      )
        return void Promise.resolve()
          .then(() => cx.call(host, 'session.queue', { session: s.id, id: q.id, action: 'steer' }))
          .catch(() => {}) // busy: it waits in the queue, as hostd's
      return drain(host, s)
    }
    start(host, s, { text: p.text, refs, docs, mentions: p.refs }, planFrom)
  }
  // hostd's commit: the limit, then the proposal, then the turn.
  const start = (
    host: string,
    s: Session,
    { text, refs, docs, mentions }: Pick<MockQueued, 'text' | 'refs' | 'docs' | 'mentions'>,
    planFrom?: SessionId,
  ) => {
    const p = { session: s.id, text }
    const snapshots = resolveRefs(host, s, text, mentions)
    if (s.limit?.resuming) throw new HostError('busy', 'chat is resuming')
    clearLimit(s)
    dismissProposal(host, s)
    const title = s.title === s.workspace.name && text.trim().split('\n')[0]!.replace(/\s+/g, ' ').trim().slice(0, 60)
    if (title) retitle(host, s, title)
    if (text.startsWith('suggest ')) guesses.set(s.id, text.slice(8))
    // hostd's: the first send after a fork, rewind or move (the newest of them after the last turn_start) has context
    const evs = log.get(s.id) ?? []
    const lastTurn = evs.findLast((e) => e.type === 'turn_start')?.seq ?? 0
    const fresh = evs.findLast(
      (e) => (e.type === 'forked' || e.type === 'rewound' || e.type === 'moved') && e.seq > lastTurn,
    )
    // hostd's native fork (sessions-turns.ts send): decided once, at a turn's end the agent marked, its agent the source's
    const prior = fresh?.type === 'forked' ? evs.findLast((e) => e.type === 'user' && e.seq > fresh.seq) : undefined
    const forkNow = fresh?.type === 'forked' && !prior && fresh.agent === s.agent && !!nativeCut(evs)
    const native = forkNow || (prior?.type === 'user' && !!prior.native) ? s.agent : undefined
    const src = fresh?.type === 'forked' ? log.get(fresh.from) : undefined
    const earlier =
      native
      && fresh?.type === 'forked'
      && forkedEarlier(
        fresh.at,
        src && Math.max(0, ...src.filter((e) => e.type === 'turn_start' || e.type === 'turn_end').map((e) => e.seq)),
      )
    const context = earlier
      ? FORKED_EARLIER
      : fresh
        && !native
        && handoffText({
          agent: fresh.type === 'forked' ? fresh.agent : s.agent,
          model: fresh.type === 'forked' ? fresh.model : modelNow(host, s.id),
          events: evs,
          status: ' M src/app.ts\n?? src/log.ts\n',
          follows: p.text ? 'text' : undefined,
          earlier: fresh.type !== 'moved',
        })
    reviewAgain(host, s)
    const steps = turn(host, p.session, p.text, true, refs, docs)
    const mark = { ...(planFrom && { planFrom }), ...(context && { context }), ...(forkNow && { native: s.agent }) }
    if (snapshots.length) {
      const first = steps.shift()
      if (first?.[1].type === 'user') {
        push(host, s.id, { ...first[1], ...mark, refs: mentions, snapshots })
        publishRefs(host, s, text, snapshots)
      }
    }
    play(
      host,
      p.session,
      steps.map(([d, e]) => [d, e.type === 'user' ? { ...e, ...mark } : e]),
    )
  }
  // "write <path>": the turn writes that file (workspace.diff then lists it) and runs on a while after.
  const turn = (
    host: string,
    id: string,
    text: string,
    prompt = true,
    images?: ImageRef[],
    files?: FileRef[],
  ): Step[] => {
    const n = (turns.get(id) ?? 0) + 1
    turns.set(id, n)
    const wrote = /^write (\S+)$/.exec(text)?.[1]
    const s = H(host).sessions.find((s) => s.id === id)
    const codexPlan = s?.agent === 'codex' && s.plan
    const head: Step[] = [
      ...(prompt
        ? ([[0, { type: 'user', text, ...(images?.length && { images }), ...(files?.length && { files }) }]] as Step[])
        : []),
      [0, { type: 'status', status: 'working' }],
      [0, { type: 'turn_start', turn: n }],
      [400, { type: 'tool_call', id: `r${n}`, name: 'Read', input: { file_path: 'src/app.ts' } }],
      [
        300,
        { type: 'tool_result', id: `r${n}`, output: 'import { serve } from "bun";\n\nserve({ ... })', isError: false },
      ],
    ]
    if (text === 'usage limit' || text === 'usage limit unknown')
      return [
        ...head.slice(0, -2),
        [
          100,
          {
            type: 'usage_limit',
            message: 'Usage limit reached.',
            resetAt: text === 'usage limit' ? Date.now() + 45_000 : null,
          },
        ],
        [0, { type: 'turn_end', turn: n }],
        [0, { type: 'status', status: 'idle' }],
      ]
    if (text.startsWith('run ') && s) return [...head, ...runSteps(host, s, n, text.slice(4))]
    return [
      ...head,
      ...(text.startsWith('plan ') && (s?.agent === 'claude' || codexPlan)
        ? ([
            [
              300,
              {
                type: 'approval_request',
                id: `pl${n}`,
                tool: codexPlan ? CODEX_PLAN : 'ExitPlanMode',
                input: { plan: '## Plan\n\n1. **Wrap** fetch in src/app.ts' },
              },
            ],
            ...(codexPlan ? ([[0, { type: 'turn_end', turn: n }]] as Step[]) : []),
            [0, { type: 'status', status: 'needs-approval' }],
          ] as Step[])
        : text.startsWith('ask ')
          ? ([
              // "ask …": the agent's questions (one choice, several, a typed one)
              [
                300,
                {
                  type: 'question',
                  id: `q${n}`,
                  questions: [
                    {
                      header: 'Target',
                      text: 'Which build to clean?',
                      options: [{ label: 'debug' }, { label: 'release', description: 'the shipped one' }],
                    },
                    {
                      text: 'What runs after?',
                      options: [{ label: 'lint' }, { label: 'test' }, { label: 'bench' }],
                      multi: true,
                    },
                    { text: 'Output dir?', options: [{ label: 'dist' }, { label: 'build' }], custom: true },
                  ],
                },
              ],
              [0, { type: 'status', status: 'needs-approval' }],
              // "ask withdraw": the agent withdraws them (hostd's ask_closed), works on and ends its turn
              ...(text === 'ask withdraw'
                ? ([
                    [2000, { type: 'answered', id: `q${n}`, answers: null, by: 'agent' }],
                    [0, { type: 'status', status: 'working' }],
                    [600, { type: 'turn_end', turn: n }],
                    [0, { type: 'status', status: 'idle' }],
                  ] as Step[])
                : []),
            ] as Step[])
          : ([
              // "todos …": the agent's task list, one item done and the next in progress ("todos done": all done)
              ...(text.startsWith('todos ')
                ? ([
                    [300, { type: 'tool_call', id: `td${n}`, name: 'TodoWrite', input: { todos: [] } }],
                    [
                      0,
                      {
                        type: 'tool_result',
                        id: `td${n}`,
                        output: 'Todos have been modified successfully.',
                        isError: false,
                      },
                    ],
                    [0, todoList(0)],
                    [300, todoList(text === 'todos done' ? 3 : 1)],
                  ] as Step[])
                : []),
              // "line …": the chat as a factory line's builder asks the human (factory_ask; push puts its item on the line);
              // "line twice": then asks again, refused (one is open already); "line pick": with options
              ...(text.startsWith('line ')
                ? ([
                    [
                      300,
                      {
                        type: 'tool_call',
                        id: `fa${n}`,
                        name: 'mcp__duckdock__factory_ask',
                        input: {
                          to: 'human',
                          question: 'Keep the v1 CSV columns?',
                          ...(text === 'line pick' && {
                            options: [
                              { label: 'Keep them', description: 'v1 readers go on' },
                              { label: 'Drop legacy_id' },
                            ],
                          }),
                        },
                      },
                    ],
                    [200, { type: 'tool_result', id: `fa${n}`, output: '{}', isError: false }],
                    ...(text === 'line twice'
                      ? [
                          [
                            200,
                            {
                              type: 'tool_call',
                              id: `fb${n}`,
                              name: 'mcp__duckdock__factory_ask',
                              input: { to: 'human', question: 'Or drop them?' },
                            },
                          ],
                          [
                            200,
                            {
                              type: 'tool_result',
                              id: `fb${n}`,
                              output: 'factory_ask: a question is open already: end your turn, its answer comes next',
                              isError: true,
                            },
                          ],
                        ]
                      : []),
                  ] as Step[])
                : []),
              ...(wrote
                ? ([
                    [
                      2500,
                      {
                        type: 'tool_call',
                        id: `mw${n}`,
                        name: 'Write',
                        input: { file_path: wrote, content: 'written\n' },
                        kind: 'edit',
                        locations: [{ path: wrote }],
                      },
                    ],
                    [
                      300,
                      {
                        type: 'tool_result',
                        id: `mw${n}`,
                        output: `File created successfully at: ${wrote}`,
                        isError: false,
                        diff: [
                          { path: wrote, write: true, hunks: [{ oldStart: 0, newStart: 1, lines: ['+written'] }] },
                        ],
                      },
                    ],
                    [8000, { type: 'assistant_text', text: 'Still working.' }],
                  ] as Step[])
                : []),
              [400, { type: 'assistant_text', text: `echo: ${text}` }],
              [
                200,
                {
                  type: 'turn_end',
                  turn: n,
                  costUsd: 0.0123 * n,
                  diffstat: stat(PATCH_TURN),
                  model: modelNow(host, id),
                  native: { resume: s?.agentSessionId ?? id, at: `t${n}` }, // as an adapter marks it (fake.ts)
                },
              ],
              [0, { type: 'status', status: 'idle' }],
            ] as Step[])),
    ]
  }

  // "run <command>": the agent asks to run it (Bash), answered as hostd answers (sessions-turns.ts handle): bypass asks
  // nothing, the project's rules first, then an auto chat's reviewer, else the human. The mock's reviewer rates by the
  // command's words (rm critical, push high, else low), asked when the human's earlier messages name its first word.
  // Denied, the agent tries again, till the reviewer stops (REVIEW_STOP) and the ask goes to the human.
  const runSteps = (host: string, s: Session, n: number, command: string): Step[] => {
    const input = { command },
      done = (i: string, out: string): Step[] => [
        [300, { type: 'tool_call', id: i, name: 'Bash', input }],
        [300, { type: 'tool_result', id: i, output: out, isError: false }],
        [300, { type: 'assistant_text', text: `Ran ${command}.` }],
      ],
      end = (steps: Step[]): Step[] => [
        ...steps,
        [200, { type: 'turn_end', turn: n, costUsd: 0.01, diffstat: [] }],
        [0, { type: 'status', status: 'idle' }],
      ]
    if (s.permission === 'bypass') return end(done(`b${n}`, ''))
    const ask = (i: string, review?: AskReview) =>
      [300, { type: 'approval_request', id: i, tool: 'Bash', input, ...(review && { review }) }] as Step
    const v = decide(
      Object.values(
        cx.call(host, 'settings.get', { project: s.workspace.projectId }).effective.permissions?.rules ?? {},
      ),
      'Bash',
      input,
    )
    if (v && v.decision !== 'ask') {
      const by: Step = [
        0,
        {
          type: 'approval_resolved',
          id: `x${n}`,
          decision: v.decision,
          by: 'rule',
          rule: ruleText(v.rule),
          ...(v.rule.why && { message: v.rule.why }),
        },
      ]
      return end([
        ask(`x${n}`),
        by,
        ...(v.decision === 'allow'
          ? done(`x${n}`, '')
          : ([
              [0, { type: 'tool_result', id: `x${n}`, output: 'denied by the rule', isError: true }],
              [300, { type: 'assistant_text', text: 'A rule denied it.' }],
            ] as Step[])),
      ])
    }
    const model = cx.call(host, 'settings.get', {}).host.permissions?.review?.model
    const steps: Step[] = []
    let review: AskReview | undefined,
      r = reviews.get(s.id) ?? [] // as push will count them once they land
    // as hostd: the reviewer takes only what no rule matched, a rule's ask is the human's
    for (let k = 0; !v && s.permission === 'auto' && model && !s.autoStop && !stopOf(r); k++) {
      const risk: Risk = /\brm\b/.test(command) ? 'critical' : /\bpush\b/.test(command) ? 'high' : 'low'
      const word = risk === 'critical' ? 'rm' : risk === 'high' ? 'push' : command.split(/\s+/)[0]!
      const asked = (log.get(s.id) ?? []).some(
        (e) => e.type === 'user' && !e.text.startsWith('run ') && e.text.includes(word),
      )
      const why = `the mock's reviewer rates ${word} ${risk}`
      const d = reviewVerdict(risk, asked)
      if (d === 'ask') {
        review = { risk, why }
        break
      }
      r = r.concat(d === 'deny').slice(-REVIEW_STOP.last)
      steps.push(ask(`v${n}-${k}`), [
        0,
        { type: 'approval_resolved', id: `v${n}-${k}`, decision: d, by: 'reviewer', risk, message: why },
      ])
      if (d === 'allow') return end([...steps, ...done(`v${n}-${k}`, '')])
      steps.push(
        [0, { type: 'tool_result', id: `v${n}-${k}`, output: `denied by the reviewer: risk ${risk}`, isError: true }],
        [300, { type: 'assistant_text', text: 'The reviewer denied it. Trying again.' }],
      )
    }
    runAsks.add(`${s.id}/a${n}`)
    return [...steps, ask(`a${n}`, review), [0, { type: 'status', status: 'needs-approval' }]]
  }
  // hostd's reviewAgain: the human's own message or allow starts the reviewer again where it stopped.
  const reviewAgain = (host: string, s: Session) => {
    reviews.delete(s.id)
    if (s.autoStop) (delete s.autoStop, emit(row(host, s)))
  }

  function dismissProposal(host: string, s: Session) {
    if (s.approval?.tool !== CODEX_PLAN) return
    push(host, s.id, { type: 'approval_resolved', id: s.approval.id, decision: 'deny' })
    push(host, s.id, { type: 'status', status: 'idle' })
  }

  // Scripted history and live activity.
  play('local', 'b004', [...turn('local', 'b004', 'how does the build work?')])
  for (const [host, id, steps] of demoPlays()) play(host, id, steps)
  turns.set('a3f9', 1)
  turns.set('7c21', 1)

  const api = {
    'session.create': (host, p) => {
      if (!agentOn(mods().hostOf(host), p.agent)) throw new HostError('refused', agentOffText(p.agent))
      const id = asSessionId(rid())
      const w = ws(host, p.workspace)
      if (w.archivedAt) throw new Error(`workspace ${w.name} is archived; restore it first`)
      const src = p.from && find(host, p.from).s
      // hostd's: a plan's hand-off only while the source's plan waits
      if (src && planOf(src.approval) === undefined)
        throw new HostError('stale', `chat ${src.title} has no plan waiting to hand off`)
      const s = session(id, p.agent, 'idle', w.name, w)
      s.agentSessionId = null
      s.handle = handleOf(host, w)
      if (p.model) s.model = p.model
      if (p.effort) s.effort = p.effort
      if (p.fast) s.fast = true
      if (
        AGENT_TRAITS[p.agent].plan
        && (p.plan ?? planOn(cx.call(host, 'settings.get', { project: w.projectId }).effective.plan))
      )
        s.plan = true
      // hostd's default: ask in an unsafe project, else the agent's defaultPermission, else bypass
      s.permission =
        p.permission
        ?? (proj(host, w.projectId).trustMode === 'unsafe'
          ? 'ask'
          : (mods().hostOf(host)?.agents?.[p.agent]?.defaultPermission ?? 'bypass'))
      if (src) s.handoffFrom = src.id
      H(host).sessions.push(s)
      emit(row(host, s))
      boardChat(host, s, 'hatch')
      if (src) push(host, src.id, { type: 'handoff', to: s.id, agent: s.agent })
      if (p.prompt || p.images?.length || p.files?.length || p.refs?.length)
        send(
          host,
          {
            session: id,
            text: p.prompt ?? '',
            ...(p.images?.length && { images: p.images }),
            ...(p.files?.length && { files: p.files }),
            ...(p.refs?.length && { refs: p.refs }),
          },
          src ? src.id : undefined,
        )
      return s
    },
    // Files are not modeled: a new workspace is workspace.create's.
    'session.rewind': (host, p) => {
      const { s } = find(host, p.session)
      if (s.status === 'released') throw new Error(`session ${s.id} is released; reclaim it first`)
      if (midTurn(s.status)) throw new Error(`session ${s.id} is working; finish or interrupt the turn first`)
      if (p.seq >= s.lastSeq || !log.get(s.id)?.some((e) => e.seq === p.seq))
        throw new Error(`seq must be an event of session ${s.id} before its last`)
      s.agentSessionId = null
      delete s.context
      clearQueue(host, s)
      push(host, s.id, { type: 'rewound', to: p.seq })
      return s
    },
    'session.fork': (host, p) => {
      const { s: src } = find(host, p.session)
      if (!log.get(src.id)?.some((e) => e.seq === p.seq)) throw new Error(`seq must be an event of session ${src.id}`)
      if (p.sub && p.newWorkspace) throw new Error("a subchat stays in its parent's workspace")
      if (p.sub && !canSubchat(src)) throw new Error('a factory chat or a subchat has no subchats')
      if (p.ask && !p.sub) throw new Error('ask needs sub') // hostd's schema, before anything is made
      const w = p.newWorkspace
        ? cx.call(host, 'workspace.create', { project: src.workspace.projectId, mode: 'worktree' })
        : src.workspace
      const s = cx.call(host, 'session.create', {
        workspace: w.id,
        agent: src.agent,
        permission: src.permission,
        model: src.model,
        effort: src.effort,
        fast: src.fast,
        ...(p.sub && { plan: false }),
      })
      if (p.sub) Object.assign(s, { parent: src.id, readOnly: true, ...(p.ask && { aside: true }) })
      else s.title = src.title.endsWith(' · fork') ? src.title : `${src.title} · fork`
      s.handoffFrom = src.id
      log.set(
        s.id,
        log
          .get(src.id)!
          .filter((e) => e.seq <= p.seq)
          .map((e) => ({ ...e, session: s.id })),
      )
      s.lastSeq = p.seq
      push(host, s.id, { type: 'forked', from: src.id, at: p.seq, agent: src.agent, model: modelNow(host, src.id) })
      if (!p.sub) push(host, src.id, { type: 'handoff', to: s.id, agent: s.agent })
      if (p.ask)
        try {
          cx.call(host, 'session.send', { session: s.id, text: p.ask })
        } catch (e) {
          cx.call(host, 'session.remove', { session: s.id }) // no empty aside stays, as hostd
          throw e
        }
      return s
    },
    'workspace.history': (host, p) => {
      const w = ws(host, p.id)
      // a removed chat's, and an archived one's (session.import restores it), as hostd
      const archived = hosts.find((h) => h.name === host)!.sessions.filter((s) => s.archivedAt)
      return [...gone, ...archived]
        .filter((s) => s.workspace.id === w.id && s.agent === p.agent && s.agentSessionId)
        .map((s) => ({
          agent: s.agent,
          agentSessionId: s.agentSessionId!,
          title: s.title,
          at: s.createdAt,
          kind: s.kind,
        }))
    },
    'session.import': (host, p) => {
      const archived = hosts
        .find((h) => h.name === host)!
        .sessions.find((x) => x.archivedAt && x.agent === p.agent && x.agentSessionId === p.agentSessionId)
      if (archived) return (delete archived.archivedAt, emit(row(host, archived)), archived)
      const was = gone.findIndex((x) => x.agentSessionId === p.agentSessionId)
      const s = session(
        rid(),
        p.agent,
        'idle',
        was >= 0 ? gone[was]!.title : `imported ${p.agentSessionId.slice(0, 8)}`,
        p.workspace ? ws(host, p.workspace) : wb,
      )
      if (was >= 0) gone.splice(was, 1)
      s.handle = handleOf(host, s.workspace)
      s.agentSessionId = p.agentSessionId
      s.permission = p.permission ?? mods().hostOf(host)?.agents?.[p.agent]?.defaultPermission ?? 'bypass'
      hosts.find((h) => h.name === host)!.sessions.push(s)
      emit(row(host, s))
      boardChat(host, s, 'hatch')
      setTimeout(
        () => push(host, s.id, { type: 'assistant_text', text: '(imported transcript tail) Done refactoring.' }),
        100,
      )
      return s
    },
    'session.configure': (host, p) => {
      const { s } = find(host, p.session)
      if (p.aside === false) {
        if (Object.keys(p).some((k) => k !== 'session' && k !== 'aside')) throw new Error('aside changes alone')
        delete s.aside
        emit(row(host, s))
        return s
      }
      if (p.permission && !p.agent) throw new Error('permission changes only with agent')
      if (p.agent && !s.agentOpen)
        throw new HostError('refused', "a chat's agent changes only before its first message after a fork")
      if (p.agent && p.agent !== s.agent) {
        if (!agentOn(mods().hostOf(host), p.agent)) throw new HostError('refused', agentOffText(p.agent))
        for (const k of ['model', 'effort', 'fast', 'options', 'plan'] as const) delete s[k]
        if (
          AGENT_TRAITS[p.agent].plan
          && planOn(cx.call(host, 'settings.get', { project: s.workspace.projectId }).effective.plan)
        )
          s.plan = true
        s.title = handoffTitle(s, p.agent)
        s.permission = p.permission ?? mods().hostOf(host)?.agents?.[p.agent]?.defaultPermission ?? 'bypass'
        s.agent = p.agent
      } else if (p.agent && p.permission) s.permission = p.permission
      for (const k of ['model', 'effort'] as const) {
        if (p[k] === null) delete s[k]
        else if (p[k] !== undefined) s[k] = p[k]
      }
      if (p.fast) s.fast = true
      else if (p.fast !== undefined) delete s.fast
      if (p.plan) s.plan = true
      else if (p.plan !== undefined) delete s.plan
      if (p.readOnly) {
        if (!s.parent) throw new Error('only a subchat is made read-only')
        s.readOnly = true
      } else if (p.readOnly === false) delete s.readOnly
      if (p.options) {
        const o = { ...s.options }
        for (const [k, v] of Object.entries(p.options)) v === null ? delete o[k] : (o[k] = v)
        if (Object.keys(o).length) s.options = o
        else delete s.options
      }
      emit(row(host, s))
      return s
    },
    'session.return': (host, p) => {
      const { s } = find(host, p.session)
      const parent = s.parent && hosts.find((h) => h.name === host)!.sessions.find((x) => x.id === s.parent)
      if (!parent || shelved(parent)) throw new Error(`chat ${s.title} is no subchat`)
      const e = log.get(s.id)?.find((x) => x.seq === p.seq)
      if (e?.type !== 'assistant_text') throw new Error(`no answer ${p.seq} in session ${s.id}`)
      if (e.text.length > MAX_MESSAGE)
        throw new Error(`answer too long (${e.text.length} characters, at most ${MAX_MESSAGE})`)
      const id = crypto.randomUUID()
      const workspace = s.workspace.label ?? s.workspace.name
      push(host, parent.id, {
        type: 'message',
        id,
        from: s.id,
        fromTitle: s.title,
        workspace,
        text: e.text,
        returned: true,
      })
      push(host, s.id, { type: 'message_sent', id, to: parent.id, toTitle: parent.title, text: e.text })
      return {}
    },
    'session.deliver': (host, p) => {
      // the relayed text is logged, no agent runs
      find(host, p.session)
      const m = waiting(log.get(p.session) ?? []).find((e) => p.id === undefined || e.id === p.id)
      if (!m)
        throw new Error(
          p.id === undefined ? `no message waiting in session ${p.session}` : `no pending message ${p.id}`,
        )
      if (p.deliver)
        push(host, p.session, {
          type: 'user',
          text: m.text,
          relay: m.id,
          origin: {
            kind: 'chat',
            from: m.from,
            title: m.fromTitle,
            workspace: m.workspace,
            ...(m.returned && { returned: true as const }),
            body: m.text,
          },
        })
      const r = { type: 'message_resolved', id: m.id, delivered: p.deliver } as const
      push(host, p.session, r)
      if (log.has(m.from)) push(host, m.from, r) // the sender's message_sent follows it, as hostd's
      return {}
    },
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
      untagged(host, p.project, p.text)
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
    'session.read': () => {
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
    'session.list': (host) => hosts.find((h) => h.name === host)!.sessions,
    'session.send': (host, p) => (send(host, p), {}),
    'session.queue': (host, p) => {
      const { s } = find(host, p.session)
      if (shelved(s)) throw new Error(`chat ${s.title} is archived; restore it first`)
      const q = qOf(s.id).find((x) => x.id === p.id)
      if (!q) throw new HostError('stale', 'the queued message is gone')
      if (p.action !== 'steer') {
        takeQueued(host, s, q.id)
        const n = q.refs.length + q.docs.length
        return p.action === 'edit'
          ? { text: q.text, ...(q.mentions?.length && { refs: q.mentions }), ...(n && { droppedAttachments: n }) }
          : {}
      }
      if (s.status === 'released') throw new Error('session is released')
      if (delivering.has(s.id)) throw new HostError('busy', 'a queued message is on its way')
      const status = s.approval?.tool === CODEX_PLAN ? 'idle' : s.status
      if (midTurn(status) && !AGENT_TRAITS[s.agent].steersMidTurn)
        throw new HostError('busy', `${s.agent} takes a message after its turn`)
      if (s.limit?.resuming) throw new HostError('busy', 'chat is resuming') // hostd's beforeSend, mid-turn too
      resolveRefs(host, s, q.text, q.mentions)
      pausedQueues.delete(s.id)
      if (!midTurn(status)) {
        start(host, s, takeQueued(host, s, q.id)!)
        return {}
      }
      // into the running turn once the agent takes it; a turn that ended meanwhile: a turn of its own
      delivering.set(s.id, q.id)
      syncQueue(host, s)
      const arr = timers.get(s.id) ?? []
      arr.push(
        setTimeout(
          () => {
            delivering.delete(s.id)
            const got = takeQueued(host, s, q.id)
            if (!got) return syncQueue(host, s)
            if (!midTurn(s.status)) return start(host, s, got)
            const snapshots = resolveRefs(host, s, got.text, got.mentions)
            push(host, s.id, {
              type: 'user',
              text: got.text,
              ...(snapshots.length && { refs: got.mentions, snapshots }),
              ...(got.refs.length && { images: got.refs }),
              ...(got.docs.length && { files: got.docs }),
            })
            publishRefs(host, s, got.text, snapshots)
            drain(host, s)
          },
          Math.max(10, 120 / mockLimits.speed),
        ),
      )
      timers.set(s.id, arr)
      return {}
    },
    'session.resumeLimit': (host, p) => resumeLimit(host, find(host, p.session).s, p.seq),
    'session.scheduleLimit': (host, p) => {
      const { s } = find(host, p.session)
      if (
        s.limit?.seq !== p.seq
        || s.limit.resuming
        || shelved(s)
        || (p.on && (s.limit.resetAt === null || s.limit.resetAt <= Date.now()))
      )
        throw new HostError('busy', 'usage limit changed')
      limitModes.set(s.id, p.on ? 'auto' : 'manual')
      updateLimit(host, s)
      return {}
    },
    // Echoes the command; "false…" fails, "sleep…" runs until session.interrupt, printing "tick n" every 300 ms.
    'session.shell': (host, p) => {
      const { s } = find(host, p.session)
      if (s.status === 'released') throw new Error(`session ${s.id} is released; reclaim it first`)
      if (!p.command.trim()) throw new Error('command must be a non-empty string')
      const id = Math.random().toString(16).slice(2, 10)
      push(host, s.id, { type: 'shell', id, command: p.command })
      const end = () =>
        push(host, s.id, {
          type: 'shell_end',
          id,
          output: `[mock] ${p.command}\nline 2\nline 3`,
          exitCode: p.command.startsWith('false') ? 1 : 0,
        })
      if (p.command.startsWith('sleep')) {
        let n = 0
        const tick = setInterval(
          () =>
            emit({
              type: 'output',
              host,
              session: s.id,
              id,
              tail: Array.from({ length: ++n }, (_, i) => `tick ${i + 1}`)
                .slice(-10)
                .join('\n'),
            }),
          300,
        )
        shells.set(s.id, [
          ...(shells.get(s.id) ?? []),
          () => (clearInterval(tick), push(host, s.id, { type: 'shell_end', id, output: '', exitCode: null })),
        ])
      } else setTimeout(end, 500)
      return { id }
    },
    'session.image': (host, p) => {
      const x = pics.get(`${find(host, p.session).s.id}/${p.id}`)
      if (!x) throw new Error(`no image ${p.id} in session ${p.session}`)
      return x
    },
    'session.file': (host, p) => {
      const x = blobs.get(`${find(host, p.session).s.id}/${p.id}`)
      if (!x) throw new Error(`no file ${p.id} in session ${p.session}`)
      return { name: x.name, token: mods().blobHold(Buffer.from(x.data, 'base64')) }
    },
    'session.rename': (host, p) => {
      const { s } = find(host, p.session)
      if (p.handle !== undefined && p.handle !== s.handle) {
        Object.assign(s, renamed(s, heldIn(host, s.workspace.projectId, s.id), p.handle))
      }
      if (p.title !== undefined) retitle(host, s, cleanName(p.title, 'title'))
      else emit(row(host, s))
      return s
    },
    'session.remote': (host, p) => {
      const { s } = find(host, p.session)
      if (p.on) s.remote = `https://claude.ai/code/cse_mock${s.id}`
      else delete s.remote
      emit(row(host, s))
      return s
    },
    'session.compact': (host, p) => {
      const { s } = find(host, p.session)
      if (!settled(s.status)) throw new Error(`session ${s.id} is ${s.status}; compact it when idle`)
      if (!s.context) throw new Error(`session ${s.id} has no context to compact yet`)
      const n = (turns.get(s.id) ?? 0) + 1
      turns.set(s.id, n)
      play(host, s.id, [
        [0, { type: 'user', text: '/compact' }],
        [0, { type: 'status', status: 'working' }],
        [0, { type: 'turn_start', turn: n }],
        [1200, { type: 'turn_end', turn: n, costUsd: 0.05, model: modelNow(host, s.id) }],
        [0, { type: 'status', status: 'idle' }],
      ])
      setTimeout(
        () => ((s.context = { ...s.context!, used: Math.round(s.context!.window * 0.04) }), emit(row(host, s))),
        1250,
      )
      return {}
    },
    'session.commands': (host, p) => {
      const { s } = find(host, p.session)
      if (!AGENT_TRAITS[s.agent].commands || s.status === 'released') return { commands: [] }
      return {
        commands: [
          { name: 'review', description: 'Review the current changes', argumentHint: '[pr]' },
          { name: 'init', description: 'Write an AGENTS.md for this repository' },
          { name: 'compact', description: 'Clear history but keep a summary in context' },
        ],
      }
    },
    'session.taskOutput': (host, p) => {
      const x = find(host, p.session).s.tasks?.find((x) => x.id === p.task)
      if (!x) throw new Error(`no task ${p.task} in session ${p.session}`)
      const n = Math.floor((Date.now() - x.startedAt) / 1000)
      const text =
        x.kind === 'agent'
          ? 'Reading src/log.ts\nGrep: "email" in src/\n3 matches; checking each'
          : x.status === 'running'
            ? Array.from(
                { length: 30 },
                (_, i) =>
                  `[dev] ${new Date(Date.now() - (30 - i) * 1000).toISOString().slice(11, 19)} GET /health 200 ${(n % 7) + (i % 5)}ms`,
              ).join('\n')
            : 'bun test v1.3.0\n\n 42 pass\n 0 fail\nRan 42 tests across 9 files. [1.2s]'
      return { text, truncated: x.status === 'running' }
    },
    'session.dump': (_, p) => ({ path: `/tmp/event-${p.session}-${p.seq}.txt` }),
    'session.stopTask': (host, p) => {
      const { s } = find(host, p.session),
        x = s.tasks?.find((x) => x.id === p.task)
      if (x?.status !== 'running') throw new Error(`no running task ${p.task} in session ${p.session}`)
      Object.assign(x, { status: 'stopped', endedAt: Date.now() })
      s.bg = s.tasks!.filter((x) => x.status === 'running').length || undefined
      emit(row(host, s))
      return {}
    },
    // As hostd: any name goes to the running agent; here the server comes up.
    'session.mcpRestart': (host, p) => {
      const { s } = find(host, p.session)
      s.mcp = s.mcp?.filter((x) => x.name !== p.server)
      if (!s.mcp?.length) delete s.mcp
      emit(row(host, s))
      return {}
    },
    'session.interrupt': (host, p) => {
      const { s } = find(host, p.session)
      shells.get(s.id)?.forEach((f) => f())
      shells.delete(s.id)
      pauseQueue(host, s) // first: the idle it brings drains nothing
      dismissProposal(host, s)
      if (s.status === 'working') {
        timers.get(p.session)?.forEach(clearTimeout)
        push(host, p.session, { type: 'error', message: 'interrupted by user' })
        push(host, p.session, { type: 'turn_end', turn: turns.get(p.session) ?? 0 })
        push(host, p.session, { type: 'status', status: 'idle' })
      }
      return {}
    },
    'session.approve': (host, p) => {
      const { s } = find(host, p.session)
      const event = log.get(p.session)?.findLast((e) => e.type === 'approval_request' && e.id === p.id)
      const ask = event?.type === 'approval_request' ? event : undefined
      const plan = planOf(ask)
      // hostd's, first: an ask answered, closed, or released with its chat waits no more
      if (
        !ask
        || s.status !== 'needs-approval'
        || log.get(p.session)?.some((e) => e.type === 'approval_resolved' && e.id === p.id)
      )
        throw new Error(`no pending approval ${p.id} in session ${p.session}`)
      if (p.stop && (p.decision !== 'deny' || p.to || plan !== undefined))
        throw new Error('stop goes with deny, on a request that is no plan')
      const atts =
        p.images?.length || p.files?.length
          ? { session: p.session, text: 'Attachments for my comment on the plan.', images: p.images, files: p.files }
          : undefined
      if (p.refs?.length) {
        if (p.decision !== 'deny' || p.to || plan === undefined)
          throw new HostError('refused', 'references go with a plan comment: deny, no hand-off')
        resolveRefs(host, s, p.message ?? '', p.refs)
      }
      if (atts && (p.decision !== 'deny' || p.to || plan === undefined))
        throw new Error('attachments go with a plan comment: deny, no hand-off')
      // the mock steers them through its queue: a full one refuses before the plan is answered, not after
      if ((atts || p.refs?.length) && ask?.tool !== CODEX_PLAN && qOf(s.id).length >= MAX_QUEUED)
        throw new HostError('busy', `the queue is full (at most ${MAX_QUEUED} messages)`)
      if (p.to) {
        if (
          !plan
          || !handOffOk(
            p.session,
            p.decision,
            H(host).sessions.find((x) => x.id === p.to),
            p.host,
          )
        )
          throw new HostError('stale', `session ${p.to} is no chat this plan was handed off to`)
      }
      if (ask?.tool === CODEX_PLAN && plan) {
        if (s.approval?.id !== p.id) throw new Error(`no pending approval ${p.id} in session ${p.session}`)
        const allow = p.decision === 'allow' || p.decision === 'always'
        const message = p.to ? undefined : p.message
        if (allow) delete s.plan
        push(host, p.session, {
          type: 'approval_resolved',
          id: p.id,
          decision: allow ? 'allow' : 'deny',
          ...(p.to && { to: p.to, ...(p.host && { host: p.host }) }),
          ...(message && { message }),
        })
        const text = allow ? [implementPlan(plan), message].filter(Boolean).join('\n\n') : message
        // hostd's: the attachments go in the one send that opens the next turn
        if (atts || p.refs?.length || !text) push(host, s.id, { type: 'status', status: 'idle' })
        if (p.refs?.length) send(host, { ...atts, session: s.id, text: p.message ?? '', refs: p.refs })
        else if (atts) send(host, { ...atts, text: [text, atts.text].filter(Boolean).join('\n\n') })
        else if (text) play(host, s.id, turn(host, s.id, text, false))
        return {}
      }
      if (p.to || p.stop) {
        push(host, p.session, {
          type: 'approval_resolved',
          id: p.id,
          decision: p.decision,
          ...(p.to && { to: p.to, ...(p.host && { host: p.host }) }),
          ...(p.stop && { stop: true }),
        })
        push(host, p.session, { type: 'status', status: 'working' })
        return cx.call(host, 'session.interrupt', { session: p.session })
      }
      // hostd's: a plan's deny reason goes on its answer, others as a user message (a plan's allow: steered in)
      const reason = plan && p.decision === 'deny' && !!p.message
      if (p.decision === 'allow' || p.decision === 'always') reviewAgain(host, s)
      const call =
        ask && !plan ? { name: ask.tool, input: ask.input } : { name: 'Bash', input: { command: 'rm -rf build' } }
      // a "run <command>" ask says what it ran; the scripted ones keep their build dir lines
      const run = runAsks.delete(`${s.id}/${p.id}`) ? commandOf(call.input) : undefined
      play(host, p.session, [
        [
          0,
          {
            type: 'approval_resolved',
            id: p.id,
            decision: p.decision,
            ...(reason && { message: p.message }),
          },
        ],
        ...(p.message && !reason ? ([[0, { type: 'user', text: p.message }]] as Step[]) : []),
        [0, { type: 'status', status: 'working' }],
        ...(p.decision === 'deny' || p.decision === 'never'
          ? ([
              [300, { type: 'assistant_text', text: run ? 'OK, not running it.' : 'OK, leaving the build dir alone.' }],
            ] as Step[])
          : ([
              [300, { type: 'tool_call', id: p.id, ...call }],
              [300, { type: 'tool_result', id: p.id, output: '', isError: false }],
              [300, { type: 'assistant_text', text: run ? `Ran ${run}.` : 'Build dir removed and rebuilt.' }],
            ] as Step[])),
        [200, { type: 'turn_end', turn: 1, costUsd: 0.02, diffstat: [] }],
        [0, { type: 'status', status: 'idle' }],
      ])
      // hostd's steer into the turn the deny goes on with: an agent that takes no message mid-turn gets it after
      if (atts || p.refs?.length) {
        const n = qOf(s.id).length
        send(host, p.refs?.length ? { ...atts, session: s.id, text: p.message ?? '', refs: p.refs } : atts!)
        const q = qOf(s.id).length > n ? qOf(s.id).at(-1) : undefined
        if (q && AGENT_TRAITS[s.agent].steersMidTurn)
          void Promise.resolve()
            .then(() => cx.call(host, 'session.queue', { session: s.id, id: q.id, action: 'steer' }))
            .catch(() => {}) // busy: it waits in the queue, as hostd's
      }
      return {}
    },
    'session.answer': (host, p) => {
      find(host, p.session)
      mods().answered(p.session, p.id) // the line's question, answered
      play(host, p.session, [
        [0, { type: 'answered', id: p.id, answers: p.answers }],
        [0, { type: 'status', status: 'working' }],
        [
          300,
          {
            type: 'assistant_text',
            text: p.answers
              ? `Going with ${p.answers.map((a) => a.join(', ') || 'none').join('; ')}.`
              : "OK, I won't ask.",
          },
        ],
        [200, { type: 'turn_end', turn: turns.get(p.session) ?? 1, costUsd: 0.01, diffstat: [] }],
        [0, { type: 'status', status: 'idle' }],
      ])
      return {}
    },
    'session.events': (host, p) => {
      find(host, p.session)
      const evs = (log.get(p.session) ?? []).filter((e) => e.seq > p.since && (p.before == null || e.seq < p.before))
      return p.limit ? evs.slice(-p.limit) : evs
    },
    // hostd's (chat-search.ts): the same messages and order; every word as a substring.
    'session.search': (host, p) => {
      const ws = p.q.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []
      const hits = (hosts.find((h) => h.name === host)?.sessions ?? []).flatMap((s) =>
        liveEvents(log.get(s.id) ?? []).flatMap((e): MessageHit[] => {
          if (!((e.type === 'user' && !e.relay) || (e.type === 'assistant_text' && !e.parent))) return []
          const low = e.text.toLowerCase()
          if (!ws.length || !ws.every((w) => low.includes(w))) return []
          return [
            {
              session: s.id,
              seq: e.seq,
              ts: e.ts,
              role: e.type === 'user' ? 'user' : 'agent',
              snippet: snippetOf(e.text, p.q),
            },
          ]
        }),
      )
      const down = (a: MessageHit, b: MessageHit) =>
        b.ts - a.ts || (b.session > a.session ? 1 : b.session < a.session ? -1 : 0) || b.seq - a.seq
      const below = (h: MessageHit) => !p.after || down(h, { ...p.after, role: 'user', snippet: '' }) > 0
      return p.mode === 'best'
        ? { hits: hits.sort(down).slice(0, SEARCH_BEST), total: hits.length }
        : { hits: hits.sort(down).filter(below).slice(0, SEARCH_PAGE), total: hits.length }
    },
    'session.release': (host, p) => {
      const { s } = find(host, p.session)
      push(host, p.session, { type: 'status', status: 'released' })
      return { agentSessionId: s.agentSessionId, dir: s.workspace.dir }
    },
    'session.reclaim': (host, p) => {
      find(host, p.session)
      push(host, p.session, { type: 'status', status: 'idle' })
      return {}
    },
    'session.archive': (host, p) => {
      const { s } = find(host, p.session)
      if (s.archivedAt) throw new Error(`chat ${s.title} is archived already`)
      if (mods().onLine(s.id)) throw new Error(`chat ${s.title} works for a factory item; resolve the item first`)
      mods().halt(s.id)
      clearQueue(host, s) // before the idle below: it drains nothing
      if (midTurn(s.status)) {
        push(host, s.id, { type: 'error', message: 'stopped: chat archived' })
        push(host, s.id, { type: 'status', status: 'idle' })
      }
      s.archivedAt = Date.now()
      boardChat(host, s, 'gone')
      emit(row(host, s))
      for (const c of subchatsOf(host, s.id)) if (!c.archivedAt) cx.call(host, 'session.archive', { session: c.id })
      return s
    },
    'session.restore': (host, p) => {
      const { s } = find(host, p.session)
      if (!s.archivedAt) throw new Error(`chat ${s.title} is not archived`)
      if (s.workspace.archivedAt) throw new Error(`workspace ${s.workspace.name} is archived; restore it first`)
      const was = s.archivedAt
      delete s.archivedAt
      emit(row(host, s))
      for (const c of subchatsOf(host, s.id))
        if (c.archivedAt && c.archivedAt >= was) cx.call(host, 'session.restore', { session: c.id }) // as hostd
      return s
    },
    'session.remove': (host, p) => {
      for (const c of subchatsOf(host, p.session)) cx.call(host, 'session.remove', { session: c.id }) // as hostd
      const { h, s } = find(host, p.session)
      gone.push(s) // workspace.history lists it again
      if (!s.archivedAt) boardChat(host, s, 'gone')
      h.sessions = h.sessions.filter((s) => s.id !== p.session)
      log.delete(p.session)
      clearQueue(host, s)
      reviews.delete(p.session)
      for (const k of runAsks) if (k.startsWith(`${p.session}/`)) runAsks.delete(k)
      emit({ type: 'hosts', host, change: { removed: p.session } })
      return {}
    },
  } satisfies Partial<Handlers>
  return {
    api,
    find,
    push,
    play,
    turn,
    events: (id: string) => log.get(id) ?? [],
    setEvents(id: string, evs: SessionEvent[]) {
      log.set(id, evs)
      const s = hosts.flatMap((h) => h.sessions).find((x) => x.id === id)
      if (s) derive(s, evs)
    },
    forget: (id: string) => void log.delete(id),
    halt: (id: string) => timers.get(id)?.forEach(clearTimeout),
    clearQueue,
    boardChat,
    refeed,
    refreshLimits,
  }
}
