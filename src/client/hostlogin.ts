// A remote agent login goes out through the host's network, though nobody sits at the host: the ssh that runs it
// also opens a SOCKS tunnel (-D), the login's browser opener is replaced by shims handing the URL back over the
// terminal as an OSC, and the client asks how to open it: through the host is a throwaway Chromium-family browser
// proxied through the tunnel, so the OAuth pages and the CLI's http://localhost callback both see the host. Used by
// serve (the app's login tab, local logins too: no tunnel) and the TUI (interactive with stdout piped).
import type { Subprocess } from "bun";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { exitOf } from "../hostd/proc.ts";
import { t } from "../i18n/index.ts";
import { terminalArgv } from "./conn.ts";
import { ssh } from "./deploy.ts";

const OSC = "\x1b]1337;Duckdock";
const OPENERS = ["open", "xdg-open", "sensible-browser", "x-www-browser", "www-browser"];
// The host's ~/.duckdock/login.log, private (0600, its dir 0700 when made here) and cut to its last 200 lines. A
// ~/.duckdock that can't be used costs the log, never the login: every write is silenced.
const TRIM = '{ L=$HOME/.duckdock/login.log; (umask 077; tail -n 200 "$L" > "$L.$$"); mv -f "$L.$$" "$L"; chmod 600 "$L"; } 2>/dev/null';
const LOG = (line: string) => `echo "$(date +%FT%T) ${line}" 2>/dev/null >> "$L"`;
// Each opener (and $BROWSER): its last argument is the URL (macOS `open` may get flags first). It writes the OSC to
// the login's terminal by path (not /dev/tty: an opener spawned detached, claude's, has no controlling one). Where
// even that open fails (seen on an Ubuntu host: rc 2, cause unknown) the URL goes to a file in the shim dir, which the
// prelude's watcher hands over on the terminal it already holds. Its log line says which way went, and the error.
const SHIM_SH = `#!/bin/sh
t=@TTY@; D=\${0%/*}
for u; do :; done
how=tty
e=$({ printf '\\033]1337;DuckdockOpen=%s\\007' "$u" > "$t"; } 2>&1) || { how=file; { printf '%s\\n' "$u" > "$D/url.$$.tmp" && mv "$D/url.$$.tmp" "$D/url.$$"; } || how=none; }
L=$HOME/.duckdock/login.log; ${LOG("shim ${0##*/} via=$how tty=$t${e:+ error=$e}")}
[ "$(wc -l 2>/dev/null < "$L")" -le 200 ] 2>/dev/null || ${TRIM}
`;
// As a printf format, so the remote command line has no newline or "!": a csh login shell rejects the one and
// expands the other. %s: the terminal's path.
const SHIM = SHIM_SH.replaceAll("\\", "\\\\").replaceAll("%", "%%").replaceAll("\n", "\\n").replaceAll("!", "\\041").replace("@TTY@", "%s");
// $1 the shim, then the login argv. Nothing is installed on the host: the shims live in a temp dir for the login's
// lifetime. An agent given by path gets its dir in PATH (withDir's job), after the shims: /usr/bin has xdg-open.
// Done on exit lets the client close the browser, whose open connections would keep ssh -D from exiting.
const PRELUDE = [
  "s=$1; shift",
  "case $1 in */*) PATH=${1%/*}:$PATH ;; esac",
  // The log: one line per start, shim call and exit, for a login that doesn't open its page.
  '{ [ -d "$HOME/.duckdock" ] || (umask 077; mkdir -p "$HOME/.duckdock"); } 2>/dev/null',
  TRIM,
  `t=$(tty) || { ${LOG("no terminal: no relay, cmd=$1")}; exec "$@"; }`, // the login as is
  // DD_SHIM_TTY: where the shims write instead (a local TUI login, whose terminal is the user's own: a path that
  // fails sends the URL the file way, out on the stdout the client reads). Not passed over ssh.
  "t=${DD_SHIM_TTY:-$t}",
  // Under ~/.duckdock, not /tmp: a /tmp mounted noexec makes every shim fail to run, silently (the CLI then just
  // prints its URL). hostd's own binary runs from ~/.duckdock, so that one executes; /tmp only if it can't be used.
  'd=$(mktemp -d "$HOME/.duckdock/login.XXXXXX" 2>/dev/null || mktemp -d) || exit 1',
  LOG("start tty=$t shell=$SHELL dir=$d cmd=$1"),
  `trap 'c=$?; kill "$(cat "$d/w" 2>/dev/null)" 2>/dev/null; rm -rf "$d"; printf "\\033]1337;DuckdockDone\\007" 2>/dev/null; ${LOG("exit rc=$c")}; ${TRIM}' EXIT`,
  "trap 'exit 129' HUP; trap 'exit 130' INT; trap 'exit 143' TERM",
  `for n in ${OPENERS.join(" ")}; do printf "$s" "$t" > "$d/$n" && chmod +x "$d/$n" || exit 1; done`,
  // The watcher: URLs a shim left as files, as OSCs on the terminal this shell already holds (its stdout); it stops
  // within its 0.2 s poll once the login has gone. An OSC sent both ways is opened once (the client dedups by URL).
  // It writes its pid to $d/w for the EXIT trap to stop it ("$!" is out: csh); kill -0 covers a login killed outright.
  `(exec sh -c 'echo $$ > "$1/w"; while kill -0 "$2" 2>/dev/null; do for f in "$1"/url.*; do case $f in *.tmp) continue ;; esac; u=$(cat "$f" 2>/dev/null) && printf "\\033]1337;DuckdockOpen=%s\\007" "$u" && rm -f "$f"; done; sleep 0.2; done' sh "$d" $$) & :`,
  // gh splits GH_BROWSER like a shell (a HOME with a space would break the path): the bare name, which PATH finds
  // in the shims first. BROWSER is run as a path.
  'PATH=$d:$PATH BROWSER=$d/open GH_BROWSER=open "$@"',
  "exit $?",
].join("; ");

