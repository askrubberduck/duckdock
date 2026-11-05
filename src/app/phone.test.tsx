// The phone (DD-50) at 390 px, a screen group per test: the tab bar, Work, the ticket page, the factory, chats,
// settings and pairing; the remote surface (asRemote) never renders what serve --remote refuses. As work.test: hooks in
// OpenTUI's test renderer, the tree read and pressed without a DOM.
import { afterEach, expect, test } from "bun:test";
import { testRender } from "@opentui/react/test-utils";
import { act, createElement, isValidElement, useState, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createMockClient, mockTickets } from "../client/mock.ts";
import { state } from "../client/store.ts";
import { t } from "../i18n/index.ts";
import { all, mount } from "./factory-harness.tsx";
import { Dock, Side } from "./dock.tsx";
import { Pair } from "./pair.tsx";
import { isPhone, PhoneTabs } from "./phone.tsx";
import { Settings } from "./settings.tsx";
import { Sidebar } from "./side.tsx";
import { asRemote } from "./tauri.ts";
import { Work } from "./work.tsx";
import { ApprovalStrip, QuestionCard } from "./chat.tsx";
import { readFileSync } from "node:fs";

(globalThis as any).document ??= { addEventListener() {}, removeEventListener() {} };
const width = (w: number) => void ((globalThis as any).innerWidth = w);
afterEach(() => (width(1280), asRemote(false)));
const text = (n: ReactNode): string => (typeof n === "string" || typeof n === "number" ? String(n) : Array.isArray(n) ? n.map(text).join("") : isValidElement(n) ? text((n.props as any).children) : "");
const html = (e: ReactNode) => renderToStaticMarkup(e as ReactElement);

// A component's hooks under a Host; its tree kept to read. A component it returns (Work's item page) runs as one.
function Probe({ f, p }: { f: (p: object) => ReactNode; p: object }) {
  kept = f(p);
  return <text>page</text>;
}
let kept: ReactNode;
async function host(render: () => ReactNode) {
  let el: ReactNode, redraw = () => {};
  function Host() {
    const [, bump] = useState(0);
    redraw = () => bump((n) => n + 1);
    const r = render();
    if (isValidElement(r) && typeof r.type === "function") return (el = null), <Probe f={r.type as never} p={r.props as object} />;
    el = r;
    return <text>x</text>;
  }
  const tree = () => el ?? kept;
  const r = await testRender(<Host />, { width: 20, height: 2 });
  const settle = () => act(async () => { await Bun.sleep(60); redraw(); await r.renderOnce(); });
  await settle();
  return { el: tree, find: (f: (e: ReactElement<any>) => boolean) => all(tree()).filter(f), settle, done: () => r.renderer.destroy() };
}

test("the tab bar: under 600 px; Needs you first with its count, the factory's two only with its lab", () => {
  width(390);
  expect(isPhone()).toBe(true);
  width(600);
  expect(isPhone()).toBe(false);
  const went: string[] = [];
  const bar = PhoneTabs({ on: "work", go: (x) => void went.push(x), needs: 3, factory: true });
  const tabs = all(bar).filter((e) => e.type === "button");
  expect(tabs.map((b) => text(b.props.children))).toEqual([`${t("phone.tab.needs")}3`, t("phone.tab.factory"), t("phone.tab.work"), t("phone.tab.chats")]);
  expect(tabs.map((b) => b.props["aria-current"])).toEqual([undefined, undefined, "page", undefined]);
  tabs[3]!.props.onClick();
  expect(went).toEqual(["chats"]);
  expect(all(PhoneTabs({ on: "chats", go() {}, needs: 0, factory: false })).filter((e) => e.type === "button").map((b) => text(b.props.children)))
    .toEqual([t("phone.tab.work"), t("phone.tab.chats")]);
});

