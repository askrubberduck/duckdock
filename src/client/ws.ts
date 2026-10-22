// Client over `duckdock serve` (wire.ts), for the web UI and tests. Browser-safe: global WebSocket only.
// A dropped socket rejects pending calls (never retried) and reconnects with backoff; then every
// session subscribed through call("session.events") is replayed from its last seen seq, once.
import type { Method, Params, Result, SessionEvent } from "../protocol.ts";
import { BUSY, type FromServe, type ToServe } from "../serve/wire.ts";
import type { Slot } from "./models.ts";
import type { MoveOpts, MoveResult } from "./move.ts";
import type { Links } from "./prefs.ts";
import type { Client, ClientUpdate, HostState } from "./types.ts";

type Req = ToServe extends infer T ? (T extends { id: number } ? Omit<T, "id"> : never) : never;
type EventUpdate = Extract<ClientUpdate, { type: "event" }>;
export interface Pty {
  write(data: string): void;
  resize(cols: number, rows: number): void;
  close(): void;
}

// Native where the runtime has it (Bun, Safari 18.2+); PTY output is the hot path.
const fromBase64 = (s: string): Uint8Array => {
  const native = (Uint8Array as { fromBase64?: (s: string) => Uint8Array }).fromBase64;
  if (native) return native.call(Uint8Array, s);
  const bin = atob(s), out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
};

