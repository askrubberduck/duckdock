// `duckdock serve --remote`: the web app for paired devices (a phone) over the tailnet. Started by launchd as the user
// (remote-cli.ts's LaunchAgent: hostd/peer.ts sees the user, not one of its own), listening on 127.0.0.1 only, on
// the prefs' port, fronted by `tailscale serve` (TLS, tailnet members only, Tailscale-User-Login set by it).
// A socket needs both that login, as recorded when the device paired, and the device's token (devices.ts), from the
// one page origin; then it may do REMOTE_OPS / REMOTE_METHODS only. A socket per device; a revoked one is closed.
// Intended: a phone may accept, merge and sign off a release (factory.accept, pr.merge, factory.release_signoff), never
// change the factory's rules: settings.get only, no settings.set*, settings.trust or devices.*.
// Trust limits, accepted (docs/remote.md): on this machine Tailscale-User-Login and Origin prove nothing, since any
// local process can reach 127.0.0.1 and send both. A process of this user, an agent included, can write remote.db
// (devices.ts) and act as a paired device: the same limit hostd/peer.ts admits. Another local user can likewise burn
// the one pairing attempt, and GET /pair tells them whether a login is the owner's.
import "./env.ts"; // first: fixes PATH before anything spawns
import type { ServerWebSocket } from "bun";
import { gunzipSync } from "node:zlib";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { createClient } from "../client/conn.ts";
import { readHosts } from "../client/hosts.ts";
import { createMockClient, mockTickets } from "../client/mock.ts";
import {
  BROWSER_IDS,
  BROWSER_PROFILES,
  OPEN_LINKS,
  PREFS,
  readHostBrowser,
  readLabs,
  readLoadout,
  readOpenLinks,
  readRemote,
  readTrackers,
  TRACKERS,
  watchLoadout,
  writeLinks,
  writeTrackers,
} from "../client/prefs.ts";
import { findBrowsers } from "../client/hostlogin.ts";
import { busy, openState, type Snapshot } from "../client/state.ts";
import { delta, validOps } from "../client/journal.ts";
import { type AgentKind, type Method, REMOTE_METHODS, VERSION } from "../protocol.ts";
import { createTickets, patchTrackers, ticketAct, trackersView, type TrackersPatch } from "../tickets.ts";
import { node, openDevices, proxies, tailscale, whyNotServed } from "./devices.ts";
import { needsOf, PUSH_HOSTS, pusher, sendPush, SW, vapidKeys } from "./push.ts";
import { BUILT, nodeWhy } from "./remote-cli.ts";
import { nodeState, sock, startNode, tailscaledFor } from "./tsnode.ts";
import { type FromServe, PROTOCOL, refusal, REMOTE_OPS, REVOKED, type ToServe } from "./wire.ts";
import icon180 from "../../assets/icon-180.png" with { type: "file" };
import icon192 from "../../assets/icon-192.png" with { type: "file" };
import icon512 from "../../assets/icon-512.png" with { type: "file" };

const REPLACED = { code: 4002, reason: "this device connected again" };
// The app's own session.create keys; no env. options: outputStyle only (claude's `agent` picks a definition that can
// carry its own permissionMode).
const CREATE_KEYS = [
  "workspace",
  "agent",
  "permission",
  "prompt",
  "images",
  "model",
  "effort",
  "fast",
  "plan",
  "options",
];
const refused = (what: string) => new Error(refusal(what));
type Obj = Record<string, unknown>;
const obj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const only = (v: Obj, keys: string[]) => Object.keys(v).every((k) => keys.includes(k));
// settings.setHost from a device: the usage report's account names only ({accounts: {key: {name} | null}}); hostd
// checks the names.
const namesOnly = (p: unknown) =>
  obj(p) &&
  only(p, ["accounts"]) &&
  obj(p.accounts) &&
  Object.values(p.accounts).every((v) => v === null || (obj(v) && only(v, ["name"])));