async function board(item?: string) {
  const mock = createMockClient();
  state.hosts = mock.hosts();
  state.prs.set("local/p1", await mock.call("local", "pr.list", { project: "p1" }));
  const listed = await mockTickets().list();
  for (const h of state.hosts) for (const p of h.projects) if (p.origin) state.tickets.set(p.origin, listed);
  const client = { tickets: { config: async () => ({ repos: {} }), view: mockTickets().view }, call: mock.call } as never;
  let open = item;
  return host(() => Work({ client, item: open, setItem: (k) => void (open = k), close() {}, openChat() {}, start() {}, factory() {} }));
}

test("Work at 390 px: the columns become chips, Needs you first; one column at a time; the desktop keeps its five", async () => {
  width(390);
  const w = await board();
  const cols = () => w.find((e) => e.props["data-col"]).map((c) => c.props["data-col"]);
  const chips = () => w.find((e) => e.props.className?.startsWith?.("chip"));
  expect(chips().map((c) => c.props.className)).toEqual(["chip need", "chip", "chip", "chip", "chip"]);
  expect(chips().map((c) => text(c.props.children).replace(/ \d+$/, ""))).toEqual(["needs", "progress", "review", "backlog", "merged"].map((c) => t(`work.col.${c}` as never)));
  expect(cols()).toEqual(["needs"]);
  expect(w.find((e) => e.props["data-key"]).map((e) => e.props["data-key"])).toEqual(["API-91"]);
  // each chip shows its column alone, its count its cards
  for (const [i, col] of (["needs", "progress", "review", "backlog", "merged"] as const).entries()) {
    await act(async () => chips()[i]!.props.onClick());
    await w.settle();
    expect([cols(), chips()[i]!.props["aria-pressed"]]).toEqual([[col], true]);
    expect(text(chips()[i]!.props.children)).toEndWith(` ${w.find((e) => e.props["data-key"] && e.type === "article").length}`);
  }
  await act(async () => chips()[3]!.props.onClick()); // Backlog: its card's Start work
  await w.settle();
  expect(html(w.el())).toContain(t("work.start"));
  w.done();

  width(1280);
  const d = await board();
  expect(d.find((e) => e.props["data-col"]).length).toBe(5);
  expect(d.find((e) => e.props.className === "work-chips")).toEqual([]);
  d.done();
});

test("the ticket page at 390 px: the item's page with its acts, in one column (the rail first: style.css)", async () => {
  width(390);
  const w = await board("ENG-142");
  expect(w.find((e) => e.props["data-item"]).map((e) => e.props["data-item"])).toEqual(["ENG-142"]);
  expect(html(w.el())).toContain(t("work.startAnother"));
  expect(w.find((e) => e.props.className === "work-chips")).toEqual([]); // the board's chips only
  w.done();
});

test("the factory at 390 px on a paired phone: no line settings, no set up, no evaluate again; Halt all stays", async () => {
  const mock = createMockClient();
  state.hosts = mock.hosts();
  const client = { tickets: mockTickets(), call: mock.call } as never;
  const gear = (m: Awaited<ReturnType<typeof mount>>) => all(m.v.el).filter((e) => e.props.label === t("factory.settings")).length;
  const desk = await mount(client);
  expect(gear(desk)).toBeGreaterThan(0);
  desk.done();
  width(390), asRemote(true);
  const m = await mount(client);
  expect(gear(m)).toBe(0);
  const out = html(m.v.el);
  for (const k of ["factory.setUp", "factory.evalAgain"] as const) expect(out).not.toContain(`>${t(k)}<`);
  expect(out).toContain(t("factory.haltAll"));
  m.done();
});

