import { expect, test } from "bun:test";
import { testRender } from "@opentui/react/test-utils";
import { act, useState, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createMockClient, mockTickets } from "../client/mock.ts";
import { state } from "../client/store.ts";
import { EnqueueForm, Factory, type FactoryCounts } from "./factory.tsx";
import { all, html, key, mount } from "./factory-harness.tsx";

test("the line on the mock: rows by state; Drop a PR; halt all, resume each; a ticket put on the line from its key", async () => {
  const mock = createMockClient();
  state.hosts = mock.hosts();
  const client = { tickets: mockTickets(), call: mock.call } as never;
  const m = await mount(client, { extra: () => EnqueueForm({ client, pre: { host: "local", project: "p1", key: "ENG-142" }, lists: {}, setUp() {}, done() {} }) });
  expect(["ENG-160", "ENG-161", "ENG-162", "ENG-158"].map(m.stateOf)).toEqual(["pr", "waiting-human", "queued", "merged"]);
  expect(m.card("ENG-158")!.props["data-lane"]).toBe("held");
  expect(html(m.v.el)).toContain(`data-state="merged">✓ merged</span>`); // look.ts FACTORY_LOOK
  expect(html(m.v.el)).toContain("https://github.com/me/demo/pull/48");
  expect(html(m.v.el)).toContain("7d: held 1/1 [21–100%] · $1.20/kept · 1 in window"); // a sample of one: as wide as it is
  expect(m.stateOf("ENG-157")).toBe("kept");

  await m.press("Drop", m.card("ENG-160")); // a pr item: its PR taken over outside the line
  expect(m.stateOf("ENG-160")).toBeUndefined(); // dropped: off the queue, in the log
  expect(m.log()).toContain("pr → dropped");

  await m.press("Halt all");
  expect(html(m.v.el)).toContain(">halted<");
  while (m.find((e) => e.type === "button" && e.props.children === "Resume")) await m.press("Resume"); // each halted project's strip
  expect(html(m.v.el)).not.toContain(">halted<");

  // pre: the form loaded ENG-142's text for the human to read, read only, with its link; Enqueue puts it on the line
  const form = () => m.v.extra;
  expect(all(form()).some((e) => e.type === "textarea")).toBe(false);
  expect(all(form()).find((e) => e.type === "pre")!.props.children).toContain("Users who sign in from a deep link");
  expect(all(form()).find((e) => e.type === "a")!.props.href).toBe("https://linear.app/acme/issue/eng-142");
  await act(async () => all(form()).find((e) => e.type === "form")!.props.onSubmit({ preventDefault() {} }));
  await m.settle();
  const on = (await mock.call("local", "factory.list", { project: "p1" })).items.find((i) => i.key === "ENG-142");
  // a ticket with no Kind line: shown so, nothing to enqueue; another key: nothing till it is loaded
  const type = async (value: string) => { await act(async () => all(form()).find((e) => e.props["aria-label"] === "Ticket key")!.props.onChange({ target: { value } })); await m.settle(); };
  const submit = () => all(form()).find((e) => e.type === "button" && e.props.type === "submit")!.props.disabled;
  await type("ENG-137");
  expect(submit()).toBe(true);
  await m.press("Load ticket", form());
  expect([html(form()).includes("No “Kind: &lt;name&gt;” line"), submit()]).toEqual([true, true]);
  await type("ENG-151");
  await m.press("Load ticket", form());
  expect(submit()).toBe(false);
  // its host gone: the form keeps the project picked and enqueues nothing, never another project in its place
  state.hosts = state.hosts.map((h) => (h.name === "local" ? { ...h, connected: false } : h));
  await act(async () => m.v.redraw());
  await m.settle();
  expect(all(form()).find((e) => e.type === "select")!.props.value).toBe("local/p1");
  expect(submit()).toBe(true);
  expect([on?.state, on?.prompt.includes("deep link")]).toEqual(["queued", true]);
  m.done();
});

