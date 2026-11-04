// serve --remote (mock hosts) with tailscale serve's header injected by hand: admission, pairing, the allowlist, the
// per-device state, revoke mid-connection, the CLI's LaunchAgent.
import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { more, until } from "../test-hostd.ts";
import { CODE_MS, openDevices } from "./devices.ts";
import { REVOKED } from "./remote.ts";

const MAIN = join(import.meta.dir, "../main.ts");
const home = await mkdtemp(join(tmpdir(), "dd-remote-"));
const conf = join(home, "duckdock-mock"); // the mock's PREFS dir under TMPDIR=home: prefs.json and remote.db
const ORIGIN = "https://mac.example.ts.net", LOGIN = "me@example.com";
mkdirSync(conf, { recursive: true });
writeFileSync(join(conf, "prefs.json"), JSON.stringify({ remotePort: 0, remoteOrigin: ORIGIN }));
const env = { ...process.env, DUCKDOCK_MOCK: "1", HOME: home, XDG_CONFIG_HOME: home, DUCKDOCK_HOME: home, TMPDIR: home };
const devices = openDevices(conf);
const sockets: WebSocket[] = [];
const p = Bun.spawn(["bun", MAIN, "serve", "--remote"], { env, stdout: "pipe", stderr: "inherit" });
afterAll(async () => {
  sockets.forEach((w) => w.close());
  p.kill("SIGKILL");
  await rm(home, { recursive: true, force: true });
});
const reader = p.stdout.getReader();
let line = "";
while (!line.includes("\n")) line += await more(reader, "serve --remote");
reader.releaseLock();
const { port } = JSON.parse(line) as { port: number };
const base = `http://127.0.0.1:${port}`;

const pair = (code: string, h: Record<string, string> = {}) =>
  fetch(`${base}/pair`, { method: "POST", headers: { "Tailscale-User-Login": LOGIN, Origin: ORIGIN, ...h }, body: JSON.stringify({ code }) });
async function paired(name = "phone") {
  const r = await pair(devices.issue(name));
  expect(r.status).toBe(200);
  return (await r.json()) as { device: string; token: string };
}
// A WebSocket upgrade by hand: its status (101 is taken as success, then dropped).
async function upgrade(h: Record<string, string | undefined>) {
  const r = await fetch(`${base}/ws`, { headers: Object.fromEntries(Object.entries({ Upgrade: "websocket", Connection: "Upgrade", "Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==", "Sec-WebSocket-Version": "13", ...h }).filter(([, v]) => v !== undefined)) as Record<string, string> }).catch(() => null);
  return r?.status ?? 101;
}
type Frame = Record<string, any>;
async function connect(token: string) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { "Tailscale-User-Login": LOGIN, Origin: ORIGIN }, protocols: ["duckdock", token] } as never);
  sockets.push(ws);
  const frames: Frame[] = [];
  let closed: number | undefined;
  ws.onmessage = (e) => frames.push(JSON.parse(String(e.data)));
  ws.onclose = (e) => (closed = e.code);
  await new Promise((ok, no) => ((ws.onopen = ok), (ws.onerror = no)));
  let id = 0;
  const rpc = async (m: Frame) => {
    const n = ++id;
    ws.send(JSON.stringify({ id: n, ...m }));
    return until(() => frames.find((f) => f.id === n), 10_000, `reply ${n}`);
  };
  return { ws, frames, rpc, closed: () => closed };
}

