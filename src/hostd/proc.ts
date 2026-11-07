// Short-lived helper processes (git, tool probes, ssh) run to completion without trusting Bun's exit or pipe-EOF
// events: on macOS Bun can drop either (oven-sh/bun#41024, still in 1.4.4 canary), leaving the
// promise pending with the child long gone. Revert to plain Bun.spawn pipes once that is fixed.
// Output goes to files and sh writes the exit code to one; that file is what says "done".
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir, userInfo } from "node:os";
import { join } from "node:path";

// ps: the command psRows runs (tests swap it).
export const procLimits = { pollMs: 1000, capMs: 10 * 60_000, watchMs: 3000, ps: "ps" };
// Completions noticed by the poll rather than the exit event: each is a lost (or late) event.
// onLost: hostd and serve log it; the TUI, whose screen stderr would garble, sets it quiet.
export const procStats = { polled: 0, onLost: (n: number) => console.error(`duckdock: exit event lost, caught by poll (#${n})`) };

// The exit code sh wrote to rc, or null when sh died without writing one (killed, or over the cap).
export async function settle(rc: string, exited: Promise<unknown>, kill: () => void, capMs = procLimits.capMs): Promise<number | null> {
  let gone = false;
  void exited.then(() => (gone = true));
  const deadline = Date.now() + capMs;
  for (;;) {
    const woke = await Promise.race([exited.then(() => "exit"), Bun.sleep(procLimits.pollMs).then(() => "poll")]);
    const code = await readFile(rc, "utf8").catch(() => "");
    if (code.endsWith("\n")) { // sh writes it after the command, before exiting
      if (woke === "poll" && !gone) procStats.onLost(++procStats.polled);
      return Number(code);
    }
    if (gone) return null;
    if (Date.now() > deadline) {
      kill();
      return null;
    }
  }
}

// The process groups of runFile calls still in flight. The cap is a timer in this process: when it dies, killRunning
// is what stops them (tests call it on exit).
export const running = new Set<number>();
export function killRunning() {
  for (const pid of running) {
    try {
      process.kill(-pid, "SIGKILL");
    } catch {}
  }
}