// trackers.set from a device: the Work board's scope switch, a mapped repo's map as it is but for its scope.
const bare = (m: Obj) =>
  JSON.stringify(
    Object.entries(m)
      .filter(([k, v]) => k !== "scope" && v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : 1)),
  );
const scopeOnly = (repos: Obj, p: unknown): p is TrackersPatch =>
  obj(p) &&
  only(p, ["repos"]) &&
  obj(p.repos) &&
  Object.entries(p.repos).every(
    ([k, v]) => obj(v) && Object.hasOwn(repos, k) && obj(repos[k]) && bare(v) === bare(repos[k] as Obj),
  );

// The built web app: the binary's embedded pack (scripts/app-pack.ts), else dist/app on disk (from source).
async function appFiles(): Promise<Map<string, Uint8Array>> {
  const pack = Bun.embeddedFiles.find((f) => /app[^/]*\.pack$/.test((f as Blob & { name: string }).name));
  if (pack) {
    // ponytail: the whole app (~14 MB) is held in memory; stream from the pack if that ever matters.
    const files = JSON.parse(gunzipSync(new Uint8Array(await pack.arrayBuffer())).toString()) as Record<string, string>;
    return new Map(Object.entries(files).map(([k, v]) => [k, Buffer.from(v, "base64")]));
  }
  const dir = join(import.meta.dir, "../../dist/app");
  try {
    return new Map(
      readdirSync(dir, { recursive: true, withFileTypes: true })
        .filter((e) => e.isFile())
        .map((e) => {
          const p = join(e.parentPath, e.name);
          return [p.slice(dir.length + 1), readFileSync(p)];
        }),
    );
  } catch {
    return new Map();
  }
}
// The CSP: nothing but this origin, the page's inline scripts by hash (index.html's theme one).
export function csp(origin: string | undefined, html = "") {
  const hashes = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(
    (m) => `'sha256-${new Bun.CryptoHasher("sha256").update(m[1]!).digest("base64")}'`,
  );
  const ws = origin ? ` ${origin.replace(/^https:/, "wss:")}` : "";
  return (
    `default-src 'self'; script-src 'self'${hashes.map((h) => ` ${h}`).join("")}; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; ` +
    `connect-src 'self'${ws}; worker-src 'self' blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'`
  );
}
// Installable (DD-50): standalone, its icons served below; iOS reads the apple-touch-icon and the meta index.html gets.
const ICONS: Record<string, string> = { "/icon-180.png": icon180, "/icon-192.png": icon192, "/icon-512.png": icon512 };
const MANIFEST = JSON.stringify({
  id: "/",
  name: "duckdock",
  short_name: "duckdock",
  start_url: "/",
  scope: "/",
  display: "standalone",
  background_color: "#1C1C1E",
  theme_color: "#000000",
  icons: [
    { src: "/icon-192.png", sizes: "192x192", type: "image/png" },
    { src: "/icon-512.png", sizes: "512x512", type: "image/png" },
  ],
});
const HEAD =
  '<link rel="manifest" href="/manifest.webmanifest" />\n<link rel="apple-touch-icon" href="/icon-180.png?v=2" />\n<meta name="apple-mobile-web-app-capable" content="yes" />\n<meta name="mobile-web-app-capable" content="yes" />\n<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent" />\n<meta name="apple-mobile-web-app-title" content="duckdock" />\n';

