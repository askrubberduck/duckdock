import type { ForemanFacts, ProjectId } from '../../schema/params/params.ts'
import type { FactoryDecision } from '../factory/decisions.ts'
import type { FactFail, ForemanDid, ForemanKind, ForemanPast } from '../factory/foreman.ts'
import type { FactoryRoom } from '../factory/hub.ts'
import type {
  FactoryCounted,
  FactoryItem,
  FactoryCause,
  FactoryLineTalk,
  FactoryOffer,
  FactoryCauseSeen,
  FactoryLog,
  FactoryMetrics,
  FactoryReady,
  FactoryReview,
  FactoryRoute,
} from '../factory/item.ts'
import type {
  FactoryEvent,
  FactoryLineView,
  FactoryNext,
  LineProject,
  PlaceNote,
  ProviderOut,
} from '../factory/line.ts'
// JSON-RPC methods of the factory domain: name -> result (rpc/rpc.ts Methods).
import type { AlonePast } from '../factory/size.ts'
import type { Place } from '../factory/steps.ts'
import type { Talk } from '../factory/talk.ts'

export interface FactoryMethods {
  // The factory line (FactoryItem). Enqueuing is the human's act of trust in a ticket (its text the user read): no agent tool reaches these (factory.verdict below is the reviewer's, factory.propose the builder's and factory.submit a dispatcher's: to the gate). enqueue: refused without the project's factory settings, outside git, and
  // while the key has an item still on the line (not merged, closed or dropped). list: the items, and the newest 500 log rows. halt: on, nothing
  // starts and no PR is made: no act is begun once it holds; one already under way (a turn, a message being
  // delivered, a push, a gh call) finishes. act: the human's act on an item (below). metrics: by project, days default 7, from the line's own tables.
  // The ticket says what and when it is done, the line how and by whom: hostd reads key's ticket through the repo's
  // mapped tracker (none, or unreadable: refused): its text the prompt, its kind the description's "Kind: <name>" line (a
  // kind of the project's), its criteria the list under the description's "Acceptance criteria" heading (what it lacks
  // the foreman writes, and the human confirms the criteria),
  // its blockers its blocked-by links (read again at each check; no cycle through the line's items). Each run's first
  // start reads it again (protocol.ts FactoryItem.prompt); unreadable then, the item stays queued with the reason. An
  // epic's key (a ticket with children) puts each open child on instead, each as its own enqueue; skipped: the children
  // refused, with why. Each item keeps its ticket's parent (FactoryItem.parent). Every source's item is proposed first:
  // the human's enqueue is the human's go on it at once (a key proposed or deferred already, from another source: the
  // human's go on that item, its ticket read and checked again). A fact failed: the item proposed with reason "not ready:
  // <fact>: <what to fix>" (its ticket's status comment too), checked again when the ticket changes, queued once ready. agent, model: the human's builder for
  // the run, over the kind's and the router's (model alone: the project's agent). Never read from the ticket.
  // notes: with before, each ticket that did not take the place asked, and why (PlaceNote). hub, epoch: the placing
  // hub's (hub.join's), from its connection; another hub, epoch or connection is refused with kind hub. rid: a placing's id: the
  // same rid again (the hub's resend after a restart) gets the first call's result, run once.
  'factory.enqueue': { items: FactoryItem[]; skipped: { key: string; reason: string }[]; notes?: PlaceNote[] }
  // The readiness card for a key (FactoryReady): its facts as enqueue checks them, read from the mapped tracker now
  // (none, or unreadable: E1 red; no trusted [factory] or no git repo: E8 red; neither refuses the card). An epic (a ticket with children): a row for each open child, the epic itself none.
  'factory.ready': FactoryReady
  // The project's line as its settings make it, with what is wrong with them; with a key, where that item, or that ticket
  // if it is not on the line, goes on it and why (FactoryLineView). It runs and writes nothing. Refused: a ticket that
  // does not read, or is not fit for the line. The human's: no agent tool reaches it.
  'factory.line': FactoryLineView
  // A member's room for its hub (FactoryRoom): its git projects with an origin, their line and this host's.
  'factory.room': FactoryRoom
  // The keys of the project's mapped listing in its [factory.intake] status that its line never had, as its own intake
  // takes them (none set, or a listing failed: none).
  'factory.intake': { keys: string[] }
  // A key not started yet (proposed, deferred, queued) taken off this line for the hub's move: dropped, why moved. One
  // dropped as moved already: as it is. A started one is refused with kind started; one whose start or judgment runs
  // now, with kind busy (the hub asks again). Only the hub's connection, with its epoch (hub.join).
  'factory.release': FactoryItem
  // projects: each of the host's projects, its line's facts (LineProject). host: wip, its cap over all its projects
  // (null none), and next, its next start (FactoryNext). events: the last 200 (FactoryEvent), oldest first. causes: those
  // proposed (the human's to answer). offers: the foreman's own proposals that wait for the human. providers: the host's out ones. A fact of one project goes into LineProject, one
  // of the host into host: the factory notification (hostd/server/server.ts factorySeen) then sees it.
  'factory.list': {
    items: FactoryItem[]
    projects: Record<ProjectId, LineProject>
    host: { wip: number | null; next: FactoryNext }
    log: FactoryLog[]
    events: FactoryEvent[]
    causes: FactoryCause[]
    offers: FactoryOffer[]
    did: ForemanDid[]
    providers: ProviderOut[]
  }
  // factory.list cut to what its counts read (FactoryCounted): no log, events or verdicts. The closed Factory's
  // watcher and serve's push read it.
  'factory.counts': FactoryCounted
  'factory.halt': {}
  // The review rounds on the PR of the item's current run (FactoryReview), from GitHub (cached a minute); none: no PR.
  'factory.reviews': FactoryReview[]
  // Every run's thread of the item (Talk), oldest first.
  'factory.talk': Talk[]
  // The human's act on an item (ACTS, factory/acts.ts), never an agent's. wait: the id of the wait it answers, as the
  // human saw it. A closed wait, or another one open in its place: kind stale, nothing done. The answer is the item.
  //   answer: to the builder's question. keep, dropCriterion: on its dispute; keep tells the builder, with the note;
  //   dropCriterion takes the criterion out of this run's reviews from the next round on.
  //   choose: an outcome of a delivered document (the wait's outcomes). accept: to accepted (its ticket, with the tracker
  //   on, gets the document as a comment and goes to done). reject: back to its build in the same chat with the note, an
  //   attempt (past retries: a hold). Refused while the line is halted.
  //   At the gate: go queues it (an agent's FP-<n> gets a ticket in the repo's mapped tracker first, and its key; none
  //   or a failure: it goes as FP-<n>); clarify leaves it proposed with the note; defer to deferred; kill to dropped.
  //   research: a new research item FP-<n> (spawnedFrom: this one; its prompt asks to look into this one's text first)
  //   queued at once, this one deferred (reason "after FP-<n>").
  //   kind: an FP-<n>'s kind from now on. class: the human's class. blockedBy: an FP-<n>'s, each on the line or a ticket
  //   of the mapped tracker, no cycle; a ticket's kind and blockers are its own: refused. rows: a write batch's checked
  //   rows (indexes of writes; default every one), written in order; a checked row whose ticket changed in the tracker
  //   since its proposal refuses the go (marked changed).
  //   sign: under [factory.merge], the human's accept on the pr item's sha (FactoryMerge M1, M5, M6); nothing moves.
  //   A held item's: requeue judges it again, in the same chat, with fresh limits. rework: back to its builder
  //   chat, with what failed and the note. swap: after a failed review, a new builder of another model on the same
  //   branch, told what failed and the note. reviewAgain: a new round on its work as it stands. amend: the same,
  //   by the human's new words for a criterion of the task's own, in this run alone. already: its builder's
  //   claim taken. toPr: a code item only, its branch with commits ahead and a clean tree, the line not halted: its HEAD
  //   pushed and a draft PR opened as the line does, over the reviewer's verdict; a repeat joins the one under way. drop:
  //   to dropped, a pr item too.
  //   A project's step past the PR that waits for the human: rerun runs it again, skip goes on as if it had passed.
  //   stop: a running item to a hold, its chats interrupted. escape: the key's newest run still in its held window
  //   to escaped (the human saw it reverted or broken; it may be one the key was enqueued again over).
  //   settle: the key's newest escaped run settled (it no longer blocks a release). class: the human's class of an item
  //   not done, its limits from the next check. rank: a queued item's order within its project's queue (rerank): before
  //   another queued key, null: last.
  'factory.act': FactoryItem
  // The human's word to the foreman on the stop wait, as they saw it: a question, or what to do otherwise. Its answer
  // comes with a new advice on the item (Advice ask, answer) and in the thread. It moves nothing. Never an agent's.
  'factory.foreman_ask': FactoryItem
  // How it went with each kind of the foreman's decisions in this project (ForemanPast); week: the dollars of the week's
  // runs that it sent on without the human (weekUsd).
  'factory.foreman_past': { kinds: Record<ForemanKind, ForemanPast>; alone: AlonePast; week: number; fails: FactFail[] }
  // The human takes back what the foreman did by a rule (ForemanDid.undo; closed since: kind stale). text: the right answer,
  // for a question's. Never an agent's.
  'factory.foreman_undo': {}
  // [factory.release]: the human's sign-off on the release candidate (its sha, 7 to 40 hex: one that is not the
  // candidate signs nothing).
  'factory.release_signoff': {}
  'factory.metrics': FactoryMetrics[]
  'factory.route': FactoryRoute[] // by project, as metrics; the human's
  // The MCP server's factory_verdict, token as tracker.call's: accepted only from the reviewer chat of an item in
  // reviewing, or a reviewer chat (workspace.review) with its round running, once per round, naming each of its
  // criteria once, with evidence on a pass; else an error (retry). findings: a reviewer's, each file:line in the repo.
  'factory.verdict': {}
  // The MCP server's factory_propose, token as tracker.call's: only the builder chat of an item in a live state
  // (isLive), at most 3 a run; a new item FP-<n> in deferred, its text
  // untrusted: an idea that asks nothing, till the human's go. key: the new item's. kind: a suggestion, the human's to change at the gate; default code.
  'factory.propose': { key: string }
  // The MCP server's factory_enqueue, token as tracker.call's: any chat but a line's. The ticket key of the caller's
  // project's mapped tracker, read as enqueue reads it (source chat): queued at once. Refused for a key the line has had. Put off
  // (notReady): a fact failed, or the foreman says why it does not start; read again when the ticket changes.
  'factory.submit': { key: string; at: Place; reason: string | null; notReady?: true }

