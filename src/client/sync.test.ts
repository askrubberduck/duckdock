// Chat event delivery for the TUI's client (conn.ts): see sync-cases.ts.
import { chmodSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createClient } from "./conn.ts";
import { MAIN, syncCases } from "./sync-cases.ts";
import { until } from "../test-hostd.ts";

const was = process.env.DUCKDOCK_SSH;
// Host "r": ssh stood in for by a bridge to the test's hostd, refused while the down file exists.
await syncCases(async (home) => {
  const pidfile = `${home}/bridge.pid`,
    downFile = `${home}/down`,
    fakeSsh = `${home}/fake-ssh`;
  writeFileSync(
    fakeSsh,
    `#!/bin/sh\n[ -e ${downFile} ] && exit 1\necho $$ > ${pidfile}\nexec env DUCKDOCK_HOME=${home} bun ${MAIN} hostd --bridge\n`,
  );
  chmodSync(fakeSsh, 0o755);
  process.env.DUCKDOCK_SSH = fakeSsh;
  const tui = createClient(["r"]);
  const kill = () => process.kill(Number(readFileSync(pidfile, "utf8")), "SIGKILL");
  return {
    name: "TUI (conn.ts)",
    host: "r",
    client: tui,
    up: () => tui.hosts()[0]!.connected,
    down: async () => {
      writeFileSync(downFile, "");
      kill();
      await until(() => !tui.hosts()[0]!.connected);
    },
    back: () => (rmSync(downFile), tui.addHost("r")), // a known host: reconnects now
    cut: kill,
    stop: async () => {
      await tui.removeHost("r");
      if (was === undefined) delete process.env.DUCKDOCK_SSH;
      else process.env.DUCKDOCK_SSH = was;
    },
  };
});
