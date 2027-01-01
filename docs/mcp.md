# MCP servers

## duckdock's MCP server

Every chat that hostd starts gets an MCP server named `duckdock`. It works beside your own MCP servers. For Claude Code it
runs inside hostd. Another agent starts it as a process (`duckdock mcp`) and talks to it over stdio. It calls hostd over
`hostd.sock` with a token. The token is valid while that chat's agent runs.

"Asks" tells what happens in an `ask` chat. In a `bypass` chat, only `mcp_relay_put` asks.

| Tool | Does | Asks |
|---|---|---|
| `session_list` | the host's other chats: id, title, workspace, branch, status | no |
| `session_read` | the state and the last answer of another chat of the same project | no |
| `session_start` | a subchat of any agent that your settings allow; its answer comes back to the chat | only with Start set to Ask |
| `session_send` | one more message to a subchat it started | only with Start set to Ask |
| `session_stop`, `session_options` | stop a subchat it started; read the limits that you set for subchats | no |
| `wake_me` | ends the wait inside a turn: the chat stops, and duckdock wakes it when the checks of its pull requests end, one fails or none starts, one of them conflicts with its base, or after the minutes that it set. A merged or closed pull request is not waited for. It reads the state and the checks with the host's sign-in, and only for the chat's own repositories. Stop in the chat ends the wait | no |
| `review_request` | an independent review of the chat's work; `review_read` reads the verdict | yes |
| `box_run` | a command in a container, where you chose for this chat; listed while a choice is set | yes, but not in a sandbox |
| `git_run` | one `git`, `gh` or `glab` command on the chat's host, with no shell and no hooks of the repository; listed while the commands run in a sandbox | yes, but not for a command that only reads |
| `term_list`, `term_read`, `term_wait` | the terminals of the chat's workspace: what runs, the newest lines, wait for the end or for a text; listed while Settings › Permissions gives agents access to terminals | no |
| `term_open`, `term_send` | start a terminal there; type in one that the agent opened or that you gave it. In a chat with a container for its commands, the terminal runs in that container | yes, but not in a sandbox |
| `open_url` | a card with a link in the chat; the link opens when you click it | no |
| `ticket_get` | a Linear or Jira ticket, a GitHub or GitLab issue: title, status, description, latest comments | no |
| `ticket_search` | my open tickets, filtered by key or title | no |
| `ticket_comment`, `ticket_create`, `ticket_edit`, `ticket_link` | write a comment, tickets, a title or description, links | yes |
| `ticket_move` | the ticket to its tracker's first `started` or `done` status | yes |
| `factory_enqueue` | propose a ticket for the factory line; it waits for your go | yes |
| `kit_list`, `kit_read` | read your kits | no |
| `kit_save` | save a kit; it goes to no host until you approve it | yes |
| `memory_save`, `memory_forget` | save, replace or drop a note for later chats; only in a chat of a routine with a memory, or of a helper | no |
| `chat_find` | search the chats of that routine or helper | no |
| `mcp_relay_list` | the MCP servers that the host runs for its chats | no |
| `mcp_relay_put` | add, replace or remove such a server | always, in each mode |

A helper's chats get these tools too, while Helpers is on in Labs. They act within the rights and the projects that you gave the
helper. [security.md](security.md) has the limits. The helper's conversation has no `session_start`, `session_options` or
`automation_draft`: the helper works through its tasks.

| Tool | Does | Where |
|---|---|---|
| `bot_look` | the state, last words and open questions of your chats, and the tasks of the factory line | its conversation |
| `bot_watch` | a reminder of the helper's own: it wakes after so many minutes, for a chat only if the chat did not move | its conversation |
| `bot_say` | a post in a project's feed that wakes a chat of yours | its conversation |
| `bot_answer` | the answer to a chat's open question, with the right to answer | its conversation |
| `bot_change` | when the helper looks and what it leaves to you; more rights, dollars or projects wait for your yes on a card | its conversation |
| `bot_task` | a task: a chat of the helper in one of its projects | its conversation and its tasks |
| `bot_retry` | a stopped task of the factory back to work, with the right to build; once a task | its conversation and its tasks |
| `bot_build` | a change of the code for the factory, with the right to build; a big one waits for you | its conversation and its tasks |

The feed and artifacts add their own tools while they are on. Start is in Settings › Subchats. With Ask, each message
waits until you deliver it.

The ticket tools appear after you set up trackers (app: Settings › Trackers, mode Relay or Sync). Choose a tracker for
each repository there. Without one, a search finds no tickets. The default key is the ticket that is attached to the
workspace.

- **Relay** asks through your connected client. Without a hub, the tokens never leave the client.
- **Relay with a hub** (`duckdock host hub <alias>`): the hub gets the tokens too. It relays to the other hosts while
  the client is offline.
- **Sync** copies the tokens to each host as secrets. With a hub, only the hub gets them. It works while the client is
  offline.

A chat lists the tools that write to a tracker only in a trusted project. **There, a `bypass` chat writes to the tracker
without asking.**

## Project MCP servers

A host can run your own stdio MCP servers for the chats of all projects, or of the repos that you select. To add a server
in the app:

1. Open Settings › MCP Relay and select **Add server**.
2. Give the name, the command, its arguments and its env. Write a secret as `${secret:NAME}`.
3. Keep **All repos**, or clear it and select the repos.
4. Select where it runs: on one host or on all hosts of a group.

These chats get the server under its name. Reviewer chats and other chats that only read do not get it. The host starts the server at the
first call and keeps one process for all chats. Only tools pass through: resources, prompts and sampling do not.

A hub (`duckdock host hub <alias>`) also serves its own servers to the chats of its members, with no client open.

- A server for **All repos** also serves a project without a git origin and a helper's conversation with you.
- duckdock matches a server for selected repos by the project's git origin. If the origin changes to another repository,
  the chats keep the servers of the old one until you confirm the change.
- A chat gets its servers when its agent starts. If a server or a hub comes later, the chat gets the servers at
  the agent's next start.
- In those chats, a server replaces the agent's own MCP server of the same name. Claude Code, Codex and opencode do not
  start their own copy. Antigravity and Grok still do. Claude Code also does if another of its servers has the same
  command. The agent's settings do not change, so it starts the copy outside duckdock.
- Settings › MCP Relay also lists the servers from the settings of Claude Code, Codex and opencode. Each has a switch. One
  that is off does not start in new chats on that host. Antigravity, Grok and your own agents have no such switch.
- duckdock masks the secrets of a server's env in the server's answers.