test("the queue: one row per ticket, needs you first, then running, queued, blocked, held, done; Answer opens its entry in place, answered it is gone everywhere", async () => {
  const mock = createMockClient();
  state.hosts = mock.hosts();
  const client = { tickets: mockTickets(), call: mock.call } as never;
  const counts: FactoryCounts[] = [];
  const opened: string[] = [];
  const m = await mount(client, { onCounts: (n) => counts.push(n), openTicket: (k) => opened.push(k) });
  const rows = () => all(m.v.el).filter((e) => e.type === "tr" && e.props["data-lane"]).map((e) => `${e.props["data-key"]}:${e.props["data-lane"]}`);
  expect(rows()).toEqual(["ENG-161:needs", "ENG-163:needs", "ENG-164:needs", "ENG-166:needs", "ENG-167:needs", "ENG-168:needs", "ENG-169:running", "ENG-162:queued", "FP-1:queued", "FP-2:queued", "FP-3:queued",
    "ENG-165:blocked", "ENG-160:held", "ENG-158:held", "ENG-157:done"]);
  expect(html(m.find((e) => e.props["data-week"] !== undefined)!)).toMatch(/\$\d+\.\d\d of \$20 this week/);
  expect(html(m.card("ENG-169"))).toContain("sub of ENG-150");
  // the title opens the ticket page; a proposal's, the gate
  await act(async () => all(m.card("ENG-169")).find((e) => e.type === "button")!.props.onClick());
  expect(opened).toEqual(["ENG-169"]);
  // Answer: ENG-161's Needs you entry under its row; Queue again there clears it here and in Needs you
  const before = counts.at(-1)!.needs;
  await m.press("Answer", m.card("ENG-161"));
  expect(m.find((e) => e.props["data-answer"] === "ENG-161")).toBeDefined();
  await m.press("Queue again", m.find((e) => e.props["data-answer"] === "ENG-161"));
  await act(async () => void (await Bun.sleep(3100))); // the screen's next poll
  await m.settle();
  expect(m.card("ENG-161")!.props["data-lane"]).toBe("queued");
  expect(m.find((e) => e.props["data-answer"] === "ENG-161")).toBeUndefined();
  expect(counts.at(-1)!.needs).toBe(before - 1);
  m.done();
}, 10_000);

test("Put a ticket on the line: the form under the bar, open by itself with pre, toggled by the button and G; N goes to Needs you", async () => {
  const mock = createMockClient();
  state.hosts = mock.hosts();
  const client = { tickets: mockTickets(), call: mock.call } as never;
  const counts: FactoryCounts[] = [];
  const m = await mount(client, { onCounts: (n) => counts.push(n) });
  const form = () => m.find((e) => e.type === EnqueueForm);
  expect(form()).toBeUndefined();
  await m.press("To the line…");
  expect(form()).toBeDefined();
  await key("g"), await m.settle();
  expect(form()).toBeUndefined();
  expect(counts.at(-1)).toEqual({ needs: 10, gate: 3, first: { host: "local", id: "p1" } }); // the sidebar's rows
  await key("n"), await m.settle();
  expect(m.find((e) => e.props.role === "listbox")).toBeDefined();
  m.done();
  const pre = await mount(client, { pre: { host: "local", project: "p1", key: "ENG-142" } });
  expect(pre.find((e) => e.type === EnqueueForm)!.props.pre.key).toBe("ENG-142");
  pre.done();
});