test("admission: tailscale login and device token both, from the one origin", async () => {
  const { token } = await paired();
  const ok = { "Tailscale-User-Login": LOGIN, Origin: ORIGIN, "Sec-WebSocket-Protocol": `duckdock, ${token}` };
  expect(await upgrade({ ...ok, "Tailscale-User-Login": undefined })).toBe(403); // no header: not through tailscale serve
  expect(await upgrade({ ...ok, "Tailscale-User-Login": "eve@example.com" })).toBe(403); // another tailnet login
  expect(await upgrade({ ...ok, "Sec-WebSocket-Protocol": undefined })).toBe(403); // no token
  expect(await upgrade({ ...ok, "Sec-WebSocket-Protocol": `duckdock, ${"0".repeat(64)}` })).toBe(403); // not a device's
  expect(await upgrade({ ...ok, Origin: "https://evil.example" })).toBe(403);
  expect(await upgrade({ ...ok, Origin: undefined })).toBe(403);
  expect(await upgrade(ok)).not.toBe(403);
  // The page itself: tailnet only, under the CSP; the manifest is always there.
  expect((await fetch(`${base}/manifest.webmanifest`)).status).toBe(403);
  const m = await fetch(`${base}/manifest.webmanifest`, { headers: { "Tailscale-User-Login": LOGIN } });
  expect(m.status).toBe(200);
  expect((await m.json()).display).toBe("standalone");
  const csp = m.headers.get("content-security-policy")!;
  expect(csp).toContain("default-src 'self'");
  expect(csp).toContain("frame-ancestors 'none'");
  expect(csp).toContain("connect-src 'self' wss://mac.example.ts.net");
  expect(csp).not.toContain("'unsafe-eval'");
});

test("pairing: one try per code, five minutes, the login recorded", async () => {
  const code = devices.issue("pad");
  expect((await pair("WRONGONE")).status).toBe(403);
  expect((await pair(code)).status).toBe(403); // the wrong try used it up
  const again = devices.issue("pad");
  expect((await pair(again, { Origin: "https://evil.example" })).status).toBe(403);
  expect((await pair(devices.issue("pad"), { "Tailscale-User-Login": "" })).status).toBe(403);
  const fine = devices.issue("pad");
  const r = await pair(fine.toLowerCase().replace(/(....)/, "$1-")); // typed loosely
  expect(r.status).toBe(200);
  const { device, token } = await r.json();
  expect(token).toMatch(/^[0-9a-f]{64}$/);
  expect((await pair(fine)).status).toBe(403); // reused
  expect(devices.list().find((d) => d.id === device)).toMatchObject({ name: "pad", login: LOGIN });
  expect(readFileSync(join(conf, "remote.db")).includes(Buffer.from(token))).toBe(false); // hashed
  const old = devices.issue("pad", Date.now() - CODE_MS - 1);
  expect((await pair(old)).status).toBe(403); // expired
  expect(devices.issue("x")).toMatch(/^[A-HJKMNP-Z2-9]{8}$/);
});

test("allowlist: hostd methods and serve ops off it are refused, rights never raised", async () => {
  const { token } = await paired();
  const c = await connect(token);
  await until(() => c.frames.some((f) => f.type === "hosts"));
  const refused = async (m: Frame) => expect((await c.rpc(m)).error).toStartWith("refused:");
  expect((await c.rpc({ op: "call", host: "local", method: "project.list", params: {} })).result.length).toBeGreaterThan(0);
  await refused({ op: "call", host: "local", method: "host.shutdown", params: {} });
  await refused({ op: "call", host: "local", method: "session.shell", params: {} });
  await refused({ op: "call", host: "local", method: "session.message", params: {} }); // an agent's
  await refused({ op: "pty.open", host: "local", argv: ["sh"], cols: 80, rows: 24 });
  await refused({ op: "host.add", alias: "x" });
  await refused({ op: "trackers.set", patch: {} });
  await refused({ op: "url.open", url: "https://example.com" });
  await refused({ op: "call", host: "local", method: "session.configure", params: { session: "s1", model: "opus" } });
  await refused({ op: "call", host: "local", method: "workspace.git", params: { id: "a3f9", op: "abort" } });
  // legacy (l001) is unsafe: its chats default to ask, so bypass is a raise; demo (a3f9) defaults to bypass.
  await refused({ op: "call", host: "local", method: "session.create", params: { workspace: "l001", agent: "claude", permission: "bypass" } });
  expect((await c.rpc({ op: "call", host: "local", method: "session.create", params: { workspace: "l001", agent: "claude", permission: "ask" } })).result.permission).toBe("ask");
  expect((await c.rpc({ op: "call", host: "local", method: "session.create", params: { workspace: "l001", agent: "claude" } })).result.permission).toBe("ask");
  expect((await c.rpc({ op: "call", host: "local", method: "session.create", params: { workspace: "a3f9", agent: "claude", permission: "bypass" } })).result.permission).toBe("bypass");
  expect((await c.rpc({ op: "trackers.get" })).error).toBeUndefined();
  // Journal: every action, refused ones marked, no message text.
  await c.rpc({ op: "call", host: "local", method: "session.send", params: { session: "nope", text: "very secret prompt" } });
  const log = devices.actions(100);
  expect(log.some((a) => a.op === "host.shutdown" && a.refused)).toBe(true);
  expect(log.some((a) => a.op === "project.list" && !a.refused)).toBe(true);
  expect(JSON.stringify(log)).not.toContain("very secret");
});

