// Real Client: one NDJSON connection per host (local socket, or ssh running `hostd --bridge`).
// Owns reconnects: tracks subscribed sessions + last seq and replays events(since) after a drop.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { connectHostd } from "../hostd/bridge.ts";
import { duckdockHome } from "../hostd/db.ts";
import { exitOf, runFile } from "../hostd/proc.ts";
import { type HostInfo, type Method, type Params, type Project, type Result, type RpcMessage, type Session, type SessionEvent, type Workspace, VERSION } from "../protocol.ts";
import { deploy, REMOTE_BIN, ssh } from "./deploy.ts";
import type { Client, ClientUpdate, HostState } from "./types.ts";

interface Transport {
  write(line: string): void;
  close(): void;
}

async function open(host: string, onData: (s: string) => void, onClose: () => void): Promise<Transport> {
  if (host === "local") {
    const s = await connectHostd();
    s.setEncoding("utf8");
    s.on("data", onData);
    s.on("close", onClose);
    return { write: (l) => void s.write(l), close: () => s.destroy() };
  }
  const p = Bun.spawn(
    [...ssh(), "-o", "ServerAliveInterval=15", "-o", "ServerAliveCountMax=2", host, REMOTE_BIN, "hostd", "--bridge"],
    // ponytail: ssh stderr dropped (it would garble the TUI); surface it if hosts fail mysteriously.
    { stdin: "pipe", stdout: "pipe", stderr: "ignore" },
  );
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    onClose();
  };
  (async () => {
    const dec = new TextDecoder();
    for await (const c of p.stdout) onData(dec.decode(c, { stream: true }));
    close();
  })();
  void exitOf(p).then(() => Bun.sleep(1000)).then(close); // ssh gone with its stdout EOF lost
  return {
    write: (l) => (p.stdin.write(l), void p.stdin.flush()),
    close: () => p.kill(),
  };
}

