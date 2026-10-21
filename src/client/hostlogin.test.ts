import { afterAll, afterEach, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { t } from "../i18n/index.ts";
import { exitOf } from "../hostd/proc.ts";
import { browserArgv, browserProfile, endLogins, loginLog, FALLBACK_MS, findBrowser, hostBrowse, hostLogin, interactiveLogin, resetLoginsForTests } from "./hostlogin.ts";
import { loginCmd } from "./native.ts";

const dir = mkdtempSync(join(tmpdir(), "dd-hostlogin-"));
const sh = (name: string, body: string) => (writeFileSync(join(dir, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 }), join(dir, name));
// ssh stand-in: records its argv, runs the remote command line with the login shell ($DD_SHELL, else sh) as the host
// would, in the host user's home (a temp one: the login keeps its shims under ~/.duckdock).
const ssh = sh("ssh", `printf '%s\\n' "$@" > "${dir}/ssh.args"\necho $$ > "${dir}/ssh.pid"\nexport HOME="\${DD_HOME:-${dir}/home}"\nfor a; do :; done\n"\${DD_SHELL:-sh}" -c "$a"`);
// Browser stand-in: records its argv, marks its profile, plays the user finishing the login (the callback
// reaches the CLI), then stays up until killed.
const browser = sh("browser", `printf '%s\\n' "$@" > "${dir}/browser.args"\necho $$ > "${dir}/browser.pid"
for a; do case $a in --user-data-dir=*) touch "\${a#*=}/Local State";; esac; done
for u; do :; done\ncurl -s "$u" > /dev/null\nexec sleep 60`);
// Agent CLI stand-in: opens its callback URL through $BROWSER or xdg-open, then waits for the callback. The opener runs
// detached (setsid), as claude's `open` package spawns it: no controlling terminal, so no /dev/tty.
const cli = join(dir, "cli.ts");
writeFileSync(cli, `const done = Promise.withResolvers();
const s = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => (done.resolve(), new Response("ok")) });
const url = "http://127.0.0.1:" + s.port + "/cb";
console.log("waiting for the browser");
Bun.spawn(process.argv[2] === "browser" ? [process.env.BROWSER, url] : ["xdg-open", url], { stdio: ["ignore", "ignore", "inherit"], detached: true });
await done.promise;
console.log("logged in");
process.exit(0);`);
process.env.DUCKDOCK_SSH = ssh;
afterAll(() => rmSync(dir, { recursive: true, force: true }));
afterEach(resetLoginsForTests); // endLogins closes admission for good: the client is exiting
const alive = (pid: number) => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};
const lines = (f: string) => readFileSync(join(dir, f), "utf8").trimEnd().split("\n");

test("remote login: the CLI's browser call reaches this side as an OSC, the browser goes through the tunnel and dies with the login", async () => {
  for (const how of ["browser", "xdg-open"]) {
    rmSync(join(dir, "browser.args"), { force: true });
    let out = "";
    // As serve runs it: in a PTY, so the shims' /dev/tty is the terminal.
    const r = await hostLogin("box", [process.execPath, cli, how], (b) => void (out += Buffer.from(b).toString()), browser);
    const p = Bun.spawn(r.argv, { terminal: { cols: 80, rows: 24, data: (_, b) => r.data(b) } });
    expect(await exitOf(p)).toBe(0);
    await Bun.sleep(100);
    await r.close();

    expect(out).toContain("waiting for the browser");
    expect(out).toContain("logged in");
    expect(out).not.toContain("duckdock"); // the login's own output only
    expect(out).not.toContain("1337;Duckdock");
    const sa = lines("ssh.args");
    const port = sa[sa.indexOf("-D") + 1]!.replace("127.0.0.1:", "");
    expect(sa.slice(sa.indexOf("-D"), sa.indexOf("-D") + 6)).toEqual(["-D", `127.0.0.1:${port}`, "-o", "ExitOnForwardFailure=yes", "-t", "box"]);
    expect(sa.length).toBe(sa.indexOf("box") + 2); // the remote command: one line, no "!" (csh)
    expect(sa.at(-1)).not.toContain("!");
    const ba = lines("browser.args");
    const profile = ba[0]!.replace("--user-data-dir=", "");
    expect(profile.startsWith(join(tmpdir(), "duckdock-login-"))).toBe(true);
    expect(ba.slice(1, -1)).toEqual([`--proxy-server=socks5://127.0.0.1:${port}`, "--proxy-bypass-list=<-loopback>",
      "--webrtc-ip-handling-policy=disable_non_proxied_udp", "--disable-background-networking", "--no-first-run", "--no-default-browser-check", "--new-window"]);
    expect(ba.at(-1)).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/cb$/);
    expect(existsSync(profile)).toBe(false);
    expect(alive(Number(lines("browser.pid")[0]))).toBe(false);
  }
}, 15000);