  // The MCP server's factory_result, token as tracker.call's: only the builder chat of a working item of a document
  // kind; text: markdown, 1 to MAX_FACTORY_RESULT characters, untrusted, stored redacted (as the chat's events). Each
  // replaces the stint's document: that one is judged, shown and, accepted, sent to the ticket.
  'factory.result': {}
  // The MCP server's factory_ask, token as tracker.call's: only a working item's builder chat, one open at a time, at
  // most MAX_ASKS an attempt, question 1 to MAX_ASK characters.
  // options: up to MAX_ASK_OPTIONS, label 1 to 80 characters, description up to 300.
  // The answer comes as the builder's next message, once its turn is over.
  'factory.ask': {}
  // The MCP server's factory_already, token as tracker.call's: only a working code item's builder chat, its branch with
  // no commits. ref (the PR, commit or ticket that did it) and evidence: untrusted, stored redacted. Its turn's end
  // claims the base as the candidate; a reviewer's pass ends the item in already (no PR), a fail sends it back.
  'factory.already': {}
  // The MCP server's factory_blocked, token as tracker.call's: only a working item's builder chat. What is left of the
  // task is the human's alone to do (an account, a payment, a device): why, one line, untrusted, stored redacted. Its
  // ticket is put off with it; a go of the human's or an edit of the ticket starts it again.
  'factory.blocked': {}
  // The MCP server's factory_dispute, token as tracker.call's: only a working item's builder chat, of a criterion the
  // latest verdict of its run failed, not one of its kind's two fixed ones, one open at a time, at most 2 a run; why
  // 1 to MAX_ASK characters, untrusted, stored redacted. The next review reads it and judges; the human is not asked.
  'factory.dispute_open': {}
  // The journal, newest first: query matches key, verdict, reason, matter (case-insensitive); limit default 200.
  'factory.decisions': FactoryDecision[]
  // The human brings an out provider back (ProviderOut.key) at once: its waiting items carry on.
  'factory.providerResume': {}
  // The project's repeated causes (FactoryCauseSeen), the last to fail first.
  'factory.causes': FactoryCauseSeen[]
  // The human's answer to a proposed cause (FactoryCause), on the text that they read (at: its updatedAt; changed since:
  // kind stale). make: its task goes on the line, key; decline: asked again once two more tasks fail for it; ask: worded
  // again by the human's words (text). Never an agent's.
  'factory.cause': { key?: string }
  // The human's answer to the foreman's proposal (FactoryOffer), on the text that they read (at: its updatedAt; changed
  // since: kind stale). take: the task goes on the line (key), the rule into the project's local settings, or the
  // queued task to the head; decline: never proposed again; ask: the human's words (text), which the foreman's model
  // reads as one of these or words the proposal again by them; undo: a taken rule goes. did: which of them it was.
  // Never an agent's.
  'factory.offer': { key?: string; did: 'take' | 'decline' | 'ask' | 'undo' }
  // The human's one talk with the foreman about every line of the host, oldest first. off: it has no model in any project;
  // spent: its dollars of the day (usd of maxUsd, of all the projects) are used.
  'factory.chat': { lines: FactoryLineTalk[]; off: boolean; spent: boolean; usd: number; maxUsd: number }
  // What this host's foreman knows of its lines, for the one of another host (also).
  'factory.chat_facts': ForemanFacts
  // The human's words to it: the answer comes with a later factory.chat (factory notification). also: the lines of the
  // human's other hosts, as their factory.chat_facts gave them. It moves nothing there: an order for one is a step. again: the question that
  // got none, asked anew in its place. session: a chat of the human's that they called it in: it reads that chat, and
  // answers there too (events bot_call and bot_said). Never an agent's.
  'factory.chat_ask': { id: number }
  // The human's button under an answer: a step of TALK_DOES on the task (project, key), first to the head of its queue,
  // any other the act of that name, on the task as the answer read it (seen); keep, leave: the foreman keeps the order
  // for good, or not. A step for a project of another host is noted here only: the client has done it there, a task's
  // step with no id, an order by notes.put. Done or changed since: kind stale. Never an agent's.
  'factory.chat_do': {}
}
