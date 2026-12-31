// Chats reading chats: session.peers, read and start, and the start task's deliver.
import { randomUUID } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { join, sep } from 'node:path'

import { type AgentTraits, planning, traitsOf, isAgent } from '../../agents.ts'
import { FRONT } from '../../kits/kit.ts'
import { git } from '../../node/git.ts'
import {
  AGENTS,
  callsBots,
  canSubchat,
  HostError,
  REPLY,
  settled,
  spawnPick,
  spawnText,
  configText,
  taskPick,
  type AgentConfig,
  type AgentKind,
  type ChildNews,
  type AgentEvent,
  type SpawnBounds,
  type Workspace,
  type Params,
  type Helper,
  type Peer,
  type Result,
  type Session,
  type SessionEvent,
  MAX_MESSAGE,
  MAX_WAIT_SEC,
  type SessionId,
  type ProjectId,
  shelved,
  titleOf,
  worksIn,
  sandboxOf,
  askingPermission,
} from '../../protocol.ts'
import { handoffText, transcript } from '../../protocol/handoff.ts'
import { asSessionId } from '../../protocol/ids.ts'
import type { BoxChoice } from '../../schema/settings.ts'
import { slugOf as ticketSlug, type Ticket, type TicketView } from '../../trackers/tickets.ts'
import { framed, type Why } from './frame.ts'
import type { Check, Ctx, Deps } from './sessions.ts'
import { createSubagents } from './subagents.ts'

const NO_GIT = "this chat's project is not a git repo: its subchats only read, in the same workspace"
const BG_GRACE_MS = 3000

// session.read's result for a turn of a channel the reader is not in.
const PRIVATE_TURN = "(a turn in a private channel of the feed: its text is its members' alone)"
const LAB_OFF =
  'history, as and session_wait work only with built-in subagents not as-is (spawn.native): the human sets it'
const FOREMAN = asSessionId('foreman') // as a reader: in no private channel
const FOREMAN_READS = 12_000 // characters of a chat, its end first
const OWN_AGENT_MAX = 20_000 // characters of an own agent's instructions (session.start as)
const OWN_AGENT_FILE = 256 << 10 // bytes of its file, read whole

