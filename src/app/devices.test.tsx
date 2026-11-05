import { afterEach, expect, test } from "bun:test";
import { testRender } from "@opentui/react/test-utils";
import { act, isValidElement, useState, type ReactElement, type ReactNode } from "react";
import type { Device } from "../serve/devices.ts";
import { t } from "../i18n/index.ts";
import { DevicesPage, pairUrl, Qr } from "./devices.tsx";
import { movedUrl, Pair, remoteBoot, stillPairs, TOKEN, type Who } from "./pair.tsx";
import { qr } from "./qr.ts";

// As settings-form.test: the pages' hooks in OpenTUI's test renderer, their trees read without a DOM.
function all(n: ReactNode, out: ReactElement<any>[] = []): ReactElement<any>[] {
  if (Array.isArray(n)) n.forEach((x) => all(x, out));
  else if (isValidElement(n)) (out.push(n as ReactElement<any>), all((n as ReactElement<any>).props.children, out));
  return out;
}
const text = (n: ReactNode): string => (typeof n === "string" || typeof n === "number" ? String(n) : Array.isArray(n) ? n.map(text).join("") : isValidElement(n) ? text((n.props as any).children) : "");
const store = new Map<string, string>();
(globalThis as any).localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) };
const realFetch = globalThis.fetch;
afterEach(() => ((globalThis.fetch = realFetch), store.clear()));

async function host(render: () => ReactNode) {
  let el: ReactNode, redraw = () => {};
  function Host() {
    const [, bump] = useState(0);
    redraw = () => bump((n) => n + 1);
    el = render();
    return <text>x</text>;
  }
  const r = await testRender(<Host />, { width: 20, height: 2 });
  const settle = () => act(async () => { await Bun.sleep(20); redraw(); await r.renderOnce(); });
  await settle();
  return { find: (f: (e: ReactElement<any>) => boolean) => all(el).filter(f), settle, done: () => r.renderer.destroy() };
}
const by = (cls: string) => (e: ReactElement<any>) => e.props.className === cls;
const button = (label: string) => (e: ReactElement<any>) => e.type === "button" && text(e.props.children).includes(label);

test("Settings › Devices: a code with its address, countdown and QR; the paired list; revoke asks first", async () => {
  const ORIGIN = "https://mac.example.ts.net";
  let devs: Device[] = [{ id: "d1", name: "iPhone 15", login: "me@x", created: 1, seen: Date.now() - 120_000 }, { id: "d2", name: "iPad", login: "me@x", created: 2, seen: null }];
  let expires = 5 * 60_000;
  const pairs: string[] = [], revoked: string[] = [];
  const api = {
    list: async () => devs,
    pair: async (name: string) => (pairs.push(name), { code: "KX7PM3QD", expires: Date.now() + expires, origin: ORIGIN, login: "me@x" }),
    revoke: async (id: string) => void (revoked.push(id), (devs = devs.filter((d) => d.id !== id))),
    status: async () => ({ on: true, running: true, port: 7787, origin: ORIGIN }),
    setOn: async (on: boolean) => ({ on, running: on, port: 7787, origin: ORIGIN }),
  };
  const p = await host(() => DevicesPage({ api }));
  const rows = () => p.find(by("secret-row device-row")).map((e) => text(e.props.children));
  expect(rows()).toEqual([`iPhone 15me@x · ${t("devices.seen", { ago: "2m" })}${t("devices.revoke")}`, `iPadme@x · ${t("devices.never")}${t("devices.revoke")}`]);
  expect(p.find(by("mono pair-code"))).toEqual([]); // no code until asked

  await act(async () => p.find(button(t("devices.pair")))[0]!.props.onClick());
  await p.settle();
  expect(pairs).toEqual(["iPhone"]);
  expect(text(p.find(by("mono pair-code"))[0]!.props.children)).toBe("KX7P-M3QD");
  expect(text(p.find(by("mono pair-addr"))[0]!.props.children)).toBe(ORIGIN);
  expect(text(p.find(by("badge warn"))[0]!.props.children)).toMatch(/^one try · expires in [45]:\d\d$/);
  const q = p.find((e) => e.type === Qr)[0]!;
  expect(q.props.text).toBe(`${ORIGIN}/#pair=KX7PM3QD`);
  expect(qr(q.props.text)).toBeDefined();
  expect(pairUrl(ORIGIN, "KX7PM3QD")).toBe(q.props.text);

  // A new code that is already past its time: expired, a new one offered.
  expires = -1;
  await act(async () => p.find(button(t("devices.newCode")))[0]!.props.onClick());
  await p.settle();
  expect(text(p.find(by("badge err"))[0]!.props.children)).toBe(t("devices.expired"));
  // An expired code is not polled for: the list is asked no more.
  const lists = () => calls;
  let calls = 0;
  api.list = async () => (calls++, devs);
  await act(() => Bun.sleep(2200));
  expect(lists()).toBe(0);

  // The phone used a live one: the list (polled while a code waits) shows the device, and the code goes.
  expires = 5 * 60_000;
  await act(async () => p.find(button(t("devices.newCode")))[0]!.props.onClick());
  await p.settle();
  devs = [...devs, { id: "d3", name: "iPhone", login: "me@x", created: Date.now(), seen: null }];
  await act(() => Bun.sleep(2200));
  expect(lists()).toBeGreaterThan(0);
  await p.settle();
  expect(rows().length).toBe(3);
  expect(p.find(by("mono pair-code"))).toEqual([]);

  // Revoke: a confirm first, then the row is gone.
  await act(async () => p.find(button(t("devices.revoke")))[0]!.props.onClick());
  await p.settle();
  const ask = p.find((e) => typeof e.props.act === "function" && e.props.label === t("devices.revoke"))[0]!;
  expect(ask.props.text).toBe(t("devices.revokeQ", { name: "iPhone 15" }));
  expect(revoked).toEqual([]);
  await act(async () => (ask.props.close(), ask.props.act()));
  await p.settle();
  expect(revoked).toEqual(["d1"]);
  expect(rows().map((r) => r.split("me@x")[0])).toEqual(["iPad", "iPhone"]);
  p.done();
}, 10_000);

