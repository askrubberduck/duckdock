// `duckdock serve`: backend for the desktop webview. Runs the same Client as the TUI and exposes it,
// plus PTYs, over one token-guarded WebSocket on 127.0.0.1 (wire.ts). Exits when stdin closes.
import "./env.ts"; // first: fixes PATH before anything spawns
import type { ServerWebSocket, Subprocess } from "bun";
import { tmpdir } from "node:os";
import { posix } from "node:path";
import { createClient, terminalArgv } from "../client/conn.ts";
import { deploy } from "../client/deploy.ts";
import { endLogins, findBrowsers, hostBrowse, hostLogin, loginLog, type Relay } from "../client/hostlogin.ts";
import { INSTALLABLE, installCmd, updateCmd } from "../client/install.ts";
import { addAlias, readHosts, readSshAliases, removeAlias, validAlias } from "../client/hosts.ts";
import { createMockClient, mockTickets } from "../client/mock.ts";
import { moveWorkspace } from "../client/move.ts";
import { normalize, validLoadout } from "../client/models.ts";
import { BROWSER_IDS, BROWSER_PROFILES, draftsFile, DRAFTS, LAST, lastFile, OPEN_LINKS, PREFS, readHostBrowser, readLoadout, readOpenLinks, readShelf, readTrackers, SEEN, seenFile, type SharedState, TRACKERS, watchLoadout, writeLinks, writeLoadout, writeShelf, writeTrackers } from "../client/prefs.ts";
import { exitOf } from "../hostd/proc.ts";
import { type Method, VERSION } from "../protocol.ts";
import { createTickets, patchTrackers, trackersView } from "../tickets.ts";
import { BUSY, type FromServe, type ToServe } from "./wire.ts";

// Editor command template -> argv: whitespace-split words, placeholders replaced inside each word, so a
// path with spaces stays one argument and nothing is ever parsed by a shell.
export function customArgv(template: unknown, vars: Record<"dir" | "file" | "host", string>): string[] {
  if (typeof template !== "string" || !template.trim()) throw new Error("custom editor command is empty");
  return template.trim().split(/\s+/).map((w) => w.replace(/\{(dir|file|host)\}/g, (_, k: keyof typeof vars) => vars[k]));
}

