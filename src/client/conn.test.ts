import { afterAll, expect, test } from "bun:test";
import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fake } from "../adapters/fake.ts";
import { startServer } from "../hostd/server.ts";
import type { SessionEvent } from "../protocol.ts";
import { createClient, verdict } from "./conn.ts";

const MAIN = join(import.meta.dir, "../main.ts");
const home = await mkdtemp(join(tmpdir(), "dd-conn-"));
const server = (await startServer(home, () => fake))!;
afterAll(async () => {
  await server.stop();
  await rm(home, { recursive: true, force: true });
});

async function until(cond: () => boolean, ms = 10000) {
  for (const end = Date.now() + ms; !cond(); await Bun.sleep(20)) if (Date.now() > end) throw new Error("timeout");
}

test("bridge pipes stdio to hostd", async () => {
  const p = Bun.spawn(["bun", MAIN, "hostd", "--bridge"], { env: { ...process.env, DUCKDOCK_HOME: home }, stdin: "pipe", stdout: "pipe" });
  p.stdin.write('{"id":7,"method":"host.info","params":{}}\n');
  p.stdin.flush();
  const reader = p.stdout.getReader();
  const line = new TextDecoder().decode((await reader.read()).value);
  expect(JSON.parse(line)).toMatchObject({ id: 7, result: { version: expect.any(String) } });
  p.stdin.end(); // bridge exits when stdin closes
  expect(await p.exited).toBe(0);
});

test("reconnect replays events exactly once, in order", async () => {
  // DUCKDOCK_SSH stands in for ssh: a script that runs the bridge locally and records its pid.
  const pidfile = join(home, "bridge.pid");
  const fakeSsh = join(home, "fake-ssh");
  writeFileSync(fakeSsh, `#!/bin/sh\necho $$ > ${pidfile}\nexec env DUCKDOCK_HOME=${home} bun ${MAIN} hostd --bridge\n`);
  chmodSync(fakeSsh, 0o755);
  process.env.DUCKDOCK_SSH = fakeSsh;
  process.env.DUCKDOCK_HOME = home;

  const remote = createClient(["r"]);
  const local = createClient(["local"]); // drives the session while "r" is down
  const up = (c: typeof remote) => c.hosts()[0]!.connected;
  await until(() => up(remote) && up(local));

  const got: SessionEvent[] = [];
  remote.on((u) => u.type === "event" && got.push(u.event));
  const project = await remote.call("r", "project.add", { path: home });
  const ws = await remote.call("r", "workspace.create", { project: project.id, mode: "folder" });
  const s = await remote.call("r", "session.create", { workspace: ws.id, agent: "claude", permission: "bypass" });
  got.push(...(await remote.call("r", "session.events", { session: s.id, since: 0 })));

  await remote.call("r", "session.send", { session: s.id, text: "one" });
  process.kill(Number(readFileSync(pidfile, "utf8")), "SIGKILL"); // mid-turn
  await until(() => !up(remote));
  await expect(remote.call("r", "host.info", {})).rejects.toThrow("r is disconnected");
  for (const text of ["two", "three"]) await local.call("local", "session.send", { session: s.id, text });

  const all = () => local.call("local", "session.events", { session: s.id, since: 0 });
  await until(() => up(remote));
  let expected: number[] = [];
  await until(() => {
    void all().then((evs) => (expected = evs.map((e) => e.seq)), () => {});
    return expected.length > 0 && expected.length === got.length && got.filter((e) => e.type === "turn_end").length === 3;
  });
  expect(got.map((e) => e.seq)).toEqual(expected);
  expect(expected).toEqual(expected.map((_, i) => i + 1));
});

