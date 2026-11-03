import { expect, test } from "bun:test";
import { testRender } from "@opentui/react/test-utils";
import { act, isValidElement, useState, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createMockClient, mockTickets } from "../client/mock.ts";
import { state } from "../client/store.ts";
import { QuestionCard } from "./chat.tsx";
import { Decisions, EnqueueForm, Factory, Lessons } from "./factory.tsx";

// As work.test: the screen's hooks in OpenTUI's test renderer, its tree read and pressed without a DOM.
function all(n: ReactNode, out: ReactElement<any>[] = []): ReactElement<any>[] {
  if (Array.isArray(n)) n.forEach((x) => all(x, out));
  else if (isValidElement(n)) (out.push(n as ReactElement<any>), all((n as ReactElement<any>).props.children, out));
  return out;
}

test("the factory on the mock: items by state; requeue a waiting one; halt; a ticket put on the line from its key", async () => {
  const mock = createMockClient();
  state.hosts = mock.hosts();
  const client = { tickets: mockTickets(), call: mock.call } as never;
  let el: ReactNode, form: ReactNode, redraw = () => {}; // state.hosts is no React state: redraw after changing it
  function Host() {
    const [, bump] = useState(0);
    redraw = () => bump((n) => n + 1);
    el = Factory({ client, close() {}, openChat() {}, setUp() {} });
    form = EnqueueForm({ client, pre: { host: "local", project: "p1", key: "ENG-142" }, lists: {}, setUp() {}, done() {} });
    return <text>factory</text>;
  }
  const s = await testRender(<Host />, { width: 20, height: 2 });
  const settle = () => act(async () => { await Bun.sleep(80); await s.renderOnce(); });
  const press = async (label: string, row?: string) => {
    const scope = row ? all(el).find((e) => e.props["data-key"] === row)!.props.children : el;
    await act(async () => all(scope).find((e) => e.type === "button" && [e.props.children].flat().includes(label))!.props.onClick());
    await settle();
  };
  const stateOf = (k: string) => all(el).find((e) => e.props["data-key"] === k)?.props["data-state"];
  await settle();
  expect(["ENG-160", "ENG-161", "ENG-162", "ENG-158"].map(stateOf)).toEqual(["pr", "waiting-human", "queued", "merged"]);
  expect(renderToStaticMarkup(el as ReactElement)).toContain(">merged</span>");
  expect(renderToStaticMarkup(el as ReactElement)).toContain("https://github.com/me/demo/pull/48");
  expect(renderToStaticMarkup(el as ReactElement)).toContain("7d: held 1/1 [21–100%] · $1.20/kept · 1 in window"); // a sample of one: as wide as it is
  expect(stateOf("ENG-157")).toBe("kept");

  await press("Queue again", "ENG-161");
  expect(stateOf("ENG-161")).toBe("queued");
  const log = renderToStaticMarkup(el as ReactElement);
  expect(log.indexOf("waiting-human → queued")).toBeGreaterThan(-1);
  expect(log.indexOf("waiting-human → queued")).toBeLessThan(log.indexOf("· → pr")); // newest first
  expect(all(el).filter((e) => e.props["data-key"] === "ENG-160").flatMap((r) => all(r.props.children)).some((e) => e.type === "button" && e.props.children === "Queue again")).toBe(false); // only a waiting item

  await press("Drop", "ENG-160"); // a pr item: its PR taken over outside the line
  expect(stateOf("ENG-160")).toBe("dropped");

  await press("Halt");
  expect(renderToStaticMarkup(el as ReactElement)).toContain("halted");
  await press("Resume");
  expect(renderToStaticMarkup(el as ReactElement)).not.toContain(">halted<");

  // pre: the form loaded ENG-142's text for the human to read; Enqueue puts it on the line
  const prompt = all(form).find((e) => e.type === "textarea")!;
  expect(prompt.props.value).toContain("Users who sign in from a deep link");
  await act(async () => all(form).find((e) => e.type === "form")!.props.onSubmit({ preventDefault() {} }));
  await settle();
  const on = (await mock.call("local", "factory.list", { project: "p1" })).items.find((i) => i.key === "ENG-142");
  // its host gone: the form keeps the project picked and enqueues nothing, never another project in its place
  const type = async (tag: string, value: string) => { await act(async () => all(form).find((e) => e.type === tag)!.props.onChange({ target: { value } })); await settle(); };
  await type("input", "ENG-151"), await type("textarea", "fix it");
  const warned = () => renderToStaticMarkup(form as ReactElement).includes("the inspector will only judge the task as a whole");
  expect(warned()).toBe(true); // no criteria of its own
  await type("textarea", "fix it\n\n## Acceptance criteria\n- it is fixed");
  expect(warned()).toBe(false);
  const submit = () => all(form).find((e) => e.type === "button" && e.props.type === "submit")!.props.disabled;
  expect(submit()).toBe(false);
  state.hosts = state.hosts.map((h) => (h.name === "local" ? { ...h, connected: false } : h));
  await act(async () => redraw());
  await settle();
  expect(all(form).find((e) => e.type === "select")!.props.value).toBe("local/p1");
  expect(submit()).toBe(true);
  expect([on?.state, on?.prompt.includes("deep link")]).toEqual(["queued", true]);
  s.renderer.destroy();
});