const relayArgv = (argv: string[]) => ["sh", "-c", PRELUDE, "sh", SHIM, ...argv];
// terminalArgv plus the tunnel, before its -t. ExitOnForwardFailure: a port taken since freePort fails the login
// rather than proxying the browser through whatever holds it.
export function loginArgv(host: string, argv: string[], port: number) {
  const a = terminalArgv(host, relayArgv(argv));
  a.splice(-3, 0, "-D", `127.0.0.1:${port}`, "-o", "ExitOnForwardFailure=yes");
  return a;
}

export function freePort() {
  const s = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } });
  const port = s.port;
  s.stop(true);
  return port;
}

const MAC = ["Google Chrome", "Chromium", "Microsoft Edge", "Brave Browser"];
const LINUX = ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser", "microsoft-edge", "brave-browser"];
// A Chromium-family browser on this machine: only those take a SOCKS proxy and a fresh profile from flags.
// A Linux client with no display has none that can show: the URL and the proxy are shown instead.
export function findBrowser(platform = process.platform, home = homedir(), env = process.env): string | null {
  if (platform === "darwin") {
    for (const dir of ["/Applications", join(home, "Applications")])
      for (const n of MAC) if (existsSync(join(dir, `${n}.app/Contents/MacOS/${n}`))) return join(dir, `${n}.app/Contents/MacOS/${n}`);
    return null;
  }
  if (!env.DISPLAY && !env.WAYLAND_DISPLAY) return null;
  for (const n of LINUX) {
    const p = Bun.which(n, { PATH: env.PATH ?? "" }); // Bun resolves against its startup PATH otherwise (serve/env.ts)
    if (p) return p;
  }
  return null;
}

// Nothing may leave from this machine's own IP. <-loopback> drops Chromium's implicit localhost bypass (the CLI's
// callback server is on the host); socks5 sends names to the host; WebRTC gets no UDP outside the proxy, which
// carries none (the old --force-webrtc-ip-handling-policy is ignored by current Chrome); fewer background requests.
// No --host-resolver-rules: Chrome shows an "unsupported command-line flag" bar for it; the profile's no-prediction
// pref (browserProfile) covers prefetch and preconnect instead.
// A throwaway profile with network prediction off (2: never): no DNS prefetch or preconnect of its own.
export function browserProfile() {
  const dir = mkdtempSync(join(tmpdir(), "duckdock-login-"));
  mkdirSync(join(dir, "Default"));
  writeFileSync(join(dir, "Default", "Preferences"), JSON.stringify({ net: { network_prediction_options: 2 } }));
  return dir;
}
export const browserArgv = (exe: string, profile: string, port: number, url: string) => [exe, `--user-data-dir=${profile}`,
  `--proxy-server=socks5://127.0.0.1:${port}`, "--proxy-bypass-list=<-loopback>",
  "--webrtc-ip-handling-policy=disable_non_proxied_udp", "--disable-background-networking",
  "--no-first-run", "--no-default-browser-check", "--new-window", url];

