// In-memory Client for developing the TUI without hostd. Selected with DUCKDOCK_MOCK=1.
import type { AgentEvent, Method, Params, Result, Session, SessionEvent, SessionStatus } from "../protocol.ts";
import type { Client, ClientUpdate, HostState } from "./types.ts";

type Step = [delayMs: number, e: AgentEvent];

const PATCH_BRANCH = `diff --git a/src/app.ts b/src/app.ts
--- a/src/app.ts
+++ b/src/app.ts
@@ -1,5 +1,9 @@
 import { serve } from "bun";
+import { log } from "./log.ts";
 
 serve({
-  fetch: () => new Response("hi"),
+  fetch: (req) => {
+    log(req.url);
+    return new Response("hi");
+  },
 });
diff --git a/src/log.ts b/src/log.ts
new file mode 100644
--- /dev/null
+++ b/src/log.ts
@@ -0,0 +1,3 @@
+export function log(msg: string) {
+  console.log(new Date().toISOString(), msg);
+}
`;
const PATCH_TURN = `diff --git a/README.md b/README.md
--- a/README.md
+++ b/README.md
@@ -1,3 +1,4 @@
 # demo
 
-A demo.
+A demo server.
+Logs every request.
`;

function stat(patch: string) {
  return patch.split(/^diff --git /m).slice(1).map((chunk) => {
    const lines = chunk.split("\n");
    return {
      path: lines[0]!.split(" b/")[1] ?? "",
      added: lines.filter((l) => l.startsWith("+") && !l.startsWith("+++")).length,
      removed: lines.filter((l) => l.startsWith("-") && !l.startsWith("---")).length,
    };
  });
}

function session(id: string, agent: Session["agent"], status: SessionStatus, title: string, dir: string, branch: string | null): Session {
  return {
    id, agent, agentSessionId: `${agent}-${id}-0000`, status, permission: "ask", title, lastSeq: 0, createdAt: Date.now(),
    workspace: { id, repoPath: dir, dir: branch ? `${dir}/.duckdock/${id}` : dir, mode: branch ? "worktree" : "folder", branch, baseSha: branch ? "abc1234" : null },
  };
}

