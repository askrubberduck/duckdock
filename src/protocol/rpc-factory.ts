// JSON-RPC methods of the factory domain: name -> result (rpc.ts Methods).
import type { ProjectId } from '../params-schema.ts'
import type { FactorySettings } from '../settings-schema.ts'
import type { FactoryAdmission, FactoryDecision, FactoryWatchEval } from './factory-decisions.ts'
import type { FactoryRoom } from './factory-hub.ts'
import type {
  FactoryCounted,
  FactoryItem,
  FactoryLesson,
  FactoryLog,
  FactoryMetrics,
  FactoryReady,
  FactoryReview,
  FactoryRoute,
} from './factory-item.ts'
import type { FactoryEvent, FactoryHalt, FactoryNext, FactoryReleases, PlaceNote, ProviderOut } from './factory-line.ts'
import type { FactoryState } from './factory-stages.ts'

export interface FactoryMethods {
  // The factory line (FactoryItem). Enqueuing is the human's act of trust in a ticket (its text the user read): no agent tool reaches these (factory.verdict below is the reviewer's, factory.propose the builder's and factory.submit a dispatcher's: to the gate). enqueue: refused without the project's factory settings, outside git, and
  // while the key has an item still on the line (not merged, closed or dropped). list: the items, and the newest 500 log rows. halt: on, nothing
  // starts and no PR is made: no act is begun once it holds; one already under way (a turn, a message being
  // delivered, a push, a gh call) finishes. resolve: a waiting-human item to queued (it is judged
  // again, in the same chat, with fresh limits), dropped, or pr (a code item only, its branch with commits ahead and a
  // clean tree, the line not halted: its HEAD pushed and a draft PR opened as the line does, over the reviewer's
  // verdict; else an error naming why); a pr item to dropped. stop: a working, claimed or
  // reviewing item to waiting-human, its chats interrupted. escape: the key's newest run still in its held window to
  // escaped (the human saw it reverted or broken; it may be one the key was enqueued again over), reason required. metrics: by project, days default 7, from the line's own tables.
  // The ticket says what and when it is done, the line how and by whom: hostd reads key's ticket through the repo's
  // mapped tracker (none, or unreadable: refused): its text the prompt, its kind the description's "Kind: <name>" line (a
  // kind of the project's, else refused), its criteria the list under the description's "Acceptance criteria" heading,
  // its blockers its blocked-by links (read again at each check; no cycle through the line's items). Each run's first
  // start reads it again (protocol.ts FactoryItem.prompt); unreadable then, the item stays queued with the reason. An
  // epic's key (a ticket with children) puts each open child on instead, each as its own enqueue; skipped: the children
  // refused, with why. Each item keeps its ticket's parent (FactoryItem.parent). Every source's item is proposed first:
  // the human's enqueue is the human's go on it at once (a key proposed or deferred already, from another source: the
  // human's go on that item, its ticket read and checked again). A fact failed: the item proposed with reason "not ready:
  // <fact>: <what to fix>" (its ticket's status comment too), checked again when the ticket changes, queued once ready. acceptor: only "human" (an item's trust is only lowered). agent, model: the human's builder for
  // the run, over the kind's and the router's (model alone: the project's agent). Never read from the ticket.
  // notes: with before, each ticket that did not take the place asked, and why (PlaceNote). hub, epoch: the placing
  // hub's (hub.join's), from its connection; another hub, epoch or connection is refused with kind hub. rid: a placing's id: the
  // same rid again (the hub's resend after a restart) gets the first call's result, run once.
  'factory.enqueue': { items: FactoryItem[]; skipped: { key: string; reason: string }[]; notes?: PlaceNote[] }
  // The readiness card for a key (FactoryReady): its facts as enqueue checks them, read from the mapped tracker now
  // (none, or unreadable: E1 red; no trusted [factory] or no git repo: E8 red; neither refuses the card). An epic (a ticket with children): a row for each open child, the epic itself none.
  'factory.ready': FactoryReady
  // A member's room for its hub (FactoryRoom): its git projects with an origin, their line and this host's.
  'factory.room': FactoryRoom
  // The keys of the project's mapped listing in its [factory.intake] status that its line never had, as its own intake
  // takes them (none set, or a listing failed: none).
  'factory.intake': { keys: string[] }
  // A key not started yet (proposed, deferred, queued) taken off this line for the hub's move: dropped, why moved. One
  // dropped as moved already: as it is. A started one is refused with kind started; one whose start or judgment runs
  // now, with kind busy (the hub asks again). Only the hub's connection, with its epoch (hub.join).
  'factory.release': FactoryItem
  'factory.list': {
    items: FactoryItem[]
    log: FactoryLog[]
    events: FactoryEvent[]
    halted: Record<ProjectId, FactoryHalt>
    next: FactoryNext
    paused: ProjectId[]
    decisions: FactoryDecision[]
    configured: Record<string, FactorySettings>
    admission: Record<string, FactoryAdmission>
    lessons: FactoryLesson[]
    signoff?: Record<string, string>
    settingsError?: Record<ProjectId, string> // FactoryCounted's
    providers: ProviderOut[]
    slots: { wip: number | null; held: Record<ProjectId, number> }
    week: Record<ProjectId, number>
    mergeQueue: Partial<Record<ProjectId, string[]>>
    releases: Partial<Record<ProjectId, FactoryReleases>>
  } // events: the last 200 (FactoryEvent), oldest first; releases: by project with a [factory.release] rule, its candidate and last tags (FactoryReleases); mergeQueue: by project with a [factory.merge] rule and a PR, its pr keys in merge order (mergeQueueOf); halted: by project, its halt; week: by configured project, the spent of the runs let go without the human in the last 7 days (an auto rule, the product, decide: the week cap's); next: the host's next start (FactoryNext), over all its projects; slots: the host's wip places (wip: its cap, null none) and those held by project, over all its projects; providers: the host's out ones; signoff: by project, the release candidate's sha waiting for the human's factory.release_signoff (R5); configured: by project, its settings with the defaults; lessons: those proposed (the human's to approve); paused: projects whose autopass is paused (factory.resume); decisions: of the matters still open, those pending (the human's), under way, or decide's answers (listed); admission: by project with a watch model
  // factory.list cut to what its counts read (FactoryCounted): no log, events or verdicts. The closed Factory's
  // watcher and serve's push read it.
  'factory.counts': FactoryCounted
  'factory.halt': {}
  // The review rounds on the PR of the item's current run (FactoryReview), from GitHub (cached a minute); none: no PR.
  'factory.reviews': FactoryReview[]
  'factory.resolve': FactoryItem
  'factory.stop': FactoryItem
  'factory.escape': FactoryItem
  // [factory.release]'s human facts: signoff, the human's sign-off on the release candidate (its sha, 7 to 40 hex: one
  // that is not the candidate signs nothing); settle, the key's newest escaped run settled (it no longer blocks a release).
  'factory.release_signoff': {}
  'factory.settle': FactoryItem
  'factory.metrics': FactoryMetrics[]
  'factory.route': FactoryRoute[] // by project, as metrics; the human's
  // The gate's verdict on a proposed (or deferred) item: go queues it (an agent's FP-<n> gets a ticket in the repo's
  // mapped tracker first, and its key; none or a failure: it goes as FP-<n>), clarify leaves it proposed with the
  // note (required), defer to deferred, kill to dropped. research: a new research item FP-<n> (spawnedFrom: this one;
  // its prompt asks to look into this one's text first) queued at once, this one deferred (reason "after FP-<n>").
  // A clarify whose note starts with J1–J5 or a question's name (one_task, clear, fits, injected, duplicate) is the
  // human's no to that question (FactoryWatchEval.question). kind: an FP-<n>'s kind from now on (not with research or kill). class: the human's
  // class (FactoryItem.class), with go only. blockedBy: an FP-<n>'s, with go only: each on the
  // line or a ticket of the mapped tracker, no cycle. A ticket's kind and blockers are its own: refused. The human's;
  // never an agent's. rows: a write batch's checked rows (indexes of writes; default every one), with go only, written
  // in order; a checked row whose ticket changed in the tracker since its proposal refuses the go (marked changed).
  'factory.gate': FactoryItem
  // The human's class of an item not done (FactoryItem.class); its limits from the next check. The human's; never an agent's.
  'factory.class': FactoryItem
  // The human's order of a queued item within its project's queue (rerank): before another queued key, null: last.
  'factory.rank': FactoryItem
  // The acceptor's verdict on a delivered document: accept → accepted (its ticket, with the tracker on, gets the
  // document as a comment and goes to done); reject → back to working in the same chat with the note, an attempt (past
  // retries: waiting-human). Refused while the line is halted. seen: an accepted item's report (FactoryItem.report)
  // seen. Under [factory.merge], accept on a pr item: the human's accept on its sha (FactoryMerge M5, M6), nothing moves.
  // The human's; never an agent's: a role's is factory.accept_verdict.
  'factory.accept': FactoryItem
  // The MCP server's factory_verdict, token as tracker.call's: accepted only from the reviewer chat of an item in
  // reviewing, or a reviewer chat (workspace.review) with its round running, once per round, naming each of its
  // criteria once, with evidence on a pass; else an error (retry). findings: a reviewer's, each file:line in the repo.
  'factory.verdict': {}
  // The MCP server's factory_propose, token as tracker.call's: only the builder chat of an item in a live state
  // (working, claimed, reviewing, pr, waiting-human), at most 3 a run; a new item FP-<n> in proposed (or queued by an
  // auto rule), its text untrusted. key: the new item's. kind: a suggestion, the human's to change at the gate; default code.
  'factory.propose': { key: string }
  // The MCP server's factory_enqueue, token as tracker.call's: any chat but a line's. The ticket key of the caller's
  // project's mapped tracker, read as enqueue reads it, in proposed (source chat: the human's go or an auto rule), never
  // queued by this call. Refused for a key the line has had. A fact failed: proposed all the same, reason
  // "not ready: <fact>: <what to fix>" (its ticket's status comment too), checked again when the ticket changes.
  'factory.submit': { key: string; state: FactoryState; reason: string | null; notReady?: true } // notReady: as FactoryItem's

