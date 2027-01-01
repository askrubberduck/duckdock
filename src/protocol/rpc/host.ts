// JSON-RPC methods of the host domain: name -> result (rpc/rpc.ts Methods).
import type { SessionId } from '../../schema/params/params.ts'
import type { HostSettings, ProjectSettings } from '../../schema/settings.ts'
import type { AgentChannel, AgentProvider, SlashCommand } from '../adapter.ts'
import type { ArchiveFile, ArchiveStatus } from '../archive.ts'
import type { AcpId, AgentKind, Tool } from '../base.ts'
import type {
  AgentUsage,
  GitSigning,
  HostInfo,
  CatalogAgent,
  HostOp,
  HostProcs,
  HostStatus,
  HostSystem,
  WorkspacePort,
  HostTerm,
  AgentTerm,
} from '../host.ts'
import type { GoneChats, Session } from '../session.ts'
import type { SettingsView, Trust } from '../settings.ts'
import type { AgentOption, ModelInfo, UsageReport } from '../usage.ts'
import type { Project, Workspace } from '../workspace.ts'

// forge.repos' answer.
interface ForgeRepos {
  owners: string[]
  // name: owner/repo; source: what project.clone takes for it (GitHub's owner/repo, another forge's clone URL)
  repos: { name: string; source: string; private: boolean; updatedAt: string; description: string }[]
}
export interface HostMethods {
  'host.info': HostInfo
  // A client's connect in one round trip: host.info and the project, workspace and chat lists. chatsOnly (a hub's
  // link): no projects and workspaces, both empty, and no gone. gone: absent before 0.18.0.
  'host.bootstrap': HostInfo & {
    projects: Project[]
    workspaces: Workspace[]
    sessions: Session[]
    gone?: GoneChats
  }
  // Stops hostd (sessions resume from the DB on the next start; scripts die). Refused while
  // host.info's busy is non-zero unless force. With hold, the next start alone starts no chat by itself (no resend of a
  // delivery the stop cut, no board wake) and halts every factory line of the host (factory.halt, by the human).
  'host.shutdown': {}
  // Subdirectories of path (default and leading ~: hostd's home; absolute otherwise), to pick a project.
  // Names only, never file contents; symlinks to directories count, other entries are skipped. git: the
  // dir has a .git entry; on macOS never probed through a symlink, in /Volumes or in ~'s consent-guarded
  // folders (Documents, Music…), whose first look in asks the user. Sorted git first, then by name, hidden last; at most 500 (truncated).
  'fs.list': { path: string; home: string; git: boolean; dirs: { name: string; git: boolean }[]; truncated: boolean }
  // Makes one folder (its parent must exist, its name passes dirName, it must not exist); answers its realpath.
  'fs.mkdir': { path: string }
  // A forge's owners as the host's CLI is logged in (the login, then its orgs or groups it may read) and owner's
  // repositories (default: the login), at most 200, by the forge's order. name: owner/repo. Kept 60 s per forge and
  // owner. No gh or no login: kind gh; another forge with no CLI, login or token: kind forge.
  'forge.repos': ForgeRepos
  // One GitHub or GitLab Issues request through this host's gh or glab login, for a client whose tracker signs in here:
  // issue paths only. A refusal of the server is its status. No CLI or no login: kind forge.
  'issues.api': { status: number; headers: Record<string, string>; body: string }
  // Login state is checked with the agent CLIs; credential files are never read.
  // gh's auth (a GitHub API call) is cached 60 s; refresh skips the cache (after a gh login) and re-reads the login
  // shell's PATH (after an install), so a tool just installed is found without restarting hostd.
  'host.status': HostStatus
  // The newer versions of the host's tools, asked the way each was installed (ToolStatus.via): `brew outdated`, the
  // npm registry, GitHub's latest release; latest holds only tools with a newer version than installed. Cached 1 h;
  // refresh skips the cache (after an update). A failure returns error (short, no secrets) beside what was found.
  // channels: the release channel that each agent's own update follows, read back from its config, and the last
  // failure to write the human's; none from an older hostd.
  'tool.updates': {
    latest: Partial<Record<Tool | AcpId, string>>
    channels?: Partial<Record<AgentKind, AgentChannel>>
    // of the agent asked for (needs), as read at `at`: the lowest version each model runs on, by its id (AgentModule.needs)
    needs?: { agent: AgentKind; at: number; min: Record<string, string> }
    fetchedAt: number
    error?: string
  }
  // The agents over ACP that tool.install takes by their id: the public registry's, but the built-in agents' wrappers.
  // Cached 1 h. An installed one is in the host's settings, as the human's own.
  'agent.catalog': { agents: CatalogAgent[]; fetchedAt: number }
  'host.system': HostSystem
  'host.procs': HostProcs
  'host.ports': { ports: WorkspacePort[] }
  // sessions: the chats whose agent's own TUI (native-cmd.ts) runs in a terminal.
  'host.terms': { terms: HostTerm[]; sessions: SessionId[] }
  // After its answer this connection is tmux's control mode (lib/term-control.ts) on that terminal, both ways, byte for byte,
  // and no RPC: a host that no ssh command reaches (behind a hub). No workspace: the host's own terminal. open: started if it is not there; else no such one.
  // session: that chat's agent in its own TUI. hostd builds its command, and starts it only for a released chat.
  'term.attach': {}
  // A new terminal, which no client is on yet: in dir, else its workspace's folder, else the home. id: HostTerm's.
  'term.open': { n: number; id: string }
  // Ends a terminal for every client; one already gone is no error, a busy one is (kind busy) unless force.
  'term.kill': {}
  // The human's name for a terminal, for every client; an empty one gives it its program's name back.
  'term.rename': {}
  // A terminal to another place of the same host (to: a workspace; none: the host itself). Its program runs on, in its
  // folder; a client on it learns that it ended there. n: its number in the new place.
  'term.move': { n: number }
  // The human lets a chat's agent type in a terminal of its workspace; no session: takes it back. kind refused: this
  // host's settings give agents no such access.
  'term.give': {}
  // The program of a terminal that runs in a chat's container (HostTerm.box), once for the token that hostd gave it. Then
  // a raw stream: a BoxTyped a line there (schema/params/box.ts), and what the terminal shows back.
  'term.box': {}
  // The MCP tools of an agent, on its own workspace's terminals, by HostTerm.id. kind refused: this host's settings give
  // agents no such access, a chat that only reads or plans would act, or the terminal is the human's; absent: it ended.
  // mine: this chat's agent types there. text: as plain lines, the newest last. why: why the wait ended.
  // old: its container is busy with another call, so the files there may be older than the workspace's.
  'term.agent_list': { terms: AgentTerm[] }
  'term.agent_open': AgentTerm
  'term.agent_send': { old?: true }
  'term.agent_read': { term: AgentTerm; text: string }
  'term.agent_wait': { term: AgentTerm; text: string; why: 'idle' | 'text' | 'said' | 'time' }
  // on: this connection gets the load notification; hostd samples its load while one connection has it on.
  'host.load': {}
  // on: the human is at this connection's computer (client/here.ts). here: at some connection's. A drop clears it.
  'host.here': { here: boolean }
  'git.signing': GitSigning
  // What the agent CLI offers, asked with the env an agent of that project would start with (no model
  // call). A project whose file is not trusted is listed from the duckdock home with user-level agent
  // config only, so opening a picker runs none of its hooks, plugins or MCP servers. Cached 10 min per agent, binary, cwd and env; refresh skips the cache. A failure returns
  // error (secrets redacted) and no models.
  // login: with error, an agent over ACP that waits for a sign-in: the argv that signs in, for a terminal of this host.
  'agent.models': { models: ModelInfo[]; options?: AgentOption[]; error?: string; login?: string[]; fetchedAt: number }
  // The slash commands a new chat of the agent would offer (the new-chat window's, before there is a session to ask
  // with session.commands): asked, cached and failing as agent.models, from the same env and dir. antigravity has none.
  'agent.commands': { commands: SlashCommand[]; error?: string; fetchedAt: number }
  // The model ids TypeSafe's API lists (GET <its url>/models, with its key; protocol.ts providerOf), asked each call. A failure
  // returns error and no models.
  'typesafe.models': { models: string[]; error?: string }
  // Plan limits and balance of the host's agent account, asked with the host's env from the duckdock home (no
  // model call). Cached 60 s per agent (refresh skips it); running chats' rate-limit events update the cache
  // and go out as usage notifications. A failure returns error (secrets redacted) and no windows.
  'agent.usage': AgentUsage
  // A sign-in hostd runs (AgentLogin): the page to open, the code to type there (device); its end comes as a login
  // notification of this id.
  'agent.login': { id: string; url: string; code?: string; paste?: true } // paste: agent.loginCode takes the page's code
  'agent.loginCode': {}
  'agent.loginCancel': {}
  'agent.providers': AgentProvider[]
  'usage.report': UsageReport
  // Recorded cost (unpriced as 0) and turns per workspace branch, most costly first; rows without a branch left out.
  // estimated: some turn priced from the table; unpriced: some turn had no price (as UsageRow's).
  'usage.byBranch': { branch: string; costUsd: number; turns: number; estimated: boolean; unpriced: boolean }[]
  'settings.get': SettingsView
  // JSON merge patch: null deletes a key. Returns the new host settings.
  'settings.setHost': HostSettings
  // Replaces the app layer (SettingsView.app): the client's dock.json, whole, sent on connect and on each change. A hub
  // keeps it as its copy, with the Labs, and sends both to its members at their join and on each change; a member takes
  // them from its hub alone (else kind hub).
  'settings.dock': {}
  // The client's Labs hostd acts on (prefs.json), sent with the app layer: board off, no chat sees the board.
  'settings.labs': {}
  // The host's group's env and MCP servers, whole, over the app layer's (hostd/settings/settings.ts), from the kits' source:
  // a hub's member from its hub alone (else kind hub).
  'settings.group': {}
  // JSON merge patch on the copy's local layer. Returns the new local layer.
  'settings.setLocal': ProjectSettings
  // hash: Trust.hash as shown by settings.get; refused if the file changed since.
  'settings.trust': Trust
  'settings.untrust': Trust
  // A copy's opt-in to its repository's layer (SettingsView.useRepo) without trusting it: no other trust follows.
  'settings.useRepo': {}
  // The copy's current origin approved (SettingsView.originChanged): its repo layer, MCP servers, tracker scope, hub
  // placing and releases follow it. now: the origin shown; one that moved again since is refused with kind stale.
  'settings.approveOrigin': {}
  // The host's own secrets: write-only, no call returns a value. list: the shared ones (vault.secrets) too, from vault,
  // where the host has none of its own by the name; over: an own one over a shared one. delete: of a shared one, the
  // host's copy, only while this host's hub does not answer (its source sends it again later); else refused.
  'secret.set': {}
  'secret.delete': {}
  'secret.list': { name: string; updatedAt: number; from?: 'vault'; over?: true }[]
  // The human removes this host from duckdock (after hub.drop on its hub): the shared secrets' layer erased, and
  // nothing else (its own secrets and its vault stay), its hub left, no join of that epoch again. No connection open
  // by then can send it shared secrets again.
  'host.forget': {}
  // The answer to hostd's ping, n as it came. Any line from a connection shows it alive (ALIVE).
  pong: {}
  // Byte transfer through hostd-owned temp files (<home>/tmp/blob-<token>, wiped when hostd starts), for moves and
  // a message's attachments (session.send, session.create, session.file).
  // read: at most 1 MiB (base64) from offset; the blob is deleted once a read reaches eof. write: appends at
  // offset, which must equal the blob's size; no token starts a new blob. At most MAX_MOVE_BYTES per blob. path: its
  // file on the host (the TUI's ticket edit opens $VISUAL on it there, then reads it back).
  'blob.read': { data: string; eof: boolean }
  'blob.write': { token: string; path: string }
  // The host's archive set (src/archive.ts pulls it): state.db, the agents' transcripts and data, attachments, and paths
  // (the client's extra ones for this host). list snapshots the SQLite ones first; read serves only what the last list
  // named, at most 1 MiB from offset.
  // cut: what the walk could not take (its cap, a dir it could not read): a pull of it is no full copy
  'archive.list': { files: ArchiveFile[]; list: string; roots: string[]; cut?: string }
  'archive.read': { data: string }
  // The hub's archive of its members (dock.json archive to "hub"; client/archive/run.ts in hub.ts), in
  // <home>/archive/<member>: each one's status and that root; now runs a member's pull (or joins the one under way),
  // answered once it ends. A host that is no hub: no members, and now refused.
  'archive.status': { hosts: Record<string, ArchiveStatus>; root: string }
  'archive.now': {}
  // The hub's restore of a member's archive (from) onto another member (to), as a client's (client/archive/restore.ts).
  'archive.restoreTo': {}
  // A restore here of another host's archive (hostd/archive/restore.ts), in two steps. write: a file of it by its wire path
  // (ArchiveFile's), staged in <home>/restore/<stamp>/, appended at offset (0 starts it), the last chunk checked by the
  // whole file's sha256; nothing live is touched. skipped: a path outside the set's roots (an archive's extra paths),
  // not written. restore: marks the stage done (its state.db written, no other stage waiting) and stops hostd; its next
  // start puts every staged file in place, each one replaced moved to <home>/restore/before-<stamp>/, starts held
  // (host.shutdown's hold) and clones the projects and worktrees it lacks. A stage never marked done is dropped then.
  'archive.write': { skipped?: true }
  'archive.restore': {}
  // The transcripts it deleted, of those named: what the archive holds whole, past days, of no chat kept here.
  'archive.clean': { files: number; bytes: number }
  // The host's one queue (hostd/host-ops.ts): tool installs and updates, and kit runs (kit.apply, kit.rerun), one at a
  // time in order. install: a tool's install, or with up its update the way it was installed (hostd reads ToolStatus.via
  // itself), hidden; its key is the tool's, and one queued or running is returned, never run twice. ops: those queued
  // or running and the last finished ones (in memory: a restart forgets them), oldest first. opLog: an op's output,
  // redacted, its last KIT_LOG bytes. opDrop: a finished op gone.
  // terminal: the install or update in the human's terminal (sudo's password and installer prompts work there), queued
  // at the head, after the op running now; it resolves once the op starts (state terminal), with the terminal's argv
  // and the run's id. The op holds the queue till terminalDone gives that run's exit (or for TERMINAL_MS at most):
  // hostd reads its PATH again and the tool (installResult), checks updates again after an update, and ends the op.
  'tool.install': { key: string }
  'tool.terminal': { key: string; run: string; argv: string[] }
  'tool.terminalDone': { state: 'ok' | 'missing' | 'failed' }
  'host.ops': HostOp[]
  'host.opLog': { text: string }
  'host.opDrop': {}
}
