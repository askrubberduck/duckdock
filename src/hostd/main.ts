import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { duckdockHome } from "./db.ts";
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
  const home = duckdockHome();
  const server = await startServer(home);
  if (!server) {
    console.error("duckdock hostd: already running");
    process.exit(0);
  }
  // Lets deploy stop an old hostd with plain `kill` (no pkill on minimal hosts).
  const pidfile = join(home, "hostd.pid");
  writeFileSync(pidfile, String(process.pid));
  console.error(`duckdock hostd listening on ${server.path}`);
  for (const sig of ["SIGINT", "SIGTERM"] as const) {
    process.on(sig, async () => {
      await server.stop();
      rmSync(pidfile, { force: true });
      process.exit(0);
    });
  }
}
