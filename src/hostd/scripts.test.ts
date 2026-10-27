import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fake } from "../adapters/fake.ts";
import type { Project, Result, SettingsView, Workspace } from "../protocol.ts";
import { git } from "./git.ts";
import { limits } from "./scripts.ts";
import { limits as serverLimits, startServer } from "./server.ts";

const temps: string[] = [];
const servers: { stop(): Promise<void> }[] = [];
const saved = { ...limits };
const savedServer = { ...serverLimits };
afterEach(async () => {
  for (const s of servers.splice(0)) await s.stop();
  for (const d of temps.splice(0)) await rm(d, { recursive: true, force: true });
  Object.assign(limits, saved);
  Object.assign(serverLimits, savedServer);
});
async function temp() {
  const d = await mkdtemp(join(tmpdir(), "ddx-"));
  temps.push(d);
  return realpathSync(d);
}
async function repo(toml?: string) {
  const d = await temp();
  await git(d, ["init", "-q"]);
  writeFileSync(join(d, "README.md"), "hi\n");
  mkdirSync(join(d, "sub"));
  writeFileSync(join(d, "sub/x"), "x\n");
  await git(d, ["add", "."]);
  await git(d, ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "init"]);
  if (toml !== undefined) setToml(d, toml);
  return d;
}
const setToml = (d: string, toml: string) => {
  mkdirSync(join(d, ".duckdock"), { recursive: true });
  writeFileSync(join(d, ".duckdock/settings.toml"), toml);
};

async function hostd(home?: string) {
  const s = (await startServer(home ?? (await temp()), () => fake))!;
  servers.push(s);
  let id = 0;
  let buf = "";
  const pending = new Map<number, (m: any) => void>();
  const notes: { method: string; params: any }[] = [];
  let out = Buffer.alloc(0); // a long request (a long secret) goes out over several writes
  const flush = () => (out = out.subarray(Math.max(sock.write(out), 0)));
  const sock = await Bun.connect({
    unix: s.path,
    socket: {
      drain: () => void flush(),
      data(_, chunk) {
        const lines = (buf + chunk.toString()).split("\n");
        buf = lines.pop()!;
        for (const l of lines) {
          const m = JSON.parse(l);
          if ("id" in m) pending.get(m.id)?.(m);
          else notes.push(m);
        }
      },
    },
  });
  function call<T = any>(method: string, params: unknown = {}): Promise<T> {
    const n = ++id;
    out = Buffer.concat([out, Buffer.from(JSON.stringify({ id: n, method, params }) + "\n")]);
    flush();
    return new Promise((res, rej) => pending.set(n, (m) => (m.error ? rej(new Error(m.error.message)) : res(m.result))));
  }
  // Login shells read the user's profile; tests run plain sh.
  await call("settings.setHost", { patch: { shell: "/bin/sh" } });
  const project = async (path: string, mode?: "trusted" | "unsafe") => {
    const p = await call<Project>("project.add", { path });
    if (mode) await call("project.setTrust", { project: p.id, mode });
    return p;
  };
  const worktree = (p: Project, name?: string) => call<Workspace>("workspace.create", { project: p.id, mode: "worktree", ...(name && { name }) });
  const until = async <T>(f: () => Promise<T | undefined | null | false>, what: string) => {
    for (let i = 0; i < 500; i++) {
      const v = await f();
      if (v) return v;
      await Bun.sleep(10);
    }
    throw new Error(`timed out waiting for ${what}`);
  };
  const setupDone = (w: Workspace) =>
    until(async () => {
      const x = (await call<Workspace[]>("workspace.list")).find((x) => x.id === w.id);
      return x?.setup && x.setup.state !== "running" && x;
    }, "setup");
  const list = (w: Workspace) => call<Result<"script.list">>("script.list", { workspace: w.id });
  const log = (w: Workspace, name?: string) => call<Result<"script.log">>("script.log", { workspace: w.id, ...(name && { name }) });
  return { path: s.path, call, notes, project, worktree, until, setupDone, list, log };
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
  } catch {
    return false;
  }
  // An exited orphan stays signalable until launchd reaps it.
  const stat = Bun.spawnSync(["ps", "-o", "stat=", "-p", String(pid)]).stdout.toString().trim();
  return stat !== "" && !/^[ZE]/.test(stat);
};

