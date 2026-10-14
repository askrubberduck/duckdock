// Real Client: one NDJSON connection per host (local socket, or ssh running `hostd --bridge`).
// Owns reconnects: tracks subscribed sessions + last seq and replays events(since) after a drop.
import pkg from "../../package.json";
import { connectHostd } from "../hostd/bridge.ts";
import type { Method, Params, Project, Result, RpcMessage, Session, SessionEvent, Workspace } from "../protocol.ts";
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
  (async () => {
    const dec = new TextDecoder();
    for await (const c of p.stdout) onData(dec.decode(c, { stream: true }));
    onClose();
  })();
  return {
    write: (l) => (p.stdin.write(l), void p.stdin.flush()),
    close: () => p.kill(),
  };
}

const quote = (a: string) => `'${a.replaceAll("'", `'\\''`)}'`;
// argv that runs `argv` on host with a terminal attached (TUI interactive(), serve PTYs).
export const terminalArgv = (host: string, argv: string[]) => (host === "local" ? argv : [...ssh(), "-t", host, argv.map(quote).join(" ")]);

export function createClient(names: string[]): Client {
  const listeners = new Set<(u: ClientUpdate) => void>();
  const emit = (u: ClientUpdate) => listeners.forEach((fn) => fn(u));

  const host = (name: string) => {
    let removed = false;
    const state: HostState = { name, connected: false, projects: [], workspaces: [], sessions: [] };
    let t: Transport | null = null;
    let id = 0;
    let delay = 1000;
    let deployed = false;
    const pending = new Map<number, { res: (r: any) => void; rej: (e: Error) => void }>();
    const subs = new Map<string, number>(); // session -> last seq delivered

    const rpc = (method: string, params: unknown) =>
      new Promise<any>((res, rej) => {
        if (!t) return rej(new Error(`${name} is disconnected`));
        pending.set(++id, { res, rej });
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
      const lines = (buf + chunk).split("\n");
      buf = lines.pop()!;
      for (const l of lines) {
        if (!l.trim()) continue;
        const m = JSON.parse(l) as RpcMessage;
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
        } else if (m.method === "script" || m.method === "scriptExit") {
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
      setTimeout(connect, delay);
      delay = Math.min(Math.max(delay * 2, 1000), 30000);
    };

    async function connect() {
      let closed = false;
      try {
        t = await open(name, onData, () => {
          closed = true;
          onClose();
        });
        if (removed) return t.close();
        const info = await rpc("host.info", {});
        if (info.version !== pkg.version && name !== "local") {
          // ponytail: a stale local hostd is not replaced; restart it by hand after upgrading.
          if (deployed) throw new Error(`${name}: still version ${info.version} after deploy`);
          deployed = true;
          await deploy(name, () => {}); // kills the old hostd
          delay = 0;
          if (!closed) t?.close(); // -> onClose -> reconnect
          return;
        }
        [state.projects, state.workspaces, state.sessions] = await Promise.all([
          rpc("project.list", {}), rpc("workspace.list", {}), rpc("session.list", {}),
        ]);
        for (const s of subs.keys()) if (!state.sessions.some((x) => x.id === s)) subs.delete(s);
        await Promise.all([...subs].map(([session, since]) => rpc("session.events", { session, since }).then((evs) => evs.forEach(deliver))));
        state.connected = true;
        delay = 1000;
        deployed = false;
        emit({ type: "hosts" });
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
        if (method !== "session.events") return rpc(method, params);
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
      return Bun.spawn(terminalArgv(host, argv), { stdin: "inherit", stdout: "inherit", stderr: "inherit" }).exited;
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
