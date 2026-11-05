// Where the remote panel runs (panel.ts): this machine in-process (mock: the service file only), a host "box" through a
// fake ssh that plays its panel binary. A move there and back carries the paired devices and leaves one running; a host
// without Tailscale HTTPS is refused with the reason and nothing moves.
import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

// PREFS is fixed when prefs.ts loads: run with other files in one process (no --parallel), this file goes to its own.
if (Object.keys(require.cache).some((k) => k.endsWith("/client/prefs.ts"))) {
  test("panel.test in a process of its own", () => {
    const r = Bun.spawnSync(["bun", "test", "--timeout", "15000", import.meta.path], { stdout: "pipe", stderr: "pipe" });
    expect(r.exitCode, r.stderr.toString()).toBe(0);
  }, 30_000);
} else await tests();
async function tests() {
const home = await mkdtemp(join(tmpdir(), "dd-panel-"));
afterAll(() => rm(home, { recursive: true, force: true }));
Object.assign(process.env, { DUCKDOCK_MOCK: "1", TMPDIR: home, XDG_CONFIG_HOME: home });
const { PREFS, readRemote, writePrefs } = await import("../client/prefs.ts");
if (!PREFS.startsWith(home)) throw new Error(`prefs outside the test's home: ${PREFS}`); // never the user's own
const conf = join(home, "duckdock-mock");
mkdirSync(join(home, "duckdock"), { recursive: true });
writeFileSync(join(home, "duckdock", "hosts"), "box\nother\n");
writePrefs({ remoteOrigin: "https://mac.example.ts.net", remoteLogin: "me@example.com", remotePort: 7787, labs: ["remote"] });
writeFileSync(join(conf, "trackers.json"), '{"jira":{"token":"t"}}');
const { openDevices } = await import("./devices.ts");
const { plistPath, unitPath, setRemote } = await import("./remote-cli.ts");
const { panel, PANEL } = await import("./panel.ts");
const service = () => (process.platform === "linux" ? unitPath() : plistPath());

// box's side: what its panel binary would answer, its own devices, bundle and service.
const box = { on: false, devices: "", bundle: undefined as any, movedTo: "", https: true, calls: [] as string[] };
const ok = (out: string) => ({ ok: true, out });
const run = async (alias: string, cmd: string, stdin?: string | Blob) => {
  box.calls.push(cmd);
  if (alias !== "box") return { ok: false, out: `ssh: ${alias}: unreachable` };
  if (cmd === "uname -sm") return ok("Linux x86_64");
  if (cmd.endsWith("status --json") && cmd.includes('"$T"')) return ok(JSON.stringify({ CertDomains: box.https ? ["box.example.ts.net"] : null, Self: { DNSName: "box.example.ts.net." } }));
  if (cmd.includes("show-environment")) return ok("yes");
  if (cmd.startsWith("ssh ")) return ok("");
  const sub = cmd.startsWith(`${PANEL} remote `) ? cmd.slice(PANEL.length + 8) : "";
  const st = () => ok(JSON.stringify({ on: box.on, running: box.on, port: 7787, origin: "https://box.example.ts.net" }));
  if (sub === "status --json") return st();
  if (sub === "export") return ok(box.devices);
  if (sub.startsWith("take")) return (box.bundle = JSON.parse(String(stdin)), (box.devices = box.bundle.devices), (box.on = sub === "take --on"), st());
  if (sub.startsWith("give ")) return ((box.movedTo = sub.slice(5)), (box.on = false), st());
  if (sub === "disable --json") return ((box.on = false), st());
  return { ok: false, out: `unexpected: ${cmd}` };
};
const deployed: string[] = [];
const p = panel(run, async (alias, target) => void deployed.push(`${alias} ${target}`), () => "/dist/duckdock-linux-x64");

test("a move to a host and back: the devices go along, one machine runs it, the phones are told the new origin", async () => {
  const d = openDevices(conf);
  const phone = d.pair(d.issue("iPhone"), "me@example.com")!;
  d.close();
  setRemote(true);
  expect(existsSync(service())).toBe(true);

  const there = await p.move("box");
  expect(there).toEqual({ missing: [], status: { on: true, running: true, port: 7787, origin: "https://box.example.ts.net", at: "box" } });
  expect(deployed).toEqual(["box linux-x64"]);
  expect(box.calls).toContain(`ssh -o BatchMode=yes -o ConnectTimeout=10 'other' true`); // its own ssh to the other host
  expect(box.bundle.hosts).toEqual(["other"]);
  expect(box.bundle.trackers).toContain('"token":"t"');
  expect(box.bundle.prefs).toMatchObject({ remotePort: 7787, remoteLogin: "me@example.com", labs: ["remote"] });
  expect(box.bundle.prefs.remoteOrigin).toBeUndefined(); // box's own, from its tailscale
  expect(existsSync(service())).toBe(false); // stopped here
  expect(readRemote()).toMatchObject({ at: "box", movedTo: "https://box.example.ts.net" }); // this panel told its phones
  expect((await p.status()).at).toBe("box");

  box.devices = Buffer.from(box.devices, "base64").toString("base64"); // what box would export: the same remote.db
  const back = await p.move("local");
  expect(back.missing).toEqual([]);
  expect(back.status).toMatchObject({ on: true, at: "local" });
  expect(box.on).toBe(false);
  expect(box.movedTo).toBe("'https://mac.example.ts.net'");
  expect(existsSync(service())).toBe(true);
  expect(readRemote().at).toBeUndefined();
  expect(readRemote().movedTo).toBeUndefined();
  const again = openDevices(conf);
  expect(again.byToken(phone.token)?.id).toBe(phone.device); // the phone's token still pairs
  again.close();
});

test("a host without Tailscale HTTPS is refused with the reason; nothing moves", async () => {
  box.https = false;
  deployed.length = 0;
  const calls = box.calls.length;
  const r = await p.move("box");
  expect(r.missing).toEqual(["HTTPS certificates are not enabled in the tailnet: turn on HTTPS at https://login.tailscale.com/admin/dns"]);
  expect(r.status).toBeUndefined();
  expect(deployed).toEqual([]);
  expect(box.calls.slice(calls).some((c) => c.includes(" remote "))).toBe(false); // its panel never touched
  expect(readRemote().at).toBeUndefined();
  expect(existsSync(service())).toBe(true); // still here
  box.https = true;
});

test("a host that can't reach another host, or lingers off, is listed; a start that fails there stops it again", async () => {
  const lacking = panel(async (alias, cmd, stdin) =>
    cmd.startsWith("ssh ") ? { ok: false, out: "Permission denied (publickey)." } : cmd.includes("show-environment") ? ok("no") : run(alias, cmd, stdin),
    async () => {}, () => undefined);
  expect((await lacking.move("box")).missing).toEqual([
    "no duckdock-linux-x64 build here to deploy (bun run dist)",
    "lingering is off, the panel would stop at logout: run loginctl enable-linger",
    "ssh to other: Permission denied (publickey).",
  ]);
  const failing = panel(async (alias, cmd, stdin) => (cmd.includes("remote take") ? { ok: false, out: "tailscale serve --bg 7787: access denied" } : run(alias, cmd, stdin)), async () => {}, () => "/x");
  box.on = true; // as if the failed take had started it
  await expect(failing.move("box")).rejects.toThrow("box: tailscale serve --bg 7787: access denied");
  expect(box.on).toBe(false); // stopped again
  expect(readRemote().at).toBeUndefined();
  expect(existsSync(service())).toBe(true);
});
}
