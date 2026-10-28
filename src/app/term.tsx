/** @jsxImportSource react */
// One xterm per terminal tab, wired to a serve PTY. Stays mounted (hidden) while another tab shows.
import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import { useEffect, useRef, useState } from "react";
import { notify } from "../client/store.ts";
import type { createWsClient, Pty } from "../client/ws.ts";
import { t } from "../i18n/index.ts";
import { MAC, termLine } from "./keys.ts";
import { prefs } from "./settings.tsx";

// serve has no pause op, so output is never dropped; pending bytes are only watched.
// ponytail: no backpressure; a flood past 16 MB in xterm's queue just logs. Add pty.pause in wire.ts if it bites.
const CEILING = 16 << 20;

// xterm wants color values: the tokens are plain hex per scheme, so read the current ones. An opaque selection
// color is made translucent by xterm itself.
const ANSI = ["black", "red", "green", "yellow", "blue", "magenta", "cyan", "white"];
function theme() {
  const v = (n: string) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
  return {
    background: v("--bg"), foreground: v("--fg"), cursor: v("--fg"), cursorAccent: v("--bg"), selectionBackground: v("--accent"),
    ...Object.fromEntries(ANSI.flatMap((c, i) => [[c, v(`--ansi-${i}`)], [`bright${c[0]!.toUpperCase()}${c.slice(1)}`, v(`--ansi-${i + 8}`)]])),
  };
}
const DARK = globalThis.matchMedia?.("(prefers-color-scheme: dark)");

// focusLine: the line field under the terminal takes focus when the tab shows (a login tab, where a code is pasted).
export function Term({ client, host, argv, relay, active, focusLine, onExit }: {
  client: ReturnType<typeof createWsClient>;
  host: string;
  argv: string[];
  relay?: boolean;
  active: boolean;
  focusLine?: boolean;
  onExit: (code: number) => void;
}) {
  const el = useRef<HTMLDivElement>(null);
  const ref = useRef<{ term: Terminal; fit: FitAddon } | null>(null);
  const line = useRef<HTMLInputElement>(null);
  const pty = useRef<Pty | null>(null);
  const [exited, setExited] = useState(false);
  const exit = useRef(onExit);
  exit.current = onExit;
  const { fontSize, fontFamily, scrollback, theme: scheme } = prefs();

  useEffect(() => {
    const term = new Terminal({ fontFamily, fontSize, scrollback, cursorBlink: true, theme: theme() });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(el.current!);
    fit.fit();
    ref.current = { term, fit };
    let disposed = false;
    let pending = 0;
    let warned = false;
    const onData = (b: Uint8Array) => {
      pending += b.length;
      if (pending > CEILING && !warned) (warned = true), console.warn(`terminal ${argv.join(" ")}: ${pending} bytes pending`);
      term.write(b, () => (pending -= b.length));
    };
    const onPtyExit = (code: number) => {
      if (!disposed) term.write(`\r\n\x1b[2m[${t("tab.exited", { code })}]\x1b[0m\r\n`), setExited(true);
      exit.current(code);
    };
    client.openPty(host, argv, term.cols, term.rows, onData, onPtyExit, relay).then(
      (p) => (disposed ? p.close() : (pty.current = p)),
      (e) => onPtyExit((term.write(`\x1b[31m${e?.message ?? e}\x1b[0m\r\n`), -1)),
    );
    // ⌘C (Ctrl+Shift+C off Mac) copies the selection: WebKit's own Copy never sees xterm's selection. It never reaches
    // the PTY (Ctrl+C stays ^C). Paste stays native: ⌘V / Ctrl+Shift+V fire a paste event xterm takes.
    term.attachCustomKeyEventHandler((e) => {
      if (!(e.code === "KeyC" || e.key.toLowerCase() === "c") || e.altKey || !(MAC ? e.metaKey && !e.ctrlKey && !e.shiftKey : e.ctrlKey && e.shiftKey && !e.metaKey)) return true;
      if (e.type === "keydown" && term.hasSelection()) {
        if (!navigator.clipboard) document.execCommand("copy"); // xterm's copy listener fills it
        else navigator.clipboard.writeText(term.getSelection()).catch((err) => notify(String(err?.message ?? err), "error"));
      }
      e.preventDefault();
      return false;
    });
    const subs = [term.onData((d) => pty.current?.write(d)), term.onResize(({ cols, rows }) => pty.current?.resize(cols, rows))];
    const ro = new ResizeObserver(() => el.current?.offsetWidth && fit.fit());
    ro.observe(el.current!);
    return () => {
      disposed = true;
      ro.disconnect();
      subs.forEach((s) => s.dispose());
      pty.current?.close();
      term.dispose();
    };
  }, []);

  useEffect(() => {
    if (!ref.current) return;
    Object.assign(ref.current.term.options, { fontSize, fontFamily, scrollback });
    if (active) ref.current.fit.fit();
  }, [fontSize, fontFamily, scrollback]);

  useEffect(() => {
    const on = () => ref.current && (ref.current.term.options.theme = theme());
    on();
    DARK?.addEventListener("change", on);
    return () => DARK?.removeEventListener("change", on);
  }, [scheme]);

  useEffect(() => {
    if (!active || !ref.current) return;
    ref.current.fit.fit();
    if (focusLine && line.current) line.current.focus();
    else ref.current.term.focus();
  }, [active]);

  // A plain text field under the terminal: paste and typing work as in any input, wherever xterm's own do not.
  return (
    <div className="term-tab" style={{ display: active ? "flex" : "none" }}>
      <div className="term" ref={el} />
      {!exited && <div className="term-line">
        <input ref={line} placeholder={t("tab.line")} aria-label={t("tab.line")} spellCheck={false} autoCapitalize="off" autoCorrect="off"
          onKeyDown={(e) => {
            const d = termLine(e.nativeEvent, e.currentTarget.value);
            if (d === null || !pty.current) return;
            e.preventDefault();
            pty.current.write(d);
            e.currentTarget.value = "";
          }} />
      </div>}
    </div>
  );
}
