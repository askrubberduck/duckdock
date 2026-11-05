// Where the remote panel runs (panel.ts): this machine in-process (mock: the service file only), a host "box" through a
// fake ssh that plays its panel binary. A move there and back carries the paired devices and leaves one running; a host
// without Tailscale HTTPS is refused with the reason and nothing moves.
import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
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
const was = { DUCKDOCK_MOCK: process.env.DUCKDOCK_MOCK, TMPDIR: process.env.TMPDIR, XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME };
afterAll(async () => {
  for (const [k, v] of Object.entries(was)) v === undefined ? delete process.env[k] : (process.env[k] = v); // the files after this one
  await rm(home, { recursive: true, force: true });
});
Object.assign(process.env, { DUCKDOCK_MOCK: "1", TMPDIR: home, XDG_CONFIG_HOME: home });
const { PREFS, readRemote, writePrefs } = await import("../client/prefs.ts");
if (!PREFS.startsWith(home)) throw new Error(`prefs outside the test's home: ${PREFS}`); // never the user's own
const conf = join(home, "duckdock-mock");
mkdirSync(join(home, "duckdock"), { recursive: true });
writeFileSync(join(home, "duckdock", "hosts"), "box\nother\n");
// duckdock's own block for other: its hostd at a path of its own, which box must reach too.
const OWN = "Host other\n  HostName 10.0.0.9\n  #duckdock bin=/opt/dd/duckdock\n\nMatch all\nInclude ~/.ssh/config\n";
writeFileSync(join(home, "duckdock", "ssh_config"), OWN);
writePrefs({ remoteOrigin: "https://mac.example.ts.net", remoteLogin: "me@example.com", remotePort: 7787, labs: ["remote"] });
writeFileSync(join(conf, "trackers.json"), '{"jira":{"token":"t"}}');
const { openDevices } = await import("./devices.ts");
const { plistPath, unitPath, setRemote } = await import("./remote-cli.ts");
const { panel, PANEL } = await import("./panel.ts");
const service = () => (process.platform === "linux" ? unitPath() : plistPath());

// box's side: what its panel binary would answer, its own devices, bundle and service.
const box = { on: false, starts: true, devices: "", bundle: undefined as any, movedTo: "", https: true, trackers: [] as string[], calls: [] as string[], stdin: [] as string[] };
const ok = (out: string) => ({ ok: true, out });
const run = async (alias: string, cmd: string, stdin?: string | Blob) => {
  box.calls.push(cmd);
  if (typeof stdin === "string") box.stdin.push(stdin);
  if (alias !== "box") return { ok: false, out: `ssh: ${alias}: unreachable` };
  if (cmd === "uname -sm") return ok("Linux x86_64");
  if (cmd.endsWith("status --json") && cmd.includes('"$T"')) return ok(JSON.stringify({ CertDomains: box.https ? ["box.example.ts.net"] : null, Self: { DNSName: "box.example.ts.net." } }));
  if (cmd.includes("show-environment")) return ok("yes");
  if (cmd.includes("ssh -F")) return ok("1.test");
  const sub = cmd.startsWith(`${PANEL} remote `) ? cmd.slice(PANEL.length + 8) : "";
  const st = () => ok(JSON.stringify({ on: box.on, running: box.on && box.starts, port: 7787, origin: "https://box.example.ts.net", ...(box.on && !box.starts && { why: "not running: see remote.log" }) }));
  if (sub === "status --json") return st();
  if (sub === "export") return ok(box.devices);
  if (sub.startsWith("take")) return (box.bundle = JSON.parse(String(stdin)), (box.devices = box.bundle.devices), (box.on = sub === "take --on"), st());
  if (sub.startsWith("give ")) return ((box.movedTo = sub.slice(5)), (box.on = false), st());
  if (sub === "disable --json") return ((box.on = false), st());
  if (sub === "trackers") return ok(JSON.stringify(box.trackers));
  return { ok: false, out: `unexpected: ${cmd}` };
};
const deployed: string[] = [];
const p = panel(run, async (alias, target) => void deployed.push(`${alias} ${target}`), () => "/dist/duckdock-linux-x64", 1500);

