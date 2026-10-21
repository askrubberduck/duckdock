// A remote agent login goes out through the host's network, though nobody sits at the host: the ssh that runs it
// also opens a SOCKS tunnel (-D), the login's browser opener is replaced by shims handing the URL back over the
// terminal as an OSC, and the client opens it in a throwaway Chromium-family browser proxied through the tunnel,
// so the OAuth pages and the CLI's http://localhost callback both see the host. Used by serve (the app's login
// tab) and the TUI (interactive with stdout piped).
import type { Subprocess } from "bun";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { exitOf } from "../hostd/proc.ts";
import { t } from "../i18n/index.ts";
import { terminalArgv } from "./conn.ts";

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
// This long after the last new one that looks like an authorization, with no OSC, it opens; a docs link alone opens
// nothing, the URLs are listed instead.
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
const logins = new Set<Relay>();
let ending = false;
export async function endLogins() {
  ending = true;
  while (logins.size) await Promise.all([...logins].map((r) => (r.kill?.(), r.close())));
}
export const resetLoginsForTests = () => void (ending = false);

export interface Relay {
  argv: string[];
  data(b: Uint8Array): void; // the terminal's bytes; written on without the OSCs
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

// write: where the terminal's output goes, and the relay's own notes (CRLF: the terminal is raw).
// Synchronous up to its registration: endLogins can't miss it.

export function hostLogin(host: string, argv: string[], write: (b: Uint8Array) => void, browser: string | null = findBrowser(),
  log: (line: string) => void = () => {}): Relay {
  if (ending) throw new Error(t("login.ending"));
  const port = freePort();
  log(`${host}: start ${argv[0]} port=${port} browser=${browser ?? "none"}`);
  const procs: Subprocess[] = [];
  let profile = "", held = "", seen = "", got = false, timer: ReturnType<typeof setTimeout> | undefined, closing: Promise<void> | undefined;
  const printed = new Set<string>();
  const note = (s: string) => write(Buffer.from(`\r\n[duckdock] ${s}\r\n`));
  const opened = new Set<string>();
  const open = (url: string) => {
    // Once each: gh prints its URL, waits for Enter, then opens it, by which time the fallback may have.
    if (closing || !/^https?:\/\//.test(url) || opened.has(url)) return;
    opened.add(url);
    log(`${host}: open ${logUrl(url)}`);
    if (!browser) return note(t("login.noBrowser", { host, url, port }));
    profile ||= browserProfile();
    // A second URL goes to the same profile: Chromium hands it to the running instance.
    try {
      procs.push(Bun.spawn(browserArgv(browser, profile, port, url), { stdio: ["ignore", "ignore", "ignore"], env: process.env }));
    } catch (e) {
      log(`${host}: browser failed: ${(e as Error)?.message ?? e}`);
      return note(t("login.browserFailed", { browser, error: String((e as Error)?.message ?? e), host, url, port }));
    }
    note(t("login.relayed", { host }));
  };
  const fallback = () => {
    if (got || closing) return;
    // A URL in the line still open is in a prompt (gh: "Press Enter to open <url> in your browser... "): the CLI opens
    // it once answered and goes on only then (gh polls for the device after that Enter). Asked again later.
    if (/https:\/\//.test(seen.slice(seen.lastIndexOf("\n") + 1))) return void (timer = setTimeout(fallback, FALLBACK_MS));
    const url = authUrl([...printed]);
    log(`${host}: no OSC ${FALLBACK_MS} ms after a printed URL; fallback ${url ? logUrl(url) : `none of ${[...printed].map(logUrl).join(", ")}`}`);
    if (url) open(url);
    else note(t("login.noAuthUrl", { urls: [...printed].join(" ") }));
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
    argv: loginArgv(host, argv, port),
    close,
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
        if (out) write(Buffer.from(out, "latin1")); // its note goes after the text before it
        out = "";
        open(body.slice(5));
      }
      for (let k = Math.min(OSC.length - 1, s.length); !held && k > 0; k--) if (OSC.startsWith(s.slice(-k))) (held = s.slice(-k)), (s = s.slice(0, -k));
      out += s;
      if (!got) {
        seen = (seen + out).slice(-4096);
        for (const [u] of seen.matchAll(PRINTED)) {
          if (printed.has(u)) continue;
          printed.add(u);
          // Each new authorization-looking URL restarts the wait (one may come after a prompt); the first URL of any
          // kind starts it, for the note when none qualifies.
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

// The TUI's login: stdout piped through the relay, stdin and stderr stay the terminal's (ssh -t needs its tty).
export async function interactiveLogin(host: string, argv: string[], write = (b: Uint8Array) => void process.stdout.write(b), browser?: string | null,
  log?: (line: string) => void) {
  const r = hostLogin(host, argv, write, browser, log);
  try {
    const p = Bun.spawn(r.argv, { stdin: "inherit", stdout: "pipe", stderr: "inherit" });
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