test("both ends log the login: the host's ~/.duckdock/login.log and the client's log callback", async () => {
  rmSync(join(dir, "home/.duckdock/login.log"), { force: true });
  const log: string[] = [];
  const r = hostLogin("box", [process.execPath, cli, "browser"], () => {}, browser, (l) => void log.push(l));
  const p = Bun.spawn(r.argv, { terminal: { cols: 80, rows: 24, data: (_, b) => r.data(b) } });
  expect(await exitOf(p)).toBe(0);
  await r.close();
  const host = readFileSync(join(dir, "home/.duckdock/login.log"), "utf8").trim().split("\n").map((l) => l.replace(/^\S+ /, ""));
  expect(host[0]).toMatch(/^start tty=\/dev\/\S+ shell=\S* dir=\S+\/\.duckdock\/login\.\w+ cmd=\S+$/);
  expect(host[1]).toMatch(/^shim open via=tty tty=\/dev\/\S+$/);
  expect(host.at(-1)).toBe("exit rc=0");
  expect(log[0]).toMatch(/^box: start \S+ port=\d+ browser=\S+$/);
  expect(log.slice(1, 3).map((l) => l.replace(/\d+/g, "N"))).toEqual(["box: OSC Open", "box: open http://N.N.N.N:N/cb"]);
  expect(log).toContain("box: OSC Done");
  expect(log.at(-1)).toBe("box: close");
}, 15000);

// Runs `script` on the "host" through the relay as serve does; its client log lines, output and the host's log.
async function relayed(script: string, env: Record<string, string> = {}, home = join(dir, "home"), fresh = true) {
  if (fresh) rmSync(join(home, ".duckdock"), { recursive: true, force: true });
  const log: string[] = [];
  let out = "";
  const r = hostLogin("box", ["sh", "-c", script], (b) => void (out += Buffer.from(b).toString()), null, (l) => void log.push(l));
  const p = Bun.spawn(r.argv, { env: { ...process.env, DD_HOME: home, ...env }, terminal: { cols: 200, rows: 24, data: (_, b) => r.data(b) } });
  const code = await exitOf(p);
  await r.close();
  const hostLog = join(home, ".duckdock/login.log");
  return { code, out, log, hostLog, host: existsSync(hostLog) ? readFileSync(hostLog, "utf8").trim().split("\n") : [] };
}

test("logged URLs: none on the host; the client's has scheme, host, path and redirect_uri's origin; the URL opened stays whole", async () => {
  const url = "https://u:pw@auth.example/oauth/authorize?code=SECRET&redirect_uri=http%3A%2F%2Flocalhost%3A1455%2Fcb&state=S#frag";
  const { code, out, log, host } = await relayed(`"$BROWSER" '${url}'`);
  expect(code).toBe(0);
  expect(out).not.toContain(url); // no note in the terminal
  const shim = host.find((l) => l.includes(" shim "))!;
  expect(shim.replace(/^\S+ /, "").replace(/tty=\S+/, "tty=T")).toBe("shim open via=tty tty=T");
  expect(host.filter((l) => l.includes("auth.example"))).toEqual([]); // no URL on the host: the call and its write only
  expect(log).toContain("box: open https://auth.example/oauth/authorize redirect=http://localhost:1455");
  for (const secret of ["SECRET", "u:pw@", "state=S", "#frag"]) expect([secret, [...host, ...log].some((l) => l.includes(secret))]).toEqual([secret, false]);
}, 15000);