export function createMockClient(): Client {
  const hosts: HostState[] = [
    { name: "local", connected: true, sessions: [
      session("a3f9", "claude", "working", "add request logging", "/Users/me/code/demo", "dd/a3f9"),
      session("b004", "codex", "idle", "explain build", "/Users/me/code/demo", null),
    ] },
    { name: "server-1", connected: true, sessions: [session("7c21", "claude", "working", "clean build dir", "/srv/app", "dd/7c21")] },
  ];
  const log = new Map<string, SessionEvent[]>();
  const turns = new Map<string, number>();
  const listeners = new Set<(u: ClientUpdate) => void>();
  const emit = (u: ClientUpdate) => listeners.forEach((fn) => fn(u));

  const find = (host: string, id: string) => {
    const h = hosts.find((x) => x.name === host);
    const s = h?.sessions.find((x) => x.id === id);
    if (!h || !s) throw new Error(`no session ${host}/${id}`);
    return { h, s };
  };
  const push = (host: string, id: string, e: AgentEvent) => {
    const h = hosts.find((x) => x.name === host);
    const s = h?.sessions.find((x) => x.id === id);
    if (!h || !s) return; // removed meanwhile
    const ev = { ...e, session: id, seq: ++s.lastSeq, ts: Date.now() } as SessionEvent;
    const arr = log.get(id) ?? [];
    arr.push(ev);
    log.set(id, arr);
    if (e.type === "status") s.status = e.status;
    emit({ type: "event", host, event: ev });
    emit({ type: "hosts" });
  };
  const timers = new Map<string, Timer[]>();
  const play = (host: string, id: string, steps: Step[]) => {
    let t = 0;
    const arr = timers.get(id) ?? [];
    for (const [d, e] of steps) arr.push(setTimeout(() => push(host, id, e), (t += d)));
    timers.set(id, arr);
  };
  const turn = (host: string, id: string, text: string, prompt = true): Step[] => {
    const n = (turns.get(id) ?? 0) + 1;
    turns.set(id, n);
    return [
      ...(prompt ? ([[0, { type: "user", text }]] as Step[]) : []),
      [0, { type: "status", status: "working" }],
      [0, { type: "turn_start", turn: n }],
      [400, { type: "tool_call", id: `r${n}`, name: "Read", input: { file_path: "src/app.ts" } }],
      [300, { type: "tool_result", id: `r${n}`, output: "import { serve } from \"bun\";\n\nserve({ ... })", isError: false }],
      [400, { type: "assistant_text", text: `echo: ${text}` }],
      [200, { type: "turn_end", turn: n, costUsd: 0.0123 * n, diffstat: stat(PATCH_TURN) }],
      [0, { type: "status", status: "idle" }],
    ];
  };

  // Scripted history and live activity.
  play("local", "b004", [
    ...turn("local", "b004", "how does the build work?"),
  ]);
  play("local", "a3f9", [
    [0, { type: "user", text: "add request logging to the server" }],
    [0, { type: "turn_start", turn: 1 }],
    [300, { type: "assistant_text", text: "I'll add a small logger and call it from the fetch handler." }],
    [1500, { type: "tool_call", id: "t1", name: "Write", input: { file_path: "src/log.ts", content: "..." } }],
    [800, { type: "tool_result", id: "t1", output: "File created successfully", isError: false }],
    [1500, { type: "tool_call", id: "t2", name: "Edit", input: { file_path: "src/app.ts" } }],
    [800, { type: "tool_result", id: "t2", output: "Edited src/app.ts\n2 hunks", isError: false }],
    [1500, { type: "tool_call", id: "t3", name: "Bash", input: { command: "bun test" } }],
    [1000, { type: "tool_result", id: "t3", output: "error: 1 test failed\n  expected 200", isError: true }],
    [1500, { type: "assistant_text", text: "Logging is in place; one pre-existing test fails (unrelated)." }],
    [300, { type: "turn_end", turn: 1, costUsd: 0.0412, diffstat: stat(PATCH_BRANCH) }],
    [0, { type: "status", status: "idle" }],
  ]);
  turns.set("a3f9", 1);
  play("server-1", "7c21", [
    [0, { type: "user", text: "clean the build dir and rebuild" }],
    [0, { type: "turn_start", turn: 1 }],
    [500, { type: "assistant_text", text: "I need to remove the old build output first." }],
    [1500, { type: "approval_request", id: "ap1", tool: "Bash", input: { command: "rm -rf build" } }],
    [0, { type: "status", status: "needs-approval" }],
  ]);
  turns.set("7c21", 1);

  // server-1 drops for 8s every 60s to exercise the disconnected look.
  const s1 = hosts[1]!;
  setInterval(() => {
    s1.connected = false;
    emit({ type: "hosts" });
    setTimeout(() => { s1.connected = true; emit({ type: "hosts" }); }, 8000);
  }, 60000);

  const handlers: { [M in Method]: (host: string, p: Params<M>) => Result<M> } = {
    "host.info": () => ({ version: "mock", platform: process.platform, tools: { git: "2", tmux: "3", claude: "2", codex: "0.1" } }),
    "session.create": (host, p) => {
      const id = Math.random().toString(16).slice(2, 6);
      const s = session(id, p.agent, "idle", p.prompt?.slice(0, 40) || "new session", p.path, p.mode === "worktree" ? (p.branch ?? `dd/${id}`) : null);
      s.agentSessionId = null;
      hosts.find((h) => h.name === host)!.sessions.push(s);
      emit({ type: "hosts" });
      if (p.prompt) play(host, id, turn(host, id, p.prompt));
      return s;
    },
    "session.import": (host, p) => {
      const s = session(Math.random().toString(16).slice(2, 6), p.agent, "idle", `imported ${p.agentSessionId.slice(0, 8)}`, "/Users/me/code/demo", null);
      s.agentSessionId = p.agentSessionId;
      hosts.find((h) => h.name === host)!.sessions.push(s);
      emit({ type: "hosts" });
      setTimeout(() => push(host, s.id, { type: "assistant_text", text: "(imported transcript tail) Done refactoring." }), 100);
      return s;
    },
    "session.list": (host) => hosts.find((h) => h.name === host)!.sessions,
    "session.send": (host, p) => {
      const { s } = find(host, p.session);
      if (s.status === "released") throw new Error("session is released");
      play(host, p.session, turn(host, p.session, p.text));
      return {};
    },
    "session.interrupt": (host, p) => {
      const { s } = find(host, p.session);
      if (s.status === "working") {
        timers.get(p.session)?.forEach(clearTimeout);
        push(host, p.session, { type: "error", message: "interrupted by user" });
        push(host, p.session, { type: "turn_end", turn: turns.get(p.session) ?? 0 });
        push(host, p.session, { type: "status", status: "idle" });
      }
      return {};
    },
    "session.approve": (host, p) => {
      find(host, p.session);
      play(host, p.session, [
        [0, { type: "approval_resolved", id: p.id, decision: p.decision }],
        [0, { type: "status", status: "working" }],
        ...(p.decision === "deny"
          ? ([[300, { type: "assistant_text", text: "OK, leaving the build dir alone." }]] as Step[])
          : ([
              [300, { type: "tool_call", id: p.id, name: "Bash", input: { command: "rm -rf build" } }],
              [300, { type: "tool_result", id: p.id, output: "", isError: false }],
              [300, { type: "assistant_text", text: "Build dir removed and rebuilt." }],
            ] as Step[])),
        [200, { type: "turn_end", turn: 1, costUsd: 0.02, diffstat: [] }],
        [0, { type: "status", status: "idle" }],
      ]);
      return {};
    },
    "session.events": (host, p) => {
      find(host, p.session);
      return (log.get(p.session) ?? []).filter((e) => e.seq > p.since);
    },
    "session.diff": (host, p) => {
      find(host, p.session);
      const patch = p.turn === undefined ? PATCH_BRANCH : PATCH_TURN;
      return { patch, stat: stat(patch) };
    },
    "session.release": (host, p) => {
      const { s } = find(host, p.session);
      push(host, p.session, { type: "status", status: "released" });
      return { agentSessionId: s.agentSessionId, dir: s.workspace.dir };
    },
    "session.reclaim": (host, p) => {
      find(host, p.session);
      push(host, p.session, { type: "status", status: "idle" });
      return {};
    },
    "session.remove": (host, p) => {
      const { h } = find(host, p.session);
      h.sessions = h.sessions.filter((s) => s.id !== p.session);
      log.delete(p.session);
      emit({ type: "hosts" });
      return {};
    },
  };

  return {
    hosts: () => hosts,
    on(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    async call(host, method, params) {
      await Bun.sleep(30);
      if (!hosts.find((h) => h.name === host)?.connected) throw new Error(`${host} is disconnected`);
      return (handlers[method] as (h: string, p: typeof params) => Result<typeof method>)(host, params);
    },
    async interactive(host, argv) {
      if (argv[1] === "has-session") return 1; // tmux gone: native reclaims
      return Bun.spawn(["sh", "-c", 'echo "[mock $0] \\$ $*"; sleep 1', host, ...argv], { stdin: "inherit", stdout: "inherit", stderr: "inherit" }).exited;
    },
    async addHost(name) {
      if (!hosts.some((h) => h.name === name)) hosts.push({ name, connected: true, sessions: [] });
      emit({ type: "hosts" });
    },
    async removeHost(name) {
      const i = hosts.findIndex((h) => h.name === name);
      if (i >= 0) hosts.splice(i, 1);
      emit({ type: "hosts" });
    },
  };
}