// A CLI that ignores both $BROWSER and the PATH shims (or opens nothing on a headless host) still prints its URL.
// This long after the last new one that looks like an authorization, with no OSC, it is asked about; a docs link
// alone is not (the client log lists them).
export const FALLBACK_MS = 3000;
const PRINTED = /https:\/\/[^\s\x1b\x07"'<>]+(?=[\s\x1b])/g;
const AUTHISH = /auth|login|device|redirect_uri=/i; // auth: authorize, oauth too
function authUrl(urls: string[]) {
  return urls.findLast((u) => {
    try {
      const x = new URL(u);
      return AUTHISH.test(x.pathname + x.search);
    } catch {
      return false;
    }
  });
}

// Logins in progress, for a client exiting mid-login: its browser and profile must not outlive it. A login is
// registered before anything is spawned; once endLogins is called none can start (the caller is exiting), and it
// loops until none is left.
const logins = new Set<Pick<Relay, "close" | "kill">>();
let ending = false;
export async function endLogins() {
  ending = true;
  while (logins.size) await Promise.all([...logins].map((r) => (r.kill?.(), r.close())));
}
export const resetLoginsForTests = () => void (ending = false);

export interface Relay {
  argv: string[];
  data(b: Uint8Array): void; // the terminal's bytes; written on without the OSCs
  open(url: string): void; // through the host, in the throwaway browser; throws why none started. Nothing after close
  close(): Promise<void>; // the login ended: the browser is killed and its profile removed. Final: nothing opens after
  kill?: () => void; // ends the login itself (its ssh)
  attach(kill: () => void): void; // by whoever spawned argv; a login closed meanwhile is killed at once
}

// The client's side of a login, one line per event, for a login that doesn't open its page (the host keeps its own
// in ~/.duckdock/login.log): ~/.config/duckdock/login.log, private, its last 200 lines kept. serve and the TUI pass it.
export function loginLog(line: string) {
  const f = join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "duckdock", "login.log");
  try {
    mkdirSync(dirname(f), { recursive: true, mode: 0o700 }); // the mode applies to dirs it makes
    const old = existsSync(f) ? readFileSync(f, "utf8").split("\n").filter(Boolean).slice(-199) : [];
    writeFileSync(f, [...old, `${new Date().toISOString()} ${line}`, ""].join("\n"), { mode: 0o600 });
    chmodSync(f, 0o600); // a file from before keeps its mode on write
  } catch {}
}
// A URL as logged: scheme, host and path; of the query only redirect_uri's origin (it tells the localhost callback
// from the manual-code page). No user info, other parameters or fragment.
export function logUrl(u: string) {
  try {
    const x = new URL(u);
    let r = "";
    try {
      r = ` redirect=${new URL(x.searchParams.get("redirect_uri") ?? "").origin}`;
    } catch {}
    return `${x.protocol}//${x.host}${x.pathname}${r}`;
  } catch {
    return "(not a URL)";
  }
}

// A URL the login wants opened, once each (serve: the app's ask; the TUI: the way picked before the login); viaHost
// opens it through the host (Relay.open).
export type Ask = (url: string, viaHost: () => void) => void;