test("the logs are private: 0600 files, a 0700 dir where made, also for a file that was there", async () => {
  const home = join(dir, "home-perm");
  const { hostLog } = await relayed('"$BROWSER" https://auth.example/oauth/x', {}, home);
  expect((statSync(hostLog).mode & 0o777).toString(8)).toBe("600");
  expect((statSync(join(home, ".duckdock")).mode & 0o777).toString(8)).toBe("700");
  const xdg = join(dir, "xdg");
  const old = process.env.XDG_CONFIG_HOME;
  process.env.XDG_CONFIG_HOME = xdg;
  try {
    loginLog("first");
    expect((statSync(join(xdg, "duckdock")).mode & 0o777).toString(8)).toBe("700");
    chmodSync(join(xdg, "duckdock/login.log"), 0o644);
    loginLog("second");
    expect((statSync(join(xdg, "duckdock/login.log")).mode & 0o777).toString(8)).toBe("600");
  } finally {
    if (old === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = old;
  }
});

test("a ~/.duckdock that can't be written costs the log, not the login: shims from mktemp, no errors shown", async () => {
  const home = join(dir, "home-ro");
  rmSync(home, { recursive: true, force: true });
  mkdirSync(join(home, ".duckdock"), { recursive: true });
  chmodSync(join(home, ".duckdock"), 0o500);
  try {
    const { code, out, log, host } = await relayed('"$BROWSER" https://auth.example/oauth/x; echo done', {}, home, false);
    expect(code).toBe(0);
    expect(log).toContain("box: OSC Open");
    expect(out).toContain("done");
    expect(out).not.toMatch(/denied|cannot|No such file/i);
    expect(host).toEqual([]);
  } finally {
    chmodSync(join(home, ".duckdock"), 0o700);
  }
}, 15000);

// An opener that can't open the terminal by path (an Ubuntu host's claude: rc 2, cause unknown): here the CLI makes
// its tty unwritable first. The URL still arrives, once, through the shim dir and the prelude's watcher.
test("an opener that can't write the terminal: the URL arrives through the watcher, once; the log says why", async () => {
  const { code, log, host } = await relayed('t=$(tty); chmod u-w "$t"; "$BROWSER" https://auth.example/oauth/x; sleep 1; chmod u+w "$t"');
  expect(code).toBe(0);
  expect(log.filter((l) => l === "box: OSC Open")).toEqual(["box: OSC Open"]);
  expect(log).toContain("box: open https://auth.example/oauth/x");
  const shim = host.find((l) => l.includes(" shim "))!;
  expect(shim).toMatch(/ shim open via=file tty=\S+ error=.*(denied|Permission)/i);
}, 15000);

// The stderr capture must not veto the tty write: a shim dir the opener can't write into leaves the write as is.
test("an unwritable shim dir with a writable terminal: the URL goes straight to the terminal (via=tty)", async () => {
  const { code, log, host } = await relayed('d=${BROWSER%/*}; chmod u-w "$d"; "$BROWSER" https://auth.example/oauth/y; chmod u+w "$d"');
  expect(code).toBe(0);
  expect(log.filter((l) => l === "box: OSC Open")).toEqual(["box: OSC Open"]);
  expect(host.find((l) => l.includes(" shim "))).toMatch(/ shim open via=tty tty=\S+$/);
}, 15000);

// The watcher stops with the login, at once: the EXIT trap kills it by the pid it wrote (its kill -0 poll alone
// would leave it up to 0.2 s, and for good while a dead login waits unreaped).
test("the watcher is stopped by the login's exit, not left to its poll", async () => {
  const home = join(dir, "home");
  rmSync(join(home, "w.pid"), { force: true });
  const r = hostLogin("box", ["sh", "-c", 'sleep 0.5; cp "${BROWSER%/*}/w" "$HOME/w.pid"'], () => {}, null);
  const p = Bun.spawn(r.argv, { env: { ...process.env, DD_HOME: home }, terminal: { cols: 80, rows: 24, data: (_, b) => r.data(b) } });
  expect(await exitOf(p)).toBe(0);
  const pid = Number(readFileSync(join(home, "w.pid"), "utf8"));
  expect([pid > 0, alive(pid)]).toEqual([true, false]);
  await r.close();
}, 15000);

test("the host log stays at 200 lines through a login that calls the browser 300 times", async () => {
  const { host } = await relayed('i=0; while [ $i -lt 300 ]; do "$BROWSER" https://auth.example/oauth/x; i=$((i+1)); done');
  expect(host.length).toBeLessThanOrEqual(200);
  expect(host.at(-1)).toMatch(/ exit rc=0$/);
}, 30000);

test("gh's GH_BROWSER survives a HOME with a space (gh splits it like a shell)", async () => {
  // gh stand-in: GH_BROWSER split on blanks, as shlex does for an unquoted path.
  const { log, host } = await relayed('set -- $GH_BROWSER; "$@" https://github.com/login/device', {}, join(dir, "home with space"));
  expect(host.some((l) => / shim open via=tty tty=\S+$/.test(l))).toBe(true);
  expect(log).toContain("box: open https://github.com/login/device");
}, 15000);

test("no Chromium-family browser: opening through the host says why, with the URL and the tunnel; nothing in the terminal", async () => {
  let out = "";
  const errs: string[] = [];
  const r = await hostLogin("box", ["sh", "-c", '"$BROWSER" https://auth.example/x; echo after'], (b) => void (out += Buffer.from(b).toString()), null, undefined, (_, via) => {
    try {
      via();
    } catch (e) {
      errs.push((e as Error).message);
    }
  });
  const p = Bun.spawn(r.argv, { terminal: { cols: 200, rows: 24, data: (_, b) => r.data(b) } });
  expect(await exitOf(p)).toBe(0);
  await Bun.sleep(100);
  await r.close();
  const port = lines("ssh.args").find((a) => a.startsWith("127.0.0.1:"))!.slice(10);
  expect(errs).toEqual([t("login.noBrowser", { host: "box", url: "https://auth.example/x", port })]);
  expect(out).toContain("after");
  expect(out).not.toContain("socks5");
}, 15000);

test("TUI: stdout reaches the terminal byte for byte, without the OSC (split across writes)", async () => {
  const chunks: Uint8Array[] = [];
  const osc = "\\033]1337;DuckdockOpen=https://auth.example/y\\007";
  const code = await interactiveLogin("box", ["sh", "-c", `printf 'привет \\033[31mred\\033[0m ${osc.slice(0, 9)}'; sleep 0.2; printf '${osc.slice(9)} end\\n'; sleep 0.5`],
    (b) => void chunks.push(b), browser);
  expect(code).toBe(0);
  const got = Buffer.concat(chunks).toString();
  expect(got).toBe("привет \x1b[31mred\x1b[0m  end\n");
  expect(lines("browser.args").at(-1)).toBe("https://auth.example/y");
}, 15000);

test("a CLI that ignores the shims: its printed URL opens after a pause, unless an OSC came", async () => {
  rmSync(join(dir, "browser.args"), { force: true });
  const r = await hostLogin("box", [], () => {}, browser);
  r.data(Buffer.from("Open this URL: https://auth.example/oauth/authorize?x=1\r\n"));
  await Bun.sleep(FALLBACK_MS / 2);
  expect(existsSync(join(dir, "browser.args"))).toBe(false);
  await Bun.sleep(FALLBACK_MS / 2 + 500);
  expect(lines("browser.args").at(-1)).toBe("https://auth.example/oauth/authorize?x=1");
  await r.close();

  rmSync(join(dir, "browser.args"), { force: true });
  const q = await hostLogin("box", [], () => {}, null);
  q.data(Buffer.from("https://auth.example/printed\r\n\x1b]1337;DuckdockOpen=https://auth.example/osc\x07"));
  await Bun.sleep(FALLBACK_MS + 300);
  expect(existsSync(join(dir, "browser.args"))).toBe(false);
  await q.close();
}, 15000);

test("fallback: a URL in a prompt still waiting for its answer opens only after it, if no OSC came then", async () => {
  rmSync(join(dir, "browser.args"), { force: true });
  const r = hostLogin("box", [], () => {}, browser);
  r.data(Buffer.from("Press Enter to open https://auth.example/login/device in your browser... "));
  await Bun.sleep(FALLBACK_MS + 300);
  expect(existsSync(join(dir, "browser.args"))).toBe(false);
  r.data(Buffer.from("\r\n"));
  await Bun.sleep(FALLBACK_MS + 300);
  expect(lines("browser.args").at(-1)).toBe("https://auth.example/login/device");
  await r.close();
}, 15000);

test("findBrowser: macOS app bundles, Linux PATH with a display, else none", () => {
  const home = join(dir, "home"), app = join(home, "Applications/Chromium.app/Contents/MacOS");
  mkdirSync(app, { recursive: true });
  writeFileSync(join(app, "Chromium"), "");
  expect(findBrowser("darwin", home)).toMatch(/\/Applications\/.*\.app\/Contents\/MacOS\//); // /Applications first, if it has one
  expect(findBrowser("linux", home, { PATH: dir, DISPLAY: ":0" })).toBeNull();
  sh("chromium", "");
  expect(findBrowser("linux", home, { PATH: dir, DISPLAY: ":0" })).toBe(join(dir, "chromium"));
  expect(findBrowser("linux", home, { PATH: dir, WAYLAND_DISPLAY: "wayland-0" })).toBe(join(dir, "chromium"));
  expect(findBrowser("linux", home, { PATH: dir })).toBeNull(); // no display: the URL and proxy note instead
});

test("codex logs in with the browser on remote hosts too: no --device-auth", () => {
  expect(loginCmd("codex")).toEqual(["codex", "login"]);
  expect(loginCmd("claude", "/opt/claude")).toEqual(["/opt/claude", "auth", "login"]);
  expect(loginCmd("codex", "/opt/codex", true)).toEqual(["/opt/codex", "login", "--device-auth"]); // a remote codex's device code
  expect(loginCmd("claude", "claude", true)).toEqual(["claude", "auth", "login"]); // codex only
});

test("the remote command line works under any login shell: sh, bash, zsh, csh, tcsh", async () => {
  for (const shell of ["sh", "bash", "zsh", "csh", "tcsh"]) {
    if (!Bun.which(shell)) {
      console.warn(`skip ${shell}: not installed`);
      continue;
    }
    let out = "";
    const r = await hostLogin("box", [process.execPath, cli, "browser"], (b) => void (out += Buffer.from(b).toString()), browser);
    const p = Bun.spawn(r.argv, { env: { ...process.env, DD_SHELL: shell }, terminal: { cols: 80, rows: 24, data: (_, b) => r.data(b) } });
    expect([shell, await exitOf(p)]).toEqual([shell, 0]);
    await r.close();
    expect([shell, out.includes("logged in"), lines("browser.args").at(-1)!.endsWith("/cb"), out.includes("1337;Duckdock")]).toEqual([shell, true, true, false]);
  }
}, 30000);

test("printed-URL fallback: the latest authorization-looking URL, not a docs link; none: nothing opens, nothing is added", async () => {
  rmSync(join(dir, "browser.args"), { force: true });
  const r = await hostLogin("box", [], () => {}, browser);
  r.data(Buffer.from("Docs: https://docs.example/getting-started\r\nOpen https://auth.example/oauth/authorize?client_id=1\r\n"));
  r.data(Buffer.from("or https://example.com/x?redirect_uri=http%3A%2F%2Flocalhost%3A1455 then see https://docs.example/faq\r\n"));
  await Bun.sleep(FALLBACK_MS + 500);
  expect(lines("browser.args").at(-1)).toBe("https://example.com/x?redirect_uri=http%3A%2F%2Flocalhost%3A1455");
  await r.close();

  rmSync(join(dir, "browser.args"), { force: true });
  let out = "";
  const q = await hostLogin("box", [], (b) => void (out += Buffer.from(b).toString()), browser);
  q.data(Buffer.from("Docs: https://docs.example/getting-started and https://example.com/pricing\r\n"));
  await Bun.sleep(FALLBACK_MS + 500);
  expect(existsSync(join(dir, "browser.args"))).toBe(false);
  expect(out).toBe("Docs: https://docs.example/getting-started and https://example.com/pricing\r\n");
  await q.close();
}, 15000);

test("TUI: a login whose stdout never closes still returns once it exits", async () => {
  const chunks: Uint8Array[] = [];
  const t0 = Date.now();
  // The background sleep holds the pipe open: the same as an EOF Bun lost.
  const code = await interactiveLogin("box", ["sh", "-c", "echo hi; sleep 5 & exit 3"], (b) => void chunks.push(b), browser);
  expect(code).toBe(3);
  expect(Date.now() - t0).toBeLessThan(3000);
  expect(Buffer.concat(chunks).toString()).toContain("hi");
}, 15000);

test("a client exiting mid-login ends it: ssh, browser and profile", async () => {
  rmSync(join(dir, "browser.args"), { force: true });
  const t0 = Date.now();
  const login = interactiveLogin("box", ["sh", "-c", 'printf "\\033]1337;DuckdockOpen=https://auth.example/z\\007"; exec sleep 30'], () => {}, browser);
  for (const end = Date.now() + 5000; !existsSync(join(dir, "browser.pid")) || !existsSync(join(dir, "browser.args")); await Bun.sleep(50)) if (Date.now() > end) throw new Error("no browser");
  await Bun.sleep(200);
  const profile = lines("browser.args")[0]!.replace("--user-data-dir=", "");
  await endLogins();
  expect(await login).not.toBe(0);
  expect(Date.now() - t0).toBeLessThan(8000);
  expect(alive(Number(lines("browser.pid")[0]))).toBe(false);
  expect(existsSync(profile)).toBe(false);
}, 15000);

// SOCKS5 stand-in for the host: records each CONNECT (atyp 3 = a name the host resolves) and serves a page over http.
function socksStub(page: string) {
  const connects: { atyp: number; host: string; port: number }[] = [], requests: string[] = [];
  const st = new Map<unknown, { stage: number; buf: Buffer; host?: string }>();
  const srv = Bun.listen<undefined>({ hostname: "127.0.0.1", port: 0, socket: {
    data(sock, d) {
      const c = st.get(sock) ?? { stage: 0, buf: Buffer.alloc(0) };
      st.set(sock, c);
      c.buf = Buffer.concat([c.buf, d]);
      for (;;) {
        if (c.stage === 0 && c.buf.length >= 2 && c.buf.length >= 2 + c.buf[1]!) {
          c.buf = c.buf.subarray(2 + c.buf[1]!);
          sock.write(Buffer.from([5, 0]));
          c.stage = 1;
        } else if (c.stage === 1 && c.buf.length >= 5) {
          const atyp = c.buf[3]!, alen = atyp === 3 ? 1 + c.buf[4]! : atyp === 1 ? 4 : 16;
          if (c.buf.length < 4 + alen + 2) return;
          const a = c.buf.subarray(4, 4 + alen);
          const host = atyp === 3 ? a.subarray(1).toString() : atyp === 1 ? [...a].join(".") : a.toString("hex");
          connects.push({ atyp, host, port: c.buf.readUInt16BE(4 + alen) });
          c.host = host;
          c.buf = c.buf.subarray(4 + alen + 2);
          sock.write(Buffer.from([5, 0, 0, 1, 0, 0, 0, 0, 0, 0]));
          c.stage = 2;
        } else if (c.stage === 2 && c.buf.includes("\r\n\r\n")) {
          const line = c.buf.toString().split("\r\n")[0]!;
          requests.push(`${c.host} ${line}`);
          const body = line.includes("/authorize") ? page : "";
          sock.end(`HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nContent-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n\r\n${body}`);
          return;
        } else if (c.stage === 2 && c.buf[0] === 0x16) return void sock.end(); // TLS: the CONNECT is all we need
        else return;
      }
    },
    close(sock) { st.delete(sock); },
  } });
  return { port: srv.port, connects, requests, stop: () => srv.stop(true) };
}

// A real Chromium-family browser with the launch flags: everything goes to the proxy by name, WebRTC sends nothing.
const chrome = findBrowser();
if (!chrome) console.warn("skip the real-browser leak test: no Chrome, Chromium, Edge or Brave installed");
test.skipIf(!chrome)("real browser: OAuth host, unknown names and the localhost callback go through the proxy; WebRTC leaks nothing", async () => {
  const udp: string[] = [];
  const stun = await Bun.udpSocket({ hostname: "127.0.0.1", port: 0, socket: { data: (_s, _b, port, addr) => void udp.push(`${addr}:${port}`) } });
  const page = `<link rel="preconnect" href="https://preconnect-dd.example"><script>
const c = [], img = (u) => (new Image().src = u);
img("http://localhost:4567/callback?code=1"); img("http://nonexistent-dd.invalid/x"); img("https://secure.example.test/x");
let sent = false;
const done = () => sent || ((sent = true), img("http://report.test/r?c=" + encodeURIComponent(JSON.stringify(c))));
const pc = new RTCPeerConnection({ iceServers: [{ urls: "stun:127.0.0.1:${stun.port}" }] });
pc.createDataChannel("x");
pc.onicecandidate = (e) => (e.candidate ? c.push(e.candidate.candidate) : done());
pc.createOffer().then((o) => pc.setLocalDescription(o));
setTimeout(done, 4000);
</script>`;
  const s = socksStub(page);
  const profile = browserProfile();
  const argv = browserArgv(chrome!, profile, s.port, "http://oauth.example.test/authorize?client_id=1");
  argv.splice(-1, 0, "--headless=new");
  const p = Bun.spawn(argv, { stdio: ["ignore", "ignore", "ignore"] });
  try {
    for (const end = Date.now() + 20000; !s.requests.some((r) => r.includes("report.test")); await Bun.sleep(100)) if (Date.now() > end) throw new Error(`no report; requests ${JSON.stringify(s.requests)}`);
  } finally {
    p.kill();
    await exitOf(p);
    s.stop();
    stun.close();
    rmSync(profile, { recursive: true, force: true });
  }
  const names = s.connects.map((c) => `${c.atyp === 3 ? "name" : "ip"} ${c.host}:${c.port}`);
  for (const want of ["name oauth.example.test:80", "name localhost:4567", "name nonexistent-dd.invalid:80", "name secure.example.test:443"]) expect(names).toContain(want);
  expect(names.filter((n) => !n.startsWith("name"))).toEqual([]);
  expect(names.filter((n) => n.includes("preconnect-dd"))).toEqual([]); // the profile's no-prediction pref
  const cands: string[] = JSON.parse(decodeURIComponent(s.requests.find((r) => r.includes("report.test"))!.split("c=")[1]!.split(" ")[0]!));
  expect(cands.filter((x) => / udp /i.test(x) || / typ (host|srflx) /.test(x))).toEqual([]);
  expect(udp).toEqual([]);
}, 30000);

// Chrome's "unsupported command-line flag" bar (it came with --host-resolver-rules) takes room from the page: the
// page's outer minus inner height with the launch flags must match a launch with none. Headful, so it opens a
// window for a few seconds: only with DUCKDOCK_TEST_HEADFUL=1.
const headful = !!chrome && !!process.env.DUCKDOCK_TEST_HEADFUL;
test.skipIf(!headful)("real browser, headful: the launch flags raise no infobar", async () => {
  const chrome_ = chrome!;
  const bar = async (flags: (profile: string, port: number, url: string) => string[]) => {
    const got = Promise.withResolvers<number>();
    const page = `<script>setTimeout(() => (new Image().src = "http://report.test/r?" + (outerHeight - innerHeight)), 2500)</script>`;
    const s = socksStub(page);
    const srv = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (req) => {
      const q = new URL(req.url).search.slice(1);
      if (q) got.resolve(Number(q));
      return new Response(q ? "" : page.replace("http://report.test/r", "/r"), { headers: { "content-type": "text/html" } });
    } });
    const profile = browserProfile();
    const p = Bun.spawn(flags(profile, s.port, `http://127.0.0.1:${srv.port}/authorize`), { stdio: ["ignore", "ignore", "ignore"] });
    const poll = setInterval(() => {
      const r = s.requests.find((x) => x.includes("report.test"));
      if (r) got.resolve(Number(r.split("?")[1]!.split(" ")[0]));
    }, 100);
    try {
      return await Promise.race([got.promise, Bun.sleep(20000).then(() => -1)]);
    } finally {
      clearInterval(poll);
      p.kill();
      await exitOf(p);
      s.stop();
      srv.stop(true);
      rmSync(profile, { recursive: true, force: true });
    }
  };
  const size = ["--window-position=0,0", "--window-size=700,500"];
  const plain = await bar((profile, _port, url) => [chrome_, `--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check", ...size, url]);
  const ours = await bar((profile, port, url) => {
    const a = browserArgv(chrome_, profile, port, url);
    a.splice(-1, 0, ...size);
    return a;
  });
  expect(plain).toBeGreaterThan(0);
  expect(ours).toBe(plain);
}, 60000);

// Browser stand-in that takes a second to die on SIGTERM.
const slow = sh("slow-browser", `printf '%s\\n' "$@" > "${dir}/browser.args"\necho $$ > "${dir}/browser.pid"\ntrap 'sleep 1; exit 0' TERM\nwhile :; do sleep 0.1; done`);
const OPEN = (u: string) => `\x1b]1337;DuckdockOpen=${u}\x07`;

test("close is final: an Open after Done launches nothing", async () => {
  rmSync(join(dir, "browser.args"), { force: true });
  const r = await hostLogin("box", [], () => {}, browser);
  r.data(Buffer.from(`\x1b]1337;DuckdockDone\x07${OPEN("https://auth.example/late")}`));
  await r.close();
  r.data(Buffer.from(`${OPEN("https://auth.example/later")}https://auth.example/oauth/x\r\n`));
  await Bun.sleep(FALLBACK_MS + 300);
  expect(existsSync(join(dir, "browser.args"))).toBe(false);
}, 15000);

