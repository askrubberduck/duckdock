import { expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openDevices } from "../serve/devices.ts";
import { tuiHarness } from "./tui-harness.ts";

const { home, tmux, until, keys, launch, tuiCmd } = tuiHarness();

// /devices: serve --remote's devices, from remote.db beside this TUI's prefs (TMPDIR's duckdock-mock).
test.skipIf(!Bun.which("tmux"))("/devices: pair shows the code and the address as text; a device's row revokes it after y", async () => {
  const conf = join(home, "dev", "duckdock-mock");
  mkdirSync(conf, { recursive: true });
  writeFileSync(join(conf, "prefs.json"), JSON.stringify({ remoteOrigin: "https://mac.example.ts.net", remoteLogin: "me@example.com" }));
  const db = openDevices(conf);
  db.pair(db.issue("Old phone"), "me@example.com");
  launch(tuiCmd(`TMPDIR=${join(home, "dev")}`));
  await until("the workspaces", (s) => s.includes("Request logging"));
  await keys("C-k");
  tmux("send-keys", "-t", "tui", "-l", "devices");
  await until("the devices row", (s) => /│› Devices: pair a phone, revoke one\s+\/devices│/.test(s));
  await keys("Enter");
  await until("the list", (s) => s.includes("+ Add a device") && /Old phone {2}me@example\.com\s+never seen/.test(s));

  await keys("Enter"); // + Add a device: its name first
  await until("the name", (s) => s.includes("Device name") && s.includes("iPhone"));
  await keys("Enter");
  const s = await until("the code", (s) => /Code [A-HJKMNP-Z2-9]{4}-[A-HJKMNP-Z2-9]{4}: one try, for 5 minutes\./.test(s));
  expect(s).toContain("On the device open https://mac.example.ts.net/, signed in to the"); // wrapped
  expect(s).toContain("tailnet as me@example.com.");
  const code = /Code (\w{4})-(\w{4})/.exec(s)!.slice(1).join("");
  expect(db.pair(code, "me@example.com")!.name).toBe("iPhone"); // the one the TUI just issued

  await keys("Escape");
  await keys("C-k");
  tmux("send-keys", "-t", "tui", "-l", "devices");
  await keys("Enter");
  await until("both", (s) => s.includes("Old phone") && /iPhone {2}me@example\.com/.test(s));
  await keys("Down", "Enter"); // Old phone
  await until("the question", (s) => s.includes("Revoke Old phone?"));
  await Bun.sleep(400); // CONFIRM_DELAY
  await keys("y");
  await until("the list without it", (s) => s.includes("+ Add a device") && !s.includes("Old phone"));
  expect(db.list().map((d) => d.name)).toEqual(["iPhone"]);
  db.close();
}, 30_000);
