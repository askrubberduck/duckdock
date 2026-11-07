import { expect, test } from "bun:test";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openDevices } from "../serve/devices.ts";
import { tuiHarness } from "./tui-harness.ts";

const { home, tmux, until, keys, launch, tuiCmd } = tuiHarness();

// /devices: serve --remote's devices, from remote.db beside this TUI's prefs (TMPDIR's duckdock-mock).
test.skipIf(!Bun.which("tmux"))(
  "/devices (remote lab): access off, then on; pair shows the code and the address as text; a device's row revokes it after y",
  async () => {
    const conf = join(home, "dev", "duckdock-mock");
    mkdirSync(conf, { recursive: true });
    writeFileSync(
      join(conf, "prefs.json"),
      JSON.stringify({ remoteOrigin: "https://mac.example.ts.net", remoteLogin: "me@example.com", labs: ["remote"] }),
    );
    const db = openDevices(conf);
    db.pair(db.issue("Old phone"), "me@example.com");
    launch(tuiCmd(`TMPDIR=${join(home, "dev")}`));
    await until("the workspaces", (s) => s.includes("Request logging"));
    await keys("C-k");
    tmux("send-keys", "-t", "tui", "-l", "devices");
    await until("the devices row", (s) => /│› Devices: pair a phone, revoke one\s+\/devices│/.test(s));
    await keys("Enter");
    await until(
      "access off",
      (s) =>
        /Remote access\s+off/.test(s) &&
        s.includes("Turn remote access on to pair a phone.") &&
        /Old phone {2}me@example\.com\s+never seen/.test(s),
    );
    await until(
      "where it runs: this Mac, then the connected hosts",
      (s) => s.includes("── Runs on ──") && /This Mac\s+✓/.test(s) && s.includes("server-1"),
    );
    tmux("send-keys", "-t", "tui", "-l", "server-1"); // the filter: its row alone
    await keys("Enter");
    await until("the question", (s) => s.includes("Move the remote panel to server-1?"));
    await Bun.sleep(400); // CONFIRM_DELAY
    await keys("y");
    // Not in this client's hosts file (the mock's hosts are made up): refused, listed, nothing moved.
    await until(
      "refused",
      (s) =>
        s.includes("Not moved: server-1 lacks") &&
        s.includes("server-1 is not one of the hosts") &&
        /This Mac\s+✓/.test(s),
    );
    await keys("Enter"); // the access row: on (mock: the plist beside the prefs only)
    await until("access on", (s) => /Remote access\s+on/.test(s) && s.includes("+ Add a device"));
    expect(existsSync(join(conf, "dev.askrubberduck.duckdock.remote.plist"))).toBe(true);

    await keys("Down", "Down", "Enter"); // past the status line, + Add a device: its name first
    await until("the name", (s) => s.includes("Device name") && s.includes("iPhone"));
    await keys("Enter");
    const s = await until("the code", (s) =>
      /Code [A-HJKMNP-Z2-9]{4}-[A-HJKMNP-Z2-9]{4}: one try, for 5 minutes\./.test(s),
    );
    expect(s).toContain("On the device open https://mac.example.ts.net/, signed in to the"); // wrapped
    expect(s).toContain("tailnet as me@example.com.");
    const code = /Code (\w{4})-(\w{4})/.exec(s)!.slice(1).join("");
    expect(db.pair(code, "me@example.com")!.name).toBe("iPhone"); // the one the TUI just issued

    await keys("Escape");
    await keys("C-k");
    tmux("send-keys", "-t", "tui", "-l", "devices");
    await keys("Enter");
    await until("both", (s) => s.includes("Old phone") && /iPhone {2}me@example\.com/.test(s));
    await keys("Down", "Down", "Down", "Enter"); // Old phone
    await until("the question", (s) => s.includes("Revoke Old phone?"));
    await Bun.sleep(400); // CONFIRM_DELAY
    await keys("y");
    await until("the list without it", (s) => s.includes("+ Add a device") && !s.includes("Old phone"));
    expect(db.list().map((d) => d.name)).toEqual(["iPhone"]);
    db.close();
  },
  30_000,
);
