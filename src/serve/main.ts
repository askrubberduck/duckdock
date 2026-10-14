// `duckdock serve`: backend for the desktop webview. Runs the same Client as the TUI and exposes it,
// plus PTYs, over one token-guarded WebSocket on 127.0.0.1 (wire.ts). Exits when stdin closes.
import "./env.ts"; // first: fixes PATH before anything spawns
import type { ServerWebSocket, Subprocess } from "bun";
import { createClient, terminalArgv } from "../client/conn.ts";
import { deploy } from "../client/deploy.ts";
import { addAlias, readHosts, removeAlias, validAlias } from "../client/hosts.ts";
import { createMockClient } from "../client/mock.ts";
import type { Method } from "../protocol.ts";
import type { FromServe, ToServe } from "./wire.ts";

// No Origin = not a browser (Bun, tests); otherwise only our own webview/dev pages.
const ORIGIN = /^(https?:\/\/localhost|http:\/\/127\.0\.0\.1)(:\d+)?$|^tauri:\/\/localhost$|^http:\/\/tauri\.localhost$/;

export async function main() {
  const client = process.env.DUCKDOCK_MOCK ? createMockClient() : createClient(["local", ...readHosts()]);
  const token = Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString("hex");
  const ptys = new Map<number, Subprocess>();
  let ptyId = 0;
  let ui: ServerWebSocket | null = null;
  const send = (m: FromServe) => void ui?.send(JSON.stringify(m));

  client.on((u) => send(u.type === "hosts" ? { type: "hosts", hosts: client.hosts() } : u));

  const kill = (p: Subprocess) => {
    p.terminal?.close(); // SIGHUP to the pty's foreground group
    try {
      process.kill(-p.pid, "SIGTERM"); // its own session: the whole group
    } catch {}
  };
  const closePtys = () => {
    ptys.forEach(kill);
    ptys.clear();
  };
  const known = (host: string) => {
    if (!client.hosts().some((h) => h.name === host)) throw new Error(`unknown host ${host}`);
  };
  const alias = (a: string) => {
    if (!validAlias(a)) throw new Error(`invalid host alias ${JSON.stringify(a)}`);
  };

  async function handle(m: Extract<ToServe, { id: number }>): Promise<unknown> {
    switch (m.op) {
      case "call":
        known(m.host);
        return client.call(m.host, m.method as Method, m.params as never);
      case "host.add":
        alias(m.alias);
        await deploy(m.alias, (text) => send({ type: "log", text }));
        addAlias(m.alias);
        await client.addHost(m.alias);
        return {};
      case "host.rm":
        alias(m.alias);
        removeAlias(m.alias);
        await client.removeHost(m.alias);
        return {};
      case "pty.open": {
        known(m.host);
        const id = ++ptyId;
        const eof = Promise.withResolvers<void>();
        const p = Bun.spawn(terminalArgv(m.host, m.argv), {
          env: { ...process.env, TERM: "xterm-256color" },
          terminal: {
            cols: m.cols,
            rows: m.rows,
            data: (_, b) => ptys.has(id) && send({ type: "pty.data", pty: id, data: Buffer.from(b).toString("base64") }),
            exit: () => eof.resolve(),
          },
        });
        ptys.set(id, p);
        void p.exited.then(async (code) => {
          await Promise.race([eof.promise, Bun.sleep(500)]); // flush output; a background job may hold the pty open
          if (ptys.delete(id)) send({ type: "pty.exit", pty: id, code });
        });
        return { pty: id };
      }
    }
  }

  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req, srv) {
      const origin = req.headers.get("origin");
      const ok = new URL(req.url).searchParams.get("token") === token && (!origin || ORIGIN.test(origin));
      return ok && srv.upgrade(req, { data: undefined }) ? undefined : new Response("forbidden", { status: 403 });
    },
    websocket: {
      open(ws) {
        ui?.close(); // one UI at a time; its PTYs go with it
        closePtys();
        ui = ws;
        send({ type: "hosts", hosts: client.hosts() });
      },
      close(ws) {
        if (ws !== ui) return;
        ui = null;
        closePtys();
      },
      async message(ws, raw) {
        if (ws !== ui) return;
        let m: ToServe;
        try {
          m = JSON.parse(String(raw));
        } catch {
          return;
        }
        if (!("id" in m)) {
          const t = ptys.get(m.pty);
          if (m.op === "pty.input") t?.terminal?.write(m.data);
          else if (m.op === "pty.resize") t?.terminal?.resize(m.cols, m.rows);
          else if (t) kill(t);
          return;
        }
        const r: FromServe = await handle(m).then((result) => ({ id: m.id, result }), (e) => ({ id: m.id, error: String(e?.message ?? e) }));
        ws.send(JSON.stringify(r));
      },
    },
  });

  const shutdown = async () => {
    ui = null; // removing hosts below must not reach the UI as an empty host list
    closePtys();
    await Promise.all([...client.hosts()].map((h) => client.removeHost(h.name))); // kills ssh bridges; hostd/tmux stay
    server.stop(true);
    process.exit(0);
  };
  process.on("SIGTERM", shutdown);
  console.log(JSON.stringify({ port: server.port, token }));
  for await (const _ of Bun.stdin.stream());
  await shutdown();
}