test("set up or not: a set-up line with nothing on it shows, a bare project offers its setup, none set up lists them all", async () => {
  const mock = createMockClient();
  state.hosts = mock.hosts();
  const client = { tickets: mockTickets(), call: mock.call } as never;
  const setUps: string[] = [];
  const lists = { local: await mock.call("local", "factory.list", {}), "server-1": await mock.call("server-1", "factory.list", {}) };
  let el: ReactNode, form: ReactNode;
  function Host() {
    const setUp = (h: string, p: string) => void setUps.push(`${h}/${p}`);
    el = Factory({ client, close() {}, openChat() {}, setUp });
    form = EnqueueForm({ client, pre: { host: "local", project: "p4", key: "" }, lists, setUp, done() {} });
    return <text>factory</text>;
  }
  const s = await testRender(<Host />, { width: 20, height: 2 });
  const html = () => renderToStaticMarkup(el as ReactElement);
  await act(async () => { await Bun.sleep(80); await s.renderOnce(); });
  // server-1's app: set up, nothing on it; its summary in the header
  expect(html()).toContain("Line is empty. Put a ticket on it above.");
  expect(html()).toContain("wip 2 · 30 turns · $10 · codex");
  // legacy: not set up, marked in the form; Set up the line in place of Enqueue
  const opts = all(form).filter((e) => e.type === "option").map((e) => [e.props.children].flat().join(""));
  expect(opts.find((o) => o.startsWith("legacy"))).toContain("(not set up)");
  expect(opts.find((o) => o.startsWith("demo · local"))).not.toContain("(not set up)");
  const btn = all(form).find((e) => e.type === "button" && e.props.children === "Set up the line")!;
  btn.props.onClick();
  expect(setUps).toEqual(["local/p4"]);
  expect(all(form).some((e) => e.props.type === "submit")).toBe(false);

  // nothing set up: the screen says so and lists the git projects to set up
  s.renderer.destroy();
  for (const [h, p] of [["local", "p1"], ["server-1", "p2"]] as const) await mock.call(h, "settings.setLocal", { project: p, patch: { factory: null } });
  const none = await testRender(<Host />, { width: 20, height: 2 });
  await act(async () => { await Bun.sleep(80); await none.renderOnce(); });
  expect(html()).toContain("No project runs a factory yet.");
  const ups = all(el).filter((e) => e.type === "button" && e.props.children === "Set up");
  expect(ups.length).toBe(4); // demo, legacy on local; app, demo on server-1 (notes is no git repo)
  ups[2]!.props.onClick();
  expect(setUps.at(-1)).toBe("server-1/p2");
  none.renderer.destroy();
});

test("an epic loads with its open tickets: the checked ones go on the line at once, each with its own text", async () => {
  const mock = createMockClient();
  state.hosts = mock.hosts();
  const client = { tickets: mockTickets(), call: mock.call } as never;
  let form: ReactNode, finished = 0;
  function Host() {
    form = EnqueueForm({ client, pre: { host: "local", project: "p1", key: "ENG-150" }, lists: {}, setUp() {}, done: () => finished++ });
    return <text>form</text>;
  }
  const s = await testRender(<Host />, { width: 20, height: 2 });
  const settle = () => act(async () => { await Bun.sleep(80); await s.renderOnce(); });
  await settle();
  const boxes = () => all(form).filter((e) => e.type === "input" && e.props.type === "checkbox");
  expect(boxes().length).toBe(2);
  expect(all(form).filter((e) => e.type === "pre").map((e) => e.props.children)).toEqual([expect.stringContaining("ENG-142: Fix the login redirect loop"), expect.stringContaining("ENG-151: ")]);
  await act(async () => boxes()[1]!.props.onChange({ target: { checked: false } }));
  await settle();
  const btn = all(form).find((e) => e.type === "button" && String([e.props.children].flat().join("")).startsWith("Enqueue 1"))!;
  await act(async () => btn.props.onClick());
  await settle();
  const items = (await mock.call("local", "factory.list", { project: "p1" })).items;
  expect([items.some((i) => i.key === "ENG-142" && i.prompt.includes("deep link")), items.some((i) => i.key === "ENG-151"), finished]).toEqual([true, false, 1]);
  s.renderer.destroy();
});

