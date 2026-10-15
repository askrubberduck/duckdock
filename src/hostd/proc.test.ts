import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { procLimits, procStats, runFile, settle } from "./proc.ts";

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