test("endLogins waits for a close already in progress", async () => {
  rmSync(join(dir, "browser.args"), { force: true });
  const q = await hostLogin("box", [], () => {}, slow);
  q.data(Buffer.from(OPEN("https://auth.example/z")));
  for (const end = Date.now() + 5000; !existsSync(join(dir, "browser.args")); await Bun.sleep(50)) if (Date.now() > end) throw new Error("no browser");
  await Bun.sleep(200);
  const profile = lines("browser.args")[0]!.replace("--user-data-dir=", "");
  void q.close(); // e.g. the login's Done, still awaiting the browser's death
  const t0 = Date.now();
  await endLogins();
  expect(Date.now() - t0).toBeGreaterThan(500);
  expect(alive(Number(lines("browser.pid")[0]))).toBe(false);
  expect(existsSync(profile)).toBe(false);
}, 15000);

test("fallback: an authorization URL printed after the first wait still opens, 3 s after it", async () => {
  rmSync(join(dir, "browser.args"), { force: true });
  let out = "";
  const r = await hostLogin("box", [], (b) => void (out += Buffer.from(b).toString()), browser);
  r.data(Buffer.from("Docs: https://docs.example/start\r\nPress Enter to continue\r\n"));
  await Bun.sleep(FALLBACK_MS + 300);
  expect(out).toBe("Docs: https://docs.example/start\r\nPress Enter to continue\r\n");
  r.data(Buffer.from("Open https://auth.example/oauth/authorize?c=1\r\n"));
  await Bun.sleep(FALLBACK_MS - 1000);
  expect(existsSync(join(dir, "browser.args"))).toBe(false); // debounced from this URL, not the first
  await Bun.sleep(1500);
  expect(lines("browser.args").at(-1)).toBe("https://auth.example/oauth/authorize?c=1");
  await r.close();
}, 15000);

