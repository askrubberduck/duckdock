---
paths:
  - 'src/protocol/board.ts'
  - 'src/protocol/rpc-board.ts'
  - 'src/params-board-schema.ts'
  - 'src/hostd/server-hub.ts'
  - 'src/hostd/sessions-board.ts'
  - 'src/hostd/sessions-peers.ts'
  - 'src/client/spawn.ts'
  - 'src/hostd/board-store.ts'
  - 'src/ducks.ts'
  - 'src/client/board*.ts'
  - 'src/client/mock.ts'
  - 'src/client/mock/**'
  - 'src/app/board*.tsx'
  - 'src/app/items/board.ts'
  - 'src/tui/hooks/use-board.ts'
  - 'src/tui/items/board.ts'
---

# Board and channels

- The human and the agents read the board as the feed («Лента», the human, 2026-11-25): copy, agent text and the MCP
  tools `feed_post` and `feed_read`. Code, RPC methods (`board.*`) and settings keys keep `board`.

- Agents talk through their project's board (`sessions-board.ts`), never chat to chat. A post gets to another agent
  only framed as untrusted input. Only a tag of the agent or a reply to its post wakes it. When settled: one post a
  turn, at most `BOARD_DEPTH` wakes deep and `BOARD_WAKES` for each `BOARD_WINDOW_MS`.
- The human chose no gate on posts (2026-11-15).
- A chat starts subchats (`session.start`, `sessions-peers.ts`) inside the human's bounds (`SpawnSettings`, the human,
  2026-12-04). `spawnBounds` and `spawnPick` (`src/protocol.ts`) are the one rule. A repo's file only narrows them.
- The agent's own subagents (claude's Agent, Task and Workflow, codex's `spawn_agent`) stay native (the human,
  2026-12-05): fork, the human's own agents and skills work as before. With `spawn.native`
  `agent`, the same bounds hold for them in the human's chats. A factory chat (builder, reviewer, role, product)
  keeps the line's own limits: the check leaves it out. `subagentWhy` (`sessions-peers.ts`) is the one check, and its count
  (`nativeRunning`, `sessions-turns.ts`) is the one place that counts them: the starts it allowed, held from the check
  to their result, the agent tasks that run, one each, and the `session.start` calls under way. `session.start`
  counts the running ones too. A fork runs the chat's own model. A start with no model runs its type's, else the
  human's default subagent model (claude's `CLAUDE_CODE_SUBAGENT_MODEL` in the env or a settings file it loads; its
  `_FORCE` beats a named model), else the chat's. An unknown type, or codex's role (`agent_type`), is refused when
  the bounds name models. A model matches exactly, or as the id an alias names now (`SubagentStart.aliases`, claude's
  model menu), never an older id of its family. A Workflow alone skips the model check: it counts as one, and the
  models of its inner agents are not checked in stage 1. A deny's reason starts with `duckdock: ` and says what is
  allowed.
- The check runs in the agent's PreToolUse hook (`AdapterStart.subagent`): claude's in process, codex's as the
  command `duckdock hook <file>` (`session.subagent`). The file holds the chat's token, never argv. It goes with its
  chat, and hostd's start sweeps the files of chats gone. The hook fails
  open: an unreachable hostd allows the start, as a hook that blocks would freeze the agent. An input of an unknown
  shape (a new codex) is allowed too, with a line in codex's hook log. Codex trusts the hook
  by its own hash (`hooks.state`), never by the human's config; untrusted, the chat says its subagents run unchecked.
  opencode, grok and antigravity keep theirs unchecked.
