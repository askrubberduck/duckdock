import { afterAll, expect, test } from "bun:test";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { fake } from "../adapters/fake.ts";
import { startServer } from "../hostd/server.ts";
import { stopHostd, testHome } from "../test-hostd.ts";
import { type SessionEvent, VERSION } from "../protocol.ts";
import { connLimits, createClient as create, verdict } from "./conn.ts";

const MAIN = join(import.meta.dir, "../main.ts");
const home = await testHome("dd-conn-");
const server = (await startServer(home, () => fake))!;
// Every client a test makes, removed before the hostd stops even when its test failed: one left reconnecting would
// start a real hostd in this home once the in-process one is gone.
const clients: ReturnType<typeof create>[] = [];
const createClient = (names: string[]) => {
  const c = create(names);
  clients.push(c);
  return c;
};
afterAll(async () => {
  for (const c of clients) for (const h of c.hosts()) await c.removeHost(h.name);
  await server.stop();
  await stopHostd(home); // one a late reconnect may have started once this server stopped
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

test("bridge: a hostd that fails to start is reported with its hostd.log error", async () => {
  const broken = join(home, "broken-home");
  mkdirSync(join(broken, "state.db"), { recursive: true }); // the db can't open: hostd throws at start
  const p = Bun.spawn(["bun", MAIN, "hostd", "--bridge"], { env: { ...process.env, DUCKDOCK_HOME: broken }, stdin: "ignore", stderr: "pipe" });
  expect(await p.exited).toBe(1);
  expect(await new Response(p.stderr).text()).toMatch(/hostd did not start; see .*hostd\.log: SQLiteError: unable to open database file/);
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
  try {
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
  } finally {
    // Not left reconnecting: once the in-process hostd stops, a reconnect would start a real one in this home.
    await remote.removeHost("r");
    await local.removeHost("local");
  }
});

test("a bad line from hostd drops that connection, not the process; the host comes back", async () => {
  const once = join(home, "garbled"), fakeSsh = join(home, "garble-ssh");
  writeFileSync(fakeSsh, `#!/bin/sh\n[ -e ${once} ] || { touch ${once}; echo 'Welcome to the host!'; }\nexec env DUCKDOCK_HOME=${home} bun ${MAIN} hostd --bridge\n`);
  chmodSync(fakeSsh, 0o755);
  const prev = process.env.DUCKDOCK_SSH;
  process.env.DUCKDOCK_SSH = fakeSsh;
  const c = createClient(["g"]);
  try {
    const notices: string[] = [];
    c.on((u) => void (u.type === "notice" && notices.push(u.text)));
    await until(() => c.hosts()[0]!.connected);
    expect(notices).toEqual([expect.stringContaining("unreadable reply from hostd (Welcome to the host!)")]);
  } finally {
    await c.removeHost("g");
    process.env.DUCKDOCK_SSH = prev;
  }
});

test("a shell banner on every connect: the host row says so, one notice across retries", async () => {
  const count = join(home, "banner-spawns"), fakeSsh = join(home, "banner-ssh");
  writeFileSync(fakeSsh, `#!/bin/sh\necho x >> ${count}\necho 'Last login: Mon from 10.0.0.1'\nexec sleep 30\n`);
  chmodSync(fakeSsh, 0o755);
  const prev = process.env.DUCKDOCK_SSH;
  process.env.DUCKDOCK_SSH = fakeSsh;
  const c = createClient(["banner"]);
  const notices: string[] = [];
  c.on((u) => void (u.type === "notice" && notices.push(u.text)));
  const spawns = () => { try { return (readFileSync(count, "utf8").match(/x/g) ?? []).length; } catch { return 0; } };
  try {
    await until(() => spawns() >= 3);
    expect(c.hosts()[0]!.error).toBe("unreadable reply from hostd (Last login: Mon from 10.0.0.1)");
    expect(notices).toEqual(["✕ banner: unreadable reply from hostd (Last login: Mon from 10.0.0.1)"]);
  } finally {
    await c.removeHost("banner");
    process.env.DUCKDOCK_SSH = prev;
  }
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

test("a workspace's update keeps its place in the host's list (creation order: the sidebar's, ⌘1…9)", async () => {
  process.env.DUCKDOCK_HOME = home;
  const c = createClient(["local"]);
  try {
    await until(() => c.hosts()[0]!.connected);
    const ids: string[] = [];
    for (const d of ["order-a", "order-b"]) {
      mkdirSync(join(home, d), { recursive: true });
      const p = await c.call("local", "project.add", { path: join(home, d) });
      ids.push((await c.call("local", "workspace.create", { project: p.id, mode: "folder" })).id);
    }
    const order = () => c.hosts()[0]!.workspaces.map((w) => w.id).filter((id) => ids.includes(id));
    await until(() => order().length === 2);
    expect(order()).toEqual(ids);
    await c.call("local", "workspace.rename", { id: ids[0]!, label: "renamed" });
    await until(() => c.hosts()[0]!.workspaces.some((w) => w.label === "renamed"));
    expect(order()).toEqual(ids);
  } finally {
    await c.removeHost("local");
  }
});

test("addHost of a known host that is down retries now, not after its backoff (Reconnect now)", async () => {
  const count = join(home, "retry-spawns"), fakeSsh = join(home, "retry-ssh");
  writeFileSync(fakeSsh, `#!/bin/sh\necho x >> ${count}\nexit 255\n`);
  chmodSync(fakeSsh, 0o755);
  const prev = process.env.DUCKDOCK_SSH;
  process.env.DUCKDOCK_SSH = fakeSsh;
  const c = createClient(["retry"]);
  const spawns = () => { try { return (readFileSync(count, "utf8").match(/x/g) ?? []).length; } catch { return 0; } };
  await until(() => spawns() >= 3); // at 0, 1 s and 3 s: the next one is 4 s away
  await Bun.sleep(300);
  const n = spawns();
  await c.addHost("retry");
  await until(() => spawns() > n, 1500);
  await c.removeHost("retry");
  process.env.DUCKDOCK_SSH = prev;
});

test("a hostd that fails to start: the host row says why, one notice per reason; a connect clears it", async () => {
  const count = join(home, "fail-spawns"), ok = join(home, "fail-ok"), fakeSsh = join(home, "fail-ssh");
  writeFileSync(fakeSsh, `#!/bin/sh\n[ -e ${ok} ] && exec env DUCKDOCK_HOME=${home} bun ${MAIN} hostd --bridge\necho x >> ${count}\necho 'Warning: added host key' >&2\necho 'duckdock hostd --bridge: hostd did not start; see ~/.duckdock/hostd.log: error: no such column' >&2\nexit 1\n`);
  chmodSync(fakeSsh, 0o755);
  const prev = process.env.DUCKDOCK_SSH;
  process.env.DUCKDOCK_SSH = fakeSsh;
  const c = createClient(["broken"]);
  const notices: string[] = [];
  c.on((u) => void (u.type === "notice" && notices.push(u.text)));
  const spawns = () => { try { return (readFileSync(count, "utf8").match(/x/g) ?? []).length; } catch { return 0; } };
  await until(() => spawns() >= 3 && !!c.hosts()[0]!.error);
  expect(c.hosts()[0]!.error).toBe("duckdock hostd --bridge: hostd did not start; see ~/.duckdock/hostd.log: error: no such column");
  expect(notices).toEqual([expect.stringContaining("no such column")]);
  writeFileSync(ok, "");
  await until(() => c.hosts()[0]!.connected);
  expect(c.hosts()[0]!.error).toBeUndefined();
  await c.removeHost("broken");
  process.env.DUCKDOCK_SSH = prev;
});

test("a hostd that answers, then dies before the connect is up, is a failure with its stderr; local too", async () => {
  const script = join(home, "dies.ts"), fakeSsh = join(home, "dies-ssh");
  writeFileSync(script, `for await (const line of console) {
  const m = JSON.parse(line);
  if (m.method === "host.info") (console.log(JSON.stringify({ id: m.id, result: { version: "x", pid: 1, tools: {} } })), console.error("fatal: died loading projects"), process.exit(1));
}
`);
  writeFileSync(fakeSsh, `#!/bin/sh\nexec bun ${script}\n`);
  chmodSync(fakeSsh, 0o755);
  const prev = process.env.DUCKDOCK_SSH, prevHome = process.env.DUCKDOCK_HOME;
  process.env.DUCKDOCK_SSH = fakeSsh;
  const lhome = join(home, "closing");
  mkdirSync(lhome, { recursive: true });
  const sock = Bun.listen({ unix: join(lhome, "hostd.sock"), socket: { open: (s) => void s.end(), data() {} } }); // accepts, then hangs up
  process.env.DUCKDOCK_HOME = lhome;
  const c = createClient(["dies", "local"]);
  const notices: string[] = [];
  c.on((u) => void (u.type === "notice" && notices.push(u.text)));
  try {
    await until(() => c.hosts().every((h) => !!h.error));
    expect(c.hosts().map((h) => h.error)).toEqual(["fatal: died loading projects", "hostd closed the connection"]);
    expect(notices.sort()).toEqual(["✕ dies: fatal: died loading projects", "✕ local: hostd closed the connection"]);
  } finally {
    await c.removeHost("dies");
    await c.removeHost("local");
    sock.stop(true);
    process.env.DUCKDOCK_SSH = prev;
    process.env.DUCKDOCK_HOME = prevHome;
  }
});

test("a connect with no reply ends after connLimits.initMs with that reason; local too", async () => {
  const fakeSsh = join(home, "silent-ssh");
  writeFileSync(fakeSsh, `#!/bin/sh\nexec sleep 30\n`);
  chmodSync(fakeSsh, 0o755);
  const prev = process.env.DUCKDOCK_SSH, prevHome = process.env.DUCKDOCK_HOME, saved = { ...connLimits };
  process.env.DUCKDOCK_SSH = fakeSsh;
  connLimits.initMs = 300;
  const lhome = join(home, "silent");
  mkdirSync(lhome, { recursive: true });
  const sock = Bun.listen({ unix: join(lhome, "hostd.sock"), socket: { data() {} } }); // accepts, never answers
  process.env.DUCKDOCK_HOME = lhome;
  const c = createClient(["silent", "local"]);
  try {
    await until(() => c.hosts().every((h) => !!h.error));
    expect(c.hosts().map((h) => h.error)).toEqual(["no reply from hostd in 0.3 s", "no reply from hostd in 0.3 s"]);
  } finally {
    await c.removeHost("silent");
    await c.removeHost("local");
    sock.stop(true);
    Object.assign(connLimits, saved);
    process.env.DUCKDOCK_SSH = prev;
    process.env.DUCKDOCK_HOME = prevHome;
  }
});

test("a slow but steady reply longer than connLimits.initMs still connects: the deadline is for silence", async () => {
  const script = join(home, "slow-hostd.ts"), fakeSsh = join(home, "slow-ssh");
  writeFileSync(script, `import { VERSION } from ${JSON.stringify(join(import.meta.dir, "../protocol.ts"))};
for await (const line of console) {
  const m = JSON.parse(line), out = (o: unknown) => console.log(JSON.stringify(o));
  if (m.method === "host.info") out({ id: m.id, result: { version: VERSION, pid: process.pid, tools: {} } });
  else if (m.method === "workspace.list") {
    process.stdout.write(\`{"id":\${m.id},"result":[\`);
    for (let i = 0; i < 10; i++) (await Bun.sleep(100), process.stdout.write(" ")); // 1 s, never 300 ms quiet
    process.stdout.write("]}\\n");
  } else out({ id: m.id, result: [] });
}
`);
  writeFileSync(fakeSsh, `#!/bin/sh\nexec bun ${script}\n`);
  chmodSync(fakeSsh, 0o755);
  const prev = process.env.DUCKDOCK_SSH, saved = { ...connLimits };
  process.env.DUCKDOCK_SSH = fakeSsh;
  connLimits.initMs = 300;
  const c = createClient(["slow"]);
  try {
    await until(() => c.hosts()[0]!.connected);
    expect(c.hosts()[0]!.error).toBeUndefined();
  } finally {
    await c.removeHost("slow");
    Object.assign(connLimits, saved);
    process.env.DUCKDOCK_SSH = prev;
  }
});

test("compiled client, hostd fails to start: an older remote binary is redeployed once; an equal one is left", async () => {
  const main = Bun.main, prev = process.env.DUCKDOCK_SSH;
  (Bun as { main: string }).main = "/$bunfs/root/duckdock"; // the replace gate's compiled check
  try {
    for (const [remote, deploys] of [["0.2.9+0.old", 1], [VERSION, 0]] as const) {
      const log = join(home, `fwd-${deploys}`), fakeSsh = join(home, `fwd-ssh-${deploys}`);
      // Each failure's reason differs (a counter), so only the once-per-version rule stops a redeploy loop.
      // deploy starts with `uname -sm`: failing it counts the attempt and ends that deploy.
      writeFileSync(fakeSsh, `#!/bin/sh\ncase "$*" in\n*--version*) echo '${remote}' ;;\n*uname*) echo d >> ${log}; exit 1 ;;\n*) echo x >> ${log}; echo "hostd did not start ($(wc -l < ${log}))" >&2; exit 1 ;;\nesac\n`);
      chmodSync(fakeSsh, 0o755);
      process.env.DUCKDOCK_SSH = fakeSsh;
      const c = createClient(["old"]);
      const notices: string[] = [];
      c.on((u) => void (u.type === "notice" && notices.push(u.text)));
      const n = (ch: string) => { try { return readFileSync(log, "utf8").split("\n").filter((l) => l === ch).length; } catch { return 0; } };
      await until(() => n("x") >= 3 && notices.length >= 3);
      await c.removeHost("old");
      expect(n("d")).toBe(deploys);
      if (deploys) expect(notices.filter((s) => s.includes(`deploying ${VERSION} over ${remote}`)).length).toBe(1);
      else expect(notices.every((s) => s.endsWith(`; the remote is already ${VERSION}`))).toBe(true); // this build itself fails
    }
  } finally {
    (Bun as { main: string }).main = main;
    process.env.DUCKDOCK_SSH = prev;
  }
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
