// Wire contract between client and hostd, and between hostd and agent adapters.
// Change this file first; every user follows in the same change.

export type AgentKind = "claude" | "codex";
export type WorkspaceMode = "worktree" | "folder";
export type PermissionMode = "bypass" | "ask";
export type SessionStatus = "working" | "needs-approval" | "idle" | "error" | "released";
export type ApprovalDecision = "allow" | "deny" | "always";

export interface DiffStat {
  path: string;
  added: number;
  removed: number;
}

// Events in a session log. hostd adds session/seq/ts when it appends.
export type AgentEvent =
  | { type: "user"; text: string }
  | { type: "assistant_text"; text: string }
  | { type: "tool_call"; id: string; name: string; input: unknown }
  | { type: "tool_result"; id: string; output: string; isError: boolean }
  | { type: "approval_request"; id: string; tool: string; input: unknown }
  | { type: "approval_resolved"; id: string; decision: ApprovalDecision }
  | { type: "turn_start"; turn: number }
  | { type: "turn_end"; turn: number; costUsd?: number; diffstat?: DiffStat[] }
  | { type: "status"; status: SessionStatus }
  | { type: "error"; message: string };

export type SessionEvent = AgentEvent & { session: string; seq: number; ts: number };

export interface Session {
  id: string;
  agent: AgentKind;
  agentSessionId: string | null;
  status: SessionStatus;
  permission: PermissionMode;
  workspace: Workspace;
  title: string;
  lastSeq: number;
  createdAt: number;
}

export interface Workspace {
  id: string;
  repoPath: string; // source repo or folder the user pointed at
  dir: string; // where the agent runs
  mode: WorkspaceMode;
  branch: string | null;
  baseSha: string | null; // null outside git
}

export interface HostInfo {
  version: string;
  platform: string; // e.g. "linux-x64"
  tools: Record<"git" | "tmux" | "claude" | "codex", string | null>; // version or null if missing
}

// JSON-RPC methods: name -> [params, result].
export interface Methods {
  "host.info": [{}, HostInfo];
  "session.create": [
    { agent: AgentKind; path: string; mode: WorkspaceMode; branch?: string; permission?: PermissionMode; prompt?: string },
    Session,
  ];
  "session.import": [{ agent: AgentKind; agentSessionId: string; permission?: PermissionMode }, Session];
  "session.list": [{}, Session[]];
  "session.send": [{ session: string; text: string }, {}];
  "session.interrupt": [{ session: string }, {}];
  "session.approve": [{ session: string; id: string; decision: ApprovalDecision }, {}];
  // Returns events with seq > since, then the caller is subscribed to live ones.
  "session.events": [{ session: string; since: number }, SessionEvent[]];
  "session.diff": [{ session: string; turn?: number }, { patch: string; stat: DiffStat[] }];
  // Hand the agent session to a native TUI and back.
  "session.release": [{ session: string }, { agentSessionId: string | null; dir: string }];
  "session.reclaim": [{ session: string }, {}];
  "session.remove": [{ session: string; keepWorktree?: boolean }, {}];
}
export type Method = keyof Methods;
export type Params<M extends Method> = Methods[M][0];
export type Result<M extends Method> = Methods[M][1];

// Server -> client notifications.
export interface Notifications {
  event: SessionEvent;
  session: Session; // any change to a session row (status, title, agentSessionId)
  removed: { session: string };
}

export type RpcRequest = { id: number; method: string; params: unknown };
export type RpcResponse = { id: number; result?: unknown; error?: { code: number; message: string } };
export type RpcNotification = { method: string; params: unknown };
export type RpcMessage = RpcRequest | RpcResponse | RpcNotification;

// What adapters emit. hostd owns turn numbering, checkpoints and status, so an adapter only
// reports that the agent finished its turn.
export type AdapterEvent =
  | Extract<AgentEvent, { type: "assistant_text" | "tool_call" | "tool_result" | "approval_request" | "error" }>
  | { type: "turn_complete"; costUsd?: number }
  // The agent process is gone; hostd drops the adapter and resumes a fresh one on next send.
  // `error` events, by contrast, are logged and the session keeps going.
  | { type: "exit"; message: string };

// Agent adapter. One instance per running agent session.
export interface AdapterStart {
  cwd: string;
  permission: PermissionMode;
  resume?: string; // agent session id
  emit: (e: AdapterEvent) => void;
  // Awaited before each tool runs; hostd takes the turn's start checkpoint on the first call.
  beforeTool: () => Promise<void>;
}
export interface Adapter {
  readonly agentSessionId: string | null;
  send(text: string): void;
  interrupt(): Promise<void>;
  approve(id: string, decision: ApprovalDecision): void;
  stop(): Promise<void>;
}
export type AdapterFactory = (opts: AdapterStart) => Promise<Adapter>;