test("an OSC start that never ends is dropped, not shown", async () => {
  let out = "";
  const r = await hostLogin("box", [], (b) => void (out += Buffer.from(b).toString("latin1")), null);
  r.data(Buffer.from(`before \x1b]1337;DuckdockOpen=${"x".repeat(5000)}`));
  r.data(Buffer.from("after"));
  await r.close();
  expect(out).toBe("before after");
});

test("a login starting while endLogins runs is refused: no ssh, browser or profile of it outlives the client", async () => {
  const a = hostLogin("box", [], () => {}, slow);
  a.data(Buffer.from(OPEN("https://auth.example/a")));
  for (const end = Date.now() + 5000; !existsSync(join(dir, "browser.pid")); await Bun.sleep(50)) if (Date.now() > end) throw new Error("no browser");
  await Bun.sleep(200);
  for (const f of ["ssh.pid", "b.pid", "b.args"]) rmSync(join(dir, f), { force: true });
  const browserB = sh("browser-b", `printf '%s\\n' "$@" > "${dir}/b.args"\necho $$ > "${dir}/b.pid"\nexec sleep 30`);
  const ending = endLogins(); // A's browser takes a second to die
  const b = (async () => interactiveLogin("box", ["sh", "-c", 'printf "\\033]1337;DuckdockOpen=https://auth.example/b\\007"; exec sleep 30'], () => {}, browserB))().catch((e: Error) => e);
  await ending;
  await Bun.sleep(1000);
  const pid = (f: string) => (existsSync(join(dir, f)) ? Number(lines(f)[0]) : 0);
  const left = { ssh: !!pid("ssh.pid") && alive(pid("ssh.pid")), browser: !!pid("b.pid") && alive(pid("b.pid")),
    profile: existsSync(join(dir, "b.args")) && existsSync(lines("b.args")[0]!.replace("--user-data-dir=", "")) };
  await endLogins(); // the old code's escapee, so the suite goes on
  expect(left).toEqual({ ssh: false, browser: false, profile: false });
  expect(String(await b)).toContain(t("login.ending"));
}, 20000);

