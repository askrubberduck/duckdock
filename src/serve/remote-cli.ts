// `duckdock remote`: pair, list and revoke the devices of `serve --remote` (devices.ts), read their journal, and write
// or remove its LaunchAgent. enable/disable only write files and print the launchctl command: loading the agent is
// the user's step.
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { PREFS, readRemote } from "../client/prefs.ts";
import { self } from "../hostd/bridge.ts";
import { CODE_MS, node, openDevices } from "./devices.ts";

export const LABEL = "dev.askrubberduck.duckdock.remote";
export const plistPath = () => join(homedir(), "Library/LaunchAgents", `${LABEL}.plist`);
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

const USAGE = "usage: duckdock remote pair [name] | devices | revoke <id> | log [id] | enable | disable";
const when = (ms: number | null) => (ms ? new Date(ms).toLocaleString() : "never");

export async function main([sub, ...rest]: string[]) {
  const uid = process.getuid?.() ?? 0;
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
    case "enable": {
      const f = plistPath();
      mkdirSync(dirname(f), { recursive: true });
      writeFileSync(f, plist());
      const { port } = readRemote();
      console.log(`wrote ${f}\nload it:   launchctl bootstrap gui/${uid} ${f}\nfront it:  tailscale serve --bg ${port}`);
      console.log("tailscale serve must give it / on port 443 alone (the page's origin is https://<node>.ts.net); serving it elsewhere, set remoteOrigin in the prefs");
      return;
    }
    case "disable": {
      const f = plistPath();
      if (!existsSync(f)) return console.log(`no ${f}`);
      rmSync(f);
      console.log(`removed ${f}\nif loaded: launchctl bootout gui/${uid}/${LABEL}`);
      return;
    }
  }
  console.error(USAGE);
  process.exit(2);
}