const quote = (a: string) => `'${a.replaceAll("'", `'\\''`)}'`;
// argv that runs `argv` on host with a terminal attached (TUI interactive(), serve PTYs).
export const terminalArgv = (host: string, argv: string[]) => (host === "local" ? argv : [...ssh(), "-t", host, argv.map(quote).join(" ")]);

const built = (v: string) => Number(/\+(\d+)\./.exec(v)?.[1] ?? 0); // 0: unstamped ("+dev"), or predates build times
// What a client at `self` does about a hostd at `version` (unless it's busy): nothing, replace it,
// or leave it alone as newer than the client. Only older builds are replaced, so two clients (app,
// CLI, or from source, which main.ts stamps too) never take turns replacing one hostd.
export function verdict(version: string, self = VERSION): "ok" | "restart" | "newer" {
  if (version === self) return "ok";
  return built(version) < built(self) ? "restart" : "newer";
}

const alive = (pid: number) => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};

export function createClient(names: string[]): Client {
  const listeners = new Set<(u: ClientUpdate) => void>();
  const emit = (u: ClientUpdate) => listeners.forEach((fn) => fn(u));

  const host = (name: string) => {
    let removed = false;
    const state: HostState = { name, connected: false, projects: [], workspaces: [], sessions: [] };
    let t: Transport | null = null;
    let id = 0;
    let delay = 1000;
    let upAt = 0; // when it last came up; a connection that drops sooner keeps the backoff growing
    let timer: ReturnType<typeof setTimeout> | undefined; // the pending reconnect
    let skip = false; // a bad line closed this connection: ignore the rest of its data
    let warned = false; // the bad-line notice, once per host
    let info: HostInfo | null = null;
    let replaced = false; // replaced since the last connect at VERSION: don't again (stale dist on a remote)
    let deployed = false; // this build uploaded since then: a retried replace (busy at shutdown) doesn't upload again
    let stopping: Promise<void> | null = null; // the replaced local hostd, until its process is gone
    const pending = new Map<number, { res: (r: any) => void; rej: (e: Error) => void }>();
    const subs = new Map<string, number>(); // session -> last seq delivered

    // apply: run on the reply as it is read, in order with the notifications around it.
    const rpc = (method: string, params: unknown, apply?: (r: any) => void) =>
      new Promise<any>((res, rej) => {
        if (!t) return rej(new Error(`${name} is disconnected`));
        pending.set(++id, { res: apply ? (r) => (apply(r), res(r)) : res, rej });
        t.write(JSON.stringify({ id, method, params }) + "\n");
      });

    const deliver = (e: SessionEvent) => {
      const last = subs.get(e.session);
      if (last === undefined || e.seq <= last) return;
      subs.set(e.session, e.seq);
      emit({ type: "event", host: name, event: e });
    };

    let buf = "";
    const onData = (chunk: string) => {
      if (skip) return;
      if (!chunk.includes("\n")) return void (buf += chunk); // a big line (session.image) comes in many chunks: split once
      const lines = (buf + chunk).split("\n");
      buf = lines.pop()!;
      for (const l of lines) {
        if (!l.trim()) continue;
        let m: RpcMessage;
        try {
          m = JSON.parse(l);
          if (!m || typeof m !== "object") throw new Error("not an object");
        } catch {
          // Not hostd talking (a shell banner over ssh, a cut line): drop this connection, not the process.
          if (!warned) emit({ type: "notice", host: name, workspace: "", text: `✕ ${name}: unreadable reply from hostd (${l.slice(0, 80)}); reconnecting` });
          warned = true;
          skip = true;
          buf = "";
          t?.close(); // -> onClose -> retry with backoff
          return;
        }
        if ("id" in m) {
          const p = pending.get(m.id);
          pending.delete(m.id);
          if ("error" in m && m.error) p?.rej(new Error(m.error.message));
          else p?.res("result" in m ? m.result : undefined);
        } else if (m.method === "event") deliver(m.params as SessionEvent);
        else if (m.method === "session") {
          const s = m.params as Session;
          const i = state.sessions.findIndex((x) => x.id === s.id);
          if (i < 0) state.sessions.push(s);
          else state.sessions[i] = s;
          emit({ type: "hosts" });
        } else if (m.method === "removed") {
          const { session } = m.params as { session: string };
          state.sessions = state.sessions.filter((x) => x.id !== session);
          subs.delete(session);
          emit({ type: "hosts" });
        } else if (m.method === "project") {
          const p = m.params as Project;
          const i = state.projects.findIndex((x) => x.id === p.id);
          if (i < 0) state.projects.push(p);
          else state.projects[i] = p;
          emit({ type: "hosts" });
        } else if (m.method === "projectRemoved") {
          const { project } = m.params as { project: string };
          state.projects = state.projects.filter((x) => x.id !== project);
          emit({ type: "hosts" });
        } else if (m.method === "workspace") {
          const w = m.params as Workspace;
          state.workspaces = [...state.workspaces.filter((x) => x.id !== w.id), w];
          emit({ type: "hosts" });
        } else if (m.method === "script" || m.method === "scriptExit" || m.method === "usage" || m.method === "notice") {
          emit({ type: m.method, host: name, ...(m.params as any) });
        } else if (m.method === "workspaceRemoved") {
          const { workspace } = m.params as { workspace: string };
          state.workspaces = state.workspaces.filter((x) => x.id !== workspace);
          emit({ type: "hosts" });
        }
      }
    };

    const onClose = () => {
      t = null;
      buf = "";
      skip = false;
      if (delay && upAt && Date.now() - upAt > 10_000) delay = 1000; // 0: replace() wants it back at once
      upAt = 0;
      for (const p of pending.values()) p.rej(new Error(`${name} is disconnected`));
      pending.clear();
      if (state.connected) {
        state.connected = false;
        emit({ type: "hosts" });
      }
      retry();
    };
    const retry = () => {
      if (removed) return;
      clearTimeout(timer);
      timer = setTimeout(connect, delay);
      delay = Math.min(Math.max(delay * 2, 1000), 30000);
    };

    // Older hostds report no busy: count from their lists.
    const isBusy = async () => {
      const b = info?.busy;
      if (b) return b.sessions + b.scripts > 0;
      if (state.sessions.some((s) => s.status === "working" || s.status === "needs-approval")) return true;
      const runs: Result<"script.list">[] = await Promise.all(state.workspaces.map((w) => rpc("script.list", { workspace: w.id })));
      return runs.some((r) => r.run.some((x) => x.running));
    };

    // Stops hostd (remote: deploys this build first) and lets the reconnect start the new one.
    // hostds with host.shutdown recheck busy themselves; older ones are stopped by pid (pidfile).
    const replace = async (force: boolean) => {
      const legacy = !info?.pid;
      if (legacy && !force && (await isBusy())) throw new Error("hostd is busy");
      if (name !== "local") {
        if (!deployed) await deploy(name, (text) => emit({ type: "notice", host: name, workspace: "", text }), legacy);
        deployed = true;
        if (!legacy) await rpc("host.shutdown", { force });
      } else {
        const pid = info?.pid ?? Number(readFileSync(join(duckdockHome(), "hostd.pid"), "utf8"));
        if (!legacy) await rpc("host.shutdown", { force });
        else {
          // A binary renamed (or a checkout dir) without "duckdock" in it fails the ps match; the process
          // listening on hostd.sock is hostd whatever its name.
          const [ps, lsof] = await Promise.all([
            runFile(["ps", "-p", String(pid), "-o", "command="], {}),
            runFile(["lsof", "-t", join(duckdockHome(), "hostd.sock")], { timeoutMs: 10_000 }),
          ]);
          const cmd = ps.stdout.trim();
          if (!/duckdock.*\shostd$/.test(cmd) && !lsof.stdout.split("\n").includes(String(pid))) throw new Error(`hostd.pid ${pid} is not a duckdock hostd (${cmd || "no such process"}); restart hostd by hand`);
          process.kill(pid, "SIGTERM"); // what host.shutdown does
        }
        // Older hostds unlink the socket only on exit, which would take down a successor's.
        stopping = (async () => {
          for (let i = 0; i < 100 && alive(pid); i++) await Bun.sleep(100);
          stopping = null;
        })();
      }
      replaced = true;
      delay = 0;
      t?.close(); // -> onClose -> reconnect
    };
    let reconnected: (() => void) | null = null;

    async function connect() {
      if (removed) return;
      let closed = false;
      try {
        await stopping;
        t = await open(name, onData, () => {
          closed = true;
          onClose();
        });
        if (removed) return t.close();
        info = await rpc("host.info", {});
        // Each list lands as its reply is read: a notification read after it is newer and must not be overwritten.
        await Promise.all([
          rpc("project.list", {}, (r) => (state.projects = r)),
          rpc("workspace.list", {}, (r) => (state.workspaces = r)),
          rpc("session.list", {}, (r) => (state.sessions = r)),
        ]);
        const v = verdict(info!.version);
        state.outdated = v === "ok" ? undefined : v === "newer" ? "client" : "hostd";
        if (v === "ok") replaced = deployed = false;
        for (const s of subs.keys()) if (!state.sessions.some((x) => x.id === s)) subs.delete(s);
        await Promise.all([...subs].map(([session, since]) => rpc("session.events", { session, since }).then((evs) => evs.forEach(deliver))));
        state.connected = true;
        upAt = Date.now();
        emit({ type: "hosts" });
        reconnected?.();
        // After connecting: the host stays usable while a remote upload runs. A failed replace (busy meanwhile,
        // deploy error) leaves it flagged; tried again on the next connect. Remotes only from a compiled client: one
        // from source would push whatever dist holds, every launch.
        if (v === "restart" && !replaced && (name === "local" || Bun.main.includes("$bunfs"))) {
          void isBusy().then((busy) => (busy ? undefined : replace(false)))
            .catch((e: Error) => emit({ type: "notice", host: name, workspace: "", text: `${name}: hostd not replaced yet: ${e.message}` }));
        }
      } catch {
        if (closed) return; // onClose already scheduled the retry
        if (t) return t.close(); // -> onClose
        retry();
      }
    }
    void connect();

    return {
      state,
      async call(method: string, params: any) {
        if (!state.connected) throw new Error(`${name} is disconnected`);
        // Also replaces hostds that predate host.shutdown (and remote binaries). Resolves once
        // reconnected to the new hostd.
        if (method === "host.shutdown") {
          const old = info!.version;
          deployed = false; // asked for: upload whatever this build ships now
          await replace(!!params.force); // the reconnect starts on a timer: after the next line
          let timer: Timer | undefined;
          await new Promise<void>((res, rej) => {
            reconnected = res;
            timer = setTimeout(() => rej(new Error(`${name}: hostd did not come back`)), 30000);
          }).finally(() => ((reconnected = null), clearTimeout(timer)));
          if (info!.version === old) throw new Error(name === "local" ? `hostd is still ${old}` : `deploy didn't change the version (${old}); is dist outdated?`);
          return {};
        }
        if (method !== "session.events" || params.before != null) return rpc(method, params); // an older page: no subscription
        const known = subs.has(params.session);
        subs.set(params.session, Math.max(subs.get(params.session) ?? 0, params.since));
        const evs: SessionEvent[] = await rpc(method, params).catch((e) => {
          if (!known) subs.delete(params.session);
          throw e;
        });
        subs.set(params.session, Math.max(subs.get(params.session) ?? 0, evs.at(-1)?.seq ?? 0));
        return evs;
      },
      stop() {
        removed = true;
        clearTimeout(timer);
        t?.close();
      },
    };
  };
  const hosts = names.map(host);
  const byName = (h: string) => {
    const x = hosts.find((x) => x.state.name === h);
    if (!x) throw new Error(`unknown host ${h}`);
    return x;
  };

  return {
    hosts: () => hosts.map((h) => h.state),
    on(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    call: <M extends Method>(host: string, method: M, params: Params<M>) => byName(host).call(method, params) as Promise<Result<M>>,
    async interactive(host, argv) {
      return (await exitOf(Bun.spawn(terminalArgv(host, argv), { stdin: "inherit", stdout: "inherit", stderr: "inherit" }))) ?? -1; // -1: exit event lost
    },
    async addHost(name) {
      if (hosts.some((x) => x.state.name === name)) return;
      hosts.push(host(name));
      emit({ type: "hosts" });
    },
    async removeHost(name) {
      const i = hosts.findIndex((x) => x.state.name === name);
      if (i < 0) return;
      hosts.splice(i, 1)[0]!.stop();
      emit({ type: "hosts" });
    },
  };
}