test("state: a device gets its own drafts, not another's", async () => {
  const ta = (await paired("a")).token, tb = (await paired("b")).token;
  const a = await connect(ta), b = await connect(tb);
  const snap = (c: typeof a) => until(() => c.frames.find((f) => f.type === "state" && f.snapshot));
  await snap(a), await snap(b);
  const by = "ab".repeat(16);
  expect((await a.rpc({ op: "state.apply", by, from: 1, ops: [{ t: "draft", key: "local/s1", text: "from a", base: 0 }, { t: "seen", key: "local/s1", seq: 3 }] })).result.hi).toBe(2);
  await until(() => a.frames.some((f) => f.delta?.drafts?.["local/s1"]?.text === "from a"));
  await until(() => b.frames.some((f) => f.delta?.seen?.["local/s1"] === 3)); // marks are shared
  expect(JSON.stringify(b.frames)).not.toContain("from a");
  // b again (its new socket replaces the old): a's marks, not a's draft; a again: its own draft (another page id's).
  const b2 = await connect(tb);
  expect(await until(() => b.closed())).toBe(4002);
  const s = (await snap(b2)).snapshot;
  expect(s.seen["local/s1"]).toBe(3);
  expect(s.drafts["local/s1"]).toBeUndefined();
  expect((await snap(await connect(ta))).snapshot.drafts["local/s1"].text).toBe("from a");
});

test("revoke closes the device's socket mid-connection", async () => {
  const { device, token } = await paired("lost");
  const c = await connect(token);
  expect((await c.rpc({ op: "call", host: "local", method: "host.info", params: {} })).result).toBeDefined();
  const r = Bun.spawnSync(["bun", MAIN, "remote", "revoke", device], { env, stdout: "pipe", stderr: "pipe" });
  expect(r.exitCode).toBe(0);
  expect(await until(() => c.closed(), 5000, "the close")).toBe(REVOKED.code);
  const ok = { "Tailscale-User-Login": LOGIN, Origin: ORIGIN, "Sec-WebSocket-Protocol": `duckdock, ${token}` };
  expect(await upgrade(ok)).toBe(403);
});

test("remote enable/disable write and remove the LaunchAgent, loading nothing", () => {
  const run = (sub: string) => Bun.spawnSync(["bun", MAIN, "remote", sub], { env, stdout: "pipe", stderr: "pipe" });
  const f = join(home, "Library/LaunchAgents/dev.askrubberduck.duckdock.remote.plist");
  const on = run("enable");
  expect(on.exitCode).toBe(0);
  expect(on.stdout.toString()).toContain("launchctl bootstrap");
  const text = readFileSync(f, "utf8");
  expect(text).toContain("<string>serve</string>\n    <string>--remote</string>");
  expect(text).toContain("<key>KeepAlive</key><true/>");
  if (process.platform === "darwin") expect(Bun.spawnSync(["plutil", "-lint", f]).exitCode).toBe(0);
  expect(run("disable").exitCode).toBe(0);
  expect(existsSync(f)).toBe(false);
});