// write: where the terminal's output goes, only the login's own. ask: by default through the host, a failure logged.
// Synchronous up to its registration: endLogins can't miss it.
export function hostLogin(host: string, argv: string[], write: (b: Uint8Array) => void, browser: string | null = findBrowser(),
  log: (line: string) => void = () => {}, ask?: Ask): Relay {
  if (ending) throw new Error(t("login.ending"));
  const port = freePort();
  log(`${host}: start ${argv[0]} port=${port} browser=${browser ?? "none"}`);
  const procs: Subprocess[] = [];
  let profile = "", held = "", seen = "", got = false, timer: ReturnType<typeof setTimeout> | undefined, closing: Promise<void> | undefined;
  const printed = new Set<string>();
  const asked = new Set<string>();
  const want = (url: string) => {
    // Once each: gh prints its URL, waits for Enter, then opens it, by which time the fallback may have asked.
    if (closing || !/^https?:\/\//.test(url) || asked.has(url)) return;
    asked.add(url);
    log(`${host}: open ${logUrl(url)}`);
    (ask ?? ((_, via) => {
      try {
        via();
      } catch {
        log(`${host}: not opened`); // the error has the URL; the log never does
      }
    }))(url, () => r.open(url));
  };
  const fallback = () => {
    if (got || closing) return;
    // A URL in the line still open is in a prompt (gh: "Press Enter to open <url> in your browser... "): the CLI opens
    // it once answered and goes on only then (gh polls for the device after that Enter). Asked again later.
    if (/https:\/\//.test(seen.slice(seen.lastIndexOf("\n") + 1))) return void (timer = setTimeout(fallback, FALLBACK_MS));
    const url = authUrl([...printed]);
    log(`${host}: no OSC ${FALLBACK_MS} ms after a printed URL; fallback ${url ? logUrl(url) : `none of ${[...printed].map(logUrl).join(", ")}`}`);
    if (url) want(url);
  };
  // One cleanup however often it is asked for; the relay stays registered until it is done, so endLogins waits too.
  const close = () => (closing ??= (async () => {
    log(`${host}: close${got ? "" : " (no OSC came)"}`);
    clearTimeout(timer);
    const ps = procs.splice(0);
    ps.forEach((p) => p.kill());
    await Promise.all(ps.map((p) => Promise.race([exitOf(p), Bun.sleep(3000).then(() => (p.kill("SIGKILL"), exitOf(p)))])));
    if (profile) rmSync(profile, { recursive: true, force: true });
  })().finally(() => logins.delete(r)));
  const r: Relay = {
    argv: host === "local" ? relayArgv(argv) : loginArgv(host, argv, port),
    close,
    open(url) {
      if (closing) return;
      if (host === "local") throw new Error("no tunnel to the local host");
      if (!browser) throw new Error(t("login.noBrowser", { host, url, port }));
      profile ||= browserProfile();
      // A second URL goes to the same profile: Chromium hands it to the running instance.
      try {
        procs.push(Bun.spawn(browserArgv(browser, profile, port, url), { stdio: ["ignore", "ignore", "ignore"], env: process.env }));
      } catch (e) {
        log(`${host}: browser failed: ${(e as Error)?.message ?? e}`);
        throw new Error(t("login.browserFailed", { browser, error: String((e as Error)?.message ?? e), host, url, port }));
      }
    },
    attach(kill) {
      r.kill = kill;
      if (closing) kill();
    },
    data(b) {
      let s = held + Buffer.from(b).toString("latin1"), out = ""; // latin1: bytes as they are
      held = "";
      for (let i; (i = s.indexOf(OSC)) >= 0;) {
        const j = s.indexOf("\x07", i);
        if (j < 0 && s.length - i < 4096) { held = s.slice(i); s = s.slice(0, i); break; } // its end in the next chunk
        if (j < 0) { s = s.slice(0, i); break; } // never ended: dropped, not shown
        const body = Buffer.from(s.slice(i + OSC.length, j), "latin1").toString();
        out += s.slice(0, i);
        s = s.slice(j + 1);
        log(`${host}: OSC ${body.startsWith("Open=") ? "Open" : body === "Done" ? "Done" : "other"}`);
        if (!body.startsWith("Open=")) {
          if (body === "Done") void close();
          continue;
        }
        got = true;
        clearTimeout(timer);
        want(body.slice(5));
      }
      for (let k = Math.min(OSC.length - 1, s.length); !held && k > 0; k--) if (OSC.startsWith(s.slice(-k))) (held = s.slice(-k)), (s = s.slice(0, -k));
      out += s;
      // Not for a local login: a CLI that opens no shim there opened the page itself (codex on macOS asks the system
      // directly), and an ask would open it twice.
      if (!got && host !== "local") {
        seen = (seen + out).slice(-4096);
        for (const [u] of seen.matchAll(PRINTED)) {
          if (printed.has(u)) continue;
          printed.add(u);
          // Each new authorization-looking URL restarts the wait (one may come after a prompt); the first URL of any
          // kind starts it, for the log line when none qualifies.
          if (!authUrl([u]) && timer !== undefined) continue;
          clearTimeout(timer);
          timer = setTimeout(fallback, FALLBACK_MS);
        }
      }
      if (out) write(Buffer.from(out, "latin1"));
    },
  };
  logins.add(r);
  return r;
}

// The TUI's login: stdout piped through the relay, stdin and stderr stay the terminal's (ssh -t needs its tty). A local
// one's shims can't use that terminal (the user's, not a pty of the relay's): DD_SHIM_TTY.
export async function interactiveLogin(host: string, argv: string[], write = (b: Uint8Array) => void process.stdout.write(b), browser?: string | null,
  log?: (line: string) => void, ask?: Ask) {
  const r = hostLogin(host, argv, write, browser, log, ask);
  try {
    const p = Bun.spawn(r.argv, { stdin: "inherit", stdout: "pipe", stderr: "inherit", env: host === "local" ? { ...process.env, DD_SHIM_TTY: "/dev/null/tty" } : undefined });
    r.attach(() => p.kill());
    const rd = p.stdout.getReader();
    const copied = (async () => {
      for (let c; !(c = await rd.read()).done;) r.data(c.value);
    })().catch(() => {});
    const code = await exitOf(p);
    // As serve: the output's end, but not forever (Bun can lose the EOF, a background job can hold the pipe).
    await Promise.race([copied, Bun.sleep(1000)]);
    void rd.cancel().catch(() => {});
    return code ?? -1;
  } finally {
    await r.close();
  }
}

// Links through the host outside a login (a chat's): one tunnel of their own per host (ssh -N -D) and one throwaway
// browser on it, which later links open in (Chromium hands a URL for a running profile to that instance). Both go
// when that browser exits; registered as a login is, so a client exiting closes them too. Resolves once the link is
// handed to the browser. A macOS browser whose windows are closed keeps running, and its tunnel with it, until quit:
// Chromium tells no one about its last window closing.
const browsing = new Map<string, { ready: Promise<void>; profile: string; port: number; procs: Subprocess[] }>();
export async function hostBrowse(host: string, url: string, browser: string | null = findBrowser(), log: (line: string) => void = () => {}) {
  if (ending) throw new Error(t("login.ending"));
  if (!/^https?:\/\//.test(url)) throw new Error(`refusing to open ${url}`);
  if (!browser) throw new Error(t("open.noBrowser", { host }));
  const b = browsing.get(host);
  if (b) {
    await b.ready;
    log(`${host}: browse ${logUrl(url)} (open browser)`);
    b.procs.push(Bun.spawn(browserArgv(browser, b.profile, b.port, url).filter((a) => a !== "--new-window"), { stdio: ["ignore", "ignore", "ignore"], env: process.env }));
    return;
  }
  const port = freePort(), profile = browserProfile(), procs: Subprocess[] = [];
  log(`${host}: browse ${logUrl(url)} port=${port}`);
  const tunnel = Bun.spawn([...ssh(), "-N", "-D", `127.0.0.1:${port}`, "-o", "ExitOnForwardFailure=yes", host], { stdio: ["ignore", "ignore", "pipe"] });
  let closing: Promise<void> | undefined;
  const close = () => (closing ??= (async () => {
    if (browsing.get(host)?.profile === profile) browsing.delete(host);
    tunnel.kill();
    procs.forEach((p) => p.kill());
    await Promise.all([exitOf(tunnel), ...procs.map((p) => exitOf(p))]);
    rmSync(profile, { recursive: true, force: true });
    log(`${host}: browse closed`);
  })().finally(() => logins.delete(entry)));
  const entry = { close };
  logins.add(entry);
  void exitOf(tunnel).then(close);
  const ready = (async () => {
    // Up once its port takes a connection; ssh may still be asking the host for its keys.
    for (const end = Date.now() + 15_000; ; await Bun.sleep(100)) {
      if (closing || Date.now() > end) {
        await close();
        throw new Error(t("open.tunnelFailed", { host, error: (await new Response(tunnel.stderr).text()).trim().split("\n").at(-1) ?? "" }));
      }
      const up = await Bun.connect({ hostname: "127.0.0.1", port, socket: { data() {} } }).then((s) => (s.end(), true), () => false);
      if (up) break;
    }
    try {
      procs.push(Bun.spawn(browserArgv(browser, profile, port, url), { stdio: ["ignore", "ignore", "ignore"], env: process.env }));
    } catch (e) {
      await close();
      throw e;
    }
    void exitOf(procs[0]!).then(close);
  })();
  browsing.set(host, { ready, profile, port, procs });
  await ready;
}