test("a login closed before its ssh is attached kills that ssh at once", () => {
  const r = hostLogin("box", [], () => {}, null);
  void r.close();
  let killed = false;
  r.attach(() => void (killed = true));
  expect(killed).toBe(true);
});

test("a browser that can't start: opening says why, with the URL and proxy; output keeps flowing", async () => {
  const gone = sh("gone-browser", "");
  rmSync(gone);
  let out = "", err = "";
  const r = hostLogin("box", [], (b) => void (out += Buffer.from(b).toString()), gone, undefined, (_, via) => {
    try {
      via();
    } catch (e) {
      err = (e as Error).message;
    }
  });
  expect(() => r.data(Buffer.from(`before ${OPEN("https://auth.example/c")} after`))).not.toThrow();
  r.data(Buffer.from(" more"));
  await r.close();
  expect(out).toBe("before  after more");
  expect(err).toContain("https://auth.example/c");
  expect(err).toContain("socks5://127.0.0.1:");
  expect(err).toContain(gone);
});

test("a login queued behind endLogins stays refused after it resolves", async () => {
  rmSync(join(dir, "ssh.pid"), { force: true });
  const queued = endLogins().then(() => interactiveLogin("box", ["sh", "-c", "exec sleep 30"], () => {}, null)).catch((e: Error) => e);
  expect(String(await queued)).toContain(t("login.ending"));
  expect(() => hostLogin("box", [], () => {}, null)).toThrow(t("login.ending"));
  expect(existsSync(join(dir, "ssh.pid"))).toBe(false);
});