test("links: an epic's tickets go on with their blockers, a single one with its After keys; rows show what each waits for, came from and holds up", async () => {
  const mock = createMockClient();
  state.hosts = mock.hosts();
  const client = { tickets: mockTickets(), call: mock.call } as never;
  let el: ReactNode, form: ReactNode;
  function Host() {
    const [, bump] = useState(0);
    el = Factory({ client, close() {}, openChat() {}, setUp() {} });
    form = EnqueueForm({ client, pre: { host: "local", project: "p1", key: "ENG-150" }, lists: {}, setUp() {}, done: () => bump((n) => n + 1) });
    return <text>form</text>;
  }
  const s = await testRender(<Host />, { width: 20, height: 2 });
  const settle = () => act(async () => { await Bun.sleep(80); await s.renderOnce(); });
  await settle();
  const kidsBtn = all(form).find((e) => e.type === "button" && String([e.props.children].flat().join("")).startsWith("Enqueue 2"))!;
  await act(async () => kidsBtn.props.onClick());
  await settle();
  const items = async () => (await mock.call("local", "factory.list", { project: "p1" })).items;
  expect((await items()).filter((i) => i.key === "ENG-142" || i.key === "ENG-151").map((i) => [i.key, i.blockedBy])).toEqual([["ENG-142", []], ["ENG-151", ["ENG-142"]]]);
  const field = (label: string) => all(form).find((e) => e.props["aria-label"] === label)!;
  await act(async () => field("Ticket key").props.onChange({ target: { value: "ENG-170" } }));
  await act(async () => field("Prompt").props.onChange({ target: { value: "fix it" } }));
  await act(async () => field("After").props.onChange({ target: { value: "eng-160, ENG-151" } }));
  await settle();
  await act(async () => all(form).find((e) => e.type === "form")!.props.onSubmit({ preventDefault() {} }));
  await settle();
  expect((await items()).find((i) => i.key === "ENG-170")?.blockedBy).toEqual(["ENG-160", "ENG-151"]);
  await act(async () => void (await Bun.sleep(3100))); // the screen's next poll
  await settle();
  const chips = (k: string) => [...renderToStaticMarkup(all(el).find((e) => e.props["data-key"] === k)!).matchAll(/data-link="(\w+)">([^<]*)</g)].map((m) => `${m[1]} ${m[2]}`);
  expect(chips("ENG-165")).toEqual(["blocker waits for ENG-160"]);
  expect(chips("ENG-160")).toEqual(["waiter ENG-165 waits for it", "waiter ENG-170 waits for it"]);
  expect(chips("FP-1")).toEqual(["from from ENG-163"]);
  expect(chips("ENG-162")).toEqual(["blocker after ENG-157"]); // cleared
  s.renderer.destroy();
}, 15_000);

test("the project switched while an epic loads: the late answer for the old one shows no rows and Enqueue sends nothing", async () => {
  const mock = createMockClient();
  state.hosts = mock.hosts();
  const tickets = mockTickets();
  let release = () => {};
  const held = new Promise<void>((r) => (release = r));
  const sent: string[] = [];
  const call = (h: string, m: string, a: any) => (m === "factory.enqueue" && sent.push(`${h}/${a.project}/${a.key}`), mock.call(h, m as never, a as never));
  const client = { tickets: { ...tickets, view: async (k: string, o?: string) => (k === "ENG-150" && (await held), tickets.view(k, o)) }, call } as never;
  let form: ReactNode;
  function Host() {
    form = EnqueueForm({ client, pre: { host: "local", project: "p1", key: "ENG-150" }, lists: {}, setUp() {}, done() {} });
    return <text>form</text>;
  }
  const s = await testRender(<Host />, { width: 20, height: 2 });
  const settle = () => act(async () => { await Bun.sleep(80); await s.renderOnce(); });
  await settle();
  // the old answer lands before React renders the switch
  all(form).find((e) => e.type === "select")!.props.onChange({ target: { value: "server-1/p2" } });
  release();
  for (let i = 0; i < 50; i++) await null;
  await settle();
  expect(all(form).some((e) => e.type === "input" && e.props.type === "checkbox")).toBe(false);
  const kidsBtn = all(form).find((e) => e.type === "button" && String([e.props.children].flat().join("")).startsWith("Enqueue 2"));
  if (kidsBtn) await act(async () => kidsBtn.props.onClick()), await settle();
  expect(sent).toEqual([]);
  s.renderer.destroy();
});

test("the project switched while an epic's tickets go on the line: one refused does not bring its row back under the new project", async () => {
  const mock = createMockClient();
  state.hosts = mock.hosts();
  let release = () => {};
  const held = new Promise<void>((r) => (release = r));
  const sent: string[] = [];
  const call = async (h: string, m: string, a: any) => {
    if (m !== "factory.enqueue") return mock.call(h, m as never, a as never);
    sent.push(`${h}/${a.project}/${a.key}`);
    await held;
    if (a.key === "ENG-151") throw new Error("already on the line");
    return mock.call(h, m as never, a as never);
  };
  const client = { tickets: mockTickets(), call } as never;
  let form: ReactNode;
  function Host() {
    form = EnqueueForm({ client, pre: { host: "local", project: "p1", key: "ENG-150" }, lists: {}, setUp() {}, done() {} });
    return <text>form</text>;
  }
  const s = await testRender(<Host />, { width: 20, height: 2 });
  const settle = () => act(async () => { await Bun.sleep(80); await s.renderOnce(); });
  const kidsBtn = () => all(form).find((e) => e.type === "button" && String([e.props.children].flat().join("")).startsWith("Enqueue "));
  await settle();
  await act(async () => void kidsBtn()!.props.onClick());
  await act(async () => all(form).find((e) => e.type === "select")!.props.onChange({ target: { value: "server-1/p2" } }));
  release();
  await settle();
  expect(all(form).some((e) => e.type === "input" && e.props.type === "checkbox")).toBe(false);
  expect(kidsBtn()).toBeUndefined();
  expect(sent).toEqual(["local/p1/ENG-142", "local/p1/ENG-151"]);
  s.renderer.destroy();
});