test("a bad line from hostd drops that connection, not the process; the host comes back", async () => {
  const once = join(home, "garbled"), fakeSsh = join(home, "garble-ssh");
  writeFileSync(fakeSsh, `#!/bin/sh\n[ -e ${once} ] || { touch ${once}; echo 'Welcome to the host!'; }\nexec env DUCKDOCK_HOME=${home} bun ${MAIN} hostd --bridge\n`);
  chmodSync(fakeSsh, 0o755);
  const prev = process.env.DUCKDOCK_SSH;
  process.env.DUCKDOCK_SSH = fakeSsh;
  const c = createClient(["g"]);
  const notices: string[] = [];
  c.on((u) => void (u.type === "notice" && notices.push(u.text)));
  await until(() => c.hosts()[0]!.connected);
  expect(notices).toEqual([expect.stringContaining("unreadable reply from hostd (Welcome to the host!)")]);
  await c.removeHost("g");
  process.env.DUCKDOCK_SSH = prev;
});

test("connect: a notification read after a list reply is newer, and the list does not overwrite it", async () => {
  // A stand-in hostd that announces a project right after answering project.list, before the other lists.
  const script = join(home, "fake-hostd.ts"), fakeSsh = join(home, "list-ssh");
  writeFileSync(script, `import { VERSION } from ${JSON.stringify(join(import.meta.dir, "../protocol.ts"))};
for await (const line of console) {
  const m = JSON.parse(line), out = (o: unknown) => console.log(JSON.stringify(o));
  if (m.method === "host.info") out({ id: m.id, result: { version: VERSION, pid: process.pid, tools: {} } });
  else if (m.method === "project.list") (out({ id: m.id, result: [] }), out({ method: "project", params: { id: "p1", name: "fresh" } }));
  else out({ id: m.id, result: [] });
}
`);
  writeFileSync(fakeSsh, `#!/bin/sh\nexec bun ${script}\n`);
  chmodSync(fakeSsh, 0o755);
  const prev = process.env.DUCKDOCK_SSH;
  process.env.DUCKDOCK_SSH = fakeSsh;
  const c = createClient(["lists"]);
  await until(() => c.hosts()[0]!.connected);
  expect(c.hosts()[0]!.projects.map((p) => p.name)).toEqual(["fresh"]);
  await c.removeHost("lists");
  process.env.DUCKDOCK_SSH = prev;
});

test("removeHost cancels a pending reconnect", async () => {
  const count = join(home, "spawns"), fakeSsh = join(home, "down-ssh");
  writeFileSync(fakeSsh, `#!/bin/sh\necho x >> ${count}\nexit 255\n`);
  chmodSync(fakeSsh, 0o755);
  const prev = process.env.DUCKDOCK_SSH;
  process.env.DUCKDOCK_SSH = fakeSsh;
  const c = createClient(["down"]);
  const spawns = () => (readFileSync(count, "utf8").match(/x/g) ?? []).length;
  await until(() => { try { return spawns() > 0; } catch { return false; } });
  await Bun.sleep(1200); // ssh gone: closes after its 1 s grace, retry armed
  await c.removeHost("down");
  const n = spawns();
  await Bun.sleep(2500);
  expect(spawns()).toBe(n);
  process.env.DUCKDOCK_SSH = prev;
});

test("verdict: replace only an older build; leave a newer one; from source too", () => {
  const A = "0.1.0+1700000000.aaa", B = "0.1.0+1800000000.bbb";
  expect(verdict(A, A)).toBe("ok");
  expect(verdict(A, B)).toBe("restart"); // hostd older
  expect(verdict(B, A)).toBe("newer"); // hostd newer: the older client must not replace it back
  expect(verdict("0.1.0+1700000000.ccc-dirty.1", A)).toBe("newer"); // same time: neither replaces
  expect(verdict("0.1.0", A)).toBe("restart"); // predates build ids
  expect(verdict("0.1.0+dev", A)).toBe("restart"); // unstamped: oldest
  expect(verdict(A, "0.1.0+dev")).toBe("newer");
  const S = "0.1.0+1750000000.abc-dirty"; // from source, edited after the app's build A
  expect(verdict(A, S)).toBe("restart");
  expect(verdict(S, A)).toBe("newer");
});