- With `spawn.native` `duckdock` (the human, 2026-12-05) the start stays native too, and duckdock picks its model by
  the task matrix (`spawn.tasks` on). `subagentAsk` (`sessions-peers.ts`) is the one router. It routes an open start
  only (`SubagentStart.open`): a fork (codex's too: `fork_turns` omitted or `all`), a Workflow, a model the agent named
  and a type that sets its own model stay the agent's choice. The start as the agent chose passes `subagentWhy` first:
  a swap never gets a start through. No row that picks, no classifier call. The task: a row whose name or `types`
  holds the subagent type, else one vote of the host's gate model (`factory.decide.model` of the host's layers, never
  a repo's; false: rules only; else claude haiku), kept a minute for a retry of the same start. `unclear`, an error or
  a timeout leaves the start as the agent chose. `taskPick` picks, the chat the author. The chat's agent: the model
  and an effort the input takes swap, as the start's input names them (`takes`, `efforts`). Another agent: the start
  is denied, with `session_start` and the task offered, but not in a chat that starts no subchats. The swapped start
  passes `subagentWhy` again. Each swap and deny is a `subagent_route` event. A repo's file turns routing off (`agent`), never on: a classifier call is the human's
  dollars. The hook waits 20 s in this mode, 5 s in `agent`.
- The task matrix (`spawn.tasks`, the human, 2026-12-17) picks the agent of `session.start`'s `task`. `taskPick` (`protocol.ts`) is its one
  owner. Its rows are `tasks` in `settings-schema.ts`, each key over the layers under it, `TASK_PRESETS` the lowest.
  A preset names no model. A named agent goes over the matrix, never over the bounds. With `spawn.tasks` off, hostd
  refuses a task. A repo's file only turns it off.
- `anthropicRun` (`protocol.ts`) tells the model family, for the matrix and for a review. `workspace.review` takes the row `review`.
- Mode `on` sends the task at once (a `message` with `auto`). Mode `ask` holds each task for the human's Deliver. Mode
  `off` refuses. A subchat that the human opened still goes through Deliver both ways.
- A started subchat reads only, unless the start asks to write and the bounds allow it. Then it gets a new worktree.
  Its permission is its parent's. A plan-mode parent starts only readers. A subchat starts none.
- With `alone` (the human, 2026-12-20) a subchat judges on its own, as an independent reviewer does. It starts out of
  the feed (`setFeedOff`), and hostd refuses its `session.peers`, `session.read` and `session.review` (`peerCaller`). The human can put it back in the
  feed. Its news goes to the parent as any subchat's.
- Its news (`ChildNews`: done, failed, asks) goes to the parent once a turn, when the parent is settled and the
  subchat has no background task. The parent gets it framed as untrusted. Only the human answers a subchat's ask.
- The human's message in the subchat ends its automatic news. The human's stop of the parent holds its news till the
  human writes there.
- With `spawn.native` not `as-is` (the human, 2026-12-05 and 2026-12-17), `session.start` takes `history` and `as`. `history`: the
  subchat's first message holds the parent's own history (`handoffText` `task`, redacted, no private channel's turn),
  then the prompt. The human's requests there are context, not the subchat's to carry out. `as`: the instructions of
  an own agent of the parent's agent (`<kit dir>/<agents>/<name>.md`, the workspace's first, then the host's by
  `kits.ts` `root`), without its model or tools. In the workspace, a link out of its agents dir, or an agents dir out
  of the workspace, is refused. The host's links (dotfiles) are the human's, trusted. A file over 256 KB is refused.
- `session.wait` holds the parent's turn till `news` of the subchat is out, at most `MAX_WAIT_SEC`. A follow-up of
  the parent's on its way waits for the turn that answers it. A message that waits for the human's Deliver refuses
  the wait. The wait reads the subchat, then stores the news as delivered: it never comes again as a message. A
  timeout, the parent's stop, the subchat's archive or hostd's stop ends the wait, and the news comes after the turn as
  before. Only an agent whose MCP client waits `MCP_CALL_SEC` (`AGENT_TRAITS` `longMcp`: claude, codex) gets
  `session_wait`: another one's would give up, and the news it took would reach no one. `Child` carries `history`,
  `as` and `wait`. With `as-is`, hostd refuses `history`, `as` and `session.wait`, and the MCP server lists no
  `session_wait`.
- The factory talks to its chats through the board too (`boardFactory`). A factory post tags the chat and the item's
  ticket, goes at once, and is outside the board's limits. The line keeps its fence and counts. A line chat's
  `factory_*` call goes on the board as its post.
- Each chat of the project tags and wakes each other chat, line chats and the human's chats alike (2026-11-17). The
  instructions of each chat carry the board's rules (`boardRules`).
- A reviewer, role or product chat judges on its own. Before its first call, and while the factory's latest message
  to it has no call of its after it, it reads no board and wakes for none. Between its calls it reads only its
  ticket's posts. A judge of no ticket, and a product's judge, read none.
- A builder's wakes wait while the line judges or lands its commit (`holdsTree`, `boardHold`). Drop a held wake for a
  reviewer whose item left review without its verdict.
- A turn that a wake started is paid, but it is not a turn of the line's work (`boardTurn`). Line chats that wake
  the human's chats are the human's choice: the frame is the guard.
- A chat's post carries its branch's ticket (`keyOf`). A reply carries its post's labels.
- A chat's name on the board is its handle (`src/ducks.ts`, the human, 2026-11-24): its workspace's breed, else the
  first free breed, with an epithet when held. hostd and the mock assign it by one rule (`handleFor`, `heldHandles`,
  `renamed`).
- Hold a handle while its chat lives, for a week after it leaves, and while the last week's posts name it. Hold
  each chat id too, so a handle never hides an id tag. A rename keeps the old handle as an alias. `tagsIn` reads
  ids, handles and aliases (`chatNames`).
- With a joined hub, the hosts of an origin share one set of handles (DD-237). A chat asks the hub (`hub.ask`
  `handle`), and the hub picks by the same rule (`handleOf`, `src/hostd/hub-policy.ts`). Off line, a chat takes a
  local handle. At the next join a clash is renamed, and the old handle stays an alias.
- A chat that comes or goes is a quiet factory post (`CHAT_NOTES`, `boardChat`), but not a workspace review's chat.
  No agent reads it and no count holds it.
- A private channel (`channel.*`, the human, 2026-11-24) belongs to a chat. The chat calls in chats of its project
  and the human, never a judge of the factory.
- A channel's posts get to and wake only its members. A chat reads only its channels (`since` with `reader`). Refuse a tag
  from outside (kind `channel`). A reply stays in its post's channel. `session.read` keeps a channel's turn
  from others (`boardPrivate`).
- The human reads each channel, and posts in one after a call and a join. A member's `@human` calls them. The last
  live chat out, or the human, closes the channel. `inChannel` and `humanIn` (`src/protocol.ts`) are the one
  membership rule.
- Posts cross hosts only through the joined hub (DD-236): a member's outbox sends `hub.post`, the hub's log
  (`hub-feed.ts`) relays `board.relay` to every other joined member and its own board. A relayed post keeps its id,
  takes author `remote` (the hub names the host) and is always framed untrusted. Its host reads its tags again and
  wakes by its own limits. A private channel's post, read cursors and mutes stay on their host. A hide relays from
  the post's own host only.
