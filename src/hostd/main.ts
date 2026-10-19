import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { duckdockHome } from "./db.ts";
import { loginPath } from "./proc.ts";
import { startServer } from "./server.ts";

export async function main(args: string[]) {
  if (args.includes("--bridge")) {
    try {
      return await (await import("./bridge.ts")).bridge();
    } catch (e) {
      console.error(`duckdock hostd --bridge: ${(e as Error).message}`);
      process.exit(1);
    }
  }
  // main.ts's stamp, already in VERSION: not for the scripts and agents this hostd spawns.
  delete process.env.DUCKDOCK_BUILD;
  process.env.PATH = await loginPath(); // what agents, git and tools are looked up and run with
  const home = duckdockHome();
  const pidfile = join(home, "hostd.pid");
  const exit = () => {
    try {
      if (readFileSync(pidfile, "utf8") === String(process.pid)) rmSync(pidfile); // not a successor's
    } catch {}
    process.exit(0);
  };
  const server = await startServer(home, undefined, exit);
  if (!server) {
    console.error("duckdock hostd: already running");
    process.exit(0);
  }
  // One bad event (an adapter's stream, a callback) must not take every chat down with it.
  process.on("unhandledRejection", (e) => console.error("duckdock hostd: unhandled rejection:", e));
  process.on("uncaughtException", (e) => console.error("duckdock hostd: uncaught exception:", e));
  // Lets deploy stop an old hostd with plain `kill` (no pkill on minimal hosts).
  writeFileSync(pidfile, String(process.pid));
  console.error(`duckdock hostd listening on ${server.path}`);
  for (const sig of ["SIGINT", "SIGTERM"] as const) {
    process.on(sig, () => void server.stop().then(exit));
  }
}