test("setup: env vars, cwd, no secrets, async; failure flagged; log capped; folder workspaces skip it", async () => {
  // DUCKDOCK_BUILD here is test-setup.ts's, in this process; a real hostd drops it (hostd/main.ts).
  const src = await repo(`[scripts]
setup = "sleep 0.2; pwd -P; env | grep '^DUCKDOCK_' | grep -v '^DUCKDOCK_BUILD=' | sort; echo token=$TOKEN; exit 3"
`);
  const h = await hostd();
  await h.call("secret.set", { name: "TOK", value: "supersecretvalue123" });
  await h.call("settings.setHost", { patch: { env: { TOKEN: "${secret:TOK}" } } });
  const p = await h.project(src, "trusted");
  const w = await h.worktree(p, "one");
  expect(w.setup).toEqual({ state: "running" }); // create returns before setup ends
  const done = await h.setupDone(w);
  expect(done.setup).toEqual({ state: "failed", code: 3 });
  const { text, truncated } = await h.log(w);
  expect(truncated).toBe(false);
  expect(text).toBe(
    [
      realpathSync(w.dir),
      `DUCKDOCK_BRANCH=duckdock/one`,
      `DUCKDOCK_PORT=${w.port}`,
      `DUCKDOCK_ROOT_PATH=${src}`,
      `DUCKDOCK_WORKSPACE_NAME=one`,
      `DUCKDOCK_WORKSPACE_PATH=${w.dir}`,
      "token=", // setup and teardown run unasked: no secret-using env
      "",
    ].join("\n"),
  );
  const chunks = h.notes.filter((n) => n.method === "script" && n.params.workspace === w.id).map((n) => n.params.chunk).join("");
  expect(chunks).toBe(text);
  expect(JSON.stringify(h.notes)).not.toContain("supersecretvalue123");
  expect(h.notes.find((n) => n.method === "scriptExit" && n.params.workspace === w.id)?.params).toEqual({ workspace: w.id, name: "setup", code: 3, startedAt: expect.any(Number), endedAt: expect.any(Number) });
  // A failed setup doesn't block chats.
  await h.call("session.create", { workspace: w.id, agent: "claude" });

  setToml(src, `[scripts]\nsetup = "head -c 1100000 /dev/zero | tr '\\\\0' x; echo; echo tail-end"\n`);
  const big = await h.worktree(p);
  expect((await h.setupDone(big)).setup).toEqual({ state: "ok", code: 0 });
  const l = await h.log(big);
  expect(l.truncated).toBe(true);
  expect(l.text.length).toBe(limits.logChars);
  expect(l.text.endsWith("x\ntail-end\n")).toBe(true);

  const folder = await h.call<Workspace>("workspace.create", { project: p.id, mode: "folder" });
  await Bun.sleep(100);
  expect((await h.call<Workspace[]>("workspace.list")).find((x) => x.id === folder.id)!.setup).toBeUndefined();
});

test("script.run setup: reruns it on demand, folder workspaces too, restarting a running one, without secrets", async () => {
  const src = await repo(`[scripts]\nsetup = "echo run token=$TOKEN; sleep 0.3"\n`);
  const h = await hostd();
  await h.call("secret.set", { name: "TOK", value: "supersecretvalue123" });
  await h.call("settings.setHost", { patch: { env: { TOKEN: "${secret:TOK}" } } });
  const p = await h.project(src, "trusted");
  const folder = await h.call<Workspace>("workspace.create", { project: p.id, mode: "folder" });
  const r = await h.call("script.run", { workspace: folder.id, name: "setup" });
  expect(r).toMatchObject({ name: "setup", command: "echo run token=$TOKEN; sleep 0.3", running: true });
  expect((await h.list(folder)).run).toEqual([]); // setup stays out of the run scripts
  await h.call("script.run", { workspace: folder.id, name: "setup" }); // restarts the running one
  expect((await h.setupDone(folder)).setup).toEqual({ state: "ok", code: 0 });
  expect((await h.log(folder)).text).toBe("run token=\n");

  setToml(src, `[scripts.run.dev]\ncommand = "true"\n`);
  await expect(h.call("script.run", { workspace: folder.id, name: "setup" })).rejects.toThrow("project has no setup script");
});