export function createPeers(cx: Deps, mods: () => Ctx) {
  const { db, mcp, must, redact, broadcast, settings, helpers } = cx
  // The chat whose running agent holds an MCP token (session.peers, the board).
  const caller = (token: unknown) => {
    const id = mcp?.who(token)
    if (!id || !db.has(id)) throw new Error('invalid token')
    return id
  }
  // A factory line's chat talks to the line alone (its MCP server lists no chat tools either).
  const chatCaller = (token: unknown) => {
    const id = caller(token)
    if (db.sessionOpts(id).factory) throw new Error("a factory line's chat has no chat tools")
    return id
  }
  // The caller of what shows another chat's work (session.peers, session.read, session.review): never a subchat started alone, whose judgment is its own.
  const peerCaller = (token: unknown) => {
    const id = chatCaller(token)
    if (db.sessionOpts(id).alone) throw new HostError('refused', 'this chat works on its own: it sees no other chat')
    return id
  }
  // message id -> its chat, while a deliver sends it: a second deliver, and that chat's rewind and fork, are refused meanwhile
  const delivering = new Map<string, string>()
  const notDelivering = (s: Session) => {
    if ([...delivering.values()].includes(s.id))
      throw new Error(`session ${s.id} is delivering a message; try again once it is sent`)
  }
  type Msg = Extract<SessionEvent, { type: 'message' }>
  // Its resolution, in its chat and the sender's, in one transaction; its chat's Session.pending drops.
  const resolve = (id: SessionId, m: Pick<Msg, 'id' | 'from'>, delivered: boolean) => {
    const r = { type: 'message_resolved', id: m.id, delivered } as const
    db.raw.transaction(() => {
      mods().append(id, r)
      if (db.has(m.from)) mods().append(m.from, r)
    })()
    broadcast('session', must(id))
  }
  // hostd stopped (or was killed) mid-deliver: the relay stored, its agent's receipt not. The human chose deliver, so
  // the next start finishes it, and the message ends sent, never left for the human to resolve again. At least once,
  // by the human's choice (DD-87): a kill after the agent took it but before the resolution was written sends it
  // twice; an agent-side dedupe by relay id would make it once.
  const relayed = (id: SessionId, m: Msg) => db.events(id, m.seq).some((e) => e.type === 'user' && e.relay === m.id)
  const redrive = () => {
    for (const s of db.list())
      if (s.pending && !db.sessionOpts(s.id).limit)
        for (const m of db.waiting(s.id))
          if (!m.auto && relayed(s.id, m))
            void api.deliver({ session: s.id, id: m.id, deliver: true }).catch((e: Error) => {
              // Not sent again (the agent won't start, the chat is released...): settled as sent all the same, the
              // chat told why, rather than left for the human to resolve twice.
              if (!db.waiting(s.id).some((x) => x.id === m.id)) return
              mods().append(s.id, {
                type: 'error',
                message: `hostd restarted while delivering the message from chat ${m.fromTitle} and could not send it again (${e.message}): the agent may not have it`,
              })
              resolve(s.id, m, true)
            })
  }
  // A chat an agent may see and write to: one not archived, nor in an archived workspace.
  const peer = (id: SessionId) => {
    const s = db.get(id)
    if (!s || shelved(s)) throw new Error(`no session ${id}`)
    return s
  }
  const promptOf = (prompt: string) => {
    if (prompt.length > MAX_MESSAGE)
      throw new Error(`prompt too long (${prompt.length} characters, at most ${MAX_MESSAGE})`)
  }
  // The one rule of a private turn: the last user event before its turn_start is a post of a private channel the
  // reader is not in. A message sent mid-turn comes after the start, so the turn stays the channel's.
  const privateBy = (by: SessionEvent | null | undefined, reader: SessionId) =>
    by?.type === 'user' && by.origin?.kind === 'board' && mods().boardPrivate(by.origin.post, reader)
  const privateTurn = (id: SessionId, seq: number, reader: SessionId) => {
    const start = db.lastEvent(id, 'turn_start', seq)
    return !!start && privateBy(db.lastEvent(id, 'user', start.seq), reader)
  }
  // A chat's events but its private turns (privateTurn's rule, in one pass), and each private post itself.
  const openTo = (events: SessionEvent[], reader: SessionId) => {
    let last: SessionEvent | undefined,
      hid = false
    return events.filter((e) => {
      if (e.type === 'user') return ((last = e), !privateBy(e, reader))
      if (e.type === 'turn_start') hid = privateBy(last, reader)
      return !hid
    })
  }
  const peerResult = (id: SessionId, reader: SessionId) => {
    const said = db.lastEvent(id, 'assistant_text')
    return said && privateTurn(id, said.seq, reader) ? PRIVATE_TURN : (said?.text ?? null)
  }

  // A message event in a chat: its user delivers it, or (auto) hostd does once the chat is settled (pump).
  const queue = (from: Session, to: Session, text: string, o: { returned?: true; auto?: ChildNews | 'task' } = {}) => {
    const workspace = from.workspace.label ?? from.workspace.name
    const id = randomUUID()
    const red = redact(text, mods().liveSecrets(from.id))
    db.raw.transaction(() => {
      mods().append(to.id, { type: 'message', id, from: from.id, fromTitle: from.title, workspace, text: red, ...o })
      mods().append(from.id, { type: 'message_sent', id, to: to.id, toTitle: to.title, text: red })
    })()
    return id
  }

  // The agent takes a message: its user event relays it, resolved once the agent took it.
  async function put(s: Session, m: Msg, still?: () => boolean) {
    // The agent started first, quietly: a failure leaves no user event and the message pending, for a retry.
    mods().notReleased(s)
    await mods().adapterFor(s, true)
    // Resolved once its agent took it (Adapter.send): a stop before that leaves it pending with its relay stored,
    // and the next start delivers it (redrive).
    const started = !m.returned && db.sessionOpts(s.id).startedBy === m.from
    const why: Why | undefined =
      m.auto === 'task'
        ? 'auto-task'
        : m.auto
          ? { child: m.from, what: m.auto.what }
          : m.returned
            ? 'returned'
            : started
              ? 'task'
              : undefined
    await mods().api.send(
      { session: s.id, text: framed(m.fromTitle, m.workspace, m.text, why) },
      {
        relay: { id: m.id, sent: () => resolve(s.id, m, true) },
        ...(still && { still }),
        origin: {
          kind: 'chat',
          from: m.from,
          title: m.fromTitle,
          workspace: m.workspace,
          ...(started && { task: true as const }),
          ...(m.returned && { returned: true as const }),
          ...(m.auto && { auto: true as const }),
          body: m.text,
        },
      },
    )
  }

  // Started subchats (session.start): their parent's agent runs them, hostd carries what they say both ways.
  const childrenOf = (id: SessionId) => db.subchats(id).filter((s) => db.sessionOpts(s.id).startedBy === id)
  const spent = (id: SessionId) => childrenOf(id).reduce((n, s) => n + (db.cost(s.id) ?? 0), db.cost(id) ?? 0)
  const pumping = new Set<SessionId>()
  const held = new Set<SessionId>() // the human stopped it
  // A message's failed sends: an agent that fails each start settles each time, so past TRIES it waits for the human.
  const failed = new Map<string, number>()
  const TRIES = 3
  // The oldest auto message of a settled chat goes; the next waits for it to settle again. The human's own queue first.
  async function pump(id: SessionId) {
    const open = () => {
      const s = db.get(id)
      return s
        && !cx.down
        && settled(s.status)
        && !shelved(s)
        && !held.has(id)
        && !db.sessionOpts(id).limit
        && !db.queued(id).length
        ? s
        : null
    }
    const s = open()
    if (!s || pumping.has(id)) return
    const m = db.waiting(id).find((e) => e.auto)
    if (!m || (failed.get(m.id) ?? 0) >= TRIES) return
    pumping.add(id)
    delivering.set(m.id, id)
    let went = false
    try {
      await put(s, m, () => !!open())
      went = !db.waiting(id).some((e) => e.id === m.id)
    } catch (e) {
      const why = redact((e as Error)?.message ?? String(e), mods().liveSecrets(id))
      console.warn(`duckdock hostd: message ${m.id} not sent to chat ${id}: ${why}`)
      const c = db.get(id),
        sent = relayed(id, m) // its turn began: that turn's end is its news
      if (c && !cx.down && (sent || open())) {
        // neither: a turn of its own or a stop kept it out, and it goes later
        failed.set(m.id, (failed.get(m.id) ?? 0) + 1)
        // A subchat's task is not tried again by itself: its parent is told, and sends another.
        if (m.auto === 'task') {
          resolve(id, m, false)
          if (!sent) {
            mods().append(id, { type: 'error', message: why })
            const { call } = db.sessionOpts(id)
            if (call) answered(c, call, why, true)
            else tell(c, { turn: 0, what: 'failed' }, `It did not take its task: ${why}`)
          }
        }
      }
    } finally {
      delivering.delete(m.id)
      pumping.delete(id)
    }
    if (went) void pump(id)
  }
  // session.wait's: a parent's turn that waits for its subchat. end: the wait's outcome, once.
  type Waited = Result<'session.wait'>['waited']
  // done carries the news message the wait may take (absent: none left to take).
  type Waiter = { parent: SessionId; child: SessionId; end: (why: Waited, news?: string) => void }
  const waits = new Set<Waiter>()
  const waitedOn = (id: SessionId) => [...waits].some((w) => w.child === id)
  const endWaits = (which: (w: Waiter) => boolean, why: 'done' | 'stopped', news?: string) => {
    for (const w of [...waits]) if (which(w)) w.end(why, news)
  }
  // A message of the parent's on its way to the subchat (session.tell): the turn that answers it is the one waited for.
  const followUp = (c: Session) => db.waiting(c.id).some((m) => m.from === c.parent)
  // A subchat's news: a message to its parent, which pump delivers. take (the wait's own call), or a wait for it with no
  // follow-up on its way: the wait gets the message's id, not pump, and takes it once it has read the subchat.
  function tell(c: Session, auto: ChildNews, text: string, take = false): string | undefined {
    const parent = c.parent && db.get(c.parent)
    if (!parent || shelved(parent)) return
    const id = queue(c, parent, text.slice(0, MAX_MESSAGE), { returned: true, auto })
    if (take) return id
    if (waitedOn(c.id) && !followUp(c)) endWaits((w) => w.child === c.id, 'done', id)
    else void pump(parent.id)
    return id
  }
  // A news message the wait read the subchat for: delivered, unless pump got to it first.
  const take = (parent: SessionId, child: SessionId, id: string) => {
    if (!delivering.has(id) && db.waiting(parent).some((m) => m.id === id)) resolve(parent, { id, from: child }, true)
  }
  // A called bot's answer goes into the chat that called it, once: the talk's agent is told nothing.
  function answered(c: Session, { chat, id }: { chat: SessionId; id: string }, text: string, failed: boolean) {
    const at = db.get(chat),
      x = c.helper && helpers.get(c.helper)
    if (!at || db.events(chat, 0).some((e) => e.type === 'bot_said' && e.id === id)) return null
    const by = { helper: c.helper!, name: x ? x.name : c.title }
    mods().append(chat, {
      ...{
        type: 'bot_said',
        id,
        ...by,
        task: c.id,
        text: redact(text, mods().liveSecrets(c.id)).slice(0, MAX_MESSAGE),
      },
      ...(failed && { failed: true as const }),
    })
    broadcast('session', must(chat))
    return null
  }
  // Each turn's end of a subchat, and its first ask, once; a background task of it still running, its end is not yet.
  // false: no news yet; else the id of its news message still waiting for the parent (null: none). wants: the wait's
  // call, which delivers that message itself.
  function news(id: SessionId, wants = false): string | null | false {
    const c = db.get(id)
    if (!c?.child || c.child.own || !c.parent || shelved(c)) return false
    const asks = c.status === 'needs-approval',
      call = db.sessionOpts(id).call
    // a bot's task: its talk shows the human the question itself, so the bot's agent has nothing to say of it
    if (asks && db.get(c.parent)?.talk) return null
    if (!asks && (!settled(c.status) || mods().onGoing(id))) return false
    const start = db.lastEvent(id, 'turn_start')
    if (!start) return false
    const told = db.messages(c.parent).find((m) => {
      const a = m.from === id && typeof m.auto === 'object' ? m.auto : null
      return a?.turn === start.seq && (a.what === 'asks') === asks
    })
    if (told) return db.waiting(c.parent).some((m) => m.id === told.id) ? told.id : null
    if (asks) {
      const on = c.approval?.tool ?? (c.question ? 'a question' : 'an approval')
      return tell(c, { turn: start.seq, what: 'asks' }, `It waits for the human's answer: ${on}`, wants) ?? null
    }
    const evs = db.events(id, start.seq)
    const last = evs.findLast(
      (e) => REPLY.has(e.type) && e.type !== 'turn_end' && e.type !== 'message' && !('parent' in e && e.parent),
    )
    const said = evs.findLast((e) => e.type === 'assistant_text' && !e.parent)
    const text =
      said?.type !== 'assistant_text' ? '(no answer)' : privateTurn(id, said.seq, c.parent) ? PRIVATE_TURN : said.text
    const limit = db.sessionOpts(id).limit
    const error =
      last?.type === 'error' ? last.message : limit ? 'its usage limit' : c.status === 'error' ? 'error' : ''
    if (call) return answered(c, call, error || text, !!error)
    return (
      tell(c, { turn: start.seq, what: error ? 'failed' : 'done' }, error ? `Failed: ${error}\n\n${text}` : text, wants)
      ?? null
    )
  }
  // Its background work ended: the agent may start a turn on that by itself, whose end is the news.
  const bgEnded = (id: SessionId) =>
    void setTimeout(() => !cx.down && db.get(id)?.child && news(id), BG_GRACE_MS).unref()
  // A chat left working: a turn of it that ended ends its waits; a subchat that went or the human took ends those on it.
  const childNews = (id: SessionId) => {
    const s = db.get(id)
    if (!s || shelved(s) || settled(s.status)) endWaits((w) => w.parent === id, 'stopped')
    if (!s || shelved(s) || s.child?.own) endWaits((w) => w.child === id, 'stopped')
    news(id)
    void pump(id)
  }
  const holdNews = (id: SessionId, on: boolean) => {
    if (on) (endWaits((w) => w.parent === id, 'stopped'), mods().boxStop(id)) // the human stopped the turn that waits
    if (on && db.alarm(id)) {
      db.setAlarm(id, null)
      broadcast('session', must(id))
      bgEnded(id) // a subchat's: its news waited for it
    }
    if (on) return void (db.get(id)?.child || held.add(id))
    held.delete(id)
    for (const m of db.waiting(id)) failed.delete(m.id)
    if (!db.get(id)?.parent) for (const c of childrenOf(id)) news(c.id) // any missed while the chat was archived or released
  }
  // hostd started: the news its stop cut off, and what waits for a settled chat.
  const redriveNews = () => {
    const all = db.list()
    for (const s of all) if (s.child) news(s.id)
    for (const s of all) void pump(s.id)
  }

  const boundsOf = (from: Session) => {
    if (!canSubchat(from)) throw new HostError('refused', 'a factory chat or a subchat starts no subchats')
    const b = settings.spawnOf(from.workspace.projectId)
    if (b.mode === 'off') throw new HostError('refused', "the human's settings let no chat start a subchat")
    return b
  }
  // Whether its subchat can have files of its own: a new worktree, or a new task of a task's repositories.
  const ownsTree = (from: Session) => !!db.project(from.workspace.projectId)?.git || from.workspace.mode === 'task'
  // Why a chat's subchat may not write.
  const noWrite = (b: SpawnBounds, from: Session) =>
    !b.write
      ? "the human's settings let a subchat only read"
      : from.readOnly
        ? 'this chat only reads: so do its subchats'
        : planning(from)
          ? 'this chat is in plan mode: its subchats only read'
          : ownsTree(from)
            ? ''
            : NO_GIT
  const inBudget = (b: SpawnBounds, id: SessionId) => {
    if (b.maxUsd !== undefined && spent(id) >= b.maxUsd)
      throw new HostError(
        'refused',
        `this chat and its subchats have spent their $${b.maxUsd}; the human sets the limit`,
      )
  }
  // Whom a task may not pick, and who asks for it: agents signed out or of which a live chat waits out a usage limit, and the chat's
  // own model as its last turn ran it.
  // ponytail: the host's logins, not a project's own key; and by agent, not by account: a second account of a limited agent is skipped too till the reset.
  const runsOf = (from: Session, gone: AgentKind[]) => {
    const ran = db.ranOf(from.id, from)
    const out = new Set([
      ...gone,
      ...db
        .list()
        .flatMap((s) => (!shelved(s) && (db.sessionOpts(s.id).limit?.resetAt ?? 0) > Date.now() ? [s.agent] : [])),
    ])
    return { out, author: { agent: from.agent, ...(ran && { model: ran }) } }
  }
  // The agents that from may start: in a sandbox, those that work in one (agents.ts boxCheck).
  const agentsOn = (from: Session) =>
    AGENTS.filter((a) => settings.agentOn(a) && (!db.sessionOpts(from.id).box?.sandbox || traitsOf(a).shellOff))
  const starting = new Map<string, number>() // caller -> its session.start calls under way
  // What a chat runs against its bounds' max: its subchats not archived, its session.start calls under way and, while
  // hostd checks them, its agent's own subagents that run (but: the start being checked).
  const runningFor = (from: Session, but?: string) =>
    childrenOf(from.id).filter((s) => !shelved(s)).length
    + (starting.get(from.id) ?? 0)
    + (mods().subagentsChecked(from) ? mods().nativeRunning(from.id, but) : 0)
  const { subagentsChecked, subagentAsk } = createSubagents(cx, mods, { runningFor, inBudget, agentsOn, runsOf })
  // A subchat the caller started: no other chat's.
  const childFor = (p: { token: string; session: SessionId }) => {
    const from = must(chatCaller(p.token)),
      c = db.get(p.session)
    if (!c || shelved(c) || c.parent !== from.id || !c.child)
      throw new HostError('refused', `no open subchat ${p.session} that this chat started`)
    return { from, c }
  }
  // A worktree made for this start alone, on the ticket's branch or a free name of its slug: createWorkspace gives an
  // existing workspace back for a branch that one has, which is never a subchat's to write in, nor a rollback's to drop.
  // A task's chat: a new task of the same repositories, on a name (a ticket's branch is one repository's).
  async function ownTree(of: Workspace, x?: Ticket): Promise<Workspace> {
    const project = of.projectId,
      task = of.mode === 'task' && { mode: 'task' as const, repos: db.treesOf(of.id).map((w) => w.projectId) }
    const label = x?.title.trim() ? { label: x.title.slice(0, 100) } : {}
    const slug = x && ticketSlug(x),
      prefix = settings.effective(project).branchPrefix
    const taken = new Set(db.workspaces(project).map((w) => (task ? `${prefix}${w.name}` : w.branch)))
    const at = !x
      ? [{}]
      : [
          ...(x.branch && !task && !taken.has(x.branch) ? [{ branch: x.branch }] : []),
          ...Array.from({ length: 20 }, (_, i) => ({ name: i ? `${slug}-${i + 1}` : slug! })).filter(
            (y) => !taken.has(`${prefix}${y.name}`),
          ),
        ]
    let why: unknown
    for (const y of at.slice(0, 5)) {
      try {
        const w = await mods().createWorkspace({
          project,
          ...(task || { mode: 'worktree' }),
          ...y,
          ...label,
          ...(x && { ticket: { key: x.key, tracker: x.tracker } }),
        })
        if (!('existing' in w && w.existing)) return w
      } catch (e) {
        why = e // a branch checked out elsewhere, say: the next name may do
      }
    }
    throw why ?? new HostError('refused', 'no free branch name for a new worktree')
  }
  // session.start as: an own agent of the chat's agent, its <name>.md in the workspace's kit dir, else in the host's
  // (kits/kits.ts root: CLAUDE_CONFIG_DIR and the like). Its instructions without frontmatter, its description kept; its model
  // and tools are not carried. A file alone: no fifo, no dir.
  // ponytail: a workspace's dir is the home one's name (.claude; opencode's ~/.config one's): its own .opencode is not
  // read.
  function ownAgent(from: Session, name: string): string {
    const k: AgentTraits['kit'] = traitsOf(from.agent).kit,
      root = k?.agents && isAgent(from.agent) && settings.kits.root(from.agent)
    if (!k?.agents) throw new HostError('refused', `${from.agent} has no agents of its own`)
    // the workspace's agents dir must stay in the workspace (a repo's own links); the host's is the human's, its links
    // (dotfiles) trusted
    const ws = mods().dirOf(from.workspace)
    const dirs: { dir: string; base?: string }[] = [
      {
        dir: join(ws, k.dir ?? traitsOf(from.agent).homeDir ?? join('.config', k.config ?? ''), k.agents),
        base: ws,
      },
      ...(root ? [{ dir: join(root, k.agents) }] : []),
    ]
    const at = dirs.find((x) => existsSync(join(x.dir, `${name}.md`)))
    if (!at) {
      const names = dirs.flatMap((x) => {
        try {
          return readdirSync(x.dir).flatMap((n) => (n.endsWith('.md') ? [n.slice(0, -3)] : []))
        } catch {
          return []
        }
      })
      throw new HostError(
        'refused',
        `no agent ${name} of ${from.agent}: ${[...new Set(names)].sort().join(', ') || 'none found'}`,
      )
    }
    // in the workspace: no link out of its agents dir, nor of that dir out of the workspace. Anywhere: no fifo, no dir,
    // no huge file. The checked path is the one read.
    const inside = (x: string, of: string) => x.startsWith(realpathSync(of) + sep)
    const real = realpathSync(join(at.dir, `${name}.md`)),
      st = statSync(real)
    if ((at.base && (!inside(real, at.dir) || !inside(realpathSync(at.dir), at.base))) || !st.isFile())
      throw new HostError('refused', `agent ${name} is a link out of its agents dir, or no file`)
    if (st.size > OWN_AGENT_FILE) throw new HostError('refused', `agent ${name} is over ${OWN_AGENT_FILE >> 10} KB`)
    const text = readFileSync(real, 'utf8'),
      front = FRONT.exec(text)
    const about =
      front
      && /^description:[ \t]*(.*)$/m
        .exec(front[1]!)?.[1]
        ?.trim()
        .replace(/^(["'])(.*)\1$/, '$2')
    const body = (front ? text.slice(front[0].length) : text).trim()
    return [
      `Act as the agent ${name}.${about ? ` Its description: ${about}` : ''} Its instructions:`,
      body.length > OWN_AGENT_MAX ? `${body.slice(0, OWN_AGENT_MAX)}…` : body,
    ].join('\n\n')
  }
  let trees: Promise<Workspace | void> = Promise.resolve()
  // session.start past its bounds and its cap (api.start): the ticket, the workspace, the subchat and its task.
  async function startNow(
    p: Params<'session.start'>,
    from: Session,
    b: SpawnBounds,
    pick: AgentConfig,
    view: (key: string) => Promise<TicketView | null>,
    check?: Check,
    own?: string,
  ): Promise<Result<'session.start'>> {
    const x = p.ticket === undefined ? undefined : (await view(p.ticket.trim()))?.ticket
    if (p.ticket !== undefined && !x) throw new Error(`no ticket ${p.ticket.trim()} in this project's tracker`)
    const fresh = !!p.write || p.workspace === 'new'
    // one at a time: each sees the branch that the one before it took
    const tree =
      fresh
      && (trees = trees.then(
        () => ownTree(from.workspace, x),
        () => ownTree(from.workspace, x),
      ))
    const w = (await tree) || from.workspace
    let s: Session | undefined
    try {
      s = await mods().api.create(
        {
          workspace: w.id,
          agent: pick.agent,
          permission: from.permission,
          plan: false,
          ...(pick.model !== undefined && { model: pick.model }),
          ...(pick.effort !== undefined && { effort: pick.effort }),
          ...(pick.fast && { fast: true }),
          ...sandboxOf(db.sessionOpts(from.id).box),
        },
        check,
        {
          parent: from.id,
          startedBy: from.id,
          readOnly: !p.write,
          title: titleOf(redact(p.prompt, mods().liveSecrets(from.id))),
          ...(p.history && { history: true }),
          ...(p.as !== undefined && { as: p.as }),
          ...(p.alone && { alone: true }),
        },
      )
      if (!db.has(from.id) || shelved(must(from.id))) throw new Error('the chat that started it is gone')
      // the parent's own events (its subchats are chats of their own) but its private channels', with today's secrets;
      // its git status in a shared tree
      const history =
        p.history
        && handoffText({
          agent: from.agent,
          model: db.ranOf(from.id, from),
          events: settings.redactStored(openTo(db.events(from.id, 0), s.id), mods().liveSecrets(from.id)),
          ...(!fresh && { status: await git(mods().dirOf(w), ['status', '--short']).catch(() => null) }),
          follows: 'task',
        })
      const text = [own, history, `${p.prompt.trim()}${x ? `\n\n(Your ticket is ${x.key}: ticket_get reads it.)` : ''}`]
        .filter(Boolean)
        .join('\n\n')
      queue(from, must(s.id), text, b.mode === 'on' ? { auto: 'task' } : {})
    } catch (e) {
      if (s) await mods().api.remove({ session: s.id })
      if (fresh) await mods().removeWorkspace(w.id, true, true) // undoImport: a rollback, nothing of the human's to checkpoint
      throw e
    }
    broadcast('session', must(s.id))
    if (b.mode === 'on') void pump(s.id)
    return { ...must(s.id), queued: b.mode !== 'on' }
  }

  // A bot's task: a subchat of its talk, in the workspace that its caller made or picked, with the bot's own rights,
  // but never without a question: a stranger's words can reach its prompt.
  // read: what it is for has someone else's words in it, so it changes no memory. call: it answers in that chat.
  async function bear(
    p: {
      talk: Session
      workspace: Workspace['id']
      helper: Helper
      title: string
      text: string
      read?: boolean
      readOnly?: boolean
      call?: { chat: SessionId; id: string }
      box?: BoxChoice
    },
    check?: Check,
  ): Promise<Session> {
    const { agent, model, effort, fast, id } = p.helper,
      permission = askingPermission(p.helper.permission)
    const s = await mods().api.create(
      { workspace: p.workspace, agent, model, effort, fast, permission, plan: false, helper: id, box: p.box },
      check,
      {
        ...{ parent: p.talk.id, startedBy: p.talk.id, title: titleOf(p.title), automation: true },
        ...(p.read && { memory: { owner: { kind: 'helper' as const, id }, read: true as const } }),
        ...(p.readOnly && { readOnly: true }),
        ...(p.call && { call: p.call }),
      },
    )
    try {
      if (!db.has(p.talk.id) || shelved(must(p.talk.id))) throw new Error("the helper's conversation is gone")
      queue(p.talk, must(s.id), p.text, { auto: 'task' })
    } catch (e) {
      await mods().api.remove({ session: s.id })
      throw e
    }
    broadcast('session', must(s.id))
    void pump(s.id)
    return must(s.id)
  }

  const api = {
    bear,
    // helper.call: the bot reads the chat as it is now and answers there (answered).
    async botCall(p: { talk: Session; at: Session; helper: Helper; text: string }, check?: Check) {
      const { at, helper: x } = p,
        id = randomUUID(),
        by = { helper: x.id, name: x.name },
        text = redact(p.text, mods().liveSecrets(at.id))
      const history = handoffText({
        agent: at.agent,
        model: db.ranOf(at.id, at),
        events: settings.redactStored(openTo(db.events(at.id, 0), p.talk.id), mods().liveSecrets(at.id)),
        status: await git(mods().dirOf(at.workspace), ['status', '--short']).catch(() => null),
        follows: 'task',
      })
      mods().append(at.id, { type: 'bot_call', id, ...by, text })
      try {
        await bear(
          {
            ...{ talk: p.talk, workspace: at.workspace.id, helper: x, title: at.title, readOnly: true },
            text: `The human called you in the chat above and wrote:\n\n${text}\n\nAnswer them: your last message goes into that chat as yours. You only read here. For work that changes files or takes long, start a task with bot_task and say so.\n\n${history}`,
            call: { chat: at.id, id },
            ...sandboxOf(db.sessionOpts(at.id).box),
          },
          check,
        )
      } catch (e) {
        mods().append(at.id, {
          ...{ type: 'bot_said', id, ...by, task: p.talk.id },
          text: (e as Error).message,
          failed: true,
        })
        throw e
      }
      return { id }
    },
    // factory.chat_ask in a chat of the human's: what the foreman reads of it, the call and the answer (events bot_call
    // and bot_said, id: the question's in its talk).
    foremanReads(id: SessionId, ask: string) {
      const at = must(id),
        secrets = mods().liveSecrets(id)
      if (shelved(at)) throw new HostError('absent', `no session ${id}`)
      if (!callsBots(at)) throw new HostError('refused', 'the foreman is called in a chat of yours')
      const open = openTo(db.events(id, 0), FOREMAN)
      return {
        text: redact(ask, secrets),
        said: transcript(settings.redactStored(open, secrets), FOREMAN_READS),
      }
    },
    foremanCalled(id: SessionId, talk: number, text: string) {
      mods().append(id, {
        ...{ type: 'bot_call', id: `foreman:${talk}`, name: 'foreman' },
        text,
      })
    },
    foremanSaid(
      id: SessionId,
      talk: number,
      x: Pick<Extract<AgentEvent, { type: 'bot_said' }>, 'text' | 'failed' | 'did'>,
    ) {
      if (!db.has(id)) return
      mods().append(id, { type: 'bot_said', id: `foreman:${talk}`, name: 'foreman', ...x })
      broadcast('session', must(id))
    },
    caller, // factory.verdict's
    chatCaller, // factory.submit's
    peerCaller, // session.review's
    peers(p: Params<'session.peers'>): Peer[] {
      const me = peerCaller(p.token)
      return db
        .list()
        .filter((s) => s.id !== me && !shelved(s))
        .map((s) => ({
          id: s.id,
          title: s.title,
          workspace: s.workspace.label ?? s.workspace.name,
          branch: s.workspace.branch,
          status: s.status,
        }))
    },
    // session.start (protocol.ts): view reads the ticket as the caller's ticket_get would (trackers/trackers.ts call).
    async start(
      p: Params<'session.start'>,
      view: (key: string) => Promise<TicketView | null>,
      signedOut: () => Promise<AgentKind[]>,
      check?: Check,
    ) {
      if (!p.agent && (p.model !== undefined || p.effort !== undefined))
        throw new HostError('refused', 'model and effort go with an agent: a task picks its own')
      // asked first: what follows is checked in one tick, on the rights and the bounds as they are then
      const gone =
        p.task !== undefined && !p.agent && settings.tasksOn(must(chatCaller(p.token)).workspace.projectId)
          ? await signedOut()
          : []
      const from = must(chatCaller(p.token))
      promptOf(p.prompt)
      const b = boundsOf(from),
        on = agentsOn(from)
      if ((p.history || p.as !== undefined) && !settings.nativeOn(from.workspace.projectId))
        throw new HostError('refused', LAB_OFF)
      const own = p.as === undefined ? undefined : ownAgent(from, p.as)
      const rows = settings.tasksOf(from.workspace.projectId)
      const row = p.task !== undefined && rows && Object.hasOwn(rows, p.task) ? rows[p.task] : undefined
      if (p.task !== undefined && !row)
        throw new HostError(
          'refused',
          rows ? `no task ${p.task}: ${Object.keys(rows).join(', ')}` : 'tasks are off: the human turns on spawn.tasks',
        )
      if (!p.agent && !row) throw new HostError('refused', 'session.start needs an agent or a task')
      // a named agent goes over the matrix, never over the bounds
      const by = !p.agent && row ? taskPick(row, { bounds: b, on, ...runsOf(from, gone) }) : undefined
      if (by && 'why' in by) throw new HostError('refused', `task ${p.task}: ${by.why}`)
      const pick =
        by?.pick
        ?? spawnPick(b, {
          agent: p.agent!,
          ...(p.model !== undefined && { model: p.model }),
          ...(p.effort !== undefined && { effort: p.effort }),
        })
      const write = p.write ?? !!row?.write
      if (!pick || !on.includes(pick.agent))
        throw new HostError('refused', `not one the human lets chats start: ${spawnText(b, on) || 'none'}`)
      const no = write && noWrite(b, from)
      if (no) throw new HostError('refused', no)
      if (write && p.workspace === 'same') throw new HostError('refused', 'a subchat that writes gets a new workspace')
      if ((write || p.workspace === 'new') && !ownsTree(from)) throw new HostError('refused', NO_GIT)
      inBudget(b, from.id)
      if (from.helper && helpers.spent(from.helper))
        throw new HostError('refused', 'this helper has spent its limit of the day')
      // Live ones and those still being made: checked and counted in one tick, so calls in parallel never pass the cap
      // together. The agent's own subagents that run count too, while hostd checks them (subagentWhy).
      if (runningFor(from) >= b.max)
        throw new HostError(
          'refused',
          mods().subagentsChecked(from) && mods().nativeRunning(from.id)
            ? `this chat has ${b.max} subchats and subagents already: wait for one to end, or session_stop a subchat`
            : `this chat has ${b.max} subchats already: session_stop one that is done`,
        )
      starting.set(from.id, (starting.get(from.id) ?? 0) + 1)
      try {
        return await startNow({ ...p, write }, from, b, pick, view, check, own)
      } finally {
        const left = starting.get(from.id)! - 1
        if (left) starting.set(from.id, left)
        else starting.delete(from.id)
      }
    },
    tell(p: Params<'session.tell'>): { queued: boolean } {
      const { from, c } = childFor(p)
      promptOf(p.prompt)
      if (from.talk) {
        if (c.child?.own)
          throw new HostError('refused', 'the human writes to this task now: session_read shows what it did')
        if (from.helper && helpers.stopped(from.helper, db.lastEvent(from.id, 'user')))
          throw new HostError('refused', 'this helper has spent its limit of the day')
        queue(from, c, p.prompt.trim(), { auto: 'task' })
        broadcast('session', must(c.id))
        void pump(c.id)
        return { queued: false }
      }
      const b = boundsOf(from)
      if (c.child?.own)
        throw new HostError('refused', 'the human writes to this subchat now: session_read shows what it did')
      // the bounds and the chat's rights as they are now, not as they were at its start
      const { model, effort, fast } = db.sessionOpts(c.id),
        pick = spawnPick(b, { agent: c.agent, model, effort, ...(fast && { fast }) })
      if (!pick || pick.model !== model || pick.effort !== effort || !settings.agentOn(c.agent))
        throw new HostError('refused', `not one the human lets chats start: ${spawnText(b, agentsOn(from)) || 'none'}`)
      if (!c.readOnly && (!b.write || planning(from) || from.readOnly || c.permission !== from.permission))
        throw new HostError('refused', 'this chat may not drive a subchat that writes, or one with other rights')
      inBudget(b, from.id)
      queue(from, c, p.prompt.trim(), b.mode === 'on' ? { auto: 'task' } : {})
      broadcast('session', must(c.id))
      if (b.mode === 'on') void pump(c.id)
      return { queued: b.mode !== 'on' }
    },
    // session.subagent: a hook's ask, any chat's token (a factory chat's is allowed: subagentsChecked).
    subagent(p: Params<'session.subagent'>): Promise<Result<'session.subagent'>> {
      const { token, ...x } = p
      return subagentAsk(caller(token), x)
    },
    // session.denied: a hook's ask, as subagent's.
    denied({ token, ...x }: Params<'session.denied'>): Result<'session.denied'> {
      const deny = mods().denied(caller(token), x)
      return deny === undefined ? {} : { deny }
    },
    // session.close's checks: the server archives it.
    closable(p: Params<'session.close'>): SessionId {
      const { c } = childFor(p)
      if (c.child?.own) throw new HostError('refused', 'the human writes to this subchat: it is theirs to archive')
      return c.id
    },
    async options(
      p: Params<'session.options'>,
      models: (agent: AgentKind, project: ProjectId) => Promise<string[]>,
      signedOut: () => Promise<AgentKind[]>,
    ): Promise<Result<'session.options'>> {
      const gone = settings.tasksOn(must(chatCaller(p.token)).workspace.projectId) ? await signedOut() : []
      const from = must(chatCaller(p.token))
      const { agents: _, ...b } = boundsOf(from),
        full = settings.spawnOf(from.workspace.projectId),
        rows = settings.tasksOf(from.workspace.projectId),
        runs = runsOf(from, gone),
        on = agentsOn(from)
      const agents = await Promise.all(
        on.map(async (agent) => ({
          agent,
          models: (await models(agent, from.workspace.projectId)).filter((model) => spawnPick(full, { agent, model })),
        })),
      )
      return {
        ...b,
        agents: agents.filter((a) => spawnPick(full, { agent: a.agent })),
        only: spawnText(full, on),
        tasks: Object.entries(rows ?? {}).map(([name, row]) => {
          const r = taskPick(row, { bounds: full, on, ...runs })
          const no = row.write && noWrite(full, from)
          return {
            name,
            ...(row.when && { when: row.when }),
            runs: no ? `nothing that writes: ${no}` : 'pick' in r ? configText(r.pick) : `nothing: ${r.why}`,
            write: !!row.write,
          }
        }),
        open: childrenOf(from.id).filter((s) => !shelved(s)).length,
        spentUsd: spent(from.id),
      }
    },
    async read(p: Params<'session.read'>): Promise<Result<'session.read'>> {
      const me = must(peerCaller(p.token)),
        s = peer(p.session)
      const autoOf = (c: Session) => ((p) => !p || settings.isAuto(p))(db.project(c.workspace.projectId))
      const bot = me.talk && me.helper ? helpers.get(me.helper) : null // reads where it works
      if (
        s.workspace.projectId !== me.workspace.projectId
        && !(bot && (s.parent === me.id || (!s.talk && worksIn(bot, s.workspace.projectId) && !autoOf(s))))
      )
        throw new Error(`no session ${p.session} in this chat's project`)
      // a task's: its repositories', each path under its folder there
      const stat = await Promise.all(
        mods()
          .partsOf(s.workspace)
          .map(async ({ w, at }) =>
            (await mods().workspaceDiff({ id: w.id })).stat.map(({ path, added, removed, from }) => ({
              path: at + path,
              added,
              removed,
              ...(from && { from: at + from }),
            })),
          ),
      ).then(
        (all) => all.flat(),
        () => null,
      )
      // A turn a private channel's post started is its members' to read (DD-224): its text stays out for any other chat.
      // Its origin is the user event just before its turn_start (a message sent mid-turn comes after that).
      return {
        id: s.id,
        title: s.title,
        status: s.status,
        result: peerResult(s.id, me.id),
        stat,
        turns: db.turns(s.id),
        costUsd: db.cost(s.id),
      }
    },
    // session.wait, see protocol.ts: at once when its news is out and no follow-up of the caller's is on its way. Only
    // for an agent whose MCP client outlasts the wait (longMcp): another one's would give up, and the news it took
    // would reach no one. The news is taken once the subchat is read; a read that fails leaves it a message.
    async wait(p: Params<'session.wait'>): Promise<Result<'session.wait'>> {
      const { from, c } = childFor(p)
      if (!settings.nativeOn(from.workspace.projectId)) throw new HostError('refused', LAB_OFF)
      if (!traitsOf(from.agent).longMcp)
        throw new HostError('refused', `${from.agent} stops a tool call before a wait ends: end your turn instead`)
      if (c.child?.own)
        throw new HostError('refused', 'the human writes to this subchat now: session_read shows what it did')
      if (db.waiting(c.id).some((m) => m.from === from.id && !m.auto))
        throw new HostError('refused', 'your message waits there for the human to deliver: end your turn instead')
      const now = followUp(c) ? false : news(c.id, true)
      const [waited, msg] =
        now !== false
          ? (['done', now ?? undefined] as const)
          : await new Promise<readonly [Waited, string?]>((res) => {
              const w: Waiter = {
                parent: from.id,
                child: c.id,
                end: (why, id) => {
                  clearTimeout(timer)
                  waits.delete(w)
                  if (db.has(c.id)) broadcast('session', must(c.id))
                  res([why, id])
                },
              }
              const timer = setTimeout(() => w.end('timeout'), (p.timeoutSec ?? MAX_WAIT_SEC) * 1000)
              waits.add(w)
              broadcast('session', must(c.id))
            })
      const r = await api.read({ token: p.token, session: c.id }).catch(() => null)
      if (msg && r) take(from.id, c.id, msg)
      else if (msg) void pump(from.id) // not taken: it comes as a message
      if (r) return { ...r, waited }
      // a subchat gone meanwhile (archived, removed): what is known of it
      const left = db.get(c.id)
      return {
        id: c.id,
        title: left?.title ?? c.title,
        status: left?.status ?? c.status,
        result: null,
        stat: null,
        turns: left ? db.turns(c.id) : 0,
        costUsd: left ? (db.cost(c.id) ?? 0) : 0,
        waited: waited === 'done' && msg ? 'stopped' : waited, // its news left a message: not done here
      }
    },
    // session.return, see protocol.ts.
    return(p: Params<'session.return'>): {} {
      const s = must(p.session)
      const parent = s.parent && peer(s.parent)
      if (!parent) throw new Error(`chat ${s.title} is no subchat`)
      const e = db.events(s.id, p.seq - 1, 1, p.seq + 1)[0]
      if (e?.seq !== p.seq || e.type !== 'assistant_text') throw new Error(`no answer ${p.seq} in session ${s.id}`)
      if (e.text.length > MAX_MESSAGE)
        throw new Error(`answer too long (${e.text.length} characters, at most ${MAX_MESSAGE})`)
      queue(s, parent, e.text, { returned: true })
      broadcast('session', must(parent.id)) // its pending
      return {}
    },
    async deliver(p: Params<'session.deliver'>): Promise<{}> {
      const s = must(p.session)
      const m = db.waiting(s.id).find((e) => !e.auto && (p.id === undefined ? !delivering.has(e.id) : e.id === p.id))
      // A second Deliver while the agent has not taken it yet (a start, a busy turn): it is on its way already.
      if (m && p.deliver && delivering.has(m.id)) return {}
      if (!m || delivering.has(m.id))
        throw new Error(
          p.id === undefined
            ? `no message waiting in session ${p.session}`
            : `no pending message ${p.id} in session ${p.session}`,
        )
      delivering.set(m.id, s.id)
      try {
        if (p.deliver === true) {
          await put(s, m)
        } else {
          resolve(s.id, m, false)
          if (s.child && s.parent === m.from)
            tell(s, { turn: 0, what: 'failed' }, 'The human discarded your message to it.')
        }
      } finally {
        delivering.delete(m.id)
      }
      return {}
    },
  }
  const replayRelay = (id: SessionId, relay: string) => {
    const m = db.waiting(id).find((e) => e.id === relay)
    return m ? { id: relay, sent: () => resolve(id, m, true) } : undefined
  }
  return {
    notDelivering,
    redrive,
    redriveNews,
    childNews,
    waitedOn,
    endWaits: () => endWaits(() => true, 'stopped'), // hostd stops
    bgEnded,
    holdNews,
    replayRelay,
    caller,
    chatCaller,
    peerResult,
    privateTurn,
    subagentsChecked,
    subagentAsk,
    api,
  }
}