test("set up or not: a set-up line with nothing on it shows, a bare project offers its setup, none set up lists them all", async () => {
  const mock = createMockClient();
  state.hosts = mock.hosts();
  const client = { tickets: mockTickets(), call: mock.call } as never;
  const setUps: string[] = [];
  const lists = { local: await mock.call("local", "factory.list", {}), "server-1": await mock.call("server-1", "factory.list", {}) };
  const setUp = (h: string, p: string) => void setUps.push(`${h}/${p}`);
  const extra = () => EnqueueForm({ client, pre: { host: "local", project: "p4", key: "" }, lists, setUp, done() {} });
  const m = await mount(client, { setUp, extra });
  // server-1's app: set up, nothing on it; its summary under the line
  expect(html(m.v.el)).toContain("Line is empty. Put a ticket on it above.");
  expect(html(m.v.el)).toContain("wip 2 · 30 turns · $10 · codex");
  // legacy: not set up, marked in the form; Set up the line in place of Enqueue
  const form = m.v.extra;
  const opts = all(form).filter((e) => e.type === "option").map((e) => [e.props.children].flat().join(""));
  expect(opts.find((o) => o.startsWith("legacy"))).toContain("(not set up)");
  expect(opts.find((o) => o.startsWith("demo · local"))).not.toContain("(not set up)");
  const btn = all(form).find((e) => e.type === "button" && e.props.children === "Set up the line")!;
  btn.props.onClick();
  expect(setUps).toEqual(["local/p4"]);
  expect(all(form).some((e) => e.props.type === "submit")).toBe(false);

  // nothing set up: the screen says so and lists the git projects to set up
  m.done();
  for (const [h, p] of [["local", "p1"], ["server-1", "p2"]] as const) await mock.call(h, "settings.setLocal", { project: p, patch: { factory: null } });
  const none = await mount(client, { setUp, extra });
  expect(html(none.v.el)).toContain("No project runs a factory yet.");
  const ups = all(none.v.el).filter((e) => e.type === "button" && e.props.children === "Set up");
  expect(ups.length).toBe(4); // demo, legacy on local; app, demo on server-1 (notes is no git repo)
  ups[2]!.props.onClick();
  expect(setUps.at(-1)).toBe("server-1/p2");
  // the items already on the line stay on the conveyor, with their acts
  expect(none.stateOf("ENG-160")).toBe("pr");
  none.done();
});

test("an epic loads with its open tickets, each text under its row; Enqueue puts each on the line, read as its own", async () => {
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
  expect(all(form).filter((e) => e.props["data-kid"]).map((e) => e.props["data-kid"])).toEqual(["ENG-142", "ENG-151"]);
  expect(all(form).filter((e) => e.type === "pre").map((e) => e.props.children)).toEqual([expect.stringContaining("ENG-142: Fix the login redirect loop"), expect.stringContaining("ENG-151: ")]);
  expect(all(form).find((e) => e.type === "button" && e.props.type === "submit")!.props.children).toBe("Enqueue 2 tickets");
  await act(async () => all(form).find((e) => e.type === "form")!.props.onSubmit({ preventDefault() {} }));
  await settle();
  const items = (await mock.call("local", "factory.list", { project: "p1" })).items;
  expect([items.some((i) => i.key === "ENG-142" && i.prompt.includes("deep link")), items.some((i) => i.key === "ENG-151"), items.some((i) => i.key === "ENG-150"), finished]).toEqual([true, true, false, 1]);
  s.renderer.destroy();
});

