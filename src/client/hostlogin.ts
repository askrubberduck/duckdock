// A remote agent login goes out through the host's network, though nobody sits at the host: the ssh that runs it
// also opens a SOCKS tunnel (-D), the login's browser opener is replaced by shims handing the URL back over the
// terminal as an OSC, and the client opens it in a throwaway Chromium-family browser proxied through the tunnel,
// so the OAuth pages and the CLI's http://localhost callback both see the host. Used by serve (the app's login
// tab) and the TUI (interactive with stdout piped).
import type { Subprocess } from "bun";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { exitOf } from "../hostd/proc.ts";
import { t } from "../i18n/index.ts";
import { terminalArgv } from "./conn.ts";

const OSC = "\x1b]1337;Duckdock";
const OPENERS = ["open", "xdg-open", "sensible-browser", "x-www-browser", "www-browser"];
// Each opener (and $BROWSER): its last argument is the URL (macOS `open` may get flags first). A printf format,
// so the remote command line has no newline or "!": a csh login shell rejects the one and expands the other.
// %s: the login's terminal by path, not /dev/tty: an opener spawned detached (claude's) has no controlling one.
const SHIM = `#\\041/bin/sh\\nfor u; do :; done\\nprintf '\\\\033]1337;DuckdockOpen=%%s\\\\007' "$u" > %s\\n`;
// $1 the shim, then the login argv. Nothing is installed on the host: the shims live in a temp dir for the login's
// lifetime. An agent given by path gets its dir in PATH (withDir's job), after the shims: /usr/bin has xdg-open.
// Done on exit lets the client close the browser, whose open connections would keep ssh -D from exiting.
const PRELUDE = [
  "s=$1; shift",
  "case $1 in */*) PATH=${1%/*}:$PATH ;; esac",
  't=$(tty) || exec "$@"', // no terminal to relay over: the login as is
  "d=$(mktemp -d) || exit 1",
  `trap 'rm -rf "$d"; printf "\\033]1337;DuckdockDone\\007" 2>/dev/null > "$t"' EXIT`,
  "trap 'exit 129' HUP; trap 'exit 130' INT; trap 'exit 143' TERM",
  `for n in ${OPENERS.join(" ")}; do printf "$s" "$t" > "$d/$n" && chmod +x "$d/$n" || exit 1; done`,
  'PATH=$d:$PATH BROWSER=$d/open "$@"',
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
// callback server is on the host); the resolver rules keep names from being looked up here (socks5 sends them to
// the host); WebRTC gets no UDP outside the proxy, which carries none (the old --force-webrtc-ip-handling-policy
// is ignored by current Chrome: it gathered a host candidate and sent STUN directly); fewer background requests.
export const browserArgv = (exe: string, profile: string, port: number, url: string) => [exe, `--user-data-dir=${profile}`,
  `--proxy-server=socks5://127.0.0.1:${port}`, "--proxy-bypass-list=<-loopback>", "--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1",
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

// write: where the terminal's output goes, and the relay's own notes (CRLF: the terminal is raw).
// Synchronous up to its registration: endLogins can't miss it.
export function hostLogin(host: string, argv: string[], write: (b: Uint8Array) => void, browser: string | null = findBrowser()): Relay {
  if (ending) throw new Error(t("login.ending"));
  const port = freePort();
  const procs: Subprocess[] = [];
  let profile = "", held = "", seen = "", got = false, timer: ReturnType<typeof setTimeout> | undefined, closing: Promise<void> | undefined;
  const printed = new Set<string>();
  const note = (s: string) => write(Buffer.from(`\r\n[duckdock] ${s}\r\n`));
  const open = (url: string) => {
    if (closing || !/^https?:\/\//.test(url)) return;
    if (!browser) return note(t("login.noBrowser", { host, url, port }));
    profile ||= mkdtempSync(join(tmpdir(), "duckdock-login-"));
    // A second URL goes to the same profile: Chromium hands it to the running instance.
    try {
      procs.push(Bun.spawn(browserArgv(browser, profile, port, url), { stdio: ["ignore", "ignore", "ignore"], env: process.env }));
    } catch (e) {
      return note(t("login.browserFailed", { browser, error: String((e as Error)?.message ?? e), host, url, port }));
    }
    note(t("login.relayed", { host }));
  };
  const fallback = () => {
    if (got || closing) return;
    const url = authUrl([...printed]);
    if (url) open(url);
    else note(t("login.noAuthUrl", { urls: [...printed].join(" ") }));
  };
  // One cleanup however often it is asked for; the relay stays registered until it is done, so endLogins waits too.
  const close = () => (closing ??= (async () => {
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
export async function interactiveLogin(host: string, argv: string[], write = (b: Uint8Array) => void process.stdout.write(b), browser?: string | null) {
  const r = hostLogin(host, argv, write, browser);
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