test("Needs you: a waiting and an asking item, each with why; the question is answered through session.answer; Stop on a running one", async () => {
  const mock = createMockClient();
  state.hosts = mock.hosts();
  const sent: unknown[] = [];
  const call = (h: string, m: string, a: any) => (m === "session.answer" || m === "factory.stop" ? (sent.push([m, a]), Promise.resolve({})) : mock.call(h, m as never, a as never));
  const client = { tickets: mockTickets(), call } as never;
  let el: ReactNode;
  function Host() {
    el = Factory({ client, close() {}, openChat() {}, setUp() {} });
    return <text>factory</text>;
  }
  const s = await testRender(<Host />, { width: 20, height: 2 });
  await act(async () => { await Bun.sleep(80); await s.renderOnce(); });
  const needs = all(el).filter((e) => e.props["data-need"]);
  expect(needs.map((e) => e.props["data-need"])).toEqual(["ENG-161", "ENG-163", "ENG-164", "ENG-166", "ENG-167", "ENG-168"]);
  const text = (e: ReactElement<any>) => renderToStaticMarkup(e);
  expect(text(needs[0]!)).toContain("no commits after 2 retries");
  expect(text(needs[1]!)).toContain("asks you · ");
  const card = all(needs[1]!.props.children).find((e) => e.type === QuestionCard)!;
  expect(card.props.q.questions[0].text).toBe("Keep the old /login route as a redirect?");
  await act(async () => card.props.answer([["Yes"]]));
  const stop = all(all(el).find((e) => e.props["data-key"] === "ENG-163")!.props.children).find((e) => e.type === "button" && e.props.children === "Stop")!;
  await act(async () => stop.props.onClick());
  expect(sent).toEqual([["session.answer", { session: "a3f9", id: "q1", answers: [["Yes"]] }], ["factory.stop", { project: "p1", key: "ENG-163" }]]);
  expect(all(all(el).find((e) => e.props["data-key"] === "ENG-161")!.props.children).some((e) => e.type === "button" && e.props.children === "Stop")).toBe(false);
  s.renderer.destroy();
});

test("the outcomes line: no kept yet, no dollars per kept (never $0.00)", async () => {
  const mock = createMockClient();
  state.hosts = mock.hosts();
  const call = (h: string, m: string, a: any) => (m === "factory.metrics"
    ? Promise.resolve([{ project: "p1", days: 7, closed: { kept: 0, escaped: 1, closed: 0, dropped: 0 }, held: { k: 0, n: 1, lo: 0, hi: 0.79 }, usdPerKept: null, fpy: { k: 0, n: 1 }, limited: { k: 0, n: 1 }, humanMin: 0, inWindow: 0 }])
    : mock.call(h, m as never, a as never));
  const client = { tickets: mockTickets(), call } as never;
  let el: ReactNode;
  function Host() {
    el = Factory({ client, close() {}, openChat() {}, setUp() {} });
    return <text>factory</text>;
  }
  const s = await testRender(<Host />, { width: 20, height: 2 });
  await act(async () => { await Bun.sleep(80); await s.renderOnce(); });
  expect(renderToStaticMarkup(el as ReactElement)).toContain("7d: held 0/1 [0–79%] · —/kept · 0 in window");
  s.renderer.destroy();
});

test("the Gate: a proposal with its source, its text and why it waits; Go, Clarify, Defer and Kill call factory.gate", async () => {
  const mock = createMockClient();
  state.hosts = mock.hosts();
  const calls: [string, any][] = [];
  const client = { tickets: mockTickets(), call: (h: string, m: string, p: any) => (calls.push([m, p]), (mock.call as (h: string, m: string, p: unknown) => Promise<unknown>)(h, m, p)) } as never;
  let el: ReactNode;
  function Host() {
    el = Factory({ client, close() {}, openChat() {}, setUp() {} });
    return <text>factory</text>;
  }
  const s = await testRender(<Host />, { width: 20, height: 2 });
  const settle = () => act(async () => { await Bun.sleep(80); await s.renderOnce(); });
  await settle();
  const row = () => all(el).find((e) => e.props["data-gate"] === "FP-1");
  const html = renderToStaticMarkup(row()!);
  for (const x of ["from ENG-163", "no auto rule matches", "The /login fix needs the session store out of the router first.", "Read it before Go"]) expect(html + renderToStaticMarkup(el as ReactElement)).toContain(x);
  const buttons = () => all(row()!.props.children).filter((e) => e.type === "button");
  expect(buttons().map((b) => b.props.children)).toEqual(["Go", "Clarify", "Defer", "Research first", "Kill"]);
  const press = async (label: string) => (await act(async () => buttons().find((b) => b.props.children === label)!.props.onClick()), await settle());
  const gates = () => calls.filter(([m]) => m === "factory.gate").map(([, p]) => p);
  await press("Clarify"); // no note: refused, shown
  expect(renderToStaticMarkup(el as ReactElement)).toContain("clarify needs a note");
  await act(async () => all(row()!.props.children).find((e) => e.type === "input")!.props.onChange({ target: { value: "which store?" } }));
  await settle();
  await press("Clarify");
  expect(renderToStaticMarkup(row()!)).toContain("clarify: which store?");
  await press("Defer");
  expect(buttons().map((b) => b.props.children)).toEqual(["Go", "Research first", "Kill"]); // deferred: go later, research first, or kill
  await press("Go");
  expect(gates()).toEqual([{ project: "p1", key: "FP-1", verdict: "clarify" }, { project: "p1", key: "FP-1", verdict: "clarify", note: "which store?" }, { project: "p1", key: "FP-1", verdict: "defer" }, { project: "p1", key: "FP-1", verdict: "go" }]);
  expect(row()).toBeUndefined(); // off the gate: queued
  expect(all(el).find((e) => e.props["data-key"] === "FP-1")!.props["data-state"]).toBe("queued");
  s.renderer.destroy();
});

