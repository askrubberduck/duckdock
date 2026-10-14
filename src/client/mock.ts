// In-memory Client for developing the TUI without hostd. Selected with DUCKDOCK_MOCK=1.
import type { AgentEvent, HostSettings, Method, Params, Project, ProjectSettings, Result, Session, SessionEvent, SessionStatus, Workspace } from "../protocol.ts";
import { effective, merge } from "../hostd/settings.ts";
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

const rid = () => Math.random().toString(16).slice(2, 6);
// Paths under /notes stand for plain (non-git) folders.
const project = (id: string, path: string): Project => ({
  id, path, name: path.split("/").pop()!, git: !path.includes("/notes"), createdAt: Date.now(), trustMode: "ask", trustColor: "grey",
});
const FILES = ["README.md", "package.json", "src/app.ts", "src/log.ts", "src/lib/util.ts", "assets/logo.png", "data/big.log"];
function workspace(id: string, p: Project, branch: string | null): Workspace {
  return {
    id, projectId: p.id, name: branch ? id : p.name, repoPath: p.path, dir: branch ? `${p.path}/.duckdock/${id}` : p.path,
    mode: branch ? "worktree" : "folder", branch, baseSha: branch ? "abc1234" : null,
  };
}
function session(id: string, agent: Session["agent"], status: SessionStatus, title: string, workspace: Workspace): Session {
  return { id, agent, agentSessionId: `${agent}-${id}-0000`, status, permission: "ask", title, lastSeq: 0, createdAt: Date.now(), workspace };
}