test("chats at 390 px on a paired phone: the sidebar adds no project; its chat's right column has no dock (terminals, scripts)", async () => {
  width(390);
  const a = new Proxy({ wsAt: () => [], factory: { on: false, fv: "line", n: { needs: 0, gate: 0 }, open() {} }, work: { n: 0, on: false, open() {} }, report: { on: false, open() {} } } as any,
    { get: (o, k) => o[k] ?? (() => undefined) });
  const side = () => Sidebar({ behind: false, curHost: "local", otherN: 0, needs: [], others: [], connecting: false, pinned: [], ugs: [], isLive: () => true,
    side: [], wsKey: null, projSel: null, flash: null, renaming: null, card: null, a } as any);
  const addProject = (el: ReactNode) => all(el).filter((e) => typeof e.props.label === "string" && e.props.label.startsWith(t("side.addProjectTip"))).length;
  const d = await host(side);
  expect(addProject(d.el())).toBeGreaterThan(0);
  d.done();
  asRemote(true);
  const r = await host(side);
  expect(addProject(r.el())).toBe(0);
  r.done();

  const ws = createMockClient().hosts()[0]!.workspaces[0]!;
  const docks = (remote: boolean) => (asRemote(remote), all(Side({ client: {} as never, d: {} as never, host: "local", ws, tick: 0, panel: <div>panel</div> })).filter((e) => e.type === Dock).length);
  expect([docks(false), docks(true)]).toEqual([1, 0]);
});

test("settings on a paired phone: its own pages only; no host's (ssh, secrets, trust, agents) and no Add host", async () => {
  const mock = createMockClient();
  state.hosts = mock.hosts();
  const settings = () => Settings({ client: { call: mock.call } as never, tickets: mockTickets() as never, init: { tab: "env", host: "local" }, close() {}, login() {}, install() {}, addHost() {},
    reconnect() {}, openFile() {}, fileItems: () => [] });
  const nav = (el: ReactNode) => all(el).filter((e) => e.props.className?.startsWith?.("ghost nav-item")).map((e) => text(e.props.children));
  const d = await host(settings);
  expect(nav(d.el())).toContain(t("cmd.addHost"));
  d.done();
  width(390), asRemote(true);
  const r = await host(settings);
  expect(nav(r.el())).toEqual([t("settings.page.general"), t("settings.page.appearance"), t("settings.page.notifications")]);
  expect(text(all(r.el()).find((e) => e.type === "h2")!.props.children)).toBe(t("settings.page.general")); // a host page asked for: General
  r.done();
  const ap = await host(() => Settings({ client: { call: mock.call } as never, tickets: mockTickets() as never, init: { tab: "appearance" }, close() {}, login() {}, install() {}, addHost() {},
    reconnect() {}, openFile() {}, fileItems: () => [] }));
  const page = () => html(ap.el());
  expect(page()).toContain(t("settings.app.theme"));
  expect(page()).not.toContain("term-preview"); // no terminal here: its font and scrollback neither
  ap.done();
});

test("pairing at 390 px: the code cells, the Mac and the login, Pair at the bottom", async () => {
  width(390);
  const p = await host(() => Pair({ who: { node: "mac", login: "me@x", owner: true, paired: false }, init: "code", post: async () => new Response(null, { status: 403 }), open() {} }));
  expect(p.find((e) => e.props.name === "pair-code").length).toBe(1);
  const dock = p.find((e) => e.props.className === "pair-dock")[0]!;
  expect(all(dock).filter((e) => e.type === "button").map((b) => text(b.props.children))).toEqual([t("pair.pair")]);
  p.done();
});

test("the factory's views at 390 px: chips for Line, Gate and Decisions (the sidebar's rows are hidden); Needs you is its own tab", async () => {
  const mock = createMockClient();
  state.hosts = mock.hosts();
  const client = { tickets: mockTickets(), call: mock.call } as never;
  width(390), asRemote(true);
  const m = await mount(client);
  const chips = () => all(m.v.el).filter((e) => e.props.className === "chip").map((e) => [text(e.props.children), e.props["aria-pressed"]]);
  expect(chips()).toEqual([[t("factory.view.line"), true], [t("factory.view.gate"), false], [t("factory.view.decisions"), false]]);
  await m.press(t("factory.view.gate"));
  expect(chips()[1]).toEqual([t("factory.view.gate"), true]);
  expect(html(m.v.el)).toContain(t("factory.untrusted")); // the proposal, its verdicts
  await m.press(t("factory.view.decisions"));
  expect(chips()[2]).toEqual([t("factory.view.decisions"), true]);
  await m.view("needs");
  expect(chips()).toEqual([]);
  expect(all(m.v.el).filter((e) => e.props.role === "option").length).toBeGreaterThan(0);
  m.done();
});

