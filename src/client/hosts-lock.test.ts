import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { blocks } from "./hosts.ts";
import { dir, inBun, inBunAsync, stub } from "./hosts-harness.ts";

test("saves from two processes (the app's serve, the CLI) one at a time under a lock file: both land", async () => {
  const s = stub("", 0.3);
  await Promise.all(["a", "b", "c"].map((a) => inBunAsync(`await d.setSshHost("${a}", "Host ${a}\\n  HostName 1.1.1.1")`, s.env)));
  const cfg = join(s.d, "duckdock", "ssh_config");
  expect([...blocks(readFileSync(cfg, "utf8")).keys()].sort()).toEqual(["a", "b", "c"]);
  expect(existsSync(`${cfg}.lock`)).toBe(false);
});

test("the lock: a dead owner's is taken over; a live one's is waited for, then given up on", () => {
  const s = stub("");
  const lock = join(s.d, "duckdock", "ssh_config.lock");
  inBun(`h.writeOwn(h.withBlock("x", "Host x")); console.log("[]")`, s.env);
  const dead = Bun.spawnSync(["true"]).pid;
  writeFileSync(lock, String(dead));
  inBun(`await d.setSshHost("a", "Host a"); console.log("[]")`, s.env);
  expect(existsSync(lock)).toBe(false);
  writeFileSync(lock, String(process.pid)); // this test's bun: alive
  expect(() => inBun(`h.lockLimits.waitMs = 200; await d.setSshHost("b", "Host b"); console.log("[]")`, s.env)).toThrow(`is being edited by pid ${process.pid}`);
  rmSync(lock);
  expect(inBun(`console.log(JSON.stringify([...h.readOwn().keys()]))`, s.env)).toEqual(["x", "a"]);
});

test("sshKeys: ~/.ssh's private keys; those whose .pub ssh-agent holds marked", () => {
  const home = mkdtempSync(join(dir, "home-")), ssh = join(home, ".ssh"), bin = join(home, "bin");
  for (const d of [ssh, bin]) Bun.spawnSync(["mkdir", "-p", d]);
  const priv = "-----BEGIN OPENSSH PRIVATE KEY-----\nb3Blbg==\n-----END OPENSSH PRIVATE KEY-----\n";
  writeFileSync(join(ssh, "id_ed25519"), priv);
  writeFileSync(join(ssh, "id_ed25519.pub"), "ssh-ed25519 AAAAloaded me@box\n");
  writeFileSync(join(ssh, "work_rsa"), "-----BEGIN RSA PRIVATE KEY-----\nx\n-----END RSA PRIVATE KEY-----\n");
  writeFileSync(join(ssh, "work_rsa.pub"), "ssh-rsa AAAAother me@box\n");
  writeFileSync(join(ssh, "nopub"), priv);
  writeFileSync(join(ssh, "config"), "Host a\n");
  writeFileSync(join(ssh, "known_hosts"), "box ssh-ed25519 AAAAloaded\n");
  writeFileSync(join(bin, "ssh-add"), "#!/bin/sh\necho 'ssh-ed25519 AAAAloaded me@box'\n", { mode: 0o755 });
  expect(inBun(`console.log(JSON.stringify(await d.sshKeys()))`, { HOME: home, PATH: `${bin}:${process.env.PATH}` })).toEqual([
    { path: "~/.ssh/id_ed25519", agent: true }, { path: "~/.ssh/nopub", agent: false }, { path: "~/.ssh/work_rsa", agent: false },
  ]);
  writeFileSync(join(bin, "ssh-add"), "#!/bin/sh\necho 'Could not open a connection to your authentication agent.' >&2; exit 2\n", { mode: 0o755 });
  expect(inBun(`console.log(JSON.stringify((await d.sshKeys()).map((k) => k.agent)))`, { HOME: home, PATH: `${bin}:${process.env.PATH}` })).toEqual([false, false, false]);
});

test("check: aborted, the running step's ssh is killed and no later step runs", () => {
  const s = stub(`*" true") echo $$ >${dir}/connect.pid; exec sleep 30 ;;`);
  const [ok, out, ms] = inBun(`const s = [], ac = new AbortController(), t0 = Date.now(); setTimeout(() => ac.abort(), 500); const ok = await d.check({ raw: "Host draft\\n  HostName h" }, (x) => s.push(x), ac.signal); console.log(JSON.stringify([ok, s, Date.now() - t0]))`, s.env);
  expect(ok).toBe(false);
  expect(out.map((x: { step: string; state: string }) => `${x.step} ${x.state}`)).toEqual(["resolve run", "resolve ok", "connect run"]);
  expect(ms).toBeLessThan(5_000);
  const pid = Number(readFileSync(join(dir, "connect.pid"), "utf8"));
  expect(() => process.kill(pid, 0)).toThrow();
});