test("a login's page is asked about: nothing opens and nothing is written until the answer; through the host opens the tunnel browser", async () => {
  rmSync(join(dir, "browser.args"), { force: true });
  let out = "";
  const asked: [string, boolean][] = [];
  const r = hostLogin("box", [process.execPath, cli, "browser"], (b) => void (out += Buffer.from(b).toString()), browser, undefined, (u, via) => {
    asked.push([u, existsSync(join(dir, "browser.args"))]);
    setTimeout(via, 300); // the user answering
  });
  const p = Bun.spawn(r.argv, { terminal: { cols: 80, rows: 24, data: (_, b) => r.data(b) } });
  expect(await exitOf(p)).toBe(0);
  await r.close();
  expect(asked.length).toBe(1);
  expect(asked[0]![0]).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/cb$/);
  expect(asked[0]![1]).toBe(false); // no browser before the answer
  expect(lines("browser.args").at(-1)).toBe(asked[0]![0]);
  expect(lines("browser.args")).toContain(`--proxy-server=socks5://127.0.0.1:${lines("ssh.args").find((a) => a.startsWith("127.0.0.1:"))!.slice(10)}`);
  expect(out.replace(/\s+/g, " ").trim()).toBe("waiting for the browser logged in"); // the CLI's lines, nothing of duckdock's
}, 15000);

test("a local login is relayed too, without ssh: its page is asked about", async () => {
  rmSync(join(dir, "ssh.args"), { force: true });
  const asked: string[] = [];
  let out = "";
  const r = hostLogin("local", ["sh", "-c", '"$BROWSER" https://auth.example/local; echo done'], (b) => void (out += Buffer.from(b).toString()), browser, undefined, (u) => void asked.push(u));
  expect(r.argv[0]).toBe("sh");
  const p = Bun.spawn(r.argv, { env: { ...process.env, HOME: join(dir, "home") }, terminal: { cols: 80, rows: 24, data: (_, b) => r.data(b) } });
  expect(await exitOf(p)).toBe(0);
  await r.close();
  expect(asked).toEqual(["https://auth.example/local"]);
  expect(existsSync(join(dir, "ssh.args"))).toBe(false);
  expect(out.trim()).toBe("done");
  expect(() => r.open("https://auth.example/local")).not.toThrow(); // closed: nothing opens
}, 15000);

