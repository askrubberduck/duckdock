// A hostd whose JS loop is stuck answers nobody and keeps hostd.lock, so no new hostd starts in its place. A Worker
// counts its own ticks with no beat from the main thread (never the clock: a Mac's sleep is no hang). At 10 ticks it
// logs what ran last, on macOS with a stack sample; at 60 it kills the process: the lock is free, and a client starts
// the next hostd. The longest stall that ended by itself took 40 s.
// The Worker is a blob, as in src/tui/watchdog.ts: a compiled binary needs no entrypoint of its own for it.

// Shared with the Worker, which reads it while the main thread is stuck: the beat, the count of marks, then a ring of
// the last marks' times and names.
const RING = 8,
  NAME = 80
const mem = new SharedArrayBuffer(8 + RING * (8 + NAME))
const ints = new Int32Array(mem, 0, 2),
  times = new Float64Array(mem, 8, RING),
  names = new Uint8Array(mem, 8 + RING * 8)
let last = ''

// The work that starts now: its name alone, never a param or a chat's text. Code after an await sets none, so the log
// shows the last marks with their age. The same work again only renews its mark.
export function mark(name: string) {
  const n = ints[1]! - (name === last ? 1 : 0),
    at = n % RING
  if (name !== last) {
    last = name
    for (let i = 0; i < NAME; i++) names[at * NAME + i] = name.charCodeAt(i) // NaN past its end: 0
  }
  times[at] = Date.now()
  ints[1] = n + 1
}
export const lastMark = () => last || 'nothing'

const SRC = `
import { closeSync, openSync, readdirSync, rmSync, writeSync } from "node:fs";
import { spawn } from "node:child_process";
import { join } from "node:path";
const RING = ${RING}, NAME = ${NAME};
self.onmessage = ({ data: { mem, tickMs, dumps } }) => {
  const ints = new Int32Array(mem, 0, 2), times = new Float64Array(mem, 8, RING), names = new Uint8Array(mem, 8 + RING * 8);
  let beat = -1, silent = 0, cpu, since;
  const say = (s) => { try { writeSync(2, new Date().toISOString() + " duckdock hostd: " + s + "\\n"); } catch {} };
  const marks = () => {
    const now = Date.now(), n = ints[1], out = [];
    for (let k = n - 1; k >= 0 && k >= n - RING; k--) {
      const at = k % RING;
      const name = String.fromCharCode(...names.slice(at * NAME, (at + 1) * NAME)).replace(/\\0+$/, "");
      out.push(name + " " + ((now - times[at]) / 1000).toFixed(1) + " s ago");
    }
    return out.join(", ") || "nothing";
  };
  const sample = () => {
    const old = readdirSync(dumps).filter((f) => /^hang-.*\\.txt$/.test(f)).sort();
    for (const f of old.slice(0, -2)) rmSync(join(dumps, f), { force: true });
    const file = join(dumps, "hang-" + new Date().toISOString().replace(/[:.]/g, "-") + ".txt");
    const fd = openSync(file, "wx", 0o600);
    spawn("/usr/bin/sample", [String(process.pid), "3", "-mayDie", "-file", "/dev/stdout"], { stdio: ["ignore", fd, "ignore"] })
      .on("error", (e) => say("no stack sample: " + e.message));
    closeSync(fd);
    say("its stacks go to " + file);
  };
  setInterval(() => {
    const b = Atomics.load(ints, 0);
    if (b !== beat) return (beat = b), (silent = 0);
    if (++silent === 1) (cpu = process.cpuUsage()), (since = performance.now());
    if (silent === 10) {
      const c = process.cpuUsage(cpu), share = (c.user + c.system) / 10 / (performance.now() - since);
      say("hangs: CPU " + Math.round(share) + "%, RSS " + Math.round(process.memoryUsage.rss() / 1048576) + " MB, last: " + marks());
      if (dumps) try { sample(); } catch (e) { say("no stack sample: " + e.message); }
    }
    if (silent === 60) {
      say("still hangs: killed, last: " + marks());
      process.kill(process.pid, "SIGKILL");
    }
  }, tickMs);
};
`

// dumps: where a hang's stack samples go (the last three stay); none, none is taken. Returns its stop.
export function watchdog({ tickMs = 1000, dumps }: { tickMs?: number; dumps?: string } = {}) {
  const url = URL.createObjectURL(new Blob([SRC], { type: 'application/javascript' }))
  const w = new Worker(url)
  w.onerror = (e) => console.error(`duckdock hostd: watchdog: ${e.message}`)
  w.postMessage({ mem, tickMs, dumps: process.platform === 'darwin' ? dumps : undefined })
  const beat = setInterval(() => Atomics.add(ints, 0, 1), tickMs / 4)
  return () => (w.terminate(), clearInterval(beat))
}
