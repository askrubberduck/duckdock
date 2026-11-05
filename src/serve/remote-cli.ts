// `duckdock remote`: pair, list and revoke the devices of `serve --remote` (devices.ts), read their journal, and turn
// remote access on or off: its LaunchAgent loaded and `tailscale serve --bg <port>` in front, or neither (setRemote,
// also Settings › Devices and the TUI's /devices). Under DUCKDOCK_MOCK only the plist file: no launchctl, no tailscale.
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { PREFS, readRemote } from "../client/prefs.ts";
import { self } from "../hostd/bridge.ts";
import { CODE_MS, node, openDevices, proxies, tailscale, whyNotServed } from "./devices.ts";

export const LABEL = "dev.askrubberduck.duckdock.remote";
// Under DUCKDOCK_MOCK beside the mock prefs: a mock toggle must never touch the real agent.
export const plistPath = () => join(process.env.DUCKDOCK_MOCK ? dirname(PREFS) : join(homedir(), "Library/LaunchAgents"), `${LABEL}.plist`);
const xml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
// Started by launchd as the user, kept alive; its log beside the prefs.
export function plist(argv = [...self(), "serve", "--remote"], log = join(dirname(PREFS), "remote.log")) {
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

// Remote access as Settings › Devices shows it: on, its plist written; running, launchd runs it; why, the reason it
// serves no phone while on (not running, no HTTPS certificates, tailscale serve not in front).
export type RemoteStatus = { on: boolean; running: boolean; port: number; origin?: string; why?: string };
const gui = () => `gui/${process.getuid?.() ?? 0}`;
function launchctl(...args: string[]) {
  const r = Bun.spawnSync(["launchctl", ...args], { stdout: "pipe", stderr: "pipe", timeout: 5000 });
  return { ok: r.exitCode === 0, out: `${r.stdout.toString()}${r.stderr.toString()}`.trim() };
}
export function remoteStatus(): RemoteStatus {
  const on = existsSync(plistPath()), { port } = readRemote(), { origin } = node();
  if (process.env.DUCKDOCK_MOCK) return { on, running: on, port, origin };
  const agent = on ? launchctl("print", `${gui()}/${LABEL}`) : undefined, running = !!agent?.ok && /\bstate = running\b/.test(agent.out);
  const why = !on ? undefined : !running ? `not running: see ${join(dirname(PREFS), "remote.log")}` : whyNotServed(tailscale("status", "--json"), tailscale("serve", "status"), port);
  return { on, running, port, origin, why };
}
// On: the plist (this binary's), loaded unless it is, and tailscale serve in front of the port. Off: unloaded, the
// plist gone, and tailscale serve off if it fronts this port (someone else's config is left alone).
export function setRemote(on: boolean): RemoteStatus {
  const f = plistPath(), { port } = readRemote(), mock = !!process.env.DUCKDOCK_MOCK;
  if (on) {
    mkdirSync(dirname(f), { recursive: true });
    writeFileSync(f, plist());
    if (!mock && !launchctl("print", `${gui()}/${LABEL}`).ok) {
      const r = launchctl("bootstrap", gui(), f);
      if (!r.ok) throw new Error(`launchctl bootstrap: ${r.out}`);
    }
    if (!mock && !proxies(tailscale("serve", "status").out, port)) {
      const r = tailscale("serve", "--bg", String(port));
      if (!r.ok) throw new Error(`tailscale serve --bg ${port}: ${r.out || "failed (are HTTPS certificates on in the tailnet?)"}`);
    }
  } else {
    if (!mock) {
      launchctl("bootout", `${gui()}/${LABEL}`); // not loaded: nothing to do
      if (proxies(tailscale("serve", "status").out, port)) tailscale("serve", "--https=443", "off");
    }
    rmSync(f, { force: true });
  }
  return remoteStatus();
}
const say = (s: RemoteStatus) => console.log(!s.on ? "remote access off" : `remote access on, port ${s.port}${s.origin ? `, ${s.origin}` : ""}${s.why ? `\nnot serving: ${s.why}` : ""}`);

const USAGE = "usage: duckdock remote pair [name] | devices | revoke <id> | log [id] | enable | disable | status";
const when = (ms: number | null) => (ms ? new Date(ms).toLocaleString() : "never");

export async function main([sub, ...rest]: string[]) {
  switch (sub) {
    case "pair": {
      const d = openDevices(), code = d.issue(rest.join(" ") || "device");
      const { origin, login } = node();
      console.log(`code ${code}: one try, for ${CODE_MS / 60_000} minutes`);
      console.log(origin ? `open ${origin}/ on the device, signed in to the tailnet as ${login ?? "this node's owner"}` : "no tailnet address: is tailscale up? (or set remoteOrigin in the prefs)");
      return;
    }
    case "devices": {
      const list = openDevices().list();
      if (!list.length) return console.log("no paired devices");
      for (const x of list) console.log(`${x.id}  ${x.name}  ${x.login}  paired ${when(x.created)}  last seen ${when(x.seen)}`);
      return;
    }
    case "revoke": {
      if (!rest[0]) break;
      if (!openDevices().revoke(rest[0])) return void (console.error(`no device ${rest[0]}`), (process.exitCode = 1));
      return console.log(`revoked ${rest[0]}: its sockets close now`);
    }
    case "log": {
      for (const a of openDevices().actions(50, rest[0]).reverse()) console.log(`${new Date(a.at).toLocaleString()}  ${a.device}  ${a.refused ? "REFUSED " : ""}${a.op}  ${a.params}`);
      return;
    }
    case "enable":
    case "disable":
      return say(setRemote(sub === "enable"));
    case "status":
      return say(remoteStatus());
  }
  console.error(USAGE);
  process.exit(2);
}