test("untrusted, unsafe and edited-since-approval project files run no scripts", async () => {
  const marker = join(await temp(), "ran");
  const toml = `[scripts]\nsetup = "touch ${marker}-setup"\n[scripts.run.dev]\ncommand = "touch ${marker}-run"\n`;
  const h = await hostd();
  for (const mode of [undefined, "unsafe"] as const) {
    const p = await h.project(await repo(toml), mode);
    const w = await h.worktree(p);
    expect(w.setup).toBeUndefined();
    await expect(h.call("script.run", { workspace: w.id, name: "dev" })).rejects.toThrow("no run script");
    await expect(h.call("script.run", { workspace: w.id })).rejects.toThrow("project has no run scripts");
    expect((await h.list(w)).run).toEqual([]);
  }
  // Approved, then edited: the command is read when it starts, so the edit is not run.
  const src = await repo(toml);
  const p = await h.project(src);
  const v = await h.call<SettingsView>("settings.get", { project: p.id });
  await h.call("settings.trust", { project: p.id, hash: v.trust!.hash });
  const w = await h.worktree(p);
  await h.setupDone(w);
  expect(existsSync(`${marker}-setup`)).toBe(true);
  setToml(src, toml.replace("-run", "-evil"));
  await expect(h.call("script.run", { workspace: w.id })).rejects.toThrow("project has no run scripts");
  await Bun.sleep(100);
  expect(existsSync(`${marker}-run`)).toBe(false);
  expect(existsSync(`${marker}-evil`)).toBe(false);
});

test("teardown runs before the worktree goes; a hung teardown is stopped and removal goes on", async () => {
  const out = join(await temp(), "td");
  const src = await repo(`[scripts]\nteardown = "test -f README.md && echo present >> ${out}"\n`);
  const h = await hostd();
  const p = await h.project(src, "trusted");
  const w = await h.worktree(p);
  await h.call("workspace.remove", { id: w.id });
  expect(readFileSync(out, "utf8")).toBe("present\n");
  expect(existsSync(w.dir)).toBe(false);

  limits.teardownMs = 200;
  setToml(src, `[scripts]\nteardown = "sleep 30 & echo $! > ${out}.pid; wait"\n`);
  const w2 = await h.worktree(p);
  const t = Date.now();
  await h.call("project.remove", { id: p.id, force: true }); // cascade runs it too
  expect(Date.now() - t).toBeLessThan(5000);
  expect(existsSync(w2.dir)).toBe(false);
  expect(alive(Number(readFileSync(`${out}.pid`, "utf8")))).toBe(false);
});

test("ports: 10 per workspace, unique, busy ones skipped, released on remove", async () => {
  // Real ports are host-wide: keep off 20000+, where other suites and hostds on this machine allocate.
  limits.portFirst = 20000 + 10 * Math.floor(Math.random() * 990);
  const h = await hostd();
  const p = await h.project(await repo());
  const a = await h.worktree(p);
  const b = await h.call<Workspace>("workspace.create", { project: p.id, mode: "folder" });
  expect(a.port! % 10).toBe(0);
  expect(a.port).toBeGreaterThanOrEqual(20000);
  expect(a.port).toBeLessThan(30000);
  expect(Math.abs(a.port! - b.port!)).toBeGreaterThanOrEqual(10);
  const held = Bun.listen({ hostname: "127.0.0.1", port: a.port! + 7, socket: { data() {} } });
  try {
    await h.call("workspace.remove", { id: a.id });
    const c = await h.worktree(p);
    expect(c.port).not.toBe(a.port); // released, but a port in its block is busy now
    expect(c.port).not.toBe(b.port);
  } finally {
    held.stop(true);
  }
  const d = await h.worktree(p);
  expect(d.port).toBe(a.port);
});