// code: the command's exit status (a signalled command is 128+N, as sh reports it); null when sh itself
// died (the cap, or an outside kill). Detached, so a stopping hostd doesn't take these with it; they're
// short local calls. env: layered over hostd's, undefined unsets. timeoutMs: the cap for this call. signal: kills it
// as the cap would.
export async function runFile(argv: string[], o: { cwd?: string; env?: Record<string, string | undefined>; stdin?: string | Blob; timeoutMs?: number; signal?: AbortSignal }) {
  const tmp = await mkdtemp(join(tmpdir(), "duckdock-run-"));
  const [out, err, rc, input] = ["out", "err", "rc", "in"].map((f) => join(tmp, f)) as [string, string, string, string];
  try {
    if (typeof o.stdin === "string") await writeFile(input, o.stdin);
    const p = Bun.spawn(["sh", "-c", 'rc=$1; shift; "$@"; echo $? > "$rc"', argv[0]!, rc, ...argv], {
      cwd: o.cwd,
      env: { ...process.env, ...o.env },
      stdin: o.stdin === undefined ? "ignore" : typeof o.stdin === "string" ? Bun.file(input) : o.stdin,
      stdout: Bun.file(out),
      stderr: Bun.file(err),
      detached: true, // own process group: the cap kills sh and what it runs
    });
    const kill = () => {
      try {
        process.kill(-p.pid, "SIGKILL");
      } catch {}
    };
    running.add(p.pid);
    if (o.signal?.aborted) kill();
    o.signal?.addEventListener("abort", kill, { once: true });
    const code = await settle(rc, p.exited, kill, o.timeoutMs).finally(() => {
      running.delete(p.pid);
      o.signal?.removeEventListener("abort", kill);
    });
    const [stdout, stderr] = await Promise.all([readFile(out, "utf8"), readFile(err, "utf8")]);
    return { code, stdout, stderr };
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
}

// Every process: pid, pgid and the last column asked for (it may hold spaces). -A, not -p: busybox has no -p.
// null when ps can't run (missing, failing). Async: a sync ps would stall hostd's event loop each tick.
export async function psRows(last: string): Promise<{ pid: number; pgid: number; rest: string }[] | null> {
  try {
    const r = await runFile([procLimits.ps, "-A", "-o", `pid=,pgid=,${last}=`], { timeoutMs: 30_000 });
    if (r.code !== 0) return null;
    return r.stdout.split("\n").flatMap((l) => {
      const m = /^\s*(\d+)\s+(\d+)\s+(.*\S)/.exec(l);
      return m ? [{ pid: Number(m[1]), pgid: Number(m[2]), rest: m[3]! }] : [];
    });
  } catch {
    return null;
  }
}

// One ps for all watchers each watchMs, while there are any. A zombie counts as gone: an unreaped child is
// what a lost exit event leaves, and kill(pid, 0) still succeeds on one. Without ps nothing is ever gone.
interface Watcher {
  pid: number;
  group: boolean;
  gone: () => void;
}
const watchers = new Set<Watcher>();
let ticker: ReturnType<typeof setInterval> | undefined;
function unwatch(w: Watcher) {
  watchers.delete(w);
  if (watchers.size) return;
  clearInterval(ticker);
  ticker = undefined;
}
let ticking = false;
async function tick() {
  if (ticking) return; // the last ps is still out
  ticking = true;
  const rows = await psRows("stat").finally(() => (ticking = false));
  if (!rows) return;
  const live = rows.filter((r) => !r.rest.startsWith("Z"));
  const pids = new Set(live.map((r) => r.pid));
  const groups = new Set(live.map((r) => r.pgid));
  for (const w of watchers) {
    if ((w.group ? groups : pids).has(w.pid)) continue;
    unwatch(w);
    w.gone();
  }
}

// Long-lived children: p's exit code from its exit event, or null once the poll finds it gone without one.
// group: wait for the child's whole process group (its exited waits for that too). One watch per p: a
// second call returns the first one's promise.
const exits = new WeakMap<object, Promise<number | null>>();
export function exitOf(p: { pid: number; exited: Promise<number | null> }, group = false): Promise<number | null> {
  let e = exits.get(p);
  if (e) return e;
  e = new Promise((done) => {
    let seen = false;
    // The event of a child that just exited may still be on its way; one coming later than pollMs after
    // the poll saw the child gone is dropped (its code with it).
    const w: Watcher = {
      pid: p.pid,
      group,
      gone: () =>
        setTimeout(() => {
          if (seen) return;
          procStats.onLost(++procStats.polled);
          done(null);
        }, procLimits.pollMs).unref(),
    };
    watchers.add(w);
    if (!ticker) (ticker = setInterval(tick, procLimits.watchMs)).unref();
    void p.exited.then((c) => {
      seen = true;
      unwatch(w);
      done(c);
    });
  });
  exits.set(p, e);
  return e;
}

// The PATH of the user's login shell. hostd starts from `ssh host cmd` (no login shell: bash skips its profile and
// its .bashrc returns early, zsh reads only .zshenv) or from the desktop app, so agents in ~/.local/bin, nvm, bun
// and the like are missing from its own. Give it to a child's env: Bun ignores a later process.env.PATH. Read once, interactive and login as a terminal would (as VS Code Remote
// does), entries of the current PATH kept after it. The current PATH when the shell fails or takes over 5 s.
export async function loginPath(shell = process.env.SHELL || userInfo().shell, current = process.env.PATH ?? ""): Promise<string> {
  if (!shell) return current;
  const mark = "__duckdock_path__";
  const r = await runFile([shell, "-lic", `printf '\\n${mark}%s${mark}\\n' "$PATH"`], { timeoutMs: 5000 }).catch(() => null);
  const got = r?.stdout.match(new RegExp(`${mark}(.*)${mark}`))?.[1];
  if (!got) return current;
  const seen = new Set<string>();
  return [...got.split(":"), ...current.split(":")].filter((d) => d && !seen.has(d) && seen.add(d)).join(":");
}

// ~/.local/bin at the end of PATH when it exists: installers put tools there without always adding it to every
// shell's PATH (claude's only prints a hint; macOS shells don't add it).
export function withUserBin(path: string, home = homedir()) {
  const dir = join(home, ".local", "bin");
  return existsSync(dir) && !path.split(":").includes(dir) ? `${path}:${dir}` : path;
}
// hostd's PATH again, after an install it ran: Bun resolves bare names against the PATH it started with, so hostd's
// own lookups go through which() with the current one (or the PATH a child will run with).
export const reloadPath = async () => void (process.env.PATH = withUserBin(await loginPath()));
export const which = (cmd: string, PATH = process.env.PATH ?? "") => Bun.which(cmd, { PATH });