test("Settings › Devices: remote access off hides pairing; on shows it; on but not serving says why", async () => {
  const ORIGIN = "https://mac.example.ts.net";
  let st = { on: false, running: false, port: 7787, origin: ORIGIN } as { on: boolean; running: boolean; port: number; origin?: string; why?: string };
  const sets: boolean[] = [];
  const api = {
    list: async () => [], pair: async () => ({ code: "KX7PM3QD", expires: Date.now() + 60_000 }), revoke: async () => {},
    status: async () => st,
    setOn: async (on: boolean) => (sets.push(on), (st = { ...st, on, running: on, why: on ? "not running: see remote.log" : undefined })),
  };
  const p = await host(() => DevicesPage({ api }));
  const sw = () => all(p.find((e) => e.props.id === "access")[0]!.props.head).find((e) => e.props.name === "remote-access")!; // in its Sec's head
  const banner = () => p.find((e) => typeof e.props.e === "string" && !!e.props.e).map((e) => e.props.e); // <Err e>
  expect(sw().props.checked).toBe(false);
  expect(p.find(button(t("devices.pair")))).toEqual([]);
  expect(p.find((e) => text(e.props.children) === t("devices.access.off")).length).toBeGreaterThan(0);

  await act(async () => sw().props.onChange({ target: { checked: true } }));
  await p.settle();
  expect(sets).toEqual([true]);
  expect(sw().props.checked).toBe(true);
  expect(p.find(button(t("devices.pair"))).length).toBe(1);
  expect(banner()).toEqual([t("devices.access.why", { why: "not running: see remote.log" })]);
  // Asked again while it is not serving: once it does, the reason goes.
  st = { ...st, why: undefined };
  await act(() => Bun.sleep(3200));
  await p.settle();
  expect(banner()).toEqual([]);
  expect(p.find((e) => text(e.props.children) === t("devices.access.on", { origin: ORIGIN })).length).toBeGreaterThan(0);

  await act(async () => sw().props.onChange({ target: { checked: false } }));
  await p.settle();
  expect(sets).toEqual([true, false]);
  expect(p.find(button(t("devices.pair")))).toEqual([]);
  p.done();
}, 10_000);

const WHO: Who = { node: "mac", login: "me@x", owner: true, paired: false };
const title = (p: Awaited<ReturnType<typeof host>>) => text(p.find((e) => e.type === "h2")[0]?.props.children);