// http(s) URL -> argv for the OS opener (no shell); anything else is refused.
export function urlArgv(url: unknown, platform = process.platform): string[] {
  let u: URL;
  try {
    u = new URL(String(url));
  } catch {
    throw new Error(`invalid URL ${JSON.stringify(url)}`);
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") throw new Error(`refusing to open ${u.protocol} URL`);
  return [platform === "darwin" ? "open" : "xdg-open", u.href];
}

// No Origin = not a browser (Bun, tests); otherwise only our own webview/dev pages.
const ORIGIN = /^(https?:\/\/localhost|http:\/\/127\.0\.0\.1)(:\d+)?$|^tauri:\/\/localhost$|^http:\/\/tauri\.localhost$/;

export async function main() {
  const client = process.env.DUCKDOCK_MOCK ? createMockClient() : createClient(["local", ...readHosts()], { read: () => readTrackers() });
  const tickets = process.env.DUCKDOCK_MOCK ? mockTickets() : createTickets(() => readTrackers());
  const token = Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString("hex");
  const ptys = new Map<number, Subprocess>();
  const relays = new Map<number, Relay>(); // the logins' among them
  let ptyId = 0;
  let ui: ServerWebSocket | null = null;
  const send = (m: FromServe) => void ui?.send(JSON.stringify(m));

  client.on((u) => u.type !== "ptyExit" && send(u.type === "hosts" ? { type: "hosts", hosts: client.hosts() } : u)); // ptyExit: ws.ts's own
  // The loadout file is shared with the TUI: its edits reach the UI; the UI's own writes are not echoed.
  // ponytail: last writer wins. Within one poll (250ms) of a UI write, a TUI write can land unseen by the
  // UI until the next change; a revision number on loadout.set if both ever edit at once.
  let sent = "";
  const linksSent = (...a: unknown[]) => JSON.stringify(a.map((x) => x ?? null));
  const sendLoadout = (force = false) => {
    const loadout = readLoadout(), openLinks = readOpenLinks(), { browser: hostBrowser, profile: browserProfile } = readHostBrowser();
    const s = linksSent(loadout, openLinks, hostBrowser, browserProfile);
    // The browsers installed here, for Settings › General to pick from: looked for again on each send.
    if (force || s !== sent) send({ type: "loadout", loadout, openLinks, hostBrowser, browserProfile, browsers: findBrowsers().map(({ id, name }) => ({ id, name })), version: VERSION, prefsFile: PREFS });
    sent = s;
  };
  // The state shared with the TUI (seen, drafts, last open, groups and pins), likewise; compared key by key, so a UI
  // write leaves another client's change to a different key still sent.
  const seen = seenFile(), drafts = draftsFile(), last = lastFile();
  const readState = (): SharedState => ({ seen: seen.load(), drafts: drafts.load(), last: last.load(), shelf: readShelf() });
  const stateSent: Partial<Record<keyof SharedState, string>> = {};
  const sendState = (force = false) => {
    const s = readState(), ks = Object.keys(s) as (keyof SharedState)[];
    if (force || ks.some((k) => JSON.stringify(s[k] ?? null) !== stateSent[k])) send({ type: "state", ...s });
    for (const k of ks) stateSent[k] = JSON.stringify(s[k] ?? null);
  };
  watchLoadout(() => (sendLoadout(), sendState()));
  for (const f of [SEEN, DRAFTS, LAST]) watchLoadout(() => sendState(), f);
  // trackers.json edited by anyone (another client, by hand): the hosts follow, the tickets are fetched again.
  watchLoadout(() => (tickets.clear(), client.trackersChanged?.()), TRACKERS);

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

  // argv only (no shell). Missing local editor falls back to `open <dir>`; a remote one is an error.
  function openEditor(host: string, dir: string, file: string | undefined, editor: "code" | "zed" | "custom" = "code", template?: string) {
    if (editor !== "code" && editor !== "zed" && editor !== "custom") throw new Error(`unknown editor ${JSON.stringify(editor)}`);
    if (typeof dir !== "string" || !posix.isAbsolute(dir)) throw new Error("dir must be an absolute path");
    const path = file ? posix.join(dir, file) : dir;
    if (file && !path.startsWith(posix.join(dir, "/"))) throw new Error(`file escapes dir: ${file}`);
    if (host !== "local") alias(host);
    let argv: string[];
    if (editor === "custom") {
      argv = customArgv(template, { dir, file: path, host });
      if (!process.env.DUCKDOCK_MOCK) Bun.spawn(argv, { stdio: ["ignore", "ignore", "ignore"], env: process.env }).unref();
      return { argv, fallback: false };
    }
    if (host === "local") argv = editor === "code" ? ["code", dir, ...(file ? ["-g", path] : [])] : ["zed", path];
    else {
      argv = editor === "code" ? ["code", "--remote", `ssh-remote+${host}`, dir, ...(file ? ["-g", path] : [])] : ["zed", `ssh://${host}${path}`];
    }
    let fallback = false;
    if (!Bun.which(editor, { PATH: process.env.PATH ?? "" })) {
      if (host !== "local" || process.platform !== "darwin") throw new Error(`${editor} not found on PATH`);
      argv = ["open", dir];
      fallback = true;
    }
    if (!process.env.DUCKDOCK_MOCK) Bun.spawn(argv, { stdio: ["ignore", "ignore", "ignore"], env: process.env }).unref(); // mock paths don't exist
    return { argv, fallback };
  }

  async function handle(m: Extract<ToServe, { id: number }>): Promise<unknown> {
    switch (m.op) {
      case "call":
        known(m.host);
        return client.call(m.host, m.method as Method, m.params as never);
      case "host.add":
        alias(m.alias);
        await deploy(m.alias, (text) => send({ type: "log", text }));
        if (!process.env.DUCKDOCK_MOCK) addAlias(m.alias); // mock hosts never reach the user's hosts file
        await client.addHost(m.alias);
        return {};
      case "workspace.move":
        known(m.from);
        known(m.to);
        return moveWorkspace((h, method, p) => client.call(h, method, p), m.from, m.to,
          { workspace: m.workspace, project: m.project, chats: m.chats, onDiverged: m.onDiverged }, (text) => send({ type: "log", text }));
      case "ssh.aliases":
        return (process.env.DUCKDOCK_MOCK ? ["devbox", "gpu-box", "staging.example.com"] : readSshAliases()).filter((a) => !client.hosts().some((h) => h.name === a));
      case "host.reconnect":
        known(m.alias);
        await client.addHost(m.alias);
        return {};
      case "host.rm":
        alias(m.alias);
        if (!process.env.DUCKDOCK_MOCK) removeAlias(m.alias);
        await client.removeHost(m.alias);
        return {};
      case "pty.open": {
        known(m.host);
        const id = ++ptyId;
        const eof = Promise.withResolvers<void>();
        // mock: never ssh or tmux (mock hosts and paths aren't real). Agent logins, installs and updates print and exit (codex
        // fails; a login asks to open a page first, as its CLI would through the shims), `tmux new` is a plain shell in
        // a temp dir, other tmux commands report "no session".
        const mock = !!process.env.DUCKDOCK_MOCK;
        const out = (b: Uint8Array) => ptys.has(id) && send({ type: "pty.data", pty: id, data: Buffer.from(b).toString("base64") });
        // The UI asks how to open a login's URL, and answers with url.open.
        const relay = m.relay ? hostLogin(m.host, m.argv, out, undefined, mock ? undefined : loginLog, (url) => send({ type: "openAsk", host: m.host, pty: id, url })) : null;
        if (relay) relays.set(id, relay);
        const argv = !mock ? (relay ? relay.argv : terminalArgv(m.host, m.argv))
          : m.argv.includes("login") || INSTALLABLE.some((x) => [installCmd(x), updateCmd(x), updateCmd(x, { by: "brew", pkg: "", cask: false }), updateCmd(x, { by: "npm", pkg: "" })].some((a) => m.argv[0] === "sh" && a?.[2] === m.argv[2])) // the script; a package is an argument
            ? ["sh", "-c", `echo "[mock] $0 $*"; ${relay ? "sleep 1; printf '\\033]1337;DuckdockOpen=https://example.com/login/mock\\007'; " : ""}sleep 3; exit ${m.argv[0] === "codex" ? 1 : 0}`, ...m.argv]
            : m.argv[0] === "tmux"
              ? m.argv[1] === "new" ? ["sh", "-c", 'echo "[mock] $0 $*"; exec sh', ...m.argv] : ["sh", "-c", "exit 1"]
              : m.argv;
        const p = Bun.spawn(argv, {
          cwd: mock ? tmpdir() : undefined,
          env: { ...process.env, TERM: "xterm-256color" },
          terminal: {
            cols: m.cols,
            rows: m.rows,
            data: (_, b) => (relay ? relay.data(b) : out(b)),
            exit: () => eof.resolve(),
          },
        });
        ptys.set(id, p);
        relay?.attach(() => kill(p));
        void exitOf(p).then(async (code) => {
          await Promise.race([eof.promise, Bun.sleep(500)]); // flush output; a background job may hold the pty open
          if (relay) await relay.close();
          relays.delete(id);
          if (ptys.delete(id)) send({ type: "pty.exit", pty: id, code: code ?? -1 }); // -1: exit event lost
        });
        return { pty: id };
      }
      case "editor.open":
        known(m.host);
        return openEditor(m.host, m.dir, m.file, m.editor, m.template);
      case "loadout.set":
        if (!validLoadout(m.loadout)) throw new Error("invalid loadout");
        if (m.ifAbsent && readLoadout() !== undefined) {
          sendLoadout(true); // someone seeded first: the UI takes theirs
          return { written: false };
        }
        writeLoadout(m.loadout);
        sent = linksSent(normalize(m.loadout), readOpenLinks(), readHostBrowser().browser, readHostBrowser().profile);
        return { written: true };
      case "state.set": {
        const cur = readState(), mine = (k: keyof SharedState) => m[k] !== undefined && !(m.ifAbsent && cur[k] !== undefined);
        if (m.seen !== undefined && !Object.values(m.seen).every((n) => typeof n === "number")) throw new Error("invalid seen");
        if (m.drafts !== undefined && !Object.values(m.drafts).every((v) => typeof v === "string")) throw new Error("invalid drafts");
        if (m.shelf !== undefined && !(Array.isArray(m.shelf.groups) && Array.isArray(m.shelf.pins))) throw new Error("invalid shelf");
        // What the UI has now is not sent back; a file that ends up otherwise (a higher seq from the TUI) is.
        if (mine("seen")) (seen.save(m.seen!), (stateSent.seen = JSON.stringify(m.seen)));
        if (mine("drafts")) (drafts.patch(m.drafts!), (stateSent.drafts = JSON.stringify(drafts.load())));
        if (mine("last")) (last.save(m.last!), (stateSent.last = JSON.stringify(m.last)));
        if (mine("shelf")) (writeShelf(m.shelf!), (stateSent.shelf = JSON.stringify(m.shelf)));
        sendState(m.ifAbsent && (Object.keys(cur) as (keyof SharedState)[]).some((k) => m[k] !== undefined && !mine(k))); // someone seeded first: the UI takes theirs
        return {};
      }
      case "links.set":
        if (m.openLinks !== undefined && !OPEN_LINKS.includes(m.openLinks)) throw new Error("invalid openLinks");
        if (m.browserProfile !== undefined && !BROWSER_PROFILES.includes(m.browserProfile)) throw new Error("invalid browserProfile");
        if (m.hostBrowser !== undefined && !BROWSER_IDS.includes(m.hostBrowser)) throw new Error("invalid hostBrowser");
        writeLinks({ openLinks: m.openLinks, hostBrowser: m.hostBrowser, browserProfile: m.browserProfile });
        sendLoadout();
        return {};
      case "trackers.get":
        return trackersView(readTrackers());
      case "trackers.set": {
        const c = patchTrackers(readTrackers(), m.patch ?? {});
        writeTrackers(c);
        tickets.clear();
        client.trackersChanged?.();
        return trackersView(c);
      }
      case "trackers.test":
        if (m.tracker !== "linear" && m.tracker !== "jira") throw new Error("tracker must be linear or jira");
        return tickets.test(m.tracker);
      case "tickets.list":
        return tickets.list(m.origin, m.q, m.refresh);
      case "ticket.view":
        if (typeof m.key !== "string") throw new Error("key must be a string");
        return tickets.view(m.key, m.origin, m.refresh);
      case "url.open": {
        const argv = urlArgv(m.url);
        if (m.pty !== undefined) {
          const r = relays.get(m.pty);
          if (!r) throw new Error("the login has ended");
          if (!process.env.DUCKDOCK_MOCK) await r.open(argv[1]!);
          return { argv: [] };
        }
        if (m.host !== undefined && m.host !== "local") {
          known(m.host);
          if (!process.env.DUCKDOCK_MOCK) await hostBrowse(m.host, argv[1]!, undefined, loginLog);
          return { argv: [] };
        }
        if (!process.env.DUCKDOCK_MOCK) Bun.spawn(argv, { stdio: ["ignore", "ignore", "ignore"], env: process.env }).unref();
        return { argv };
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
      maxPayloadLength: 32 << 20, // session.send with MAX_IMAGES images of MAX_IMAGE_BYTES: ~27 MB of base64 (Bun's default is 16 MB)
      open(ws) {
        // One UI at a time, and the first keeps it: kicking the old one made two windows take turns forever.
        // A socket already closing (a reload) gives way.
        if (ui?.readyState === 1) return ws.close(BUSY.code, BUSY.reason);
        closePtys();
        ui = ws;
        sendState(true); // before hosts: the app's store starts with the seen seqs (app/shared.ts)
        send({ type: "hosts", hosts: client.hosts() });
        sendLoadout(true);
        // The client's projects date from its connect; a reload re-lists them so hostd re-reads each
        // project file and notifies any trust color that changed since.
        for (const h of client.hosts()) if (h.connected) client.call(h.name, "project.list", {}).catch(() => {});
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
        if (!m || typeof m !== "object") return;
        if (!("id" in m)) {
          const t = ptys.get(m.pty);
          if (m.op === "pty.input") typeof m.data === "string" && t?.terminal?.write(m.data);
          else if (m.op === "pty.resize") Number.isInteger(m.cols) && Number.isInteger(m.rows) && m.cols > 0 && m.rows > 0 && t?.terminal?.resize(m.cols, m.rows);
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
    await endLogins(); // their browsers would outlive serve
    await Promise.all([...client.hosts()].map((h) => client.removeHost(h.name))); // kills ssh bridges; hostd/tmux stay
    server.stop(true);
    process.exit(0);
  };
  process.on("SIGTERM", shutdown);
  console.log(JSON.stringify({ port: server.port, token }));
  for await (const _ of Bun.stdin.stream());
  await shutdown();
}
