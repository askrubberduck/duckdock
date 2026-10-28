import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, statSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { fake } from "../adapters/fake.ts";
import { createClient } from "../client/conn.ts";
import { openState } from "../client/state.ts";
import { startServer } from "../hostd/server.ts";
import { stopHostd, testHome } from "../test-hostd.ts";

// The real TUI against a hostd of the test's own (fake agents), in a tmux server on a private socket; its client
// config (state.db) in a temp XDG_CONFIG_HOME.
const home = await testHome("dd-drafts-");
const cfg = join(home, "cfg");
const server = (await startServer(home, () => fake))!;
const was = process.env.DUCKDOCK_HOME;
process.env.DUCKDOCK_HOME = home; // this client's local; put back after
const client = createClient(["local"]);
const sock = `dd-drafts-test-${process.pid}`;
const tmux = (...a: string[]) => Bun.spawnSync(["tmux", "-L", sock, ...a], { stdout: "pipe", stderr: "pipe" });
const screen = () => tmux("capture-pane", "-p", "-t", "tui").stdout.toString();
afterAll(async () => {
  tmux("kill-server");
  await client.removeHost("local");
  if (was === undefined) delete process.env.DUCKDOCK_HOME;
  else process.env.DUCKDOCK_HOME = was;
  await server.stop();
  await stopHostd(home);
  await rm(home, { recursive: true, force: true });
});
async function until(what: string, ok: (s: string) => boolean) {
  for (let i = 0; i < 100; i++) {
    const s = screen();
    if (ok(s)) return s;
    await Bun.sleep(100);
  }
  throw new Error(`TUI never showed ${what}:\n${screen()}`);
}
const start = () => {
  tmux("kill-server");
  const cmd = `DUCKDOCK_BUILD=${process.env.DUCKDOCK_BUILD} DUCKDOCK_HOME=${home} XDG_CONFIG_HOME=${cfg} DUCKDOCK_LANG=en ${process.execPath} ${join(import.meta.dir, "main.tsx")}`;
  tmux("-f", "/dev/null", "new-session", "-d", "-s", "tui", "-x", "160", "-y", "40", cmd);
};
// The palette's quit (^c would clear the draft), its confirm (a draft is unsent), y once CONFIRM_DELAY passed.
const quit = async () => {
  tmux("send-keys", "-t", "tui", "C-k");
  await Bun.sleep(300);
  tmux("send-keys", "-t", "tui", "-l", "quit");
  await Bun.sleep(300);
  tmux("send-keys", "-t", "tui", "Enter");
  await Bun.sleep(600);
  tmux("send-keys", "-t", "tui", "y");
  for (let i = 0; i < 50 && tmux("has-session", "-t", "tui").exitCode === 0; i++) await Bun.sleep(100);
  expect(tmux("has-session", "-t", "tui").exitCode).not.toBe(0);
};
const file = join(cfg, "duckdock", "state.db");
let chat = ""; // its key
const drafts = () => { const s = openState(join(cfg, "duckdock")), d = Object.fromEntries(Object.entries(s.snapshot().drafts).filter(([, x]) => x.text)); s.close(); return d; };
const it = test.skipIf(!Bun.which("tmux")); // in order: each starts from the one before

beforeAll(async () => {
  for (let i = 0; i < 100 && !client.hosts()[0]?.connected; i++) await Bun.sleep(50);
  const dir = join(home, "alpha");
  mkdirSync(dir);
  const p = await client.call("local", "project.add", { path: dir });
  const w = await client.call("local", "workspace.create", { project: p.id, mode: "folder" });
  chat = `local/${(await client.call("local", "session.create", { workspace: w.id, agent: "claude", permission: "bypass", prompt: "alpha" })).id}`;
});

it("a draft typed and not sent is in the composer again after quitting and a new start", async () => {
  start();
  await until("the chat", (s) => s.includes("echo: alpha"));
  tmux("send-keys", "-t", "tui", "-l", "half a thought");
  await until("the typed draft", (s) => s.includes("half a thought"));
  await quit(); // at once: the save on quit, not the one after typing
  expect(statSync(file).mode & 0o777).toBe(0o600);
  start();
  await until("the draft after the restart", (s) => s.includes("half a thought"));
}, 30_000);

it("the terminal killed under it keeps the draft too; sending it removes it", async () => {
  tmux("send-keys", "-t", "tui", "-l", " more");
  await until("the longer draft", (s) => s.includes("half a thought more"));
  start(); // kill-server: SIGHUP
  await until("the longer draft after the kill", (s) => s.includes("half a thought more"));
  for (const k of ["Enter", "Enter"]) tmux("send-keys", "-t", "tui", k), await Bun.sleep(300); // the chats list's enter: the composer; then send
  await until("the composer emptied", (s) => !s.includes("› half a thought more"));
  await quit();
  expect(drafts()).toEqual({});
}, 30_000);

it("a draft written elsewhere shows in the open composer; typing on is the TUI's, not a conflict", async () => {
  start();
  await until("the chat", (s) => s.includes("echo: alpha"));
  const s = openState(join(cfg, "duckdock"));
  s.apply({ client: "other", from: 1, ops: [{ t: "draft", key: chat, text: "from the app", base: 0 }] });
  await until("the other's draft", (x) => x.includes("from the app"));
  tmux("send-keys", "-t", "tui", "-l", " and more");
  await until("typed on", (x) => x.includes("from the app and more"));
  await quit();
  expect(s.snapshot()).toMatchObject({ drafts: { [chat]: { text: "from the app and more" } }, lost: [] });
  s.close();
}, 30_000);
