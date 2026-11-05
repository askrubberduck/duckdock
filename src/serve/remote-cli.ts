// `duckdock remote`: pair, list and revoke the devices of `serve --remote` (devices.ts), read their journal, and turn
// remote access on or off: its service (a LaunchAgent on macOS, a systemd user unit on Linux) running and
// `tailscale serve --bg <port>` in front, or neither (setRemote, also Settings › Devices and the TUI's /devices). export,
// take and give move the panel between machines (panel.ts, which runs them on a host over ssh with --json answers).
// Under DUCKDOCK_MOCK only the service file: no launchctl, systemctl or tailscale.
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { PREFS, readRemote, writePrefs } from "../client/prefs.ts";
import { self } from "../hostd/bridge.ts";
import { CODE_MS, node, openDevices, proxies, tailscale, whyNotServed } from "./devices.ts";
import type { Issued } from "./wire.ts";
import { createTickets, type Trackers } from "../tickets.ts";

export const LABEL = "dev.askrubberduck.duckdock.remote";
export const UNIT = "duckdock-remote.service";
const LINUX = process.platform === "linux";
const LOG = () => join(dirname(PREFS), "remote.log");
// Under DUCKDOCK_MOCK beside the mock prefs: a mock toggle must never touch the real agent.
export const plistPath = () => join(process.env.DUCKDOCK_MOCK ? dirname(PREFS) : join(homedir(), "Library/LaunchAgents"), `${LABEL}.plist`);
export const unitPath = () => join(process.env.DUCKDOCK_MOCK ? dirname(PREFS) : join(process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config"), "systemd/user"), UNIT);
const servicePath = () => (LINUX ? unitPath() : plistPath());
const xml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
// Started by launchd as the user, kept alive; its log beside the prefs.
export function plist(argv = [...self(), "serve", "--remote"], log = LOG()) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array>
${argv.map((a) => `    <string>${xml(a)}</string>`).join("\n")}
  </array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ProcessType</key><string>Background</string>
  <key>StandardOutPath</key><string>${xml(log)}</string>
  <key>StandardErrorPath</key><string>${xml(log)}</string>
</dict>
</plist>
`;
}
// The same under systemd --user: started with the user's manager (lingering keeps it past logout), restarted if it dies.
const sd = (s: string) => `"${s.replace(/[\\"]/g, "\\$&").replace(/%/g, "%%")}"`;
export function unit(argv = [...self(), "serve", "--remote"], log = LOG()) {
  return `[Unit]
Description=duckdock remote panel (serve --remote)

[Service]
ExecStart=${argv.map(sd).join(" ")}
Restart=always
RestartSec=2
StandardOutput=append:${log.replace(/%/g, "%%")}
StandardError=append:${log.replace(/%/g, "%%")}

[Install]
WantedBy=default.target
`;
}