test("links through the host: one tunnel of their own (ssh -N -D) and one browser per host, later links in it; both gone when it closes", async () => {
  // ssh stand-in for the tunnel: listens on the -D port as ssh would, until killed.
  const tunnel = sh("ssh-tunnel", `printf '%s\\n' "$@" > "${dir}/tunnel.args"\necho $$ > "${dir}/tunnel.pid"\necho >> "${dir}/tunnels"
while [ $# -gt 0 ]; do [ "$1" = -D ] && p=\${2#*:}; shift; done
exec "${process.execPath}" -e "Bun.listen({ hostname: '127.0.0.1', port: $p, socket: { data() {} } }); setInterval(() => {}, 1e9)"`);
  const was = process.env.DUCKDOCK_SSH;
  process.env.DUCKDOCK_SSH = tunnel;
  try {
    rmSync(join(dir, "browser.args"), { force: true });
    rmSync(join(dir, "tunnels"), { force: true });
    await hostBrowse("box", "http://127.0.0.1:1/page", browser);
    const ta = lines("tunnel.args"), port = ta[ta.indexOf("-D") + 1]!.slice(10);
    expect(ta.slice(-6)).toEqual(["-N", "-D", `127.0.0.1:${port}`, "-o", "ExitOnForwardFailure=yes", "box"]);
    for (const end = Date.now() + 5000; !existsSync(join(dir, "browser.args")); await Bun.sleep(50)) if (Date.now() > end) throw new Error("no browser");
    await Bun.sleep(100);
    const ba = lines("browser.args"), profile = ba[0]!.replace("--user-data-dir=", "");
    expect(ba).toContain(`--proxy-server=socks5://127.0.0.1:${port}`);
    expect(ba.at(-1)).toBe("http://127.0.0.1:1/page");
    const first = Number(lines("browser.pid")[0]);
    await hostBrowse("box", "http://127.0.0.1:1/second", browser); // the same tunnel and profile, a tab (no --new-window)
    for (const end = Date.now() + 5000; lines("browser.args").at(-1) !== "http://127.0.0.1:1/second"; await Bun.sleep(50)) if (Date.now() > end) throw new Error("no second link");
    expect(lines("browser.args").slice(0, -1)).toEqual(ba.slice(0, -1).filter((a) => a !== "--new-window"));
    expect(lines("tunnels").length).toBe(1);
    const second = Number(lines("browser.pid")[0]);
    process.kill(first); // the user quits the browser
    for (const end = Date.now() + 5000; alive(second) || alive(Number(lines("tunnel.pid")[0])) || existsSync(profile); await Bun.sleep(50)) if (Date.now() > end) throw new Error("tunnel, browser or profile left");
    expect(lines("tunnels").length).toBe(1);

    await hostBrowse("box", "http://127.0.0.1:1/again", browser); // a client exiting closes it too
    const pid = Number(lines("tunnel.pid")[0]);
    await endLogins();
    expect(alive(pid)).toBe(false);

    process.env.DUCKDOCK_SSH = sh("ssh-fails", "echo 'Permission denied (publickey).' >&2; exit 255");
    resetLoginsForTests();
    await expect(hostBrowse("box", "http://127.0.0.1:1/x", browser)).rejects.toThrow(t("open.tunnelFailed", { host: "box", error: "Permission denied (publickey)." }));
    await expect(hostBrowse("box", "http://127.0.0.1:1/x", null)).rejects.toThrow(t("open.noBrowser", { host: "box" }));
  } finally {
    process.env.DUCKDOCK_SSH = was;
  }
}, 20000);

test("TUI: a local login is relayed too: its page is asked about, though the terminal is the user's", async () => {
  // As the TUI runs it: in the user's own terminal (a PTY here), stdout piped.
  const script = join(dir, "tui-local.ts");
  writeFileSync(script, `import { interactiveLogin } from ${JSON.stringify(join(import.meta.dir, "hostlogin.ts"))};
const code = await interactiveLogin("local", ["sh", "-c", '"$BROWSER" https://auth.example/tui; sleep 0.5; echo done'], (b) => void process.stdout.write(b), null, undefined, (u) => console.log("ASKED " + u));
console.log("EXIT " + code);`);
  let out = "";
  const p = Bun.spawn([process.execPath, script], { env: { ...process.env, HOME: join(dir, "home") }, terminal: { cols: 200, rows: 24, data: (_, b) => void (out += Buffer.from(b).toString()) } });
  await exitOf(p);
  expect(out).toContain("ASKED https://auth.example/tui");
  expect(out).toContain("done");
  expect(out).toContain("EXIT 0");
  expect(out).not.toContain("1337;Duckdock");
}, 15000);

test("a local login has no printed-URL fallback: a CLI that opened its page itself is not asked about again", async () => {
  rmSync(join(dir, "browser.args"), { force: true });
  const asked: string[] = [];
  const r = hostLogin("local", [], () => {}, browser, undefined, (u, via) => (asked.push(u), via()));
  r.data(Buffer.from("If your browser did not open, navigate to: https://auth.example/oauth/authorize?x=1\r\n"));
  await Bun.sleep(FALLBACK_MS + 300);
  await r.close();
  expect(asked).toEqual([]);
  expect(existsSync(join(dir, "browser.args"))).toBe(false);
}, 15000);