test("Needs you: a delivered document, rendered as markdown; Accept and Reject (with the note) call factory.accept; a kind badge and select", async () => {
  const mock = createMockClient();
  state.hosts = mock.hosts();
  const sent: [string, any][] = [];
  const call = (h: string, m: string, a: any) => (m === "factory.accept" || m === "factory.enqueue" ? (sent.push([m, a]), Promise.resolve({})) : mock.call(h, m as never, a as never));
  const client = { tickets: mockTickets(), call } as never;
  let el: ReactNode, form: ReactNode;
  function Host() {
    el = Factory({ client, close() {}, openChat() {}, setUp() {} });
    form = EnqueueForm({ client, lists: {}, setUp() {}, done() {} });
    return <text>factory</text>;
  }
  const s = await testRender(<Host />, { width: 20, height: 2 });
  const settle = () => act(async () => { await Bun.sleep(80); await s.renderOnce(); });
  await settle();
  const need = () => all(el).find((e) => e.props["data-need"] === "ENG-164")!;
  const html = renderToStaticMarkup(need());
  expect(html).toContain("<strong>twice</strong>"); // markdown, as a chat renders it
  expect(html).toContain("research");
  expect(html).toContain("untrusted text");
  expect(renderToStaticMarkup(all(el).find((e) => e.props["data-key"] === "ENG-164")!)).toContain("fac-kind");
  const press = async (label: string) => (await act(async () => all(need().props.children).find((e) => e.type === "button" && e.props.children === label)!.props.onClick()), await settle());
  await press("Accept");
  await act(async () => all(need().props.children).find((e) => e.type === "input")!.props.onChange({ target: { value: "cite the profile" } }));
  await settle();
  await press("Reject");
  expect(sent).toEqual([["factory.accept", { project: "p1", key: "ENG-164", verdict: "accept" }], ["factory.accept", { project: "p1", key: "ENG-164", verdict: "reject", note: "cite the profile" }]]);
  // the form's kind goes with the enqueue
  const change = async (f: (e: ReactElement<any>) => boolean, value: string) => { await act(async () => all(form).find(f)!.props.onChange({ target: { value } })); await settle(); };
  await change((e) => e.props["aria-label"] === "Kind", "research");
  await change((e) => e.type === "input", "ENG-170");
  await change((e) => e.type === "textarea", "why slow?");
  await act(async () => all(form).find((e) => e.type === "form")!.props.onSubmit({ preventDefault() {} }));
  await settle();
  expect(sent.at(-1)).toEqual(["factory.enqueue", { project: "p1", key: "ENG-170", prompt: "why slow?", kind: "research" }]);
  s.renderer.destroy();
});

test("a builder's question to the human waits in Needs you with an answer field (factory.answer); a role's Q and A are in the log", async () => {
  const mock = createMockClient();
  state.hosts = mock.hosts();
  const sent: [string, any][] = [];
  const call = (h: string, m: string, a: any) => (m === "factory.answer" && sent.push([m, a]), mock.call(h, m as never, a as never));
  const client = { tickets: mockTickets(), call } as never;
  let el: ReactNode;
  function Host() {
    el = Factory({ client, close() {}, openChat() {}, setUp() {} });
    return <text>factory</text>;
  }
  const s = await testRender(<Host />, { width: 20, height: 2 });
  const settle = () => act(async () => { await Bun.sleep(80); await s.renderOnce(); });
  await settle();
  const need = () => all(el).find((e) => e.props["data-need"] === "ENG-166");
  const html = renderToStaticMarkup(need()!);
  expect(html).toContain("asks you · ");
  expect(html).toContain("Should the export keep the v1 CSV columns");
  expect(html).toContain("untrusted text");
  expect(html).toContain("architect gave no answer");
  expect(renderToStaticMarkup(all(el).find((e) => e.props["data-key"] === "ENG-166")!)).toContain("asks you");
  const log = renderToStaticMarkup(all(el).find((e) => e.type === "details")!);
  expect(log).toContain("asked architect: Keep the old /login route");
  expect(log).toContain("answered by architect after 3m: Keep it one release");
  const button = () => all(need()!.props.children).find((e) => e.type === "button" && e.props.children === "Answer")!;
  expect(button().props.disabled).toBe(true);
  await act(async () => all(need()!.props.children).find((e) => e.type === "input")!.props.onChange({ target: { value: "Drop legacy_id." } }));
  await settle();
  await act(async () => button().props.onClick());
  await settle();
  expect(sent).toEqual([["factory.answer", { project: "p1", key: "ENG-166", text: "Drop legacy_id." }]]);
  expect(need()).toBeUndefined(); // answered: it needs the human no more
  expect(renderToStaticMarkup(all(el).find((e) => e.type === "details")!)).toContain("answered by human after");
  s.renderer.destroy();
});