test("links: an epic's tickets go on with their blockers and the epic as parent, their tickets' links; a blocked row names its open blockers in red", async () => {
  const mock = createMockClient();
  state.hosts = mock.hosts();
  const client = { tickets: mockTickets(), call: mock.call } as never;
  let el: ReactNode, form: ReactNode;
  function Host() {
    const [, bump] = useState(0);
    el = Factory({ client, go() {}, close() {}, openChat() {}, setUp() {} });
    form = EnqueueForm({ client, pre: { host: "local", project: "p1", key: "ENG-150" }, lists: {}, setUp() {}, done: () => bump((n) => n + 1) });
    return <text>form</text>;
  }
  const s = await testRender(<Host />, { width: 20, height: 2 });
  const settle = () => act(async () => { await Bun.sleep(80); await s.renderOnce(); });
  await settle();
  await act(async () => all(form).find((e) => e.type === "form")!.props.onSubmit({ preventDefault() {} }));
  await settle();
  const items = async () => (await mock.call("local", "factory.list", { project: "p1" })).items;
  expect((await items()).filter((i) => i.key === "ENG-142" || i.key === "ENG-151").map((i) => [i.key, i.blockedBy, i.parent])).toEqual([["ENG-142", [], "ENG-150"], ["ENG-151", ["ENG-142"], "ENG-150"]]);
  expect(all(form).some((e) => e.props["aria-label"] === "After")).toBe(false); // no blockers of the form's own
  await act(async () => void (await Bun.sleep(3100))); // the screen's next poll
  await settle();
  const why = (k: string) => renderToStaticMarkup(all(el).find((e) => e.props["data-key"] === k)!).match(/<span class="fac-why ([a-z]*)">([^<]*)</)!.slice(1).join(" ");
  expect(why("ENG-165")).toBe("blocked ⛔ waits on ENG-160");
  expect(why("ENG-142")).toBe(" queued · position 2"); // unblocked: behind ENG-162 alone (the gate's are not queued yet)
  expect(renderToStaticMarkup(all(el).find((e) => e.props["data-key"] === "ENG-151")!)).toContain("sub of ENG-150");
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
  expect(all(form).some((e) => e.props["data-kid"])).toBe(false);
  await act(async () => all(form).find((e) => e.type === "form")!.props.onSubmit({ preventDefault() {} }));
  await settle();
  expect(sent).toEqual([]);
  s.renderer.destroy();
});

test("the project switched while an epic's tickets go on the line: one skipped does not bring its row back under the new project", async () => {
  const mock = createMockClient();
  state.hosts = mock.hosts();
  let release = () => {};
  const held = new Promise<void>((r) => (release = r));
  const sent: string[] = [];
  const call = async (h: string, m: string, a: any) => {
    if (m !== "factory.enqueue") return mock.call(h, m as never, a as never);
    sent.push(`${h}/${a.project}/${a.key}`);
    await held;
    return { items: [], skipped: [{ key: "ENG-151", reason: "ENG-151 is already on the line (queued)" }] };
  };
  const client = { tickets: mockTickets(), call } as never;
  let form: ReactNode;
  function Host() {
    form = EnqueueForm({ client, pre: { host: "local", project: "p1", key: "ENG-150" }, lists: {}, setUp() {}, done() {} });
    return <text>form</text>;
  }
  const s = await testRender(<Host />, { width: 20, height: 2 });
  const settle = () => act(async () => { await Bun.sleep(80); await s.renderOnce(); });
  const kidsBtn = () => all(form).find((e) => e.type === "button" && String([e.props.children].flat().join("")).startsWith("Enqueue 2"));
  await settle();
  expect(kidsBtn()).toBeDefined();
  await act(async () => void all(form).find((e) => e.type === "form")!.props.onSubmit({ preventDefault() {} }));
  await act(async () => all(form).find((e) => e.type === "select")!.props.onChange({ target: { value: "server-1/p2" } }));
  release();
  await settle();
  expect(all(form).some((e) => e.props["data-kid"])).toBe(false);
  expect(kidsBtn()).toBeUndefined();
  expect(sent).toEqual(["local/p1/ENG-150"]); // one call: hostd puts each child on
  s.renderer.destroy();
});

test("the outcomes line: no kept yet, no dollars per kept (never $0.00)", async () => {
  const mock = createMockClient();
  state.hosts = mock.hosts();
  const call = (h: string, m: string, a: any) => (m === "factory.metrics"
    ? Promise.resolve([{ project: "p1", days: 7, closed: { kept: 0, escaped: 1, closed: 0, dropped: 0 }, held: { k: 0, n: 1, lo: 0, hi: 0.79 }, usdPerKept: null, fpy: { k: 0, n: 1 }, limited: { k: 0, n: 1 }, humanMin: 0, inWindow: 0 }])
    : mock.call(h, m as never, a as never));
  const m = await mount({ tickets: mockTickets(), call } as never);
  expect(html(m.v.el)).toContain("7d: held 0/1 [0–79%] · —/kept · 0 in window");
  m.done();
});

