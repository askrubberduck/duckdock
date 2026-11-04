import { expect, test } from "bun:test";
import { testRender } from "@opentui/react/test-utils";
import { act, isValidElement, useState, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createMockClient, mockTickets } from "../client/mock.ts";
import { key, select, state } from "../client/store.ts";
import { Pips, Work } from "./work.tsx";
import { LineQuestion } from "./chat.tsx";
import { all } from "./factory-harness.tsx";
import { setLinks } from "./models.tsx";
import { item, log, view } from "../client/lane-fixture.ts";

// The board's hooks run in OpenTUI's test renderer (as strip.test's); its tree is read, and its rows pressed, without a
// DOM. document: MenuButton's popover listeners only.
(globalThis as any).document ??= { addEventListener() {}, removeEventListener() {} };

// The item's page is a component of its own (its hooks): rendered by Probe, its tree kept as the board's is.
function Probe({ f, p, keep }: { f: (p: object) => ReactNode; p: object; keep: (x: ReactNode) => void }) {
  keep(f(p));
  return <text>page</text>;
}
const page = (w: ReactNode, keep: (x: ReactNode) => void) =>
  isValidElement(w) && typeof w.type === "function" ? <Probe f={w.type as never} p={w.props as object} keep={keep} /> : (keep(w), <text>work</text>);


test("the board on the mock: cards land in their columns; an item's chat row opens that chat", async () => {
  const mock = createMockClient();
  state.hosts = mock.hosts();
  state.prs.set("local/p1", await mock.call("local", "pr.list", { project: "p1" }));
  const listed = await mockTickets().list();
  for (const h of state.hosts) for (const p of h.projects) if (p.origin) state.tickets.set(p.origin, listed);
  const client = { tickets: { config: async () => ({ repos: {} }), view: mockTickets().view }, call: mock.call } as never;

  let el: ReactNode;
  function Host() {
    const [item, setItem] = useState<string>();
    return page(Work({ client, item, setItem, close() {}, openChat: (h, s) => select(key(h, s.id)), start() {}, factory() {} }), (x) => (el = x));
  }
  const s = await testRender(<Host />, { width: 20, height: 2 });
  const frame = () => act(async () => { await Bun.sleep(0); await s.renderOnce(); });
  await act(async () => { await Bun.sleep(60); await s.renderOnce(); }); // usage.byBranch landed (the mock answers in 30 ms)

  const cols = Object.fromEntries(all(el).filter((e) => e.props["data-col"]).map((c) => [c.props["data-col"], all(c.props.children).flatMap((e) => e.props["data-key"] ?? [])]));
  expect(cols.backlog).toEqual(["API-88"]);
  expect(cols.progress).toContain("ENG-142"); // two idle chats, no changes
  expect(cols.progress).toContain("ws:local/b004"); // a workspace naming no ticket
  expect(cols.needs).toEqual(["API-91"]); // server-1: idle with changes, no PR
  expect(cols.review).toEqual(expect.arrayContaining(["ws:local/a3f9", "ENG-151", "pr:o:github.com/me/demo#41"])); // #42's workspace; a PR without one
  expect(cols.merged).toEqual(["pr:o:github.com/me/demo#40", "ENG-137"]);
  const html = renderToStaticMarkup(el as ReactElement);
  expect(html).toContain("$4.00"); // ENG-142's two branches
  expect(html).toContain("Start work");
  // The project filter lists the projects cards belong to (groups() makes new objects per call: compared by key).
  const opts = all(el).filter((e) => e.type === "option").map((e) => e.props.value);
  expect(opts).toContain("o:github.com/me/demo");

  await act(async () => all(el).find((e) => e.props.className === "wcard-open" && e.props.children === "Fix the login redirect loop")!.props.onClick());
  await frame();
  const rows = all(el).filter((e) => e.props.className === "ghost chat-row");
  expect(rows.length).toBe(2);
  await act(async () => rows[1]!.props.onClick());
  expect(state.selected).toBe("local/f00e");
  expect(all(el).find((e) => e.props["data-item"])?.props["data-item"]).toBe("ENG-142");

  // ENG-137 is done: no listing has it, its page still reads the ticket by the card's key
  await act(async () => all(el).find((e) => e.props.icon === "arrowLeft")!.props.onClick());
  await frame();
  await act(async () => all(el).find((e) => e.props.className === "wcard-open" && e.props.children === "Harden the session cookie flags")!.props.onClick());
  await frame();
  expect(all(el).find((e) => e.props["data-item"])?.props["data-item"]).toBe("ENG-137");
  s.renderer.destroy();
});

test("a mapped project is in the filter with no cards; picking it shows its scope, and a press saves it and relists", async () => {
  const mock = createMockClient();
  state.hosts = mock.hosts();
  state.prs.clear(), state.tickets.clear();
  const k = "github.com/me/legacy", saved: unknown[] = [], listed: string[] = [];
  const client = { call: mock.call, tickets: {
    config: async () => ({ repos: { [k]: { tracker: "jira", project: "WKS" } } }),
    configure: async (p: unknown) => void saved.push(p),
    list: async (o: string) => (listed.push(o), { tickets: [], fetchedAt: 0 }),
  } } as never;

  let el: ReactNode;
  function Host() {
    el = Work({ client, item: undefined, setItem() {}, close() {}, openChat() {}, start() {}, factory() {} });
    return <text>work</text>;
  }
  const s = await testRender(<Host />, { width: 20, height: 2 });
  const frame = () => act(async () => { await Bun.sleep(0); await s.renderOnce(); });
  await act(async () => { await Bun.sleep(60); await s.renderOnce(); });
  expect(all(el).filter((e) => e.type === "option").map((e) => e.props.value)).toContain(`o:${k}`);
  expect(all(el).some((e) => e.props.name === "scope")).toBe(false);

  await act(async () => all(el).find((e) => e.type === "select")!.props.onChange({ target: { value: `o:${k}` } }));
  await frame();
  const seg = all(el).find((e) => e.props.name === "scope")!;
  expect([seg.props.value, seg.props.options.map((o: { label: string }) => o.label)]).toEqual(["", ["Mine", "Mine + unassigned", "Everyone's"]]);
  await act(async () => seg.props.onChange("all"));
  await frame();
  expect(saved).toEqual([{ repos: { [k]: { tracker: "jira", project: "WKS", scope: "all" } } }]);
  expect(listed).toEqual(["git@github.com:me/legacy.git"]);
  s.renderer.destroy();
});

