import type { Socket } from "bun";
import { existsSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import pkg from "../../package.json";
import { adapters } from "../adapters/index.ts";
import type { AdapterFactory, AgentAuth, AgentKind, HostInfo, HostSettings, HostStatus, Method, Params, Result, RpcRequest } from "../protocol.ts";
import { ensureHome, openDb } from "./db.ts";
import { createScripts } from "./scripts.ts";
import { createSessions } from "./sessions.ts";
import { createSettings } from "./settings.ts";

interface Conn {
  dec: TextDecoder;
  buf: string;
  out: Uint8Array[]; // unsent messages, flushed on drain
  outBytes: number;
  subs: Set<string>;
}
// Mutable for tests. A client this far behind is dropped; it reconnects and resyncs.
export const limits = { outBytes: 8 << 20 };
type Sock = Socket<Conn>;

// null when it can't be spawned. out: stdout, else stderr, trimmed.
async function run(argv: string[], env?: Record<string, string | undefined>): Promise<{ code: number; out: string } | null> {
  try {
    const p = Bun.spawn(argv, { stdin: "ignore", stdout: "pipe", stderr: "pipe", timeout: 15000, env });
    const [out, err] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text()]);
    return { code: await p.exited, out: (out.trim() || err.trim()) };
  } catch {
    return null;
  }
}
const firstLine = (s: string) => s.split("\n")[0] ?? "";

async function toolVersion(tool: string): Promise<string | null> {
  const r = await run([tool, tool === "tmux" ? "-V" : "--version"]);
  return r?.code === 0 ? firstLine(r.out) || null : null;
}

// Login state comes from the CLIs' own status commands; credential files are never opened.
async function claudeAuth(path: string | null, keySet: boolean): Promise<AgentAuth> {
  if (!path) return { auth: "unknown", detail: "claude not found" };
  // Without the key, so the result shows the login itself; the key is reported as a warning.
  const { ANTHROPIC_API_KEY: _, ...env } = process.env;
  const r = await run([path, "auth", "status", "--json"], env);
  let j: any;
  try {
    j = JSON.parse(r!.out);
  } catch {
    return { auth: "unknown", detail: firstLine(r?.out ?? "") || "claude auth status failed" };
  }
  if (!j.loggedIn) return { auth: "missing", detail: "not logged in; run `claude auth login` on this host" };
  const sub = j.authMethod === "claude.ai";
  return {
    auth: "ok",
    detail: `${j.authMethod}${j.subscriptionType ? ` (${j.subscriptionType})` : ""}`,
    ...(sub && keySet && { warning: "ANTHROPIC_API_KEY is set; claude will use the API key instead of the subscription" }),
  };
}

async function codexAuth(path: string | null): Promise<AgentAuth> {
  if (!path) return { auth: "unknown", detail: "codex not found" };
  const r = await run([path, "login", "status"]);
  if (!r) return { auth: "unknown", detail: "codex login status failed" };
  const detail = r.out.split("\n").findLast(Boolean) ?? ""; // skips warnings printed before the status
  if (r.code === 0) return { auth: "ok", detail };
  return /not logged in/i.test(r.out) ? { auth: "missing", detail: `${detail}; run \`codex login\` on this host` } : { auth: "unknown", detail };
}

async function hostStatus(s: HostSettings): Promise<HostStatus> {
  const tool = async (name: "git" | "tmux" | "claude" | "codex") => {
    const path = (name === "claude" || name === "codex" ? s.agents?.[name]?.binary : undefined) ?? Bun.which(name);
    if (!path) return null;
    const r = await run([path, name === "tmux" ? "-V" : "--version"]);
    return { path, version: r?.code === 0 ? firstLine(r.out) || null : null };
  };
  const [git, tmux, claude, codex] = await Promise.all([tool("git"), tool("tmux"), tool("claude"), tool("codex")]);
  const keySet = "ANTHROPIC_API_KEY" in { ...process.env, ...s.env, ...s.agents?.claude?.env };
  const [ca, xa] = await Promise.all([claudeAuth(claude?.path ?? null, keySet), codexAuth(codex?.path ?? null)]);
  return { tools: { git, tmux, claude, codex }, agents: { claude: ca, codex: xa } };
}

async function hostInfo(): Promise<HostInfo> {
  const [git, tmux, claude, codex] = await Promise.all(["git", "tmux", "claude", "codex"].map(toolVersion));
  return { version: pkg.version, platform: `${process.platform}-${process.arch}`, tools: { git: git ?? null, tmux: tmux ?? null, claude: claude ?? null, codex: codex ?? null } };
}