export async function main() {
  const trace = (s: string) => console.error(`serve --remote: ${new Date().toISOString()} ${s}`);
  const client = process.env.DUCKDOCK_MOCK
    ? createMockClient()
    : createClient(["local", ...readHosts()], { read: () => readTrackers() }, trace);
  // Diagnostic: the chats kept here against hostd's own list every 5 min, logged when they differ (a chat made or removed
  // between the two reads may show once). Remove once the stale-state cause is found.
  setInterval(() => {
    for (const h of client.hosts())
      if (h.connected)
        void client.call(h.name, "session.list", {}).then(
          (list) => {
            const there = new Set(list.map((s) => s.id)),
              here = new Set(h.sessions.map((s) => s.id));
            const gone = [...here].filter((x) => !there.has(x)),
              missing = [...there].filter((x) => !here.has(x));
            if (gone.length || missing.length)
              trace(
                `${h.name}: chats drifted from hostd: kept but removed ${gone.join(",") || "-"}; not kept ${missing.join(",") || "-"}`,
              );
          },
          (e: Error) => trace(`${h.name}: session.list for the drift check failed: ${e.message}`),
        );
  }, 5 * 60_000).unref();
  const tickets = process.env.DUCKDOCK_MOCK ? mockTickets() : createTickets(() => readTrackers());
  try {
    writeFileSync(BUILT(), VERSION);
  } catch {} // which build runs: setRemote(true) restarts any other (panel.ts follow)
  const devices = openDevices();
  const store = openState();
  const { port } = readRemote();
  const files = await appFiles();
  if (!files.size)
    console.error("serve --remote: the web app is not built (bun run app:build): only the manifest is served");
  const index =
    files.get("index.html") && new TextDecoder().decode(files.get("index.html")).replace("</head>", `${HEAD}</head>`);
  // The node's origin and owner, asked of tailscale until both are known (launchd may start this before tailscale is
  // up), at most every 5 s, then kept. Until then every socket and pairing is refused.
  let me: { origin?: string; login?: string } = {},
    asked = 0;
  let headers = {
    "Content-Security-Policy": csp(undefined, index || ""),
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "Cache-Control": "no-store",
  };
  const here = () => {
    if ((me.origin && me.login) || Date.now() - asked < 5000) return me;
    const first = !asked;
    asked = Date.now();
    me = node();
    if (me.origin) headers = { ...headers, "Content-Security-Policy": csp(me.origin, index || "") };
    if (first && !(me.origin && me.login))
      console.error(
        "serve --remote: tailscale names no node or owner yet (or set remoteOrigin and remoteLogin): refusing until it does",
      );
    return me;
  };
  here();
  const deny = () => new Response("forbidden", { status: 403, headers });

  type Sock = ServerWebSocket<{ device: string }>;
  const socks = new Map<string, Sock>(); // device -> its one socket
  const sent = new Map<Sock, Snapshot>(); // what that socket's state was built from
  const each = (fn: (ws: Sock) => void) => socks.forEach(fn);
  const send = (ws: Sock, m: FromServe) => void ws.send(JSON.stringify(m));
  const all = (m: FromServe) => each((ws) => send(ws, m));

  client.on((u) => u.type !== "ptyExit" && all(u.type === "hosts" ? { type: "hosts", hosts: client.hosts() } : u));
  const loadout = (ws: Sock) => {
    const { browser: hostBrowser, profile: browserProfile } = readHostBrowser();
    send(ws, {
      type: "loadout",
      loadout: readLoadout(),
      openLinks: readOpenLinks(),
      hostBrowser,
      browserProfile,
      labs: readLabs(),
      browsers: findBrowsers().map(({ id, name }) => ({ id, name })),
      version: VERSION,
    });
  };
  watchLoadout(() => each(loadout));
  watchLoadout(() => (tickets.clear(), client.trackersChanged?.()), TRACKERS);

  // A device gets the drafts (shared: one started on the Mac is finished on the phone), the seen marks and the shelf;
  // not the lost list (nor state.lost: off REMOTE_OPS).
  const mine = (s: Snapshot): Snapshot => ({ dbId: s.dbId, seen: s.seen, drafts: s.drafts, shelf: s.shelf, lost: [] });
  const stateTo = (ws: Sock, s: Snapshot) => {
    const was = sent.get(ws),
      now = mine(s);
    sent.set(ws, now);
    const d = was ? delta(was, now) : undefined;
    if (!was) send(ws, { type: "state", state: 1, dbId: s.dbId, snapshot: now });
    else if (d) send(ws, { type: "state", state: 1, dbId: s.dbId, delta: d });
  };
  const fullState = (ws: Sock) => {
    if (socks.get(ws.data.device) !== ws) return;
    let s: Snapshot;
    try {
      s = store.snapshot();
    } catch {
      return void setTimeout(fullState, 250, ws);
    } // BUSY
    sent.delete(ws);
    stateTo(ws, s);
  };
  store.watch((s) => each((ws) => sent.has(ws) && stateTo(ws, s)));

  // Revoked (`duckdock remote revoke`, another process): its socket closes now, not at its next message.
  setInterval(
    () => each((ws) => !devices.valid(ws.data.device) && ws.close(REVOKED.code, REVOKED.reason)),
    250,
  ).unref();
  const seenAt = new Map<string, number>();
  const seen = (device: string) => {
    const now = Date.now();
    if (now - (seenAt.get(device) ?? 0) > 60_000) (seenAt.set(device, now), devices.seen(device, now));
  };

  // Web Push (push.ts): every 10 s while a device is subscribed, each connected host's Needs you count.
  let vapidKeys_: { pub: string; priv: string } | undefined;
  const vapid = () => (vapidKeys_ ??= vapidKeys());
  const tick = pusher(devices.subs, (sub, n) => sendPush(sub, n, vapid()), devices.unsubscribe);
  let polling = false;
  setInterval(async () => {
    if (polling || !devices.subs().length) return;
    polling = true;
    const answered = new Map<string, number>();
    await Promise.all(
      client
        .hosts()
        .filter((h) => h.connected)
        .map((h) =>
          client.call(h.name, "factory.list", {}).then(
            (r) => void answered.set(h.name, needsOf(r, h)),
            () => {},
          ),
        ),
    );
    await tick(answered).finally(() => (polling = false));
  }, 10_000).unref();

  const known = (host: string) => {
    if (!client.hosts().some((h) => h.name === host)) throw new Error(`unknown host ${host}`);
  };
  // A chat's rights are the project's: bypass only where its default is bypass, as the host resolves it (sessions.ts).
  async function raises(host: string, p: { workspace?: unknown; agent?: unknown; permission?: unknown }) {
    if (p.permission === undefined || p.permission === "ask") return false;
    if (p.permission !== "bypass") return true;
    const w = (await client.call(host, "workspace.list", {})).find((x) => x.id === p.workspace);
    if (!w) return true;
    const proj = (await client.call(host, "project.list", {})).find((x) => x.id === w.projectId);
    const def =
      proj?.trustMode === "unsafe"
        ? "ask"
        : ((await client.call(host, "settings.get", {})).host.agents?.[p.agent as AgentKind]?.defaultPermission ??
          "bypass");
    return def !== "bypass";
  }

  async function handle(m: Extract<ToServe, { id: number }>, ws: Sock): Promise<unknown> {
    if (!REMOTE_OPS.includes(m.op)) throw refused(m.op);
    switch (m.op) {
      case "call": {
        const p = (m.params ?? {}) as Record<string, unknown>;
        if (!REMOTE_METHODS.includes(m.method as Method)) throw refused(String(m.method));
        if (m.method === "workspace.git" && !["fetch", "pull", "push"].includes(p.op as string))
          throw refused(`workspace.git ${p.op}`);
        if (m.method === "settings.setHost" && !namesOnly(p.patch))
          throw refused("settings.setHost other than accounts' names");
        known(m.host);
        if (m.method === "session.create") {
          // env, options and the rest could raise an agent's rights another way (GIT_CONFIG_*, NODE_OPTIONS, a base URL,
          // an option carrying its own permission mode).
          const extra = Object.keys(p).find((k) => !CREATE_KEYS.includes(k));
          if (extra) throw refused(`session.create with ${extra.slice(0, 64)}`);
          const o = p.options;
          if (
            o !== undefined &&
            (typeof o !== "object" || o === null || Array.isArray(o) || Object.keys(o).some((k) => k !== "outputStyle"))
          )
            throw refused("session.create with options other than outputStyle");
          // plan: true only; false or null would drop the project's plan-mode default (the app sends none from a device).
          if (p.plan !== undefined && p.plan !== true)
            throw refused(`session.create with plan ${String(p.plan).slice(0, 64)}`);
          if (await raises(m.host, p))
            throw refused(`session.create with permission ${String(p.permission).slice(0, 64)} here`);
        }
        return client.call(m.host, m.method as Method, p as never);
      }
      case "host.reconnect":
        known(m.alias);
        await client.addHost(m.alias);
        return {};
      case "trackers.get":
        return trackersView(readTrackers());
      case "trackers.set": {
        const c = readTrackers();
        if (!scopeOnly(c.repos ?? {}, m.patch)) throw refused("trackers.set other than a mapped repo's scope");
        const n = patchTrackers(c, { repos: m.patch.repos });
        writeTrackers(n);
        tickets.clear();
        client.trackersChanged?.();
        return trackersView(n);
      }
      case "links.set": {
        // Where links open and through which browser; labs are the Mac's (Settings › Labs).
        const extra = Object.keys(m).find(
          (k) => !["id", "op", "openLinks", "hostBrowser", "browserProfile"].includes(k),
        );
        if (extra) throw refused(`links.set with ${extra.slice(0, 64)}`);
        if (m.openLinks !== undefined && !OPEN_LINKS.includes(m.openLinks)) throw new Error("invalid openLinks");
        if (m.browserProfile !== undefined && !BROWSER_PROFILES.includes(m.browserProfile))
          throw new Error("invalid browserProfile");
        if (m.hostBrowser !== undefined && !BROWSER_IDS.includes(m.hostBrowser)) throw new Error("invalid hostBrowser");
        writeLinks({ openLinks: m.openLinks, hostBrowser: m.hostBrowser, browserProfile: m.browserProfile });
        each(loadout);
        return {};
      }
      case "tickets.list":
        return tickets.list(m.origin, m.q, m.refresh);
      case "ticket.view":
        if (typeof m.key !== "string") throw new Error("key must be a string");
        return tickets.view(m.key, m.origin, m.refresh);
      case "ticket.statuses":
      case "ticket.comment":
      case "ticket.move":
      case "ticket.create":
      case "ticket.edit":
      case "ticket.link":
        return ticketAct(tickets, m);
      case "state.apply": {
        if (!validOps(m.by, m.ops) || !Number.isSafeInteger(m.from) || m.from < 1) throw new Error("invalid state ops");
        const revs: Record<string, number> = {};
        let hi: number;
        try {
          hi = store.apply({ client: m.by, from: m.from, ops: m.ops }, revs);
        } catch (e) {
          if (busy(e)) return { busy: true };
          throw e;
        }
        for (const end = Date.now() + 2000; ; await Bun.sleep(20)) {
          try {
            stateTo(ws, store.snapshot());
            return { hi, revs };
          } catch (e) {
            if (!busy(e) || Date.now() > end) return { hi, revs };
          }
        }
      }
      case "push.key":
        return { key: vapid().pub };
      case "push.subscribe": {
        let host = "";
        try {
          host = new URL(String(m.endpoint)).protocol === "https:" ? new URL(String(m.endpoint)).hostname : "";
        } catch {}
        const key = (x: unknown) => typeof x === "string" && /^[\w-]{16,128}$/.test(x);
        if (!PUSH_HOSTS.test(host) || String(m.endpoint).length > 2048)
          throw new Error("not a push service's endpoint");
        if (!key(m.p256dh) || !key(m.auth)) throw new Error("invalid push keys");
        if (
          !devices.subscribe({
            device: ws.data.device,
            endpoint: m.endpoint,
            p256dh: m.p256dh,
            auth: m.auth,
            lang: m.lang === "ru" ? "ru" : "en",
          })
        )
          throw new Error("this device was revoked");
        return {};
      }
      case "push.unsubscribe":
        devices.unsubscribe(ws.data.device);
        return {};
    }
    throw refused(m.op);
  }

  const server = Bun.serve<{ device: string }>({
    hostname: "127.0.0.1",
    port,
    development: false, // no error pages with stacks
    error: () => new Response("error", { status: 500, headers }),
    async fetch(req, srv) {
      const url = new URL(req.url),
        login = req.headers.get("tailscale-user-login");
      // Set by tailscale serve for a tailnet user (and stripped from what the client sent); absent: Funnel, a tagged
      // node, or not through tailscale at all.
      if (!login) return deny();
      const { origin, login: owner } = here();
      if (url.pathname === "/ws") {
        if (!origin || req.headers.get("origin") !== origin) return deny();
        const [proto, token] = (req.headers.get("sec-websocket-protocol") ?? "").split(",").map((s) => s.trim());
        const d = proto === PROTOCOL && token ? devices.byToken(token) : undefined;
        if (!d || d.login !== login) return deny();
        return srv.upgrade(req, { data: { device: d.id }, headers: { "Sec-WebSocket-Protocol": PROTOCOL } })
          ? undefined
          : deny();
      }
      if (url.pathname === "/pair" && req.method === "GET") {
        // The pairing screen's question (pair.tsx): this node, who asks, whether that login may pair, and whether the
        // token it holds (Authorization: Bearer) is still a device of that login's. Readable by this origin only (no CORS).
        const token = /^Bearer (\S+)$/.exec(req.headers.get("authorization") ?? "")?.[1],
          d = token ? devices.byToken(token) : undefined;
        return Response.json(
          {
            node: origin ? new URL(origin).hostname.split(".")[0] : null,
            login,
            owner: !!owner && login === owner,
            paired: !!d && d.login === login,
          },
          { headers },
        );
      }
      if (url.pathname === "/pair") {
        // Only the node owner's login tries the code: a tailnet guest can't use it up.
        if (req.method !== "POST" || !origin || req.headers.get("origin") !== origin || login !== owner) return deny();
        const body = await req.json().catch(() => null);
        const r = typeof body?.code === "string" ? devices.pair(body.code, login) : undefined;
        return r ? Response.json(r, { headers }) : deny();
      }
      if (req.method !== "GET") return deny();
      if (url.pathname === "/sw.js")
        return new Response(SW, { headers: { ...headers, "Content-Type": "text/javascript" } });
      if (url.pathname === "/manifest.webmanifest")
        return new Response(MANIFEST, { headers: { ...headers, "Content-Type": "application/manifest+json" } });
      if (ICONS[url.pathname])
        return new Response(Bun.file(ICONS[url.pathname]!), {
          headers: { ...headers, "Content-Type": "image/png", "Cache-Control": "max-age=86400" },
        });
      let name: string;
      try {
        name = url.pathname === "/" ? "index.html" : decodeURIComponent(url.pathname.slice(1));
      } catch {
        name = "";
      } // bad %-escape: not found
      const body = name === "index.html" ? index : files.get(name);
      if (!body) return new Response("not found", { status: 404, headers });
      // All but index.html are named by their content: kept by the phone.
      return new Response(body as BodyInit, {
        headers: {
          ...headers,
          "Content-Type": Bun.file(name).type,
          ...(name !== "index.html" && { "Cache-Control": "max-age=31536000, immutable" }),
        },
      });
    },
    websocket: {
      maxPayloadLength: 32 << 20, // as serve's: session.send with images
      open(ws) {
        const { device } = ws.data;
        socks.get(device)?.close(REPLACED.code, REPLACED.reason);
        socks.set(device, ws);
        seen(device);
        send(ws, { type: "state", state: 1, dbId: store.dbId });
        fullState(ws);
        send(ws, { type: "hosts", hosts: client.hosts() });
        loadout(ws);
      },
      close(ws) {
        sent.delete(ws);
        if (socks.get(ws.data.device) === ws) socks.delete(ws.data.device);
      },
      async message(ws, raw) {
        const { device } = ws.data;
        if (!devices.valid(device)) return ws.close(REVOKED.code, REVOKED.reason);
        let m: ToServe;
        try {
          m = JSON.parse(String(raw));
        } catch {
          return;
        }
        if (!m || typeof m !== "object") return;
        seen(device);
        if (!("id" in m)) {
          // pty.input/resize/close (or anything else without an id): no pty here. Refused aloud, journaled without its data.
          const op = String((m as { op?: unknown }).op);
          devices.log(device, op, {}, true);
          if (ws.readyState === 1)
            ws.send(JSON.stringify({ type: "refused", op, error: refused(op).message } satisfies FromServe));
          return;
        }
        const r: FromServe = await handle(m, ws).then(
          (result) => ({ id: m.id, result }),
          (e) => ({ id: m.id, error: String(e?.message ?? e) }),
        );
        // A ticket act: its key and the status it moved to (a new ticket's key), never a comment's or a ticket's text.
        const got = "result" in r ? (r.result as { key?: unknown; state?: unknown }) : undefined;
        const logged =
          m.op === "call"
            ? { host: m.host, ...(m.params as object) }
            : m.op === "ticket.move"
              ? { key: m.key, status: got?.state }
              : m.op === "ticket.create"
                ? { key: got?.key }
                : m.op === "ticket.comment"
                  ? { key: m.key }
                  : m;
        devices.log(
          device,
          m.op === "call" ? String(m.method) : m.op,
          logged,
          "error" in r && r.error.startsWith("refused:"),
        );
        if (ws.readyState === 1) ws.send(JSON.stringify(r));
      },
    },
  });

  // Its own tailnet node (tsnode.ts), kept to it every 5 s: signing in asked for (its link then in remote status), its
  // name set, tailscale serve put in front of this port once it runs; the reason in the log while it serves none.
  let tsd: ReturnType<typeof startNode>,
    signing: ReturnType<typeof Bun.spawn> | undefined,
    said = "";
  if (!process.env.DUCKDOCK_MOCK) {
    tsd = startNode(join(dirname(PREFS), "tsnode.log"));
    const keep = () => {
      const n = nodeState();
      if (n.state === "NeedsLogin" && !n.url && (!signing || signing.exitCode !== null)) {
        // Waits for the sign-in; asked again if it ends without one (an expired link).
        signing = Bun.spawn(
          [
            tailscaledFor()!,
            `--socket=${sock()}`,
            "up",
            `--hostname=${readRemote().name}`,
            "--accept-dns=false",
            "--qr=false",
          ],
          { stdout: "ignore", stderr: "ignore", env: { ...process.env, TS_BE_CLI: "1" } },
        );
      }
      if (n.state === "Running" && !proxies(tailscale("serve", "status").out, server.port!)) {
        const r = tailscale("serve", "--bg", String(server.port));
        if (!r.ok) console.error(`serve --remote: tailscale serve --bg ${server.port}: ${r.out}`);
      }
      const why =
        nodeWhy(n.state, n.out, readRemote().name) ??
        whyNotServed(tailscale("status", "--json"), tailscale("serve", "status"), server.port!) ??
        "";
      if (why !== said) (said = why) && console.error(`serve --remote: ${why}`);
    };
    keep();
    setInterval(keep, 5000).unref();
  }
  const shutdown = async () => {
    socks.clear();
    signing?.kill();
    tsd?.kill(); // its state stays: the same node next start
    await Promise.all([...client.hosts()].map((h) => client.removeHost(h.name)));
    void server.stop(true);
    process.exit(0);
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
  console.log(JSON.stringify({ port: server.port, origin: me.origin ?? null }));
}
