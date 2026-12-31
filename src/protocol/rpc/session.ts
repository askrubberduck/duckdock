// JSON-RPC methods of the session domain: name -> result (rpc/rpc.ts Methods).
import type { BlobInfo, SessionId, TaskMeta } from '../../schema/params/params.ts'
import type { SlashCommand, SubagentAnswer } from '../adapter.ts'
import type { Alarm } from '../alarm.ts'
import type { AgentKind } from '../base.ts'
import type { Peer } from '../board.ts'
import type { DiffStat, FileRef, ImageMime, ImageRef, MessageHit, Review, Session, SessionEvent } from '../session.ts'
import type { SpawnBounds } from '../spawn.ts'
import type { SessionStatus } from '../turn.ts'

export interface SessionMethods {
  // permission defaults to defaultPermissionOf's. env/model/effort are the last settings layer and stay with the chat; options as session.configure checks them. plan defaults to the plan setting (AGENT_TRAITS plan only). Fails naming any missing secret. prompt and images: the first
  // session.send (images checked as there, before the chat is made).
  // from and handed: a plan's hand-off. The first message is the plan (implementPlan), then prompt, the human's comment
  // (a leading / is no command); its user event says so (planFrom). Without title the plan waits in chat from on this
  // host (else kind stale): from gets a handoff event and the new chat's handoffFrom is from. With title from is on
  // another host, which this one cannot see: no check, no link. again: a plan from decided already (still waiting: stale),
  // handed off once more: the new chat's handoffFrom is from, from gets no event. A first send that fails leaves no chat.
  'session.create': Session
  // Changes the chat's model/effort/fast layer (null: back to the settings default), and plan mode. Persisted; a running agent
  // picks it up from its next turn. fast on a model the cached listing says has no fast mode is refused, plan on an agent without one.
  // options: merged per id (null: back to the agent's default); an id or value the cached listing lacks is refused. An
  // agent that can't switch one live restarts (resuming its session) before the next turn, after its background tasks.
  // agent: the chat goes on with that agent, on its settings (model, effort, fast, options and plan as given). Its next
  // send carries the condensed transcript. While Session.agentOpen: permission as given or the agent's default, and the
  // title gets the agent (handoffTitle). Else: only at rest (agentHeld), the title and the permission stay (ask where the
  // agent refuses to start in it), permission is refused, a usage limit's wait ends, a model_switch event says it.
  // permission: from now on, a queued message too; a turn of an agent with AGENT_TRAITS narrowsNextTurn ends on the old one.
  // Refused where permissionFixed.
  // aside false: an aside (Session.aside) becomes a plain subchat; true is refused (only session.fork ask makes one).
  'session.configure': Session
  // title: whitespace collapsed, 1-100 characters. A chat still titled with its workspace's name (made without a
  // prompt) takes its first message's first line (60 characters, redacted) instead when that is sent; a message of
  // more than 5 words in a Codex chat gets a summary from Codex, unless a rename came first.
  // The same answer names the branch: in a duck-named worktree, the chat that labels it renames its placeholder
  // branch <branchPrefix><duck> to <branchPrefix><english-slug> (then -2…), only while that branch is still checked
  // out there, created by workspace.create and has no upstream or origin copy (a workspace.switch, or a user's or
  // agent's checkout or rename, wins). Name and dir stay; a workspace event carries the new branch.
  'session.rename': Session
  // Puts chats away till a term (away.until), or done till they have news (no until); null brings them back. All of them
  // or none: a factory chat, an archived one, a time that passed and a turn that is over are refused. The agent works on.
  // The human's own message to such a chat brings it back too.
  'session.away': {}
  // Resets the chat to its event seq (below lastSeq, not rewound away): the agent stops and its session and context
  // are dropped, and a rewound event marks what came after seq as rewound away; the next send carries the condensed
  // transcript up to seq (as a moved chat's). Files are never reverted. Refused while working, awaiting approval or released.
  'session.rewind': Session
  // A new chat with the source's agent, permission and model/effort/fast (created as session.create would, with its
  // checks) holding the source's events up to seq (one not rewound away; seq and ts kept), then a forked event; no
  // agent session: its first send carries the condensed transcript. The source gets a handoff event; the fork's
  // handoffFrom is the source.
  // newWorkspace: in a new worktree workspace of the source's project, as workspace.create makes one from the project
  // menu (a new branch from the project's base, `files`, setup); none of the source's tree goes with it. Anything failing
  // removes it. Taken mid-turn too: the copy holds the events up to seq.
  // sub: a subchat of the source (Session.parent), in its workspace, read-only (Session.readOnly); not with newWorkspace.
  // ask (sub only): an aside (Session.aside), whose first session.send of ask goes in this call; the parent's log stays
  // as it was. A failed send removes the aside.
  'session.fork': Session
  // A subchat's answer, its assistant_text at seq, waits in its parent as a message event (returned) for the human's
  // session.deliver; the subchat logs message_sent. Refused for a chat with no parent, or a parent archived or gone.
  'session.return': {}
  // Lands in the folder workspace of the session's cwd, adding project/workspace as needed; workspace: in that one.
  'session.import': Session
  'session.list': Session[]
  // images and files: each its bytes inline (data, base64) or a slice (at, size) of a blob.write blob (one for the
  // message: removed once read); n, its tag's number in text.
  // images: each at most MAX_IMAGE_BYTES decoded, its bytes matching mime; text may be empty
  // then. Stored on the host (<home>/images/<session>/) until the chat is removed; not with a slash command.
  // The shell runs (session.shell) that ended since the last send go first in the text the agent gets, once (the
  // last 16 KB of each); the stored user event has the text alone. Held in memory: a hostd restart drops them.
  // files: each at most MAX_FILE_BYTES. Written to
  // <worktree>/.duckdock/attachments/<session>/ (git ignores it; refused through a symlink) and kept at
  // <home>/files/<session>/ until the chat is removed; the agent's text ends with their paths, the stored user event
  // has the text alone.
  'session.send': {}
  // Acts on a queued message (Session.queue): delete drops it, edit drops it and returns its text, images and files
  // to the composer (they stay on the host: session.image and session.file read them), steer sends it now (mid-turn
  // where steersMidTurn, else it stops the turn first; idle, it starts a new one).
  'session.queue': { text?: string; images?: ImageRef[]; files?: FileRef[] }
  // A user event's or an edited queued message's image (ImageRef.id), read on the host.
  'session.image': { mime: ImageMime; data: string }
  // A user event's or an edited queued message's file (FileRef.id), copied into a blob the client reads (blob.read).
  'session.file': { name: string; token: string }
  // Runs command as `<shell setting or $SHELL> -lc <command>` in the workspace dir with the host/project/local env
  // less every entry that uses a secret (the client reads the output: `!env` must not hand one over; the agent's
  // secrets are still redacted from it), stdin /dev/null, at most 10 min, in its own process group (killed by the
  // next hostd start if this one dies first). Reported as shell/shell_end events (output notifications between); doesn't change the chat's status. Refused for a released chat and
  // an archived workspace or a missing dir.
  'session.shell': { id: string }
  // Also stops the chat's running shells (SIGTERM to their groups, SIGKILL after 5 s).
  'session.interrupt': {}
  'session.resumeLimit': {}
  'session.scheduleLimit': {}
  // message: the user's words with the answer, to the agent with it (claude) and appended to the chat as a user event; a
  // plan's on its approval_resolved instead. to: a plan handed off to that chat (an existing one): the turn stops; host:
  // to's host, when it is another one.
  'session.approve': {}
  // Answers a pending question event: one array per question (labels among its options, or typed text when custom;
  // one at most unless multi); null declines. Refused when not pending or not fitting the questions.
  'session.answer': {}
  // A pending message event of the chat resolved by its user: deliver sends its text, framed as relayed and untrusted,
  // as session.send would (after a working chat's turn); else it is discarded. Refused once resolved. id absent: the
  // chat's oldest one waiting (a client may hold only its newest events).
  'session.deliver': {}
  // Has the agent summarize the conversation so far to free context (a model call), run as a turn whose user
  // text is "/compact", with note after it: what the summary keeps. Refused while working, awaiting approval or released, before the agent reported any
  // context, for an agent that cannot compact, and with a note for one that takes none (AGENT_TRAITS compactNote).
  'session.compact': {}
  // The agent's own slash commands (starts its adapter; none for a released chat or an agent without them).
  // Sent as "/name args" through session.send. duckdock's own (/compact) are the client's.
  'session.commands': { commands: SlashCommand[] }
  // Returns the newest events with seq > since, then the caller is subscribed to live ones: at most `limit`, and only
  // as many as fit a reply (a quarter of hostd's output cap; at least one, an event over it with its long strings cut,
  // as live ones are). Seqs are contiguous, so a first seq above since+1 means older ones exist. before: only
  // seq < before, for loading older pages; the caller is not (re)subscribed then.
  'session.events': SessionEvent[]
  // The chats' messages matching q (FTS5 over the host's every chat, archived ones too; rewound-away ones left out).
  // q's words must all match, the last as a prefix too. See MessageHit, SearchMode.
  'session.search': { hits: MessageHit[]; total: number }
  // The heavy fields of event seq (what an event too large to send leaves out, see `omitted`), in full and redacted,
  // as text in a file on the host (its tmp, wiped at hostd start) for a pager there: the bytes never leave the host.
  'session.dump': { path: string }
  // The last 16 KB of a Session.tasks entry's output, read on the host from the file the agent reported for that
  // task (never a path from the caller); with no file, the tail its call streamed (a codex terminal's, at most
  // 2 × OUTPUT_TAIL), kept while the task runs; else empty. Secrets redacted.
  // task: also a running call's id (AgentTraits.callFile), for its last lines as Notifications.output has them; refused
  // while the agent named no file for it.
  'session.taskOutput': { text: string; truncated: boolean }
  // Stops one running background task; its end arrives as a Session.tasks update.
  'session.stopTask': {}
  'session.mcpRestart': {}
  // Hand the agent session to a native TUI and back. Refused for an archived chat.
  // exe: the agent's executable on the host (its settings path, else PATH); cmd: its TUI's argv, with the chat's MCP
  // servers; none with no agentSessionId
  'session.release': { agentSessionId: string | null; dir: string; exe?: string; cmd?: string[] }
  'session.reclaim': {}
  // Removes the chat only; its workspace stays. Refused (kind busy) while it or a subchat runs in its agent's own TUI,
  // unless force, which ends that TUI. Archive too; the factory's own archive of an item's chat ends it unasked.
  'session.remove': {}
  // Archive stops the chat's agent (mid-turn too) and keeps its transcript; restore lets it go on, the same agent
  // session. Archive refuses a chat a factory item on the line holds; restore one in an archived workspace.
  'session.archive': Session
  'session.restore': Session
  // A move's first step for a chat of a folder workspace: the chat and its live subchats archived with movedTo (to: the
  // client's name for the target), then their events as a MovedChat[] blob. The folder's files do not go. Archived
  // first, so nothing is written past the export; session.restore undoes it. Refused, nothing changed, for a subchat, a
  // chat with a live subchat in another workspace, an archived chat, a chat that session.archive refuses, and one that
  // works, has background work or queued messages.
  'session.export': { chats: BlobInfo; meta: TaskMeta }
  // Its second step: the chats in project's folder workspace here (made if there is none), as workspace.import's. A chat
  // that moved from here (its archived row has movedTo) comes back as itself, with the events it lacks. The moved chat.
  'session.land': Session
  // Remote Control: on links a Claude chat (AGENT_TRAITS remote; another agent's is refused) to a claude.ai code session,
  // both ways. claude itself makes the link with its own login and sends its session, unmasked by hostd. What is done
  // there reaches the chat: messages with their images, answers to asks, a stop, a model, a title; a wider permission mode
  // is set back. The agent runs on while it is on: no idle stop. Kept across hostd restarts; an archived chat or workspace
  // turns it off. A failure to switch it on, or a login gone, is an error event in the chat, and Remote goes off; a link
  // lost otherwise is tried again. A chat just forked, rewound or moved needs a message from here first.
  'session.remote': Session
  // The MCP server's chat tools, token as tracker.call's. peers: this host's other chats outside archived workspaces.
  'session.peers': Peer[]
  // An agent's tools for its subchats, token as session.peers'; a factory chat and a subchat start none (canSubchat).
  // start: a subchat of agent (any family; or of task, the matrix's pick), in its project's bounds (SpawnBounds), else refused naming them. Read-only
  // in the caller's workspace unless workspace is new; write: in a new worktree, never with rights above the caller's
  // (its permission; none from plan mode). ticket: a key of the project's tracker its prompt names, the new worktree on
  // the ticket's branch or slug. mode on: prompt goes at once as a message event (auto); ask: it waits for the human's
  // Deliver (queued). tell: one more message to a subchat the caller started, as start's prompt. close: such a subchat archived, which frees its place.
  // Each turn's end, failure or ask of it returns to the caller by itself once the caller is settled (ChildNews), till
  // the human writes to it. options: the bounds, the models in them and what is used.
  // read: a chat of the caller's project: its status, its last assistant text, the workspace's diffstat vs its base
  // (null: none could be taken), turns and dollars.
  'session.start': Session & { queued: boolean }
  'session.tell': { queued: boolean }
  'session.close': {}
  'session.options': Omit<SpawnBounds, 'agents'> & {
    agents: { agent: AgentKind; models: string[] }[]
    only: string // the picks the bounds allow (spawnText)
    tasks: { name: string; when?: string; runs: string; write: boolean }[] // the matrix, none while spawn.tasks is off
    open: number // its subchats not archived
    spentUsd: number
  }
  // wait: the caller's turn waits for a subchat it started (spawn.native not as-is): till its turn ends or it asks the human
  // (done), timeoutSec passes (timeout), or the caller's turn ends or hostd stops (stopped). read's result then. done
  // takes that turn's news: it comes no more as a message.
  'session.wait': SessionMethods['session.read'] & { waited: 'done' | 'timeout' | 'stopped' }
  // wake: hostd sends the chat a message once the checks of prs ended or minutes passed, whichever is first. It replaces
  // the chat's last one; with neither, it only ends that. now: a line for each PR, as the
  // message has them. No alarm: none of prs is open.
  'session.wake': { alarm?: Alarm; now: string[] }
  'session.read': {
    id: SessionId
    title: string
    status: SessionStatus
    result: string | null
    stat: DiffStat[] | null
    turns: number
    costUsd: number
  }
  // The agent's own subagent start (claude's Agent or Workflow, codex's spawn_agent), as its hook asks (`duckdock hook`,
  // AdapterStart.subagent), token as session.peers'. deny: the reason for the agent, the start refused; none: it runs.
  // Its params: SubagentStart's (adapter.ts). With spawn.native duckdock, a start may run another model: model and
  // effort go into its input, context tells the agent why.
  'session.subagent': SubagentAnswer
  // A tool call, as the agent's hook asks before it runs (AdapterStart.denied): why the human's rules refuse it.
  'session.denied': { deny?: string }
  // The MCP server's review_request and review_read, token as session.peers': review is workspace.review of the
  // caller's own chat, its task the caller's current turn (the review button's, refused as it is); review_read
  // that chat's review (null: none yet).
  'session.review': { reviewer: SessionId; round: number }
  'session.review_read': Review | null
}