test("a builder's dispute waits in Needs you with the criterion, its why and the evidence; Keep with a note, or Drop (factory.dispute)", async () => {
  for (const v of ["keep", "drop"] as const) {
    const mock = createMockClient();
    state.hosts = mock.hosts();
    const sent: [string, any][] = [];
    const call = (h: string, m: string, a: any) => (m === "factory.dispute" && sent.push([m, a]), mock.call(h, m as never, a as never));
    const client = { tickets: mockTickets(), call } as never;
    let el: ReactNode;
    function Host() {
      el = Factory({ client, close() {}, openChat() {}, setUp() {} });
      return <text>factory</text>;
    }
    const s = await testRender(<Host />, { width: 20, height: 2 });
    const settle = () => act(async () => { await Bun.sleep(80); await s.renderOnce(); });
    await settle();
    const need = () => all(el).find((e) => e.props["data-need"] === "ENG-167");
    const html = renderToStaticMarkup(need()!);
    expect(html).toContain("disputes c2");
    expect(html).toContain("the export runs under 1 s for 10k rows");
    expect(html).toContain("speed is another ticket");
    expect(html).toContain("timed 1.8 s on the fixture");
    expect(html).toContain("untrusted");
    expect(renderToStaticMarkup(all(el).find((e) => e.props["data-key"] === "ENG-167")!)).toContain("disputes c2");
    if (v === "keep") {
      await act(async () => all(need()!.props.children).find((e) => e.type === "input")!.props.onChange({ target: { value: "It is in the ticket." } }));
      await settle();
    }
    await act(async () => all(need()!.props.children).find((e) => e.type === "button" && e.props.children === (v === "keep" ? "Keep" : "Drop the criterion"))!.props.onClick());
    await settle();
    expect(sent).toEqual([["factory.dispute", { project: "p1", key: "ENG-167", verdict: v, ...(v === "keep" && { note: "It is in the ticket." }) }]]);
    expect(need()).toBeUndefined();
    expect(renderToStaticMarkup(all(el).find((e) => e.type === "details")!)).toContain(v === "keep" ? "dispute kept by the user: It is in the ticket." : "criterion dropped: the export runs under 1 s");
    s.renderer.destroy();
  }
});

test("a document a role accepted under role+report waits in Needs you with it till Seen; its row says who accepted it", async () => {
  const mock = createMockClient();
  state.hosts = mock.hosts();
  const sent: [string, any][] = [];
  const call = (h: string, m: string, a: any) => (m === "factory.accept" && sent.push([m, a]), mock.call(h, m as never, a as never));
  const client = { tickets: mockTickets(), call } as never;
  let el: ReactNode;
  function Host() {
    el = Factory({ client, close() {}, openChat() {}, setUp() {} });
    return <text>factory</text>;
  }
  const s = await testRender(<Host />, { width: 20, height: 2 });
  const settle = () => act(async () => { await Bun.sleep(80); await s.renderOnce(); });
  await settle();
  const need = () => all(el).find((e) => e.props["data-need"] === "ENG-168");
  expect(renderToStaticMarkup(need()!)).toContain("Accepted by architect: take a look");
  expect(all(need()!.props.children).some((e) => e.props.text?.includes("Add the v2 writer"))).toBe(true); // the document, as markdown
  expect(renderToStaticMarkup(all(el).find((e) => e.props["data-key"] === "ENG-168")!)).toContain("accepted by architect");
  await act(async () => all(need()!.props.children).find((e) => e.type === "button" && e.props.children === "Seen")!.props.onClick());
  await settle();
  expect(sent).toEqual([["factory.accept", { project: "p1", key: "ENG-168", verdict: "seen" }]]);
  expect(need()).toBeUndefined();
  expect(renderToStaticMarkup(all(el).find((e) => e.props["data-key"] === "ENG-168")!)).toContain("accepted by architect");
  s.renderer.destroy();
});

test("the product: its decision to confirm and one the watch blocked wait in Needs you (factory.confirm); a paused autopass resumes", async () => {
  const mock = createMockClient();
  state.hosts = mock.hosts();
  const calls: [string, any][] = [];
  const call = (h: string, m: string, p: any) => (calls.push([m, p]), m === "factory.list"
    ? mock.call(h, m as never, p as never).then((r: any) => ({ ...r, paused: h === "local" ? ["p1"] : [] }))
    : (mock.call as (h: string, m: string, p: unknown) => Promise<unknown>)(h, m, p));
  const client = { tickets: mockTickets(), call } as never;
  let el: ReactNode;
  function Host() {
    el = Factory({ client, close() {}, openChat() {}, setUp() {} });
    return <text>factory</text>;
  }
  const s = await testRender(<Host />, { width: 20, height: 2 });
  const settle = () => act(async () => { await Bun.sleep(80); await s.renderOnce(); });
  await settle();
  const html = (e: ReactNode = el) => renderToStaticMarkup(e as ReactElement);
  const rows = () => all(el).filter((e) => e.props["data-decision"]);
  expect(rows().map((e) => html(e))).toEqual([expect.stringContaining("pm suggests go: confirm?"), expect.stringContaining("the watch blocked pm&#x27;s go")]);
  expect(html(rows()[1])).toContain("watch: no (96%) on the journal: FP-0, the same task, was killed as done in ENG-164");
  const press = async (scope: ReactNode, label: string) => (await act(async () => all(scope).find((e) => e.type === "button" && [e.props.children].flat().includes(label))!.props.onClick()), await settle());
  await press(rows()[0], "Confirm");
  expect(calls.find(([m]) => m === "factory.confirm")![1]).toEqual({ project: "p1", decision: 3, ok: true });
  expect(all(el).find((e) => e.props["data-key"] === "FP-2")!.props["data-state"]).toBe("queued");
  expect(rows()).toHaveLength(1); // confirmed: off Needs you
  await press(rows()[0], "No");
  expect(rows()).toHaveLength(0);
  // the paused autopass: its badge and Resume
  expect(html()).toContain("autopass paused");
  await press(el, "Resume autopass");
  expect(calls.some(([m, p]) => m === "factory.resume" && p.project === "p1")).toBe(true);
  s.renderer.destroy();
});