test("run scripts: default, list, process group stop, nonconcurrent and concurrent, cwd checks, stopped on remove", async () => {
  const src = await repo(`[scripts]
runMode = "nonconcurrent"
[scripts.run.dev]
command = "echo started in $(pwd -P); sleep 300 & echo $! > child.pid; wait"
cwd = "sub"
default = true
title = "Dev server"
[scripts.run.other]
command = "sleep 300"
title = "  "
[scripts.run.escape]
command = "true"
cwd = "../"
[scripts.run.link]
command = "true"
cwd = "out"
`);
  const outside = await temp();
  const h = await hostd();
  const p = await h.project(src, "trusted");
  const w1 = await h.worktree(p, "w1");
  const w2 = await h.worktree(p, "w2");
  symlinkSync(outside, join(w1.dir, "out"));
  await expect(h.call("script.run", { workspace: w1.id, name: "escape" })).rejects.toThrow("escapes the workspace");
  await expect(h.call("script.run", { workspace: w1.id, name: "link" })).rejects.toThrow("escapes the workspace");

  expect(await h.call("script.run", { workspace: w1.id })).toMatchObject({ name: "dev", running: true });
  const pidFile = join(w1.dir, "sub/child.pid");
  const child = await h.until(async () => existsSync(pidFile) && Number(readFileSync(pidFile, "utf8")), "child pid");
  expect(alive(child)).toBe(true);
  expect((await h.log(w1, "dev")).text).toBe(`started in ${realpathSync(w1.dir)}/sub\n`);
  expect((await h.list(w1)).run.find((r) => r.name === "dev")).toEqual({ name: "dev", title: "Dev server", command: expect.any(String), default: true, running: true, startedAt: expect.any(Number) });
  expect((await h.list(w1)).run.find((r) => r.name === "other")).toEqual({ name: "other", command: "sleep 300", default: false, running: false }); // blank title: none

  await h.call("script.stop", { workspace: w1.id, name: "dev" });
  expect(alive(child)).toBe(false); // the whole group, not just the shell
  const stopped = (await h.list(w1)).run.find((r) => r.name === "dev")!;
  expect(stopped).toMatchObject({ running: false, code: null });
  expect(stopped.endedAt).toBeGreaterThanOrEqual(stopped.startedAt!);

  // nonconcurrent: starting dev in w2 stops it in w1; other names are unaffected.
  await h.call("script.run", { workspace: w1.id, name: "dev" });
  await h.call("script.run", { workspace: w1.id, name: "other" });
  await h.call("script.run", { workspace: w2.id, name: "dev" });
  const running = async (w: Workspace) => (await h.list(w)).run.filter((r) => r.running).map((r) => r.name);
  expect(await running(w1)).toEqual(["other"]);
  expect(await running(w2)).toEqual(["dev"]);

  // concurrent: independent.
  setToml(src, readFileSync(join(src, ".duckdock/settings.toml"), "utf8").replace("nonconcurrent", "concurrent"));
  rmSync(pidFile);
  await h.call("script.run", { workspace: w1.id, name: "dev" });
  expect(await running(w1)).toEqual(["dev", "other"]);
  expect(await running(w2)).toEqual(["dev"]);

  const pids = await Promise.all([pidFile, join(w2.dir, "sub/child.pid")].map((f) => h.until(async () => existsSync(f) && Number(readFileSync(f, "utf8")), f)));
  await expect(h.call("workspace.remove", { id: w1.id })).rejects.toThrow("workspace busy: 2 script(s) running; pass force");
  await h.call("workspace.remove", { id: w1.id, force: true });
  expect(alive(pids[0]!)).toBe(false);
  expect(alive(pids[1]!)).toBe(true);
  await expect(h.call("script.run", { workspace: w1.id })).rejects.toThrow("no workspace");
});

test("run scripts get secrets, redacted from their output", async () => {
  const h = await hostd();
  await h.call("secret.set", { name: "TOK", value: "supersecretvalue123" });
  await h.call("settings.setHost", { patch: { env: { TOKEN: "${secret:TOK}" } } });
  const p = await h.project(await repo(`[scripts.run.dev]\ncommand = "echo token=$TOKEN; test \\"$TOKEN\\" = supersecretvalue123"\n`), "trusted");
  const w = await h.worktree(p);
  await h.call("script.run", { workspace: w.id });
  await h.until(async () => (await h.list(w)).run[0]!.code !== undefined, "exit");
  expect((await h.list(w)).run[0]!.code).toBe(0);
  expect((await h.log(w, "dev")).text).toBe("token=${secret:TOK}\n");
});

test("a secret split across a long line's 4 KB cut is still redacted", async () => {
  const h = await hostd();
  await h.call("secret.set", { name: "TOK", value: "supersecretvalue123" });
  const p = await h.project(await repo(`[scripts.run.dev]\ncommand = "printf %04090dsupersec 0; sleep 0.3; printf retvalue123"\n`), "trusted");
  const w = await h.worktree(p);
  await h.call("script.run", { workspace: w.id });
  await h.until(async () => (await h.list(w)).run[0]!.code !== undefined, "exit");
  const { text } = await h.log(w, "dev");
  expect(text).not.toContain("supersec");
  expect(text.endsWith("0".repeat(4090) + "${secret:TOK}")).toBe(true);
});

