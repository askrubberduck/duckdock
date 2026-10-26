import { afterAll, beforeAll, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// The real TUI on a real hostd (both from source) whose claude is fixtures/fake-claude.ts under the Agent SDK,
// in a tmux server on a private socket. HOME is a temp dir too: nothing of the user's is read.
const dir = mkdtempSync(join(tmpdir(), "dd-tv-"));
const sock = `dd-tv-test-${process.pid}`;
const tmux = (...a: string[]) => Bun.spawnSync(["tmux", "-L", sock, ...a], { stdout: "pipe", stderr: "pipe" });
const screen = () => tmux("capture-pane", "-p", "-t", "tui").stdout.toString();
async function until(what: string, ok: (s: string) => boolean) {
  for (let i = 0; i < 150; i++) {
    const s = screen();
    if (ok(s)) return s;
    await Bun.sleep(100);
  }
  throw new Error(`TUI never showed ${what}:\n${screen()}`);
}

// hostd's socket protocol: one JSON request per line, answered by id.
async function rpc(path: string) {
  let id = 0, buf = "";
  const pending = new Map<number, (m: any) => void>();
  const s = await Bun.connect({ unix: path, socket: { data(_, c) {
    const ls = (buf + c.toString()).split("\n");
    buf = ls.pop()!;
    for (const l of ls) {
      const m = JSON.parse(l);
      if ("id" in m) pending.get(m.id)?.(m);
    }
  } } });
  const call = (method: string, params: unknown = {}) => new Promise<any>((res, rej) => {
    pending.set(++id, (m) => (m.error ? rej(new Error(m.error.message)) : res(m.result)));
    s.write(JSON.stringify({ id, method, params }) + "\n");
  });
  return { call, close: () => s.end() };
}

let host: Awaited<ReturnType<typeof rpc>> | undefined;
afterAll(async () => {
  await host?.call("host.shutdown", { force: true }).catch(() => {});
  host?.close();
  tmux("kill-server");
  rmSync(dir, { recursive: true, force: true });
});

const ok = !!Bun.which("tmux");
let w: { id: string }, s: { id: string };
beforeAll(async () => {
  if (!ok) return;
  const home = join(dir, "home"), dd = join(dir, "dd"), bin = join(dir, "bin"), repo = join(dir, "repo");
  for (const d of [home, dd, bin, join(repo, ".duckdock")]) mkdirSync(d, { recursive: true });
  writeFileSync(join(bin, "claude"), `#!/bin/sh\nexec ${process.execPath} ${join(import.meta.dir, "../adapters/fixtures/fake-claude.ts")} "$@"\n`);
  chmodSync(join(bin, "claude"), 0o755);
  writeFileSync(join(repo, ".duckdock/settings.toml"), `[scripts.run.dev]\ncommand = "sleep 600"\n`);
  const git = (...a: string[]) => Bun.spawnSync(["git", "-C", repo, "-c", "user.name=t", "-c", "user.email=t@t", ...a]);
  git("init", "-q");
  git("add", ".");
  git("commit", "-qm", "init");
  const env = `HOME=${home} DUCKDOCK_HOME=${dd} PATH=${bin}:${process.env.PATH} FAKE_CLAUDE_TURN=claude-tasks.jsonl DUCKDOCK_LANG=en`;
  tmux("-f", "/dev/null", "new-session", "-d", "-s", "tui", "-x", "160", "-y", "40", `env ${env} ${process.execPath} ${join(import.meta.dir, "../main.ts")}`);
  for (let i = 0; i < 100 && !existsSync(join(dd, "hostd.sock")); i++) await Bun.sleep(100);
  host = await rpc(join(dd, "hostd.sock"));
  const p = await host.call("project.add", { path: repo });
  await host.call("project.setTrust", { project: p.id, mode: "trusted" });
  w = await host.call("workspace.create", { project: p.id, mode: "folder" });
  s = await host.call("session.create", { workspace: w.id, agent: "claude", permission: "bypass", prompt: "start the dev server" });
}, 20_000);

// The turn ended with the dev server running: the tab carries ⧗ (not a bare idle tab), the status line counts it.
test.skipIf(!ok)("a claude background task marks its chat's tab once the turn ended", async () => {
  const out = await until("the background task's mark on the tab", (x) => x.includes("Dev server started.") && / 1 ⧗ start the dev server/.test(x));
  expect(out).toContain("⧗ 1 bg");
}, 20_000);

// claude's task names only its description ("dev server"): the popup shows the Bash call's command too.
test.skipIf(!ok)("the tasks popup shows a bash task's command", async () => {
  tmux("send-keys", "-t", "tui", "Down");
  const out = await until("the task's command", (x) => x.includes("Background tasks") && x.includes("$ bun run dev"));
  expect(out).toContain("dev server");
  tmux("send-keys", "-t", "tui", "Escape");
  await until("the popup closed", (x) => !x.includes("Background tasks"));
}, 20_000);

// One subagent's own tool calls come, the other's only as claude's task_progress: both rows say what they do now.
test.skipIf(!ok)("a running foreground subagent's row shows its latest step", async () => {
  await host!.call("session.send", { session: s.id, text: "audit" });
  await until("the subagent's latest step", (x) => x.includes("Agent(auditor · Audit handlers)") && x.includes("2 tool uses · running · Read src/server.ts"));
}, 20_000);

// The Agent call's name, else its subagent type: in the chat, the strip and the tasks popup.
test.skipIf(!ok)("a subagent shows its name", async () => {
  await until("the strip's named line", (x) => x.includes("◐ auditor · Audit handlers"));
  tmux("send-keys", "-t", "tui", "Down");
  const out = await until("the popup's named row", (x) => x.includes("Background tasks") && /◐ agent\s+auditor · Audit handlers/.test(x));
  expect(out).toContain("general-purpose · Search the web");
  tmux("send-keys", "-t", "tui", "Escape");
  await until("the popup closed", (x) => !x.includes("Background tasks"));
}, 20_000);

test.skipIf(!ok)("a running subagent known only by its progress reports shows its latest step", async () => {
  await until("the progress-only subagent's step", (x) => x.includes("Agent(general-purpose · Search the web)") && x.includes("3 tool uses · running · WebSearch"));
}, 20_000);

test.skipIf(!ok)("a running script shows on its workspace's row", async () => {
  await host!.call("script.run", { workspace: w.id, name: "dev" });
  await until("the running script on the workspace row", (x) => /repo\s+▶1/.test(x));
  await host!.call("script.stop", { workspace: w.id, name: "dev" });
  await until("the script gone from the row", (x) => !x.includes("▶1"));
}, 20_000);