test("Decisions: the journal, read once open, newest first, with who, why and the watch; the search and the project filter go to factory.decisions", async () => {
  const mock = createMockClient();
  state.hosts = mock.hosts();
  const calls: any[] = [];
  const call = (h: string, m: string, p: any) => (m === "factory.decisions" && calls.push([h, p]), (mock.call as (h: string, m: string, p: unknown) => Promise<unknown>)(h, m, p));
  const client = { tickets: mockTickets(), call } as never;
  let el: ReactNode;
  function Host() {
    el = Decisions({ client, projects: [{ host: "local", id: "p1", name: "demo" }, { host: "server-1", id: "p2", name: "app" }], tick: 0 });
    return <text>decisions</text>;
  }
  const s = await testRender(<Host />, { width: 20, height: 2 });
  const settle = () => act(async () => { await Bun.sleep(300); await s.renderOnce(); });
  await settle();
  expect(calls).toEqual([]); // closed: nothing read
  await act(async () => all(el).find((e) => e.type === "details")!.props.onToggle({ target: { open: true } }));
  await settle();
  expect(calls.map(([h]) => h).sort()).toEqual(["local", "server-1"]);
  const rows = () => all(el).filter((e) => e.props["data-journal"]).map((e) => renderToStaticMarkup(e));
  expect(rows()).toHaveLength(5);
  expect(rows()[0]).toContain("FP-3");
  expect(rows().find((r) => r.includes(">FP-0<") && r.includes("<b>kill</b>"))).toContain("watch: ok (97%) on a loop of spawned work");
  expect(rows().find((r) => r.includes(">ENG-150<"))).toContain("you");
  calls.length = 0;
  await act(async () => all(el).find((e) => e.type === "input")!.props.onChange({ target: { value: "duplicate" } }));
  await act(async () => all(el).find((e) => e.type === "select")!.props.onChange({ target: { value: "local/p1" } }));
  await settle();
  expect(calls.at(-1)).toEqual(["local", { query: "duplicate", project: "p1" }]);
  expect(calls.every(([h]) => h === "local")).toBe(true);
  expect(rows()).toEqual([]);
  expect(renderToStaticMarkup(el as ReactElement)).toContain("No decisions yet.");
  s.renderer.destroy();
});

test("the watch's admission on its project (admitted k/n, else shadow); one a weekly run took waits in Needs you; a revision links the decision it revises", async () => {
  const mock = createMockClient();
  state.hosts = mock.hosts();
  const calls: [string, any][] = [];
  let lost = false;
  const call = (h: string, m: string, p: any) => (calls.push([m, p]), m === "factory.list" && lost
    ? mock.call(h, m as never, p as never).then((r: any) => ({ ...r, admission: h === "local" ? { p1: { ...r.admission.p1, admitted: false, lost: true, eval: { ...r.admission.p1.eval, agree: 7, weekly: true } } } : {} }))
    : (mock.call as (h: string, m: string, p: unknown) => Promise<unknown>)(h, m, p));
  const client = { tickets: mockTickets(), call } as never;
  let el: ReactNode;
  function Host() {
    el = Factory({ client, close() {}, openChat() {}, setUp() {} });
    return <text>factory</text>;
  }
  const s = await testRender(<Host />, { width: 20, height: 2 });
  const settle = () => act(async () => { await Bun.sleep(80); await s.renderOnce(); });
  await settle();
  const html = (e: ReactNode = el) => renderToStaticMarkup(e as ReactElement);
  expect(html()).toContain("watch admitted 9/10");
  expect(all(el).filter((e) => e.props["data-admission"])).toHaveLength(0);
  lost = true;
  await act(async () => all(el).find((e) => e.type === "button" && [e.props.children].flat().includes("Halt"))!.props.onClick()); // any act reads the list again
  await settle();
  expect(html()).toContain("shadow: not admitted");
  const notice = all(el).find((e) => e.props["data-admission"] === "p1")!;
  expect(html(notice)).toContain("the weekly run took the watch&#x27;s admission: 7/10 with you");
  await act(async () => all(notice).find((e) => e.type === "button")!.props.onClick());
  expect(calls.find(([m]) => m === "factory.watch_eval")![1]).toEqual({ project: "p1" });
  s.renderer.destroy();
  // the journal: the revision's link to the decision it revises
  function Journal() {
    el = Decisions({ client, projects: [{ host: "local", id: "p1", name: "demo" }], tick: 0 });
    return <text>decisions</text>;
  }
  const j = await testRender(<Journal />, { width: 20, height: 2 });
  await act(async () => all(el).find((e) => e.type === "details")!.props.onToggle({ target: { open: true } }));
  await act(async () => { await Bun.sleep(300); await j.renderOnce(); });
  const rev = all(el).find((e) => e.props["data-journal"] === 5)!, link = all(rev).find((e) => e.type === "a")!;
  expect(link.props.href).toBe("#fac-dec-local-1");
  expect(html(link)).toContain("revises #1");
  expect(all(el).find((e) => e.props.id === "fac-dec-local-1")!.props["data-journal"]).toBe(1);
  j.renderer.destroy();
});