// Remote access as Settings › Devices shows it: on, its service file written; running, launchd or systemd runs it; why,
// the reason it serves no phone while on (not running, no HTTPS certificates, tailscale serve not in front); at, the
// machine it runs on (panel.ts: "local" or a host alias).
export type RemoteStatus = { on: boolean; running: boolean; port: number; origin?: string; why?: string; at?: string };
const gui = () => `gui/${process.getuid?.() ?? 0}`;
const spawn = (argv: string[]) => {
  const r = Bun.spawnSync(argv, { stdout: "pipe", stderr: "pipe", timeout: 10_000 });
  return { ok: r.exitCode === 0, out: `${r.stdout.toString()}${r.stderr.toString()}`.trim() };
};
const launchctl = (...args: string[]) => spawn(["launchctl", ...args]);
const systemctl = (...args: string[]) => spawn(["systemctl", "--user", ...args]);
function running() {
  if (LINUX) return systemctl("is-active", UNIT).out === "active";
  const agent = launchctl("print", `${gui()}/${LABEL}`);
  return agent.ok && /\bstate = running\b/.test(agent.out);
}
export function remoteStatus(): RemoteStatus {
  const on = existsSync(servicePath()), { port } = readRemote(), { origin } = node();
  if (process.env.DUCKDOCK_MOCK) return { on, running: on, port, origin };
  const up = on && running();
  const why = !on ? undefined : !up ? `not running: see ${LOG()}` : whyNotServed(tailscale("status", "--json"), tailscale("serve", "status"), port);
  return { on, running: up, port, origin, why };
}
// On: the service file (this binary's), started unless it is, and tailscale serve in front of the port. Off: stopped,
// the file gone, and tailscale serve off if it fronts this port (someone else's config is left alone).
export function setRemote(on: boolean): RemoteStatus {
  const f = servicePath(), { port } = readRemote(), mock = !!process.env.DUCKDOCK_MOCK;
  if (on) {
    mkdirSync(dirname(f), { recursive: true });
    writeFileSync(f, LINUX ? unit() : plist());
    if (!mock && LINUX) {
      systemctl("daemon-reload");
      const r = systemctl("enable", "--now", UNIT);
      if (!r.ok) throw new Error(`systemctl --user enable --now ${UNIT}: ${r.out}`);
    } else if (!mock && !launchctl("print", `${gui()}/${LABEL}`).ok) {
      const r = launchctl("bootstrap", gui(), f);
      if (!r.ok) throw new Error(`launchctl bootstrap: ${r.out}`);
    }
    if (!mock && !proxies(tailscale("serve", "status").out, port)) {
      const r = tailscale("serve", "--bg", String(port));
      if (!r.ok) throw new Error(`tailscale serve --bg ${port}: ${r.out || "failed (are HTTPS certificates on in the tailnet?)"}`);
    }
  } else {
    if (!mock) {
      if (LINUX) systemctl("disable", "--now", UNIT);
      else launchctl("bootout", `${gui()}/${LABEL}`); // not loaded: nothing to do
      if (proxies(tailscale("serve", "status").out, port)) tailscale("serve", "--https=443", "off");
    }
    rmSync(f, { force: true });
    if (!mock && LINUX) systemctl("daemon-reload");
  }
  return remoteStatus();
}
// A new pairing code (devices.ts) with this node's address and owner.
export function issue(name: string): Issued {
  const now = Date.now(), d = openDevices();
  try {
    return { code: d.issue(name.trim().slice(0, 64) || "device", now), expires: now + CODE_MS, ...node() };
  } finally { d.close(); }
}

// What a panel takes to another machine (panel.ts): remote.db (base64; "": none) always; to a host also the client's
// prefs, its hosts (but that one), duckdock's ssh_config (each host's block, its hostd's path) and trackers.json, so the
// panel there reaches what this one did.
export type Bundle = { devices: string; prefs?: Record<string, unknown>; hosts?: string[]; ssh?: string; trackers?: string };
const put = (file: string, data: string | Uint8Array, mode = 0o600) => {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(`${file}.${process.pid}.tmp`, data, { mode });
  renameSync(`${file}.${process.pid}.tmp`, file); // an open remote.db keeps the old inode
};
export function exportDevices(dir = dirname(PREFS)) {
  try { return readFileSync(join(dir, "remote.db")).toString("base64"); } catch { return ""; }
}
// The bundle's files in place of this machine's, then on (as the old one was) or not.
export function take(b: Bundle, on: boolean, dir = dirname(PREFS)): RemoteStatus {
  if (b.devices) put(join(dir, "remote.db"), Buffer.from(b.devices, "base64"));
  else rmSync(join(dir, "remote.db"), { force: true });
  if (b.trackers !== undefined) put(join(dir, "trackers.json"), b.trackers);
  if (b.hosts) put(join(dir, "hosts"), b.hosts.map((h) => `${h}\n`).join(""), 0o644);
  if (b.ssh !== undefined) put(join(dir, "ssh_config"), b.ssh);
  writePrefs({ ...b.prefs, remoteMovedTo: null }, join(dir, "prefs.json"));
  return on ? setRemote(true) : remoteStatus();
}
// The page left at the old address once the panel moved: a phone that comes back later (asleep during the move) goes on
// to origin with the token it keeps here (pair.tsx movedUrl's fragment). Served by tailscaled itself, no process of ours.
export const movedPage = (origin: string) => `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>duckdock moved</title>
<p>duckdock moved to <a href="${origin}/">${origin}</a>.</p>
<script>try { var t = localStorage.getItem("duckdock.device") || ""; location.replace("${origin}/" + (/^[0-9a-f]{64}$/.test(t) ? "#token=" + t : "")); } catch (e) {}</script>
`;
// Handed to origin: the running panel tells its connected phones (remote.ts watches remoteMovedTo); then tailscale serve
// fronts the moved dir instead of it: movedPage at / for a page that loads, and /pair answering {moved} for an open app
// whose socket fails and asks there (pair.tsx stillPairs). Only once that is in place is the panel stopped: a tailscale
// that can't serve it (a sandboxed Mac App Store one serves no files) fails the hand-over, the old panel still up.
export async function give(origin: string, dir = dirname(PREFS), wait = 2000): Promise<RemoteStatus> {
  if (origin && !/^https:\/\/[\w.-]+(:\d+)?$/.test(origin)) throw new Error(`not an https origin: ${origin}`);
  writePrefs({ remoteMovedTo: origin }, join(dir, "prefs.json"));
  if (remoteStatus().on && origin) {
    await Bun.sleep(wait);
    const moved = join(dir, "moved");
    put(join(moved, "index.html"), movedPage(origin), 0o644);
    put(join(moved, "pair"), JSON.stringify({ moved: origin }), 0o644);
    if (!process.env.DUCKDOCK_MOCK) {
      const r = tailscale("serve", "--bg", moved);
      if (!r.ok) writePrefs({ remoteMovedTo: null }, join(dir, "prefs.json"));
      if (!r.ok) throw new Error(`tailscale serve --bg ${moved}: ${r.out || "failed"} (the page that sends phones on to ${origin}; a Mac App Store Tailscale serves no files: use the standalone one)`);
    }
  }
  return setRemote(false); // tailscale serve no longer proxies the port: the moved dir stays
}
// Which of the trackers set can't be reached with their credentials from here: "jira: 401 …" each.
export async function trackersFail(t: Trackers): Promise<string[]> {
  const tk = createTickets(() => t);
  const kinds = (["linear", "jira"] as const).filter((k) => t[k]);
  return (await Promise.all(kinds.map((k) => tk.test(k).then(() => "", (e) => `${k}: ${String((e as Error)?.message ?? e)}`)))).filter(Boolean);
}
const say = (s: RemoteStatus) => console.log(!s.on ? "remote access off" : `remote access on, port ${s.port}${s.origin ? `, ${s.origin}` : ""}${s.why ? `\nnot serving: ${s.why}` : ""}`);

