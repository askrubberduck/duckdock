---
paths:
  - 'src/protocol/{board,spawn}.ts'
  - 'src/protocol/hub-policy.ts'
  - 'src/protocol/rpc/board.ts'
  - 'src/schema/params/board.ts'
  - 'src/hostd/server/hub.ts'
  - 'src/hostd/hub/feed.ts'
  - 'src/hostd/sessions/board.ts'
  - 'src/hostd/sessions/handles.ts'
  - 'src/hostd/sessions/peers.ts'
  - 'src/hostd/sessions/subagents.ts'
  - 'src/client/spawn.ts'
  - 'src/hostd/board-store.ts'
  - 'src/lib/ducks.ts'
  - 'src/client/board/**'
  - 'src/client/domains/board*.ts'
  - 'src/client/mock.ts'
  - 'src/client/mock/**'
  - 'src/app/board/**'
  - 'src/app/items/board.ts'
  - 'src/tui/hooks/use-board.ts'
  - 'src/tui/items/board.ts'
---

# Board and channels

## The board

- The human and the agents read the board as the feed («Лента», the human, 2026-11-25). Copy, agent text and the MCP
  tools `feed_post` and `feed_read` use that word. Code, RPC methods (`board.*`) and settings keys keep `board`.
- Agents talk through their project's board (`sessions/board.ts`), never chat to chat. A post gets to another agent
  only framed as untrusted input. Only a tag of the agent or a reply to its post wakes it.
- hostd sends a wake only to a settled chat, one post for each wake. `BOARD_DEPTH` limits a chain of wakes.
  `BOARD_WAKES` for each `BOARD_WINDOW_MS` limits the wakes by agents, never those by the human.
- The human chose no gate on posts (2026-11-15).
- Each chat in the feed tags and wakes each other one, line chats and the human's chats alike (2026-11-17).
- `feedOffBy` (`src/protocol/session.ts`) is the one rule of who is out of the feed. A post that tags a chat which is
  out is refused (kind `refused`).
- The factory talks to its chats only through `boardFactory`. A factory post is outside the board's limits.
- A factory reviewer's chat reads no board and wakes for none until it gives its verdict on the factory's latest
  message. Between verdicts it reads only its ticket's posts. A reviewer without a ticket reads none.
- A builder's wakes wait while the line judges or lands its commit (`boardHold`). Drop a held wake for a reviewer
  whose item left review without its verdict.
- A turn that a wake started is paid, but it is not a turn of the line's work (`boardTurn`).
- A chat that comes or goes is a quiet factory post (`CHAT_NOTES`), but not a workspace review's chat. No agent reads
  it and no count holds it.

## Subchats

- A chat starts subchats (`session.start`) inside the human's bounds (`SpawnSettings`, the human, 2026-12-04).
  `spawnBounds` and `spawnPick` (`src/protocol/spawn.ts`) are the one rule. A repo's file only narrows the bounds.
- The task matrix (`spawn.tasks`, the human, 2026-12-17) picks the agent of `session.start`'s `task`. `taskPick`
  (`src/protocol/spawn.ts`) is its one owner. A preset names no model. A named agent goes over the matrix, never over
  the bounds. A repo's file only turns the matrix off.
- `anthropicRun` (`src/protocol/spawn.ts`) tells the model family, for the matrix and for a review.
- A started subchat reads only, unless the start asks to write and the bounds allow it. A subchat that writes gets a
  workspace of its own. Its permission is its parent's. A plan-mode parent starts only readers. A subchat starts none.
- Mode `on` sends a subchat's task at once. Mode `ask` holds each task for the human's Deliver. Mode `off` refuses.
  A subchat that the human opened goes through the human's Deliver in both directions, whatever the mode.
- With `alone` (the human, 2026-12-20) a subchat judges on its own. It starts out of the feed, and `peerCaller`
  refuses its `session.peers`, `session.read` and `session.review`. The human can put it back in the feed.
