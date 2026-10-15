// Short-lived helper processes (git) run to completion without trusting Bun's exit or pipe-EOF
// events: on macOS Bun can drop either (oven-sh/bun#41024, still in 1.4.4 canary), leaving the
// promise pending with the child long gone. Revert to plain Bun.spawn pipes once that is fixed.
// Output goes to files and sh writes the exit code to one; that file is what says "done".
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const procLimits = { pollMs: 1000, capMs: 10 * 60_000 };
// Completions noticed by the poll rather than the exit event: each is a lost (or late) event.
export const procStats = { polled: 0 };

// The exit code sh wrote to rc, or null when sh died without writing one (killed, or over the cap).
export async function settle(rc: string, exited: Promise<unknown>, kill: () => void): Promise<number | null> {
  let gone = false;
  void exited.then(() => (gone = true));
  const deadline = Date.now() + procLimits.capMs;
  for (;;) {
    const woke = await Promise.race([exited.then(() => "exit"), Bun.sleep(procLimits.pollMs).then(() => "poll")]);
    const code = await readFile(rc, "utf8").catch(() => "");
    if (code.endsWith("\n")) { // sh writes it after the command, before exiting
      if (woke === "poll" && !gone) console.error(`duckdock: exit event lost, caught by poll (#${++procStats.polled})`);
      return Number(code);
    }
    if (gone) return null;
    if (Date.now() > deadline) {
      kill();
      return null;
    }
  }
}

// code: the command's exit status (a signalled command is 128+N, as sh reports it); null when sh itself
// died (the cap, or an outside kill). Detached, so a stopping hostd doesn't take these with it; they're
// short local git calls.
export async function runFile(argv: string[], o: { cwd: string; env?: Record<string, string>; stdin?: string }) {
  const tmp = await mkdtemp(join(tmpdir(), "duckdock-run-"));
  const [out, err, rc, input] = ["out", "err", "rc", "in"].map((f) => join(tmp, f)) as [string, string, string, string];
  try {
    if (o.stdin !== undefined) await writeFile(input, o.stdin);
    const p = Bun.spawn(["sh", "-c", 'rc=$1; shift; "$@"; echo $? > "$rc"', argv[0]!, rc, ...argv], {
      cwd: o.cwd,
      env: { ...process.env, ...o.env },
      stdin: o.stdin === undefined ? "ignore" : Bun.file(input),
      stdout: Bun.file(out),
      stderr: Bun.file(err),
      detached: true, // own process group: the cap kills sh and what it runs
    });
    const code = await settle(rc, p.exited, () => {
      try {
        process.kill(-p.pid, "SIGKILL");
      } catch {}
    });
    const [stdout, stderr] = await Promise.all([readFile(out, "utf8"), readFile(err, "utf8")]);
    return { code, stdout, stderr };
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
}
