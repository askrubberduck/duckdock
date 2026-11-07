// Chat event delivery for the app's client (ws.ts over `duckdock serve`): see client/sync-cases.ts.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { MAIN, syncCases } from "../client/sync-cases.ts";
import { more, until } from "../test-hostd.ts";
import { createWsClient } from "../client/ws.ts";

// serve on the test's hostd, its HOME elsewhere: no hosts file of the user's.
await syncCases(async (home) => {
  const uiHome = join(home, "ui");
  mkdirSync(uiHome);
  const { DUCKDOCK_MOCK: _, ...env } = process.env;
  const serve = Bun.spawn(["bun", MAIN, "serve"], {
    env: { ...env, HOME: uiHome, XDG_CONFIG_HOME: uiHome },
    stdin: "pipe",
    stdout: "pipe",
    stderr: "inherit",
  });
  let line = "";
  const reader = serve.stdout.getReader();
  while (!line.includes("\n")) line += await more(reader, "serve");
  reader.releaseLock();
  const { port, token } = JSON.parse(line) as { port: number; token: string };
  const app = createWsClient(`ws://127.0.0.1:${port}/?token=${token}`);
  await app.ready;
  return {
    name: "app (ws.ts over serve)",
    host: "local",
    client: app,
    up: () => app.connected() && !!app.hosts()[0]?.connected,
    down: async () => {
      app.disconnect();
      await until(() => !app.connected());
    },
    back: () => app.reconnect(),
    cut: () => (app.disconnect(), void setTimeout(app.reconnect, 100)), // after the reconnect that is finishing
    stop: async () => {
      app.disconnect();
      serve.kill("SIGKILL");
      await serve.exited;
    },
  };
});