- A subchat's news (`ChildNews`) goes to its settled parent, framed as untrusted. Only the human answers a subchat's
  ask. The human's message in the subchat ends its automatic news. The human's stop of the parent holds the news till
  the human writes there.
- `history`, `as` and `session.wait` work only with `spawn.native` not `as-is` (the human, 2026-12-05 and
  2026-12-17). With `as-is`, hostd refuses them, and the MCP server lists no `session_wait`.
- With `history`, the parent's history goes to the subchat redacted, without a private channel's turns. The human's
  requests in that history are context. The subchat does not carry them out.
- With `as`, hostd refuses a workspace agent file that links out of the agents dir or out of the workspace. The host's
  own links are the human's, trusted.
- `session.wait` stores the news that it returns as delivered, so the news never comes again as a message. Only an
  agent whose MCP client waits long enough (`longMcp`) gets `session_wait`: another agent's client gives up and loses
  the news.

## The agent's own subagents

- An agent's own subagents stay native (the human, 2026-12-05). With `spawn.native` `agent` or `duckdock`, the human's
  bounds hold for the subagents of claude and codex in the human's chats. opencode, grok and antigravity keep theirs
  unchecked. A codex chat whose hook is untrusted says that its subagents run unchecked. A factory chat keeps the
  line's own limits: the check leaves it out.
- `subagentWhy` (`src/hostd/sessions/subagents.ts`) is the one check. `runningFor` (`src/hostd/sessions/peers.ts`) is
  the one count, for the check and for `session.start`.
- A model matches the bounds exactly, or as the id that an alias names now. An older id of its family never matches.
  If the bounds name models, the check refuses an unknown type. Only a Workflow skips the model check.
- The hook fails open: if hostd is unreachable or the input has an unknown shape, the start runs. A hook that blocks
  freezes the agent.
- The hook's file holds the chat's token. Never put the token in argv.
- Codex trusts the hook by its own hash (`hooks.state`), never by the human's config.
- With `spawn.native` `duckdock` (the human, 2026-12-05), `subagentAsk` (`src/hostd/sessions/subagents.ts`) is the one
  router. It routes only an open start (`SubagentStart.open`). A fork, a Workflow, a named model and a type with its
  own model stay the agent's choice.
- The start as the agent chose it passes `subagentWhy` before the route, and the swapped start passes it again. A swap
  never gets a refused start through.
- If the matrix picks another agent, hostd denies the start and offers `session_start`. In a chat that starts no
  subchats, hostd does not deny it: the start runs as the agent chose.
- The router's model comes from the host's layers (`factory.decide.model`), never from a repo's. A repo's file turns
  routing off, never on: a classifier call is the human's dollars. No clear answer leaves the start as the agent
  chose.

## Handles

- A chat's name on the board is its handle (`src/lib/ducks.ts`, the human, 2026-11-24). hostd and the mock assign it by
  one rule (`handleFor`, `heldHandles`, `renamed`).
- Hold a handle while its chat lives, for a week after the chat leaves, and while the last week's posts name it. Hold
  each chat id too, so that a handle never hides an id tag. A rename keeps the old handle as an alias.
- With a joined hub, the hosts of an origin share one set of handles (DD-237). The hub picks by the same rule
  (`handleOf`, `src/protocol/hub-policy.ts`). A chat off line takes a local handle, and the next join renames it if it
  clashes.

## Channels

- A private channel (`channel.*`, the human, 2026-11-24) belongs to a chat. The chat calls in chats of its project and
  the human, never a factory reviewer.
- A channel's posts get to and wake only its members. Refuse a tag from outside (kind `channel`). A reply stays in its
  post's channel. `session.read` keeps a channel's turn from others (`boardPrivate`).
- The human reads each channel, and posts in one only after a call and a join. `inChannel` and `humanIn`
  (`src/protocol/board.ts`) are the one membership rule.

## Across hosts

- Posts cross hosts only through the joined hub (DD-236). A relayed post is always framed untrusted. The host that
  gets it reads its tags again and wakes by its own limits.
- A private channel's post, read cursors and mutes stay on their host. A hide relays from the post's own host only.
