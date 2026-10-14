import type { Socket } from "bun";
import { existsSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { adapters } from "../adapters/index.ts";
import { opencodeAuthOf } from "../adapters/opencode.ts";
import { AGENTS, type AdapterFactory, type AgentAuth, type AgentKind, type HostInfo, type HostSettings, type HostStatus, type Method, type Params, type Result, type RpcRequest, type SessionEvent, type Tool, VERSION } from "../protocol.ts";
import { ensureHome, openDb } from "./db.ts";
import { createScripts } from "./scripts.ts";
import { createSessions, listDirs } from "./sessions.ts";
import { type Broadcast, createSettings } from "./settings.ts";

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

async function toolVersion(tool: string, path = tool): Promise<string | null> {
  const r = await run([path, tool === "tmux" ? "-V" : "--version"]);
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

async function opencodeAuth(path: string | null): Promise<AgentAuth> {
  if (!path) return { auth: "unknown", detail: "opencode not found" };
  const r = await run([path, "auth", "list"]);
  return r ? opencodeAuthOf(r.out) : { auth: "unknown", detail: "opencode auth list failed" };
}

const TOOLS: Tool[] = ["git", "tmux", ...AGENTS];

async function hostStatus(s: HostSettings): Promise<HostStatus> {
  const found = await Promise.all(
    TOOLS.map(async (name) => {
      const path = (name === "git" || name === "tmux" ? undefined : s.agents?.[name]?.binary) ?? Bun.which(name);
      return path ? { path, version: await toolVersion(name, path) } : null;
    }),
  );
  const tools = Object.fromEntries(TOOLS.map((t, i) => [t, found[i]!])) as HostStatus["tools"];
  const keySet = "ANTHROPIC_API_KEY" in { ...process.env, ...s.env, ...s.agents?.claude?.env };
  const [claude, codex, opencode] = await Promise.all([
    claudeAuth(tools.claude?.path ?? null, keySet),
    codexAuth(tools.codex?.path ?? null),
    opencodeAuth(tools.opencode?.path ?? null),
  ]);
  return { tools, agents: { claude, codex, opencode } };
}

async function hostInfo(busy: HostInfo["busy"]): Promise<HostInfo> {
  const v = await Promise.all(TOOLS.map((t) => toolVersion(t)));
  return { version: VERSION, platform: `${process.platform}-${process.arch}`, tools: Object.fromEntries(TOOLS.map((t, i) => [t, v[i] ?? null])) as HostInfo["tools"], pid: process.pid, busy };
}

// Starts hostd on <home>/hostd.sock. Returns null when another hostd already listens there.
// onShutdown runs after host.shutdown stopped the server (hostd main exits the process).
export async function startServer(home: string, factory: (a: AgentKind) => AdapterFactory = (a) => adapters[a], onShutdown = () => {}) {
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
  const broadcast: Broadcast = (method, params) => conns.forEach((s) => send(s, { method, params }));
  const settings = createSettings(db, home, broadcast);
  // ponytail: script output goes to every client; subscribe per workspace if it gets chatty.
  const scripts = createScripts(db, settings, broadcast);
  const event = (e: SessionEvent) => conns.forEach((s) => s.data.subs.has(e.session) && send(s, { method: "event", params: e }));
  const sessions = createSessions(db, home, factory, event, broadcast, settings, scripts);

  const busy = () => ({ sessions: sessions.list().filter((s) => s.status === "working" || s.status === "needs-approval").length, scripts: scripts.running() });
  const handlers: { [M in Method]: (p: Params<M>, s: Sock) => Result<M> | Promise<Result<M>> } = {
    "host.info": () => hostInfo(busy()),
    "host.shutdown": (p) => {
      const b = busy();
      if (!p.force && b.sessions + b.scripts) throw new Error(`hostd is busy: ${b.sessions} working sessions, ${b.scripts} running scripts`);
      setTimeout(() => void server.stop().then(onShutdown)); // after the reply is written
      return {};
    },
    "project.add": sessions.projectAdd,
    "project.list": sessions.projectList,
    "fs.list": listDirs,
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

  let stopped: Promise<void> | undefined;
  const server = {
    path,
    // Idempotent: host.shutdown and a signal may both stop it.
    stop: () =>
      (stopped ??= (async () => {
        listener.stop(true);
        // Now, not after stopAll: a successor hostd may bind the path while this one winds down.
        if (existsSync(path)) unlinkSync(path);
        conns.clear();
        await Promise.all([sessions.stopAll(), scripts.stopAll()]);
        db.close();
      })()),
  };
  return server;
}