test("an escaped defect: a kept row's own action, a reason required, factory.escape sent with it", async () => {
  const mock = createMockClient(), sent: unknown[] = [];
  state.hosts = mock.hosts();
  const client = { tickets: mockTickets(), call: (h: string, k: string, p: any) => (k === "factory.escape" && sent.push(p), (mock.call as any)(h, k, p)) } as never;
  width(390), asRemote(true);
  const m = await mount(client);
  expect(m.stateOf("ENG-157")).toBe("kept");
  await m.press(t("factory.escape"), m.card("ENG-157"));
  const send = () => m.find((e) => e.type === "button" && e.props.children === t("factory.escapeSend"))!;
  expect(send().props.disabled).toBe(true);
  await act(async () => m.find((e) => e.type === "input" && e.props["aria-label"] === t("factory.escapeWhy"))!.props.onChange({ target: { value: "the redirect loops again" } }));
  await m.settle();
  await act(async () => send().props.onClick());
  await m.settle();
  expect(sent).toEqual([{ project: "p1", key: "ENG-157", reason: "the redirect loops again" }]);
  m.done();
});

test("a chat's approval, plan and question at 390 px on a paired phone: their answers, no hand-off (session.handoff is closed)", () => {
  const plan = { type: "approval_request", id: "p", tool: "ExitPlanMode", input: { plan: "1. edit" }, session: "s", seq: 1, ts: 0 } as const;
  const strip = () => html(createElement(ApprovalStrip, { ask: plan, approve: () => {}, plan: () => {} }));
  expect(strip()).toContain(t("ap.handoff"));
  width(390), asRemote(true);
  expect(strip()).not.toContain(t("ap.handoff"));
  for (const b of [t("ap.approve"), t("ap.deny")]) expect(strip()).toContain(b);
  const bash = html(createElement(ApprovalStrip, { ask: { type: "approval_request", id: "a", tool: "Bash", input: { command: "ls" }, always: "Bash", session: "s", seq: 1, ts: 0 }, approve: () => {} }));
  for (const b of [t("ev.allowBtn"), t("ev.denyBtn"), t("ev.neverBtn")]) expect(bash).toContain(b);
  const q = html(createElement(QuestionCard, { q: { type: "question", id: "q", session: "s", seq: 2, ts: 0, questions: [{ header: "Target", text: "Which build?", options: [{ label: "debug" }, { label: "release" }] }] }, answer: () => {} }));
  for (const x of ["Which build?", "debug", "release"]) expect(q).toContain(x);
});

// No layout engine here: the phone's stylesheet is held to what the screens above need under 600 px (each verified in a
// browser at 390x844 when written): one column, tables as cards, two-pane views stacked, the tab bar's room.
test("style.css under 600 px: the screens reflow to one column", () => {
  const css = readFileSync(new URL("./style.css", import.meta.url), "utf8");
  const phone = css.slice(css.indexOf("@media (max-width: 599px)"));
  for (const rule of [
    ".app.phone.pane-main > .side, .app.phone.on-work > .side, .app.phone.pane-list:not(.on-work) > .main { display: none; }",
    ".work .board { display: block;",
    "table.fac-q, .fac-q tbody { display: block; }",
    ".fac-q colgroup, .fac-q thead { display: none; }",
    ".fac-inbox, .fac-gatev, .fac-gatev.rail, .fac-jr { grid-template-columns: minmax(0, 1fr);",
    ".settings-screen { flex-direction: column;",
    ".app { height: calc(100dvh - var(--tabbar-h));",
    "textarea, input, select { font-size: 16px !important; }",
  ]) expect(phone).toContain(rule);
  expect(css.indexOf("@media (max-width: 599px)")).toBeGreaterThan(0);
});