test("a move to a host and back: the devices go along, one machine runs it, the phones are told the new origin", async () => {
  const d = openDevices(conf);
  const phone = d.pair(d.issue("iPhone"), "me@example.com")!;
  d.close();
  setRemote(true);
  expect(existsSync(service())).toBe(true);

  const there = await p.move("box");
  expect(there).toEqual({ missing: [], status: { on: true, running: true, port: 7787, origin: "https://box.example.ts.net", at: "box" } });
  expect(deployed).toEqual(["box linux-x64"]);
  // Its own ssh to the other host, with duckdock's ssh_config, and that host's hostd at its own path.
  expect(box.calls.some((c) => c.includes(`ssh -F "$t" -o BatchMode=yes -o ConnectTimeout=10 'other' '/opt/dd/duckdock --version'`))).toBe(true);
  expect(box.stdin).toContain(OWN);
  expect(box.calls).toContain(`${PANEL} remote trackers`); // the trackers tried from there
  expect(box.bundle.ssh).toBe(OWN);
  expect(box.bundle.hosts).toEqual(["other"]);
  expect(box.bundle.trackers).toContain('"token":"t"');
  expect(box.bundle.prefs).toMatchObject({ remotePort: 7787, remoteLogin: "me@example.com", labs: ["remote"] });
  expect(box.bundle.prefs.remoteOrigin).toBeUndefined(); // box's own, from its tailscale
  expect(existsSync(service())).toBe(false); // stopped here
  expect(readRemote()).toMatchObject({ at: "box", movedTo: "https://box.example.ts.net" }); // this panel told its phones
  // A phone away during the move finds a page here that sends it on with its token (served by tailscale itself).
  expect(JSON.parse(readFileSync(join(conf, "moved", "pair"), "utf8"))).toEqual({ moved: "https://box.example.ts.net" }); // for an open app's GET /pair
  expect(readFileSync(join(conf, "moved", "index.html"), "utf8")).toContain('location.replace("https://box.example.ts.net/" + (/^[0-9a-f]{64}$/.test(t) ? "#token=" + t : ""))');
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
    cmd.includes("ssh -F") ? { ok: false, out: "Permission denied (publickey)." } : cmd.includes("show-environment") ? ok("no") : run(alias, cmd, stdin),
    async () => {}, () => undefined);
  expect((await lacking.move("box")).missing).toEqual([
    "no duckdock-linux-x64 build here to deploy (bun run dist)",
    "lingering is off, the panel would stop at logout: run loginctl enable-linger",
    "ssh to other and its hostd: Permission denied (publickey).",
  ]);
  const failing = panel(async (alias, cmd, stdin) => (cmd.includes("remote take") ? { ok: false, out: "tailscale serve --bg 7787: access denied" } : run(alias, cmd, stdin)), async () => {}, () => "/x");
  box.on = true; // as if the failed take had started it
  await expect(failing.move("box")).rejects.toThrow("box: tailscale serve --bg 7787: access denied");
  expect(box.on).toBe(false); // stopped again
  expect(readRemote().at).toBeUndefined();
  expect(existsSync(service())).toBe(true);
});

test("a tracker the host can't reach is listed; a panel that doesn't come up there is undone, the old one kept", async () => {
  box.trackers = ["jira: 401 Unauthorized"];
  expect((await p.move("box")).missing).toEqual(["tracker jira: 401 Unauthorized"]);
  box.trackers = [];
  box.starts = false; // take --on answers, but launchd/systemd never gets it running
  await expect(p.move("box")).rejects.toThrow("did not start on box: not running: see remote.log");
  expect(box.on).toBe(false);
  expect(readRemote().at).toBeUndefined();
  expect(existsSync(service())).toBe(true);
  box.starts = true;
});

