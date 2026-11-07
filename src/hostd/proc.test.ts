import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { exitOf, killRunning, loginPath, procLimits, procStats, runFile, running, settle } from "./proc.ts";

const saved = { ...procLimits };
const temps: string[] = [];
const temp = () => (temps[temps.push(mkdtempSync(join(tmpdir(), "dd-proc-"))) - 1])!;
afterEach(() => {
  for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true });
  Object.assign(procLimits, saved);
});

test("settle: a lost exit event is caught by the poll and counted; no code after exit or past the cap is null", async () => {
  procLimits.pollMs = 20;
  const rc = join(temp(), "rc");
  const lost = new Promise(() => {}); // the exit event that never comes
  const before = procStats.polled;
  setTimeout(() => writeFileSync(rc, "3\n"), 50);
  expect(await settle(rc, lost, () => {})).toBe(3);
  expect(procStats.polled).toBe(before + 1);

  writeFileSync(rc, "1"); // partial write: not done yet
  expect(await settle(rc, Promise.resolve(), () => {})).toBeNull(); // sh died before finishing it

  procLimits.capMs = 0;
  let killed = 0;
  expect(await settle(join(rc, "../none"), lost, () => killed++)).toBeNull();
  expect(killed).toBe(1);
});

test("runFile: output, stdin and exit code; the cap kills the whole process group", async () => {
  const cwd = temp();
  expect(await runFile(["sh", "-c", 'cat; echo err >&2; pwd -P; exit 4'], { cwd, stdin: "in\0put\n" })).toEqual({
    code: 4,
    stdout: `in\0put\n${realpathSync(cwd)}\n`,
    stderr: "err\n",
  });
  expect((await runFile(["sh", "-c", "echo $X"], { cwd, env: { X: "1" } })).stdout).toBe("1\n");

  procLimits.pollMs = 20;
  procLimits.capMs = 200;
  const pidFile = join(cwd, "pid");
  expect((await runFile(["sh", "-c", `sleep 30 & echo $! > ${pidFile}; wait`], { cwd })).code).toBeNull();
  const pid = Number(readFileSync(pidFile, "utf8"));
  const alive = () => {
    try {
      return process.kill(pid, 0);
    } catch {
      return false;
    }
  };
  for (let i = 0; i < 100 && alive(); i++) await Bun.sleep(20);
  expect(alive()).toBe(false);
});

test("killRunning: every runFile group in flight dies", async () => {
  const before = new Set(running);
  const r = runFile(["sh", "-c", "sleep 30"], {});
  let pid: number | undefined;
  for (let i = 0; i < 100 && pid === undefined; i++) {
    pid = [...running].find((p) => !before.has(p));
    if (pid === undefined) await Bun.sleep(10);
  }
  expect(pid).toBeDefined();
  killRunning();
  expect((await r).code).toBeNull();
  expect(running.has(pid!)).toBe(false);
  expect(() => process.kill(-pid!, 0)).toThrow(expect.objectContaining({ code: "ESRCH" }));
});

test("exitOf: the exit code, or null once a poll finds the child (a zombie too, or its whole group) gone without its event", async () => {
  procLimits.pollMs = 20;
  procLimits.watchMs = 20;
  const lost = new Promise<number>(() => {});
  expect(await exitOf(Bun.spawn(["sh", "-c", "exit 3"]))).toBe(3);

  const p = Bun.spawn(["sleep", "30"]);
  const w = exitOf({ pid: p.pid, exited: lost });
  p.kill();
  expect(await w).toBeNull();

  // `sleep 30` never reaps its child: a zombie, which kill(pid, 0) still finds.
  const parent = Bun.spawn(["sh", "-c", "sleep 0.2 & echo $!; exec sleep 30"], { stdout: "pipe" });
  try {
    const zombie = Number(new TextDecoder().decode((await parent.stdout.getReader().read()).value));
    expect(await exitOf({ pid: zombie, exited: lost })).toBeNull();
    expect(process.kill(zombie, 0)).toBe(true);
  } finally {
    parent.kill();
  }

  const leader = Bun.spawn(["sh", "-c", "sleep 0.3 & exit 0"], { detached: true });
  const t = Date.now();
  expect(await exitOf({ pid: leader.pid, exited: lost }, true)).toBeNull();
  expect(Date.now() - t).toBeGreaterThanOrEqual(250); // waited for the group's sleep, not just sh
});

test("exitOf: one ps per tick for every watcher, one watch per child; a missing or failing ps counts as running", async () => {
  procLimits.pollMs = 20;
  procLimits.watchMs = 20;
  const dir = temp();
  const log = join(dir, "log");
  writeFileSync(join(dir, "ps"), `#!/bin/sh\necho >> ${log}\nexec ps "$@"\n`, { mode: 0o755 });
  writeFileSync(join(dir, "fail"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  const lost = new Promise<number>(() => {});
  const kids = [1, 2, 3].map(() => Bun.spawn(["sleep", "30"]));
  try {
    for (const bad of [join(dir, "none"), join(dir, "fail")]) {
      procLimits.ps = bad;
      const p = { pid: kids.pop()!.pid, exited: lost };
      const w = exitOf(p);
      expect(exitOf(p)).toBe(w);
      process.kill(p.pid);
      expect(await Promise.race([w, Bun.sleep(200).then(() => "pending")])).toBe("pending");
      procLimits.ps = "ps"; // let the watch end
      expect(await w).toBeNull();
    }
    const more = [...kids, ...[1, 2].map(() => Bun.spawn(["sleep", "30"]))];
    more.forEach((k) => k.kill());
    await Bun.sleep(50);
    procLimits.ps = join(dir, "ps");
    expect(await Promise.all(more.map((k) => exitOf({ pid: k.pid, exited: lost })))).toEqual([null, null, null]);
    expect(readFileSync(log, "utf8")).toBe("\n");
  } finally {
    for (const k of kids) k.kill();
  }
});

test("loginPath: the login shell's PATH first, the current one's other entries after; the current one on failure", async () => {
  const dir = mkdtempSync(join(tmpdir(), "duckdock-shell-"));
  const shell = join(dir, "fakesh");
  writeFileSync(shell, `#!/bin/sh\necho banner\nPATH=/opt/agent/bin:/usr/bin; eval "$2"\n`, { mode: 0o755 });
  expect(await loginPath(shell, "/usr/bin:/bin")).toBe("/opt/agent/bin:/usr/bin:/bin");
  writeFileSync(shell, "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  expect(await loginPath(shell, "/usr/bin")).toBe("/usr/bin");
  expect(await loginPath("", "/usr/bin")).toBe("/usr/bin"); // no SHELL
  rmSync(dir, { recursive: true });
});