test("the phone's pairing screen: code entry, a refused code, paired; revoked and a foreign login", async () => {
  const sent: string[] = [];
  let answer = new Response("forbidden", { status: 403 }), opened = 0;
  const post = async (code: string) => (sent.push(code), answer);
  const p = await host(() => Pair({ who: WHO, init: "code", post, open: () => void opened++ }));
  const input = () => p.find((e) => e.props.name === "pair-code")[0]!;
  const pairBtn = () => p.find(button(t("pair.pair")))[0]!;
  expect(title(p)).toBe(t("pair.title"));
  expect(text(p.find(by("pair-kv"))[0]!.props.children)).toBe(`${t("pair.mac")}mac${t("pair.login")}me@x ✓`);
  await act(async () => input().props.onChange({ target: { value: "kx7p-m0q" } })); // loose typing; 0 is not in the alphabet
  await p.settle();
  expect([input().props.value, pairBtn().props.disabled]).toEqual(["KX7PMQ", true]);
  await act(async () => input().props.onChange({ target: { value: "KX7PM3QD" } }));
  await p.settle();
  expect(pairBtn().props.disabled).toBe(false);
  expect(p.find(by("cur")).length).toBe(0); // all eight typed: no cell waits
  await act(async () => pairBtn().props.onClick());
  await p.settle();
  expect([sent, title(p)]).toEqual([["KX7PM3QD"], t("pair.errTitle")]); // wrong, expired or used: one answer
  expect(store.get(TOKEN)).toBeUndefined();
  await act(async () => p.find(button(t("pair.again")))[0]!.props.onClick());
  await p.settle();
  expect([title(p), input().props.value]).toEqual([t("pair.title"), ""]);

  // serve --remote down (tailscale serve answers 502), or no network: the Mac is away, not a bad code.
  for (const away of [async () => new Response("bad gateway", { status: 502 }), async () => { throw new TypeError("Load failed"); }]) {
    const o = await host(() => Pair({ who: WHO, init: "code", post: away, open: () => void opened++ }));
    await act(async () => o.find((e) => e.props.name === "pair-code")[0]!.props.onChange({ target: { value: "KX7PM3QD" } }));
    await o.settle();
    await act(async () => o.find(button(t("pair.pair")))[0]!.props.onClick());
    await o.settle();
    expect(title(o)).toBe(t("pair.offTitle"));
    await act(async () => o.find(button(t("pair.retry")))[0]!.props.onClick());
    o.done();
  }
  expect(opened).toBe(2);
  opened = 0;

  answer = Response.json({ device: "d1", token: "f".repeat(64), name: "iPhone" });
  await act(async () => input().props.onChange({ target: { value: "ABCDEFGH" } }));
  await p.settle();
  await act(async () => pairBtn().props.onClick());
  await p.settle();
  expect(title(p)).toBe(t("pair.okTitle"));
  expect(store.get(TOKEN)).toBe("f".repeat(64));
  expect(text(p.find(by("pair-kv"))[0]!.props.children)).toContain(`${t("pair.device")}iPhone`);
  await act(async () => p.find(button(t("pair.open")))[0]!.props.onClick());
  expect(opened).toBe(1);
  p.done();

  const r = await host(() => Pair({ who: WHO, init: "revoked" }));
  expect(title(r)).toBe(t("pair.revTitle"));
  await act(async () => r.find(button(t("pair.pairAgain")))[0]!.props.onClick());
  await r.settle();
  expect(title(r)).toBe(t("pair.title"));
  r.done();
  const f = await host(() => Pair({ who: null, init: "foreign" }));
  expect([title(f), f.find((e) => e.type === "button").length]).toEqual([t("pair.tailTitle"), 0]); // nothing to press: the login decides
  f.done();
});