export function createWsClient(url: string) {
  let sock: WebSocket | null = null;
  let hosts: HostState[] = [];
  let id = 0;
  let stopped = false;
  let delay = 250;
  let upAt = 0; // when the socket opened
  let flapped = false; // the last socket closed within 1 s of opening: counts as a failed attempt
  let refused = 0; // BUSY closes in a row; a few are a reload racing its old page's close
  let held: EventUpdate[] | null = null; // live events parked while a reconnect replays backlogs
  let reconnecting: Promise<void> | null = null;
  let log = (_: string) => {};
  const pending = new Map<number, { res: (r: any) => void; rej: (e: Error) => void }>();
  const listeners = new Set<(u: ClientUpdate) => void>();
  const emit = (u: ClientUpdate) => listeners.forEach((fn) => fn(u));
  const ptys = new Map<number, { onData: (b: Uint8Array) => void; onExit: (code: number) => void }>();
  const subs = new Map<string, { host: string; session: string; seq: number }>(); // "host/session" -> last seq delivered

  const deliver = (u: EventUpdate) => {
    const s = subs.get(`${u.host}/${u.event.session}`);
    if (!s || u.event.seq <= s.seq) return; // serve forwards every session its client follows, for any UI
    s.seq = u.event.seq;
    emit(u);
  };
  const send = (m: ToServe) => sock?.send(JSON.stringify(m));
  const rpc = (m: Req) =>
    new Promise<any>((res, rej) => {
      if (!sock) return rej(new Error("serve is disconnected"));
      pending.set(++id, { res, rej });
      send({ ...m, id } as ToServe);
    });

  const onMessage = (e: MessageEvent) => {
    const m = JSON.parse(e.data) as FromServe;
    if ("id" in m) {
      const p = pending.get(m.id);
      pending.delete(m.id);
      if ("error" in m) p?.rej(new Error(m.error));
      else p?.res(m.result);
    } else if (m.type === "hosts") {
      refused = 0; // serve took this socket
      hosts = m.hosts;
      for (const [k, s] of subs) if (!hosts.some((h) => h.name === s.host && h.sessions.some((x) => x.id === s.session))) subs.delete(k);
      emit({ type: "hosts" });
    } else if (m.type === "event") held ? held.push(m) : deliver(m);
    else if (m.type === "script" || m.type === "scriptExit" || m.type === "usage" || m.type === "notice" || m.type === "loadout" || m.type === "openAsk") emit(m);
    else if (m.type === "log") log(m.text);
    else if (m.type === "pty.data") ptys.get(m.pty)?.onData(fromBase64(m.data));
    else if (m.type === "pty.exit") {
      ptys.get(m.pty)?.onExit(m.code);
      ptys.delete(m.pty);
      emit({ type: "ptyExit", pty: m.pty });
    }
  };

  const open = () =>
    new Promise<void>((res, rej) => {
      const ws = new WebSocket(url);
      ws.onmessage = onMessage;
      ws.onopen = () => ((sock = ws), (upAt = Date.now()), res());
      ws.onclose = (e) => {
        if (sock !== ws) return rej(new Error(`cannot connect to ${url}`));
        sock = null;
        for (const p of pending.values()) p.rej(new Error("serve is disconnected"));
        pending.clear();
        for (const [pty, p] of ptys) p.onExit(-1), emit({ type: "ptyExit", pty }); // serve kills a UI's PTYs with its socket
        ptys.clear();
        hosts = hosts.map((h) => ({ ...h, connected: false }));
        emit({ type: "hosts" });
        if (e.code === BUSY.code && ++refused >= 3) {
          stopped = true; // retrying would only be refused again; reconnect() tries again
          refused = 0;
          return emit({ type: "notice", host: "", workspace: "", text: `✕ ${BUSY.reason}` });
        }
        flapped = Date.now() - upAt < 1000;
        if (!flapped) delay = 250;
        if (!stopped) void reconnect();
      };
    });

  const backoff = async () => {
    await new Promise((r) => setTimeout(r, delay));
    delay = Math.min(delay * 2, 5000);
  };
  const reconnect = () =>
    (reconnecting ??= (async () => {
      stopped = false;
      if (!sock && flapped) await backoff();
      flapped = false;
      while (!sock && !stopped) {
        held = [];
        await open().catch(backoff);
      }
      await Promise.all(
        [...subs.values()].map((s) =>
          rpc({ op: "call", host: s.host, method: "session.events", params: { session: s.session, since: s.seq } })
            .then((evs: SessionEvent[]) => evs.forEach((event) => deliver({ type: "event", host: s.host, event })))
            .catch(() => {}), // host down: conn.ts on the serve side replays when it returns
        ),
      );
      const h = held ?? [];
      held = null;
      h.sort((a, b) => a.event.seq - b.event.seq).forEach(deliver);
    })().finally(() => {
      reconnecting = null;
      if (!sock && !stopped) void reconnect(); // dropped again during the replay: its onclose found us still busy
    }));

  const client = {
    ready: open(), // first connection; rejects (no retry) if serve refuses it
    hosts: () => hosts,
    on(fn: (u: ClientUpdate) => void) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    async call<M extends Method>(host: string, method: M, params: Params<M>): Promise<Result<M>> {
      const p = params as Params<"session.events">;
      if (method !== "session.events" || p.before != null) return rpc({ op: "call", host, method, params }); // an older page: no subscription
      const k = `${host}/${p.session}`;
      const s = subs.get(k) ?? { host, session: p.session, seq: 0 };
      const known = subs.has(k);
      s.seq = Math.max(s.seq, p.since);
      subs.set(k, s);
      const evs: SessionEvent[] = await rpc({ op: "call", host, method, params }).catch((e) => {
        if (!known) subs.delete(k);
        throw e;
      });
      s.seq = Math.max(s.seq, evs.at(-1)?.seq ?? 0);
      return evs as Result<M>;
    },
    async interactive(): Promise<number> {
      throw new Error("interactive() is not available over serve; use openPty");
    },
    async addHost(alias: string, onLog: (s: string) => void = () => {}) {
      log = onLog; // ponytail: one log sink; concurrent host.adds share it
      await rpc({ op: "host.add", alias });
    },
    // Runs in serve (move.ts); progress lines go to onLog.
    moveWorkspace(from: string, to: string, o: MoveOpts, onLog: (s: string) => void = () => {}): Promise<MoveResult> {
      log = onLog;
      return rpc({ op: "workspace.move", from, to, ...o });
    },
    async reconnectHost(alias: string) {
      await rpc({ op: "host.reconnect", alias });
    },
    async removeHost(alias: string) {
      await rpc({ op: "host.rm", alias });
    },
    async openPty(host: string, argv: string[], cols: number, rows: number, onData: (b: Uint8Array) => void, onExit: (code: number) => void, relay?: boolean): Promise<Pty> {
      const { pty } = await rpc({ op: "pty.open", host, argv, cols, rows, relay });
      ptys.set(pty, { onData, onExit });
      return {
        write: (data) => send({ op: "pty.input", pty, data }),
        resize: (cols, rows) => send({ op: "pty.resize", pty, cols, rows }),
        close: () => send({ op: "pty.close", pty }),
      };
    },
    openEditor(host: string, dir: string, file?: string, editor?: "code" | "zed" | "custom", template?: string): Promise<{ argv: string[]; fallback: boolean }> {
      return rpc({ op: "editor.open", host, dir, file, editor, template });
    },
    openUrl(url: string, via: { pty?: number; host?: string } = {}): Promise<{ argv: string[] }> {
      return rpc({ op: "url.open", url, ...via });
    },
    setLinks(links: Links): Promise<unknown> {
      return rpc({ op: "links.set", ...links });
    },
    setLoadout(loadout: Slot[], ifAbsent?: boolean): Promise<{ written: boolean }> {
      return rpc({ op: "loadout.set", loadout, ifAbsent });
    },
    reconnect,
    connected: () => sock !== null,
    disconnect() {
      stopped = true;
      sock?.close();
    },
  };
  return client satisfies Client;
}