test("a long secret whose redaction shrinks the line below the hold is not let out", async () => {
  const h = await hostd();
  await h.call("secret.set", { name: "LONG", value: "0".repeat(9999) + "Z" });
  const p = await h.project(await repo(`[scripts.run.dev]\ncommand = "printf %09999dZ%08000d 0 0; sleep 0.3; printf %01999dZ 0"\n`), "trusted");
  const w = await h.worktree(p);
  await h.call("script.run", { workspace: w.id });
  await h.until(async () => (await h.list(w)).run[0]!.code !== undefined, "exit");
  const { text } = await h.log(w, "dev");
  expect(text).not.toContain("0".repeat(9999) + "Z");
  expect(text.split("${secret:LONG}").length).toBe(3);
});

test("back-to-back secrets with no newline still go out while the script runs, redacted", async () => {
  const h = await hostd();
  await h.call("secret.set", { name: "K", value: "abcdefgh" });
  const p = await h.project(await repo(`[scripts.run.dev]\ncommand = "yes abcdefgh | tr -d '\\\\n' | head -c 262144; sleep 3"\n`), "trusted");
  const w = await h.worktree(p);
  await h.call("script.run", { workspace: w.id });
  // before the script ends: the output is not all held back
  const { text } = await h.until(async () => { const l = await h.log(w, "dev"); return l.text.length > 0 && l; }, "output");
  expect((await h.list(w)).run[0]!.code).toBeUndefined();
  expect(text).toContain("${secret:K}");
  expect(text).not.toContain("abcdefgh");
  await h.call("script.stop", { workspace: w.id });
});

test("a shell's tail holds no part of a secret longer than the tail, written in two pieces", async () => {
  const h = await hostd();
  const huge = `unique-prefix-${"q".repeat(200_000)}-unique-suffix`;
  await h.call("secret.set", { name: "HUGE", value: huge });
  const dir = await repo();
  writeFileSync(join(dir, "huge.txt"), huge);
  const p = await h.project(dir);
  const w = await h.call<Workspace>("workspace.create", { project: p.id, mode: "folder" });
  const s = await h.call("session.create", { workspace: w.id, agent: "claude" });
  const { id } = await h.call("session.shell", { session: s.id, command: "head -c 140000 huge.txt; sleep 0.3; tail -c +140001 huge.txt; echo; echo done" });
  const end = await h.until(async () => (await h.call<any[]>("session.events", { session: s.id, since: 0 })).find((e) => e.type === "shell_end" && e.id === id), "shell_end");
  expect(end.output).not.toContain("qqqqqq");
  expect(end.output).not.toContain("unique-suffix");
  expect(end.output).toBe("${secret:HUGE}\ndone\n");
});

test("a secret one of whose lines is an event's key: a shell's events are stored as ever", async () => {
  const h = await hostd();
  await h.call("secret.set", { name: "K", value: "abcd\ntype\nefgh" });
  const p = await h.project(await repo());
  const w = await h.call<Workspace>("workspace.create", { project: p.id, mode: "folder" });
  const s = await h.call("session.create", { workspace: w.id, agent: "claude" });
  const { id } = await h.call("session.shell", { session: s.id, command: "echo type" });
  const end = await h.until(async () => (await h.call<any[]>("session.events", { session: s.id, since: 0 })).find((e) => e.type === "shell_end" && e.id === id), "shell_end");
  expect(end.output).toBe("${secret:K:2}\n");
});

test("a label shaped as a placeholder around a secret's value is still redacted", async () => {
  const h = await hostd();
  await h.call("secret.set", { name: "TOKEN", value: "DEADBEEF01234567" });
  await h.call("secret.set", { name: "DEADBEEF01234567", value: "zzzzzzzz1" }); // the value is also a secret's name
  const w = await h.worktree(await h.project(await repo()));
  await h.call("workspace.rename", { id: w.id, label: "${secret:DEADBEEF01234567}" });
  expect((await h.call<Workspace[]>("workspace.list")).find((x) => x.id === w.id)!.label).toBe("${secret:${secret:TOKEN}}");
});

test("a workspace label holding a secret is stored and broadcast redacted", async () => {
  const h = await hostd();
  await h.call("secret.set", { name: "K", value: "label-secret-123" });
  const w = await h.worktree(await h.project(await repo()));
  await h.call("workspace.rename", { id: w.id, label: "ship  label-secret-123" });
  expect((await h.call<Workspace[]>("workspace.list")).find((x) => x.id === w.id)!.label).toBe("ship ${secret:K}");
  expect(JSON.stringify(h.notes)).not.toContain("label-secret-123");
});

