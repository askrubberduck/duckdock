import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { leakedHostds, ownHome, stopHostd } from "./test-hostd.ts";

const alive = (pid: number) => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};

// A crashed hostd's pidfile whose pid now belongs to something else: nothing reads it, so nothing signals it.
test("a stale pidfile naming a live unrelated process: never signalled, not reported", async () => {
  const home = ownHome(mkdtempSync(join(tmpdir(), "dd-stale-")));
  const other = Bun.spawn(["sleep", "30"]);
  writeFileSync(join(home, "hostd.pid"), String(other.pid));
  try {
    expect(await stopHostd(home)).toBe(false);
    expect(await leakedHostds()).not.toContain(home);
    await Bun.sleep(100);
    expect(alive(other.pid)).toBe(true);
    expect(other.exitCode).toBeNull();
  } finally {
    other.kill();
    await other.exited;
    rmSync(home, { recursive: true, force: true });
  }
});

test("a live test hostd is reported, then stopped over its socket; an unregistered home is refused", async () => {
  const home = ownHome(mkdtempSync(join(tmpdir(), "dd-live-")));
  // A git slower than leakedHostds waits: host.info (every tool's --version) takes as long, as on a loaded machine.
  mkdirSync(join(home, "bin"));
  writeFileSync(join(home, "bin", "git"), "#!/bin/sh\nsleep 2\n", { mode: 0o755 });
  const env = { ...process.env, DUCKDOCK_HOME: home, PATH: `${join(home, "bin")}:${process.env.PATH}` };
  const p = Bun.spawn([process.execPath, join(import.meta.dir, "main.ts"), "hostd"], { env, stderr: "ignore" });
  try {
    for (let i = 0; i < 100 && !existsSync(join(home, "hostd.sock")); i++) await Bun.sleep(50);
    expect(await leakedHostds()).toContain(home);
    await expect(stopHostd(join(tmpdir(), "dd-not-registered"))).rejects.toThrow("is not a test home");
    expect(await stopHostd(home)).toBe(true);
    expect(await Promise.race([p.exited, Bun.sleep(5000).then(() => "still running")])).not.toBe("still running");
    expect(await leakedHostds()).not.toContain(home);
  } finally {
    p.kill(); // our own child, by its handle
    rmSync(home, { recursive: true, force: true });
  }
});