// Starts hostd on <home>/hostd.sock. Returns null when another hostd already listens there.
export async function startServer(home: string, factory: (a: AgentKind) => AdapterFactory = (a) => adapters[a]) {
  ensureHome(home);
  const path = join(home, "hostd.sock");
  if (existsSync(path)) {
    const alive = await Bun.connect({ unix: path, socket: { data() {} } }).then(
      (s) => (s.end(), true),
      () => false,
    );
    if (alive) return null;
    unlinkSync(path);
  }

  const conns = new Set<Sock>();
  const flush = (s: Sock) => {
    const d = s.data;
    while (d.out.length) {
      const c = d.out[0]!;
      const n = Math.max(s.write(c), 0);
      d.outBytes -= n;
      if (n < c.length) return void (d.out[0] = c.subarray(n));
      d.out.shift();
    }
  };
  const send = (s: Sock, msg: unknown) => {
    if (!conns.has(s)) return;
    const line = new TextEncoder().encode(JSON.stringify(msg) + "\n");
    s.data.out.push(line);
    s.data.outBytes += line.length;
    flush(s);
    if (s.data.outBytes > limits.outBytes) {
      conns.delete(s);
      s.terminate();
    }
  };

  const db = openDb(home);
  const broadcast = (method: string, params: unknown) => conns.forEach((s) => send(s, { method, params }));
  const settings = createSettings(db, home, (project, trust) => broadcast("trust", { project, trust }), (p) => broadcast("project", p));
  const workspaceNote = (w: unknown) => broadcast("workspace", w);
  const scripts = createScripts(db, settings, {
    workspace: workspaceNote,
    // ponytail: output goes to every client; subscribe per workspace if it gets chatty.
    script: (p) => broadcast("script", p),
    scriptExit: (p) => broadcast("scriptExit", p),
  });
  const sessions = createSessions(db, home, factory, {
    event: (e) => conns.forEach((s) => s.data.subs.has(e.session) && send(s, { method: "event", params: e })),
    session: (x) => conns.forEach((s) => send(s, { method: "session", params: x })),
    removed: (id) => conns.forEach((s) => send(s, { method: "removed", params: { session: id } })),
    project: (p) => conns.forEach((s) => send(s, { method: "project", params: p })),
    projectRemoved: (id) => conns.forEach((s) => send(s, { method: "projectRemoved", params: { project: id } })),
    workspace: workspaceNote,
    workspaceRemoved: (id) => conns.forEach((s) => send(s, { method: "workspaceRemoved", params: { workspace: id } })),
  }, settings, scripts);

  const handlers: { [M in Method]: (p: Params<M>, s: Sock) => Result<M> | Promise<Result<M>> } = {
    "host.info": hostInfo,
    "project.add": sessions.projectAdd,
    "project.list": sessions.projectList,
    "project.remove": sessions.projectRemove,
    "project.setTrust": settings.setTrust,
    "workspace.create": sessions.workspaceCreate,
    "workspace.list": sessions.workspaceList,
    "workspace.remove": sessions.workspaceRemove,
    "workspace.diff": sessions.workspaceDiff,
    "workspace.files": sessions.workspaceFiles,
    "workspace.read": sessions.workspaceRead,
    "workspace.status": sessions.workspaceStatus,
    "session.create": sessions.create,
    "session.import": sessions.import,
    "session.list": sessions.list,
    "session.send": sessions.send,
    "session.interrupt": sessions.interrupt,
    "session.approve": sessions.approve,
    "session.events": (p, s) => {
      const backlog = sessions.events(p);
      s.data.subs.add(p.session); // same tick as the read: no gap, no duplicate
      return backlog;
    },
    "session.diff": sessions.diff,
    "session.release": sessions.release,
    "session.reclaim": sessions.reclaim,
    "session.remove": sessions.remove,
    "host.status": () => hostStatus(settings.get({}).host),
    "settings.get": settings.get,
    "settings.setHost": settings.setHost,
    "settings.setLocal": settings.setLocal,
    "settings.trust": settings.trust,
    "settings.untrust": settings.untrust,
    "secret.set": settings.secretSet,
    "secret.delete": settings.secretDelete,
    "secret.list": settings.secretList,
    "env.resolve": (p) => settings.envResolve(p.workspace),
    "script.run": scripts.run,
    "script.stop": scripts.stop,
    "script.list": scripts.list,
    "script.log": scripts.log,
  };

  function handle(s: Sock, line: string) {
    let req: RpcRequest;
    try {
      req = JSON.parse(line);
    } catch {
      return send(s, { id: 0, error: { code: -32700, message: "parse error" } });
    }
    const fail = (e: unknown) => send(s, { id: req.id, error: { code: -32000, message: (e as Error)?.message ?? String(e) } });
    const h = handlers[req.method as Method] as ((p: unknown, s: Sock) => unknown) | undefined;
    if (!h) return send(s, { id: req.id, error: { code: -32601, message: `unknown method ${req.method}` } });
    try {
      const r = h(req.params ?? {}, s);
      // Sync results go out immediately so no notification can overtake the response.
      if (r instanceof Promise) r.then((result) => send(s, { id: req.id, result }), fail);
      else send(s, { id: req.id, result: r });
    } catch (e) {
      fail(e);
    }
  }

  const listener = Bun.listen<Conn>({
    unix: path,
    socket: {
      open(s) {
        s.data = { dec: new TextDecoder(), buf: "", out: [], outBytes: 0, subs: new Set() };
        conns.add(s);
      },
      data(s, chunk) {
        const lines = (s.data.buf + s.data.dec.decode(chunk, { stream: true })).split("\n");
        s.data.buf = lines.pop()!;
        for (const l of lines) if (l.trim()) handle(s, l);
      },
      drain: flush,
      close(s) {
        conns.delete(s);
      },
    },
  });

  return {
    path,
    async stop() {
      listener.stop(true);
      conns.clear();
      await Promise.all([sessions.stopAll(), scripts.stopAll()]);
      db.close();
      if (existsSync(path)) unlinkSync(path);
    },
  };
}
