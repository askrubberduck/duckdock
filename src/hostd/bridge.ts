import { spawn } from "node:child_process";
import { mkdirSync, openSync } from "node:fs";
import { connect, type Socket } from "node:net";
import { join } from "node:path";
import { duckdockHome } from "./db.ts";

// Compiled binary: execPath is duckdock itself. From source: bun + src/main.ts (not Bun.main:
// a script importing this would respawn itself and fork-bomb).
export const self = () => (Bun.main.includes("$bunfs") ? [process.execPath] : [process.execPath, join(import.meta.dir, "../main.ts")]);

const tryConnect = (path: string) =>
  new Promise<Socket | null>((res) => {
    const s = connect(path);
    s.once("connect", () => res(s));
    s.on("error", () => res(null)); // stays attached: later errors surface as "close"
  });

// Connects to hostd, starting it detached (own session, log file) when nothing listens.
export async function connectHostd(): Promise<Socket> {
  const home = duckdockHome();
  const path = join(home, "hostd.sock");
  let s = await tryConnect(path);
  if (s) return s;
  mkdirSync(home, { recursive: true });
  const log = openSync(join(home, "hostd.log"), "a");
  const [cmd, ...args] = self();
  spawn(cmd!, [...args, "hostd"], { detached: true, stdio: ["ignore", log, log] }).unref();
  for (let i = 0; i < 50; i++) {
    await Bun.sleep(100);
    if ((s = await tryConnect(path))) return s;
  }
  throw new Error(`hostd did not start; see ${join(home, "hostd.log")}`);
}

// `duckdock hostd --bridge`: stdio <-> hostd socket, byte for byte.
export async function bridge() {
  const s = await connectHostd();
  process.stdin.pipe(s);
  s.pipe(process.stdout);
  s.on("close", () => process.exit(0));
  process.stdin.on("end", () => s.end());
}