const USAGE = "usage: duckdock remote pair [name] | devices | revoke <id> | log [id] | enable | disable | status  [--json]";
const when = (ms: number | null) => (ms ? new Date(ms).toLocaleString() : "never");

export async function main(argv: string[]) {
  const json = argv.includes("--json"), [sub, ...rest] = argv.filter((a) => a !== "--json");
  const out = (v: unknown, text: () => void) => (json ? console.log(JSON.stringify(v)) : text());
  switch (sub) {
    case "pair": {
      const r = issue(rest.join(" "));
      return out(r, () => {
        console.log(`code ${r.code}: one try, for ${CODE_MS / 60_000} minutes`);
        console.log(r.origin ? `open ${r.origin}/ on the device, signed in to the tailnet as ${r.login ?? "this node's owner"}` : "no tailnet address: is tailscale up? (or set remoteOrigin in the prefs)");
      });
    }
    case "devices": {
      const list = openDevices().list();
      return out(list, () => {
        if (!list.length) return console.log("no paired devices");
        for (const x of list) console.log(`${x.id}  ${x.name}  ${x.login}  paired ${when(x.created)}  last seen ${when(x.seen)}`);
      });
    }
    case "revoke": {
      if (!rest[0]) break;
      if (!openDevices().revoke(rest[0])) return void (console.error(`no device ${rest[0]}`), (process.exitCode = 1));
      return out({}, () => console.log(`revoked ${rest[0]}: its sockets close now`));
    }
    case "log": {
      for (const a of openDevices().actions(50, rest[0]).reverse()) console.log(`${new Date(a.at).toLocaleString()}  ${a.device}  ${a.refused ? "REFUSED " : ""}${a.op}  ${a.params}`);
      return;
    }
    case "enable":
    case "disable": {
      const s = setRemote(sub === "enable");
      return out(s, () => say(s));
    }
    case "status": {
      const s = remoteStatus();
      return out(s, () => say(s));
    }
    // panel.ts's, over ssh: remote.db as base64; the bundle on stdin; trackers.json on stdin, the unreachable ones;
    // handed to an origin.
    case "export":
      return console.log(exportDevices());
    case "take":
      return console.log(JSON.stringify(take(JSON.parse(await Bun.stdin.text()), rest.includes("--on"))));
    case "trackers":
      return console.log(JSON.stringify(await trackersFail(JSON.parse(await Bun.stdin.text()))));
    case "give":
      if (!rest[0]) break;
      return console.log(JSON.stringify(await give(rest[0])));
  }
  console.error(USAGE);
  process.exit(2);
}