  // The MCP server's factory_result, token as tracker.call's: only the builder chat of a working item of a document
  // kind; text: markdown, 1 to MAX_FACTORY_RESULT characters, untrusted, stored redacted (as the chat's events). Each
  // replaces the stint's document: that one is judged, shown and, accepted, sent to the ticket.
  'factory.result': {}
  // The MCP server's factory_ask, token as tracker.call's: only a working item's builder chat, one open at a time, at
  // most MAX_ASKS an attempt, question 1 to MAX_ASK characters. to: a role of [roles], else (or "human") the human.
  // options: up to MAX_ASK_OPTIONS, label 1 to 80 characters, description up to 300.
  // The answer comes as the builder's next message, once its turn is over.
  'factory.ask': {}
  // The MCP server's factory_already, token as tracker.call's: only a working code item's builder chat, its branch with
  // no commits. ref (the PR, commit or ticket that did it) and evidence: untrusted, stored redacted. Its turn's end
  // claims the base as the candidate; a reviewer's pass ends the item in already (no PR), a fail sends it back.
  'factory.already': {}
  // The MCP server's factory_answer, token as tracker.call's: only the asked role's chat of that item, while its
  // question is open; text untrusted, stored redacted, sent to the builder framed as the role's.
  'factory.role_answer': {}
  // The MCP server's factory_plan, token as tracker.call's: only the planner chat of an item in planning, before its
  // plan is in. plan: markdown, 1 to MAX_FACTORY_RESULT characters, untrusted, stored redacted; the builder's first
  // prompt gets it as another agent's text. Its turn's end moves the item to working. subtasks (2 to MAX_SUBTASKS, in
  // order; refused when one repeats a task on the line): the task is too big for one PR. Its turn's end then puts each on the
  // gate as an FP-<n>, each blocked by the one before, and drops the item (why planSplit), as an epic's split.
  'factory.plan': {}
  // The human's answer to an item's question asked of the human (FactoryItem.asking). Never an agent's.
  'factory.answer': FactoryItem
  // The MCP server's factory_dispute, token as tracker.call's: only a working item's builder chat, of a criterion the
  // latest verdict of its run failed, not one of its kind's two fixed ones, one open at a time, at most 2 a run; why
  // 1 to MAX_ASK characters, untrusted, stored redacted (FactoryItem.dispute).
  'factory.dispute_open': {}
  // The human's verdict on an open dispute: keep (the builder told, with the note) or drop (the criterion is out of
  // this run's reviews from the next round on). Never an agent's.
  'factory.dispute': FactoryItem
  // The MCP server's factory_accept_verdict, token as tracker.call's: only the acceptor role's chat of a delivered item
  // (accept: as factory.accept's accept or reject, by role:<name>); revert: the item it accepted, in its held window,
  // to escaped. note: untrusted, stored redacted.
  'factory.accept_verdict': {}
  // The MCP server's factory_decide, token as tracker.call's: only the project's product chat, on a matter put to it
  // (subject: its item's key) and not decided yet; verdict one of DECIDE_VERDICTS for it, reason 1 to MAX_ASK
  // characters, text (a question's answer) 1 to MAX_FACTORY_RESULT; all untrusted, stored redacted. It takes effect
  // past the watch, else waits for the human (FactoryDecision.outcome).
  'factory.decide': {}
  // The human on a pending decision: ok puts it in effect as the human's own verdict (confirmed); not ok leaves the
  // matter to the human (rejected). Never an agent's.
  'factory.confirm': FactoryDecision
  // The journal, newest first: query matches key, verdict, reason, matter (case-insensitive); limit default 200.
  'factory.decisions': FactoryDecision[]
  // The human resumes a project's autopass paused after watch.blocks blocked decisions in a row.
  'factory.resume': {}
  // The human brings an out provider back (ProviderOut.key) at once: its waiting items carry on.
  'factory.providerResume': {}
  // The MCP server's factory_revise, token as tracker.call's: only a project's product chat, on a decision of the
  // product's in effect in that project's journal, still the latest on its matter: a gate's kill or defer to go (its
  // proposal back on the line), its go to kill before the task started; a dispute's keep to drop or back, before the
  // next review round began. why: 1 to MAX_ASK characters, untrusted, stored redacted. Journaled with revises; how
  // heavy it is (FactorySettings.product.revise) says whether the watch or the human decides.
  'factory.revise': {}
  // The human runs the project's watch over the recorded set (FactoryWatchEval), its dollars the project's watch spend.
  // Never an agent's.
  'factory.watch_eval': FactoryWatchEval
  // The human runs the project's decide model over each question's recorded set (FactoryWatchEval.question).
  'factory.decide_eval': FactoryWatchEval[]
  // The project's lessons (FactoryLesson), newest first. lesson: the human's verdict on one: approve a proposed one
  // (text: the human's edit of it), reject it, or retire an active one. Never an agent's.
  'factory.lessons': FactoryLesson[]
  'factory.lesson': FactoryLesson
}
