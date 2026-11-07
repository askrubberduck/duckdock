import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { fake } from "../adapters/fake.ts";
import { createClient } from "../client/conn.ts";
import { startServer } from "../hostd/server.ts";
import { stopHostd, testHome } from "../test-hostd.ts";
import { tuiHarness } from "./tui-harness.ts";

// The real TUI against a hostd of the test's own (fake agents), in a tmux server on a private socket; its client
// config (last.json) in a temp XDG_CONFIG_HOME.
const home = await testHome("dd-last-");
const cfg = join(home, "cfg");
const server = (await startServer(home, () => fake))!;
const was = process.env.DUCKDOCK_HOME;
process.env.DUCKDOCK_HOME = home; // this client's local; put back after
const client = createClient(["local"]);
const { tmux, until, keys, launch } = tuiHarness();
afterAll(async () => {
  tmux("kill-server");
  await client.removeHost("local");
  if (was === undefined) delete process.env.DUCKDOCK_HOME;
  else process.env.DUCKDOCK_HOME = was;
  await server.stop();
  await stopHostd(home);
  await rm(home, { recursive: true, force: true });
});
const start = () =>
  launch(
    `DUCKDOCK_BUILD=${process.env.DUCKDOCK_BUILD} DUCKDOCK_HOME=${home} XDG_CONFIG_HOME=${cfg} DUCKDOCK_LANG=en ${process.execPath} ${join(import.meta.dir, "main.tsx")}`,
  );
// The open chat's transcript: its first message echoed.
const open = (s: string) => s.match(/echo: (alpha|bravo)/g)?.join() ?? "";
// ^c ^c, then the TUI's exit ends its tmux session.
const quit = async () => {
  await keys("C-c", "C-c");
  for (let i = 0; i < 50 && tmux("has-session", "-t", "tui").exitCode === 0; i++) await Bun.sleep(100);
  expect(tmux("has-session", "-t", "tui").exitCode).not.toBe(0);
};
const it = test.skipIf(!Bun.which("tmux")); // in order: each starts from the one before

beforeAll(async () => {
  for (let i = 0; i < 100 && !client.hosts()[0]?.connected; i++) await Bun.sleep(50);
  for (const name of ["alpha", "bravo"]) {
    const dir = join(home, name);
    mkdirSync(dir);
    const p = await client.call("local", "project.add", { path: dir });
    const w = await client.call("local", "workspace.create", { project: p.id, mode: "folder" });
    await client.call("local", "session.create", {
      workspace: w.id,
      agent: "claude",
      permission: "bypass",
      prompt: name,
    });
  }
});

it("the chat open when the TUI was killed is open on the next start", async () => {
  start();
  await until("the first chat (the usual start)", (s) => open(s) === "echo: alpha");
  await keys("Tab"); // the workspaces panel
  await keys("Down", "Down"); // past the other project's row to its workspace
  await until("the bravo chat", (s) => open(s) === "echo: bravo");
  start(); // the terminal killed under it (launch's kill-session: SIGHUP), not a quit: remembered as it changed
  await until("the bravo chat again", (s) => open(s) === "echo: bravo");
}, 30_000);

it("the chat open on quitting is open on the next start", async () => {
  await quit();
  start();
  await until("the bravo chat after a quit", (s) => open(s) === "echo: bravo");
  await quit();
}, 30_000);

it("the remembered chat removed: the usual start, no error", async () => {
  const s = (await client.call("local", "session.list", {})).find((x) => x.title === "bravo")!;
  await client.call("local", "session.remove", { session: s.id });
  start();
  const again = await until("the usual start", (s) => open(s) === "echo: alpha");
  expect(again).not.toContain("✕");
  await quit();
}, 30_000);