test("kinds and the router: the form has no kind of its own (the ticket's Kind line); each project shows its router line", async () => {
  const mock = createMockClient();
  state.hosts = mock.hosts();
  const sent: any[] = [];
  const opus = { agent: "claude", model: "opus", k: 4, n: 5, lo: 0.38, hi: 0.96, usdPerOk: 1.25 };
  const route = { project: "p1", days: 30, minN: 5, auto: true, kinds: [{ kind: "code", models: [{ agent: "codex", model: null, k: 1, n: 2, lo: 0.09, hi: 0.91, usdPerOk: null }], best: null },
    { kind: "security-review", models: [opus], best: opus }] };
  const call = (h: string, m: string, a: any) => (m === "factory.enqueue" ? (sent.push(a), Promise.resolve({ items: [], skipped: [] })) : m === "factory.route" ? Promise.resolve(h === "local" ? [route] : []) : mock.call(h, m as never, a as never));
  const client = { tickets: mockTickets(), call } as never;
  const lists = { local: { configured: { p1: { wip: 1, kinds: { "security-review": { done: "document" } } } } } } as never;
  const m = await mount(client, { extra: () => EnqueueForm({ client, lists, setUp() {}, done() {} }) });
  const form = () => m.v.extra;
  expect(all(form()).some((e) => e.props["aria-label"] === "Kind")).toBe(false);
  const change = async (f: (e: ReactElement<any>) => boolean, value: string) => { await act(async () => all(form()).find(f)!.props.onChange({ target: { value } })); await m.settle(); };
  await change((e) => e.props["aria-label"] === "Ticket key", "ENG-142");
  await change((e) => e.props["aria-label"] === "Builder model", "opus");
  await m.press("Load ticket", form());
  await act(async () => all(form()).find((e) => e.type === "form")!.props.onSubmit({ preventDefault() {} }));
  await m.settle();
  expect(sent).toEqual([{ project: "p1", key: "ENG-142", model: "opus" }]); // the factory's how: the human's model, never the ticket's
  expect(html(m.find((e) => e.props["data-route"] !== undefined)!)).toContain(
    "router, 30 days · auto: code: codex default 1/2 (9–91%) — → no best yet (n &lt; 5) · security-review: claude opus 4/5 (38–96%) $1.25 → claude opus");
  m.done();
});

test("an inspecting item shows its latest verdict: the score, its inspector, each criterion with its evidence; To PR overrides it", async () => {
  const mock = createMockClient();
  state.hosts = mock.hosts();
  const client = { tickets: mockTickets(), call: mock.call } as never;
  const m = await mount(client);
  expect(m.stateOf("ENG-169")).toBe("inspecting");
  expect(m.card("ENG-169")!.props["data-lane"]).toBe("running");
  expect(html(m.card("ENG-169"))).toContain('data-pips="dddc----"'); // its second inspection under way

  await m.view("needs");
  await m.pick("need:ENG-161");
  const h = html(m.v.el);
  expect(h).toContain("verdict 4/5");
  expect(h).toMatch(/inspector codex \S/);
  expect(h).toContain('<li data-pass="false"><b class="err">✗</b> the export runs under 1 s for 10k rows<pre>timed 1.8 s on the fixture</pre></li>');
  expect(h).toContain("<b class=\"ok\">✓</b> the export writes the v1 CSV columns<pre>bun test src/export.test.ts: 12 pass</pre>");
  expect(h).toContain("Fine apart from the export&#x27;s speed.");

  await m.view("needs");
  await m.pick("need:ENG-161");
  expect(html(m.v.el)).toContain('<details class="fac-verdict" data-verdict="4/5" data-pass="false" open=""><summary>'); // open in its detail
  await m.press("To PR");
  expect((await mock.call("local", "factory.list", { project: "p1" })).items.find((i) => i.key === "ENG-161")?.state).toBe("pr");
  m.done();
});