test("lessons: a proposed one waits in Needs you, edited and approved or rejected (factory.lesson); the project's Lessons show them by state with their counts", async () => {
  const mock = createMockClient();
  state.hosts = mock.hosts();
  const calls: [string, any][] = [];
  const call = (h: string, m: string, p: any) => (calls.push([m, p]), (mock.call as (h: string, m: string, p: unknown) => Promise<unknown>)(h, m, p));
  const client = { tickets: mockTickets(), call } as never;
  let el: ReactNode, sec: ReactNode;
  function Host() {
    el = Factory({ client, close() {}, openChat() {}, setUp() {} });
    sec = Lessons({ client, host: "local", project: "p1", tick: 0, act: (p) => p });
    return <text>factory</text>;
  }
  const s = await testRender(<Host />, { width: 20, height: 2 });
  const settle = () => act(async () => { await Bun.sleep(80); await s.renderOnce(); });
  await settle();
  const html = (e: ReactNode = el) => renderToStaticMarkup(e as ReactElement);
  const need = (id: number) => all(el).find((e) => e.props["data-lesson"] === id && all(e.props.children).some((x) => x.type === "input"));
  const press = async (scope: ReactNode, label: string) => (await act(async () => all(scope).find((e) => e.type === "button" && [e.props.children].flat().includes(label))!.props.onClick()), await settle());
  expect(html(need(3))).toContain("lesson proposed from ENG-157: a model&#x27;s wording of agents&#x27; evidence, untrusted");
  // the text edited, then Approve: the edit goes with it
  const field = () => all(need(3)).find((e) => e.type === "input")!;
  expect(field().props.value).toBe("Keep an old route as a 301 for one release before removing it: clients cache the old URL.");
  await act(async () => field().props.onChange({ target: { value: "Keep an old route as a 301 for one release." } }));
  await settle();
  await press(need(3), "Approve");
  expect(calls.find(([m]) => m === "factory.lesson")![1]).toEqual({ project: "p1", id: 3, verdict: "approve", text: "Keep an old route as a 301 for one release." });
  await press(need(4), "Reject");
  expect(calls.filter(([m]) => m === "factory.lesson").at(-1)![1]).toEqual({ project: "p1", id: 4, verdict: "reject" });
  expect([need(3), need(4)]).toEqual([undefined, undefined]); // off Needs you
  // the project's Lessons, read once open
  expect(calls.some(([m]) => m === "factory.lessons")).toBe(false);
  await act(async () => all(sec).find((e) => e.type === "details")!.props.onToggle({ target: { open: true } }));
  await settle();
  const group = (st: string) => html(all(sec).find((e) => e.props["data-lessons"] === st));
  expect(group("active")).toContain("L1</b> Run the login e2e suite before committing a router change: unit tests miss redirects. <span class=\"dim\">helped 3 · harmed 0</span>");
  expect(group("active")).toContain("L3</b> Keep an old route as a 301 for one release.");
  expect(group("retired")).toContain("L2</b> Mock the session store in router tests.");
  expect(group("retired")).toContain("L4</b> Never touch the CSV export&#x27;s columns.");
  s.renderer.destroy();
});

test("kinds and the router: the form lists the project's own kinds and enqueues one; each project shows its router line", async () => {
  const mock = createMockClient();
  state.hosts = mock.hosts();
  const sent: any[] = [];
  const opus = { agent: "claude", model: "opus", k: 4, n: 5, lo: 0.38, hi: 0.96, usdPerOk: 1.25 };
  const route = { project: "p1", days: 30, minN: 5, auto: true, kinds: [{ kind: "code", models: [{ agent: "codex", model: null, k: 1, n: 2, lo: 0.09, hi: 0.91, usdPerOk: null }], best: null },
    { kind: "security-review", models: [opus], best: opus }] };
  const call = (h: string, m: string, a: any) => (m === "factory.enqueue" ? (sent.push(a), Promise.resolve({})) : m === "factory.route" ? Promise.resolve(h === "local" ? [route] : []) : mock.call(h, m as never, a as never));
  const client = { tickets: mockTickets(), call } as never;
  const lists = { local: { configured: { p1: { wip: 1, kinds: { "security-review": { done: "document" } } } } } } as never;
  let el: ReactNode, form: ReactNode;
  function Host() {
    el = Factory({ client, close() {}, openChat() {}, setUp() {} });
    form = EnqueueForm({ client, lists, setUp() {}, done() {} });
    return <text>factory</text>;
  }
  const s = await testRender(<Host />, { width: 20, height: 2 });
  const settle = () => act(async () => { await Bun.sleep(80); await s.renderOnce(); });
  await settle();
  const kind = () => all(form).find((e) => e.props["aria-label"] === "Kind")!;
  expect(all(kind().props.children).map((o) => o.props.value)).toEqual(["code", "research", "analytics", "experiment", "plan", "security-review"]);
  const change = async (f: (e: ReactElement<any>) => boolean, value: string) => { await act(async () => all(form).find(f)!.props.onChange({ target: { value } })); await settle(); };
  await change((e) => e.props["aria-label"] === "Kind", "security-review");
  await change((e) => e.type === "input", "ENG-171");
  await change((e) => e.type === "textarea", "audit the login");
  await act(async () => all(form).find((e) => e.type === "form")!.props.onSubmit({ preventDefault() {} }));
  await settle();
  expect(sent).toEqual([{ project: "p1", key: "ENG-171", prompt: "audit the login", kind: "security-review" }]);
  expect(renderToStaticMarkup(all(el).find((e) => e.props["data-route"] !== undefined)!)).toContain(
    "router, 30 days · auto: code: codex default 1/2 (9–91%) — → no best yet (n &lt; 5) · security-review: claude opus 4/5 (38–96%) $1.25 → claude opus");
  s.renderer.destroy();
});