test("a secret set while a script runs still holds back its length at the cut", async () => {
  const h = await hostd();
  const p = await h.project(await repo(`[scripts.run.dev]\ncommand = "sleep 0.5; printf %04090dsupersec 0; sleep 0.3; printf retvalue123"\n`), "trusted");
  const w = await h.worktree(p);
  await h.call("script.run", { workspace: w.id });
  await h.call("secret.set", { name: "TOK", value: "supersecretvalue123" });
  await h.until(async () => (await h.list(w)).run[0]!.code !== undefined, "exit");
  const { text } = await h.log(w, "dev");
  expect(text).not.toContain("supersec");
  expect(text.endsWith("${secret:TOK}")).toBe(true);
});

test("a client that stops reading is dropped once its unsent output passes the cap", async () => {
  serverLimits.outBytes = 256 << 10; // above one batched notification (64K chars, escaped)
  const h = await hostd();
  const p = await h.project(await repo(`[scripts.run.flood]\ncommand = "for i in $(seq 40); do yes 0123456789abcdef | head -c 25000; sleep 0.01; done; sleep 300"\n`), "trusted");
  const w = await h.worktree(p);
  const { connect } = await import("node:net");
  const stalled = connect(h.path);
  stalled.pause();
  let closed = false;
  stalled.on("close", () => (closed = true));
  stalled.on("error", () => {});
  await new Promise((r) => stalled.once("connect", r));
  await h.call("script.run", { workspace: w.id });
  // More than the cap was sent its way by now; reading again finds it closed.
  // (Counted from notifications: script.log would send this client the whole log each poll.)
  const seen = () => h.notes.reduce((n, x) => n + (x.method === "script" && x.params.name === "flood" ? x.params.chunk.length : 0), 0);
  await h.until(async () => seen() >= 900_000, "the output");
  stalled.resume();
  await h.until(async () => closed, "stalled client dropped");
  expect((await h.list(w)).run[0]!.running).toBe(true); // the reading client is still served
  await h.call("script.stop", { workspace: w.id, name: "flood" });
});

test("a restarted hostd kills script groups its predecessor left running", async () => {
  const home = await temp();
  const pidFile = join(await temp(), "child.pid");
  const proc = Bun.spawn(["bun", "-e", `const { startServer } = await import(${JSON.stringify(join(import.meta.dir, "server.ts"))}); await startServer(${JSON.stringify(home)});`], { stdout: "ignore", stderr: "inherit" });
  try {
    // A client of the child hostd, without the in-process server.
    let buf = "";
    const pending = new Map<number, (m: any) => void>();
    // Retried until it listens: the socket file appears at bind, before listen.
    const connect = () => Bun.connect({
      unix: join(home, "hostd.sock"),
      socket: {
        data(_, chunk) {
          const lines = (buf + chunk.toString()).split("\n");
          buf = lines.pop()!;
          for (const l of lines) {
            const m = JSON.parse(l);
            if ("id" in m) pending.get(m.id)?.(m);
          }
        },
      },
    });
    let sock: Awaited<ReturnType<typeof connect>> | undefined;
    for (let i = 0; !sock; i++) sock = await connect().catch((e) => (i < 500 ? Bun.sleep(10).then(() => undefined) : Promise.reject(e)));
    let id = 0;
    const call = (method: string, params: unknown = {}): Promise<any> => {
      const n = ++id;
      sock.write(JSON.stringify({ id: n, method, params }) + "\n");
      return new Promise((res, rej) => pending.set(n, (m) => (m.error ? rej(new Error(m.error.message)) : res(m.result))));
    };
    await call("settings.setHost", { patch: { shell: "/bin/sh" } });
    const p = await call("project.add", { path: await repo(`[scripts.run.dev]\ncommand = "sleep 300 & echo $! > ${pidFile}; wait"\n`) });
    await call("project.setTrust", { project: p.id, mode: "trusted" });
    const w = await call("workspace.create", { project: p.id, mode: "worktree" });
    await call("script.run", { workspace: w.id });
    for (let i = 0; i < 500 && !existsSync(pidFile); i++) await Bun.sleep(10);
    const child = Number(readFileSync(pidFile, "utf8"));
    expect(alive(child)).toBe(true);
    sock.end();
    proc.kill("SIGKILL"); // no stopAll
    await proc.exited;
    await Bun.sleep(100);
    expect(alive(child)).toBe(true); // survived its hostd
    await hostd(home);
    for (let i = 0; i < 100 && alive(child); i++) await Bun.sleep(10);
    expect(alive(child)).toBe(false);
  } finally {
    proc.kill("SIGKILL");
  }
});
