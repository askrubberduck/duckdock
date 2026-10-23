// A TUI whose JS loop is stuck reads no keys, and raw mode turns ^c into a byte, not SIGINT. So a Worker takes the
// terminal when the main thread's heartbeat stops for 2 s: ^c ^c there puts the terminal back and kills the process.
// Keys typed during a stall other than ^c are lost; drafts and seen marks of the last moments are not saved.
// The Worker is a blob, so a compiled binary needs no entrypoint of its own for it.
const SRC = `
import { closeSync, constants, openSync, readSync, writeSync } from "node:fs";
import { spawnSync } from "node:child_process";
let last = Date.now(), fd = -1, n = 0, away = false;
const buf = Buffer.alloc(256);
// A beat, or away (a child owns the terminal: never read it then) / back.
self.onmessage = (m) => {
  if (typeof m.data === "boolean") away = m.data;
  last = Date.now();
  if (fd >= 0) (closeSync(fd), (fd = -1), (n = 0));
};
setInterval(() => {
  if (away || Date.now() - last < 2000) return;
  try {
    if (fd < 0) fd = openSync("/dev/tty", constants.O_RDONLY | constants.O_NONBLOCK);
    for (let k; (k = readSync(fd, buf)) > 0; ) {
      // ^c plain, as kitty keyboard (press or repeat) or as modifyOtherKeys; a sequence split across reads is missed
      n += buf.toString("latin1", 0, k).match(/\\x03|\\x1b\\[99(:\\d*)*;5(:[12])?u|\\x1b\\[27;5;99~/g)?.length ?? 0;
      if (n < 2) continue;
      // What OpenTUI's teardown undoes: kitty keys, modifyOtherKeys, mouse, paste, focus, sync, cursor, alt screen;
      // then the title pushed at start. Best effort, never blocking (a stopped terminal): the kill comes whatever fails.
      try {
        writeSync(openSync("/dev/tty", constants.O_WRONLY | constants.O_NONBLOCK), "\\x1b[<u\\x1b[>4;0m\\x1b[?1000l\\x1b[?1002l\\x1b[?1003l\\x1b[?1006l\\x1b[?2004l\\x1b[?1004l\\x1b[?2027l\\x1b[?2031l\\x1b[?2026l\\x1b[?25h\\x1b[?1049l\\x1b[23;0t");
        spawnSync("sh", ["-c", "stty sane < /dev/tty"], { timeout: 1000 });
      } catch {}
      process.kill(process.pid, "SIGKILL");
    }
  } catch {} // EAGAIN: nothing typed; no tty: nothing to watch
}, 100);
`;

let w: Worker | undefined;
export function watchdog() {
  w = new Worker(URL.createObjectURL(new Blob([SRC], { type: "application/javascript" })));
  setInterval(() => w!.postMessage(0), 200);
}
// While a child (editor, pager, native tmux) owns the terminal, the watchdog leaves it alone.
export const watchdogAway = (on: boolean) => w?.postMessage(on);