test("remoteBoot: a token that pairs starts the app; one that no longer does, no login, a code from the QR", async () => {
  const replaced: string[] = [];
  (globalThis as any).location = { hash: "", pathname: "/", search: "" };
  (globalThis as any).history = { replaceState: (_: unknown, __: string, url: string) => void replaced.push(url) };
  let who: Who | null | "502" | "down" = WHO;
  const asked: (string | undefined)[] = [];
  globalThis.fetch = (async (_: string, init?: RequestInit) => {
    asked.push((init?.headers as Record<string, string>)?.Authorization);
    if (who === "down") throw new TypeError("Load failed");
    return who === "502" ? new Response("bad gateway", { status: 502 }) : who ? Response.json(who) : new Response("forbidden", { status: 403 });
  }) as typeof fetch;
  const boot = async (revoked = false) => {
    let shown: ReactElement<any> | undefined, started: string | undefined;
    await remoteBoot((el) => void (shown = el as ReactElement<any>), (tok) => void (started = tok), revoked);
    return { init: shown?.props.init, code: shown?.props.code, started };
  };
  expect(await boot()).toEqual({ init: "code", code: undefined, started: undefined }); // no token
  store.set(TOKEN, "tok");
  who = { ...WHO, paired: true };
  expect(await boot()).toEqual({ init: undefined, code: undefined, started: "tok" });
  expect(asked.at(-1)).toBe("Bearer tok");
  who = WHO; // revoked while away
  expect(await boot()).toEqual({ init: "revoked", code: undefined, started: undefined });
  expect(store.has(TOKEN)).toBe(false);
  store.set(TOKEN, "tok");
  who = { ...WHO, paired: true };
  expect((await boot(true)).init).toBe("revoked"); // its socket was closed by a revoke: the token goes, whatever the server said a moment ago
  expect(store.has(TOKEN)).toBe(false);
  who = null; // no tailnet login came with the page: a guest, a tagged node
  expect((await boot()).init).toBe("foreign");
  who = { ...WHO, owner: false };
  expect((await boot()).init).toBe("foreign");
  // The Mac away (serve --remote down: 502; no network): offline, never "foreign"; a token goes on to the app, which says offline.
  for (const away of ["502", "down"] as const) {
    who = away;
    expect((await boot()).init).toBe("offline");
    store.set(TOKEN, "tok");
    expect((await boot()).started).toBe("tok");
    store.delete(TOKEN);
  }
  // ws.ts's question after a failed connect: only a server that says no stops it.
  who = { ...WHO, paired: true };
  expect(await stillPairs("tok")).toBe(true);
  who = WHO;
  expect(await stillPairs("tok")).toBe(false);
  who = null;
  expect(await stillPairs("tok")).toBe(false);
  who = "502";
  expect(await stillPairs("tok")).toBe(true);
  who = "down";
  expect(await stillPairs("tok")).toBe(true);
  who = WHO;
  (globalThis as any).location.hash = "#pair=KX7PM3QD";
  expect(await boot()).toEqual({ init: "code", code: "KX7PM3QD", started: undefined });
  expect(replaced).toEqual(["/"]); // the code leaves the address bar

  // The panel moved here (movedUrl): the token in the fragment is kept if it pairs here, and leaves the address bar.
  const tok = "a".repeat(64);
  expect(movedUrl("https://box.example.ts.net", tok)).toBe(`https://box.example.ts.net/#token=${tok}`);
  expect(movedUrl("javascript:alert(1)", tok)).toBeUndefined();
  (globalThis as any).location.hash = `#token=${tok}`;
  who = { ...WHO, paired: true };
  expect(await boot()).toEqual({ init: undefined, code: undefined, started: tok });
  expect(replaced).toEqual(["/", "/"]);
  store.delete(TOKEN);
  (globalThis as any).location.hash = `#token=${tok}`;
  who = WHO; // not a device here: pair again
  expect((await boot()).init).toBe("revoked");
  expect(store.has(TOKEN)).toBe(false);

  // The panel left this machine (tailscale serves a static /pair answering {moved}): the page, and an open app whose
  // socket fails and asks, both go there with the token.
  const went: string[] = [];
  Object.assign((globalThis as any).location, { origin: "https://mac.example.ts.net", hash: "", replace: (u: string) => void went.push(u) });
  who = { moved: "https://box.example.ts.net" } as unknown as Who;
  store.set(TOKEN, tok);
  expect(await boot()).toEqual({ init: undefined, code: undefined, started: undefined });
  expect(await stillPairs(tok)).toBe(true); // keeps trying until the page is replaced
  expect(went).toEqual([`https://box.example.ts.net/#token=${tok}`, `https://box.example.ts.net/#token=${tok}`]);
});

test("Settings › Devices › Runs on: a host that lacks something lists it and stays; a move answers the status there", async () => {
  const ORIGIN = "https://mac.example.ts.net";
  let st = { on: true, running: true, port: 7787, origin: ORIGIN, at: "local" } as { on: boolean; running: boolean; port: number; origin?: string; at?: string };
  const moves: string[] = [];
  const api = {
    list: async () => [], pair: async () => ({ code: "KX7PM3QD", expires: Date.now() + 60_000 }), revoke: async () => {},
    status: async () => st, setOn: async () => st,
    move: async (to: string, log?: (s: string) => void) => {
      moves.push(to);
      log?.(`checking ${to}`);
      if (to === "bare") return { missing: ["HTTPS certificates are not enabled in the tailnet"] };
      return { missing: [], status: (st = { ...st, origin: "https://box.example.ts.net", at: to }) };
    },
  };
  const p = await host(() => DevicesPage({ api, hosts: ["box", "bare"] }));
  const pick = () => p.find((e) => e.type === "select" && e.props.name === "remote-where")[0]!;
  expect(pick().props.value).toBe("local");
  expect(p.find((e) => e.type === "option").map((e) => text(e.props.children))).toEqual([t("devices.where.mac"), "box", "bare"]);
  await act(async () => pick().props.onChange({ target: { value: "bare" } }));
  await p.settle();
  expect(p.find((e) => e.type === "li").map((e) => text(e.props.children))).toEqual(["HTTPS certificates are not enabled in the tailnet"]);
  expect(p.find((e) => text(e.props.children) === t("devices.where.missing", { host: "bare" })).length).toBe(1);
  expect(pick().props.value).toBe("local"); // nothing moved

  await act(async () => pick().props.onChange({ target: { value: "box" } }));
  await p.settle();
  expect(moves).toEqual(["bare", "box"]);
  expect(pick().props.value).toBe("box");
  expect(p.find((e) => e.type === "li")).toEqual([]);
  expect(p.find((e) => text(e.props.children) === t("devices.access.onAt", { host: "box", origin: "https://box.example.ts.net" })).length).toBeGreaterThan(0);
  p.done();
}, 10_000);