test("the ticket page: blockers, criteria verdicts, the rail in time order; the needs-you banner until answered", async () => {
  setLinks({ labs: ["factory"] });
  const mock = createMockClient();
  state.hosts = mock.hosts();
  state.prs.clear(), state.tickets.clear();
  state.tickets.set("x", { tickets: [], fetchedAt: 0 }); // a tracker set up
  let it = item();
  const answered: unknown[] = [], opened: string[] = [];
  const list = () => ({ items: [it], log, halted: [], paused: [], decisions: [], configured: {}, admission: {}, lessons: [] });
  const client = { tickets: { config: async () => ({ repos: {} }), view: async () => view },
    call: async (h: string, m: string, p: any) => {
      if (m === "factory.answer" && !answered.length) throw (answered.push("refused"), new Error("the line's question is closed")); // the first: refused
      return m === "factory.list" ? list() : m === "factory.answer" ? (answered.push(p), (it = item({ asking: null }))) : (mock.call as any)(h, m, p);
    } } as never;
  let el: ReactNode;
  function Host() {
    const [k, setK] = useState<string | undefined>("DD-29");
    return page(Work({ client, item: k, setItem: (x) => (x && opened.push(x), setK(x)), close() {}, openChat() {}, start() {}, factory() {} }), (x) => (el = x));
  }
  const s = await testRender(<Host />, { width: 20, height: 2 });
  const frame = () => act(async () => { await Bun.sleep(20); await s.renderOnce(); });
  await frame();
  const html = () => renderToStaticMarkup(el as ReactElement);
  const by = (k: string) => all(el).filter((e) => e.props[k] !== undefined);

  // blocked by: DD-27 open (red, its status and title), DD-28 done; a click opens the blocker's page
  expect(by("data-blocker").map((e) => [e.props["data-blocker"], e.props["data-open"], e.props.className])).toEqual([["DD-27", true, "bchip open"], ["DD-28", false, "bchip done"]]);
  expect(html()).toContain("In Progress</span><span class=\"t\">pr.test.ts over 5 s per test");
  expect(html()).toContain("the merge waits until DD-27 is done");
  // criteria: the latest verdict each, the failed one with its reason
  expect(by("data-crit").map((e) => e.props["data-crit"])).toEqual(["pass", "pass", "fail", "none", "pass"]);
  expect(html()).toContain("no test fails on the old code");
  expect(by("data-criteria")[0]!.props.children).toEqual([3, "/", 5]);
  // subtasks with their pips, the checklist's progress
  expect(by("data-sub").map((e) => e.props["data-sub"])).toEqual(["DD-41", "DD-42"]);
  expect(all(el).filter((e) => e.type === Pips).map((e) => e.props.ps.map((x: string) => x || "-").join(""))).toEqual(["dc-x----", "dc------", "dddddddd"]);
  expect(by("data-checklist")[0]!.props["data-checklist"]).toBe("2/3");
  // the rail: in time order, run 1 folded, what is ahead dashed; before the task in the markup (a narrow window)
  expect(by("data-station").map((e) => `${e.props["data-station"]}:${e.props["data-mark"]}`)).toEqual(["in:d", "run:x", "run:c", "check:d", "inspect:x", "check:f", "inspect:f", "review:f", "pr:f", "merge:f", "release:f"]);
  expect(html().indexOf("wi-rail")).toBeLessThan(html().indexOf("wi-task"));
  // needs you: the builder's question, answered in place; gone on the next read
  expect(by("data-need").map((e) => e.props["data-need"])).toEqual(["asking"]);
  // the question's own card (chat.tsx LineQuestion, as Needs you's), its field and button: refused, the text stays
  let qel: ReactNode;
  const q = await testRender(<Probe f={LineQuestion as never} p={all(el).find((e) => e.type === LineQuestion)!.props} keep={(x) => (qel = x)} />, { width: 20, height: 2 });
  const qframe = () => act(async () => { await Bun.sleep(20); await q.renderOnce(); });
  const field = () => all(qel).find((e) => e.type === "input")!, button = () => all(qel).find((e) => e.type === "button")!;
  await act(async () => field().props.onChange({ target: { value: "fork it" } }));
  await qframe();
  await act(async () => button().props.onClick());
  await qframe();
  expect(answered).toEqual(["refused"]);
  expect(field().props.value).toBe("fork it");
  await act(async () => button().props.onClick());
  await qframe();
  await frame();
  expect(answered).toEqual(["refused", { project: "p1", key: "DD-29", text: "fork it" }]);
  expect(field().props.value).toBe("");
  q.renderer.destroy();
  expect(by("data-need")).toEqual([]);
  await act(async () => by("data-blocker")[0]!.props.onClick());
  await frame();
  expect(opened).toEqual(["DD-27"]);
  expect(by("data-item")[0]!.props["data-item"]).toBe("DD-27"); // a key no card has: its page all the same
  s.renderer.destroy();
  setLinks({ labs: [] });
});