test("one move at a time: two at once end on one machine, the other stopped", async () => {
  const hosts = join(home, "duckdock", "hosts");
  writeFileSync(hosts, "box\nbox2\n");
  const two = { on: false };
  // box2: a host of its own, answering as box does from its own state.
  const run2 = async (alias: string, cmd: string, stdin?: string | Blob) => {
    if (alias !== "box2") return run(alias, cmd, stdin);
    const st = () => ok(JSON.stringify({ on: two.on, running: two.on, port: 7787, origin: "https://box2.example.ts.net" }));
    if (/ remote take/.test(cmd)) return ((two.on = / --on/.test(cmd)), st());
    if (/ remote (give|disable)/.test(cmd)) return ((two.on = false), st());
    if (/ remote status/.test(cmd)) return st();
    if (/ remote export/.test(cmd)) return ok("");
    return run("box", cmd, stdin); // the checks: box2's machine is like box's
  };
  const q2 = panel(run2, async () => {}, () => "/x", 1500);
  const [a, b] = await Promise.all([q2.move("box"), q2.move("box2")]);
  expect(a.status?.at).toBe("box");
  expect(b.status?.at).toBe("box2");
  expect(readRemote().at).toBe("box2");
  expect([box.on, two.on]).toEqual([false, true]); // box was handed to box2 and stopped
  expect(existsSync(service())).toBe(false);
  writeFileSync(hosts, "box\nother\n");
});

test("give: a tailscale that won't serve the moved page fails the hand-over, the old panel left running", async () => {
  // Not the mock: real remote-cli with launchctl, systemctl and tailscale stand-ins on PATH, logging their calls.
  const m = join(home, "machine"), bin = join(m, "bin"), log = join(m, "calls");
  mkdirSync(bin, { recursive: true });
  const fake = (name: string, body: string) => (writeFileSync(join(bin, name), `#!/bin/sh\necho "${name} $*" >> ${log}\n${body}\n`), Bun.spawnSync(["chmod", "+x", join(bin, name)]));
  fake("launchctl", 'case "$1" in print) echo "state = running";; esac');
  fake("systemctl", 'case "$2" in is-active) echo active;; esac');
  fake("tailscale", `case "$1 $2" in
  "status --json") echo '{"CertDomains":["mac.example.ts.net"],"Self":{"DNSName":"mac.example.ts.net."}}';;
  "serve status") echo "|-- / proxy http://127.0.0.1:7787";;
  "serve --bg") [ -n "$OK" ] && exit 0; echo "serving files is not supported here" >&2; exit 1;;
esac`);
  const svc = process.platform === "linux" ? join(m, "systemd/user/duckdock-remote.service") : join(m, "Library/LaunchAgents/dev.askrubberduck.duckdock.remote.plist");
  mkdirSync(join(svc, ".."), { recursive: true });
  writeFileSync(svc, "x");
  const env = { PATH: `${bin}:/usr/bin:/bin`, HOME: m, XDG_CONFIG_HOME: m, TMPDIR: m, DUCKDOCK_BUILD: "1.test", TERM: "dumb" };
  const r = Bun.spawnSync([process.execPath, join(import.meta.dir, "../main.ts"), "remote", "give", "https://box.example.ts.net"], { env, stdout: "pipe", stderr: "pipe" });
  expect(r.exitCode).not.toBe(0);
  expect(r.stderr.toString()).toContain("serving files is not supported here");
  expect(existsSync(svc)).toBe(true); // still there, still running
  const calls = readFileSync(log, "utf8");
  expect(calls).not.toMatch(/bootout|disable|serve --https=443 off/);
  expect(existsSync(join(m, "duckdock", "prefs.json")) ? readFileSync(join(m, "duckdock", "prefs.json"), "utf8") : "").not.toContain("remoteMovedTo"); // no phone told

  // Served: the moved dir in front, then the panel stopped (tailscale serve no longer proxies it: left as it is).
  const ok = Bun.spawnSync([process.execPath, join(import.meta.dir, "../main.ts"), "remote", "give", "https://box.example.ts.net"], { env: { ...env, OK: "1" }, stdout: "pipe", stderr: "pipe" });
  expect(ok.exitCode).toBe(0);
  expect(readFileSync(log, "utf8")).toContain(`tailscale serve --bg ${join(m, "duckdock", "moved")}`);
  expect(readFileSync(log, "utf8")).toMatch(process.platform === "linux" ? /systemctl --user disable --now/ : /launchctl bootout/);
  expect(existsSync(svc)).toBe(false);
  expect(JSON.parse(readFileSync(join(m, "duckdock", "prefs.json"), "utf8")).remoteMovedTo).toBe("https://box.example.ts.net"); // told once served
}, 20_000);
}