export function createMockClient(): Client {
  const demo = project("p1", "/Users/me/code/demo");
  const app = project("p2", "/srv/app");
  const wa = workspace("a3f9", demo, "dd/a3f9");
  const wb = workspace("b004", demo, null);
  const wc = workspace("7c21", app, "dd/7c21");
  const notes = project("p3", "/Users/me/notes");
  const wn = workspace("n001", notes, null);
  const hosts: HostState[] = [
    { name: "local", connected: true, projects: [demo, notes], workspaces: [wa, wb, wn], sessions: [
      session("a3f9", "claude", "working", "add request logging", wa),
      session("b004", "codex", "idle", "explain build", wb),
    ] },
    { name: "server-1", connected: true, projects: [app], workspaces: [wc], sessions: [session("7c21", "claude", "working", "clean build dir", wc)] },
  ];
  const H = (host: string) => hosts.find((h) => h.name === host)!;
  const ws = (host: string, id: string) => {
    const w = H(host).workspaces.find((x) => x.id === id);
    if (!w) throw new Error(`no workspace ${host}/${id}`);
    return w;
  };
  const dropWorkspace = (host: string, id: string) => {
    const h = H(host);
    for (const s of h.sessions) if (s.workspace.id === id) log.delete(s.id);
    h.sessions = h.sessions.filter((s) => s.workspace.id !== id);
    h.workspaces = h.workspaces.filter((w) => w.id !== id);
  };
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

  // Settings per host; no validation or project files here.
  const hostSettings = new Map<string, HostSettings>();
  const localSettings = new Map<string, ProjectSettings>(); // "host/project"
  const secrets = new Map<string, Map<string, number>>(); // host -> name -> updatedAt; values are dropped
  const secretsOf = (host: string) => secrets.get(host) ?? secrets.set(host, new Map()).get(host)!;

  const handlers: { [M in Method]: (host: string, p: Params<M>) => Result<M> } = {
    "host.info": () => ({ version: "mock", platform: process.platform, tools: { git: "2", tmux: "3", claude: "2", codex: "0.1" } }),
    "project.add": (host, p) => {
      const h = H(host);
      let x = h.projects.find((x) => x.path === p.path);
      if (!x) h.projects.push((x = project(rid(), p.path)));
      emit({ type: "hosts" });
      return x;
    },
    "project.list": (host) => H(host).projects,
    "project.remove": (host, p) => {
      const h = H(host);
      const inside = h.workspaces.filter((w) => w.projectId === p.id);
      if (inside.length && !p.force) throw new Error("project has workspaces; pass force");
      inside.forEach((w) => dropWorkspace(host, w.id));
      h.projects = h.projects.filter((x) => x.id !== p.id);
      emit({ type: "hosts" });
      return {};
    },
    // No project files here, so grey unless unsafe.
    "project.setTrust": (host, p) => {
      const x = H(host).projects.find((x) => x.id === p.project);
      if (!x) throw new Error(`no project ${p.project}`);
      Object.assign(x, { trustMode: p.mode, trustColor: p.mode === "unsafe" ? "red" : "grey" });
      emit({ type: "hosts" });
      return x;
    },
    "workspace.create": (host, p) => {
      const h = H(host);
      const proj = h.projects.find((x) => x.id === p.project);
      if (!proj) throw new Error(`no project ${p.project}`);
      if (p.mode === "worktree" && !proj.git) throw new Error(`not a git repo root: ${proj.path}`);
      if (p.mode === "folder" && h.workspaces.some((w) => w.projectId === proj.id && w.mode === "folder")) throw new Error("already has a folder workspace");
      const id = rid();
      const w = { ...workspace(id, proj, p.mode === "worktree" ? (p.branch ?? `dd/${p.name ?? id}`) : null), ...(p.name && { name: p.name }) };
      h.workspaces.push(w);
      emit({ type: "hosts" });
      return w;
    },
    "workspace.list": (host, p) => H(host).workspaces.filter((w) => !p.project || w.projectId === p.project),
    "workspace.remove": (host, p) => {
      ws(host, p.id);
      dropWorkspace(host, p.id);
      emit({ type: "hosts" });
      return {};
    },
    "workspace.diff": (host, p) => {
      ws(host, p.id);
      const patch = p.turn === undefined ? PATCH_BRANCH : PATCH_TURN;
      return { patch, stat: stat(patch) };
    },
    "workspace.files": (host, p) => (ws(host, p.id), { files: FILES, truncated: false }),
    "workspace.read": (host, p) => {
      ws(host, p.id);
      if (!FILES.includes(p.path)) throw new Error(`no such file: ${p.path}`);
      if (p.path.endsWith(".png")) return { path: p.path, size: 4096, binary: true, truncated: false, text: null };
      const big = p.path.endsWith(".log");
      const text = big ? "line\n".repeat(2000) : `// mock contents of ${p.path}\nexport const x = 1;\n`;
      return { path: p.path, size: big ? 3 << 20 : text.length, binary: false, truncated: big, text };
    },
    "workspace.status": (host, p) => {
      const w = ws(host, p.id);
      return {
        branch: w.branch, baseBranch: w.branch ? "main" : null, baseSha: w.baseSha, ahead: w.branch ? 1 : null, behind: w.branch ? 0 : null, dirty: 2,
        sessions: H(host).sessions.filter((s) => s.workspace.id === w.id).map((s) => ({ id: s.id, agent: s.agent, title: s.title, status: s.status,
          costUsd: (log.get(s.id) ?? []).reduce((n, e) => n + (e.type === "turn_end" ? (e.costUsd ?? 0) : 0), 0) })),
      };
    },
    "session.create": (host, p) => {
      const id = rid();
      const s = session(id, p.agent, "idle", p.prompt?.slice(0, 40) || "new session", ws(host, p.workspace));
      s.agentSessionId = null;
      H(host).sessions.push(s);
      emit({ type: "hosts" });
      if (p.prompt) play(host, id, turn(host, id, p.prompt));
      return s;
    },
    "session.import": (host, p) => {
      const s = session(rid(), p.agent, "idle", `imported ${p.agentSessionId.slice(0, 8)}`, wb);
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
    "host.status": () => ({
      tools: {
        git: { path: "/usr/bin/git", version: "git version 2" },
        tmux: { path: "/usr/bin/tmux", version: "tmux 3" },
        claude: { path: "/usr/local/bin/claude", version: "2" },
        codex: null,
      },
      agents: { claude: { auth: "ok", detail: "claude.ai (max)" }, codex: { auth: "unknown", detail: "codex not found" } },
    }),
    "settings.get": (host, p) => {
      const h = hostSettings.get(host) ?? {};
      if (!p.project) return { host: h, effective: effective(h), source: null };
      const local = localSettings.get(`${host}/${p.project}`) ?? {};
      return { host: h, project: null, local, effective: effective(h, null, local), source: null };
    },
    "settings.setHost": (host, p) => {
      const v = merge(hostSettings.get(host) ?? {}, p.patch);
      hostSettings.set(host, v);
      return v;
    },
    "settings.setLocal": (host, p) => {
      const v = merge(localSettings.get(`${host}/${p.project}`) ?? {}, p.patch);
      localSettings.set(`${host}/${p.project}`, v);
      return v;
    },
    "settings.trust": () => ({ state: "none", hash: null, source: null }),
    "settings.untrust": () => ({ state: "none", hash: null, source: null }),
    "secret.set": (host, p) => (secretsOf(host).set(p.name, Date.now()), {}),
    "secret.delete": (host, p) => (secretsOf(host).delete(p.name), {}),
    "secret.list": (host) => [...secretsOf(host)].map(([name, updatedAt]) => ({ name, updatedAt })),
    "env.resolve": (host, p) => {
      const env = { ...hostSettings.get(host)?.env, ...localSettings.get(`${host}/${ws(host, p.workspace).projectId}`)?.env };
      const withheld = Object.keys(env).filter((k) => env[k]!.includes("${secret:"));
      return { env: Object.fromEntries(Object.entries(env).filter(([k]) => !withheld.includes(k))), withheld };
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
      if (!hosts.some((h) => h.name === name)) hosts.push({ name, connected: true, projects: [], workspaces: [], sessions: [] });
      emit({ type: "hosts" });
    },
    async removeHost(name) {
      const i = hosts.findIndex((h) => h.name === name);
      if (i >= 0) hosts.splice(i, 1);
      emit({ type: "hosts" });
    },
  };
}
