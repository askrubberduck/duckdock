// The desktop's layout (DD-70), measured as phone-layout.test does: the ticket page, the Work board and the factory's
// views at 1280 and 1440 px, with the fixtures that would widen a column (layout-harness.ts stretch). Nothing scrolls
// sideways, the page or a pane; the ticket page's columns stay apart, each inside its track.
import { afterAll, expect, test } from "bun:test";
import { createMockClient, mockTickets } from "../client/mock.ts";
import { state } from "../client/store.ts";
import { mount } from "./factory-harness.tsx";
import { Decisions } from "./factory.tsx";
import { inside, layout, overlap, stretch, stretchView, tracks } from "./layout-harness.ts";
import { board, host, html, width } from "./phone-harness.tsx";

afterAll(() => width(1280));

const PANES = [".wi-scroll", ".work", ".fac-body", ".fac-ilist", ".fac-det", ".fac-gl", ".fac-gr"];
const SELECTORS = [".wi-grid", ".wi-grid > *", ".wi-grid .sub", ".lane .ev", ".lane .ev .tm", "[data-station=ws] .tm", ".wi-grid .md-code pre", ".fac-q", ".fac-jr", ...PANES];

test("the ticket page, the board and the factory at 1280 and 1440: long titles, branches and code widen no column", async () => {
  width(1280);
  const mock = createMockClient();
  state.hosts = stretch(mock.hosts());
  const tickets = { ...mockTickets(), view: async (k: string) => stretchView(await mockTickets().view(k)) };
  const client = { tickets, call: async (h: string, m: string, p: object) => stretch(await mock.call(h as never, m as never, p as never)) } as never;

  const w = await board(undefined, true), work = html(w.el());
  w.done();
  const it = await board("ENG-142", true), ticket = html(it.el());
  it.done();
  const f = await mount(client), line = html(f.v.el);
  await f.view("needs");
  const needs = html(f.v.el);
  await f.view("gate");
  const gate = html(f.v.el);
  f.done();
  const j = await host(() => Decisions({ client, projects: [{ host: "local", id: "p1", name: "demo" }], tick: 0 }));
  for (let i = 0; i < 60 && !j.find((e) => e.props["data-journal"]).length; i++) await j.settle();
  const decisions = `<section class="work factory">${html(j.el())}</section>`;
  j.done();

  const screens = { work, ticket, line, needs, gate, decisions };
  const L = await layout(Object.fromEntries([1280, 1440].flatMap((px) => Object.entries(screens).map(([k, s]) =>
    [`${k}@${px}`, `<div class="app on-work"><aside class="side"></aside><main class="main"></main>${s}</div>`]))), SELECTORS);
  const b = (k: string, sel: string) => L[k]!.boxes[sel]!.filter((x) => x.display !== "none");

  for (const px of [1280, 1440]) {
    const T = `ticket@${px}`;
    // what the checks measure is there: two columns, the long subtask, the branch's timestamp, the code block
    expect([T, b(T, ".wi-grid")[0]!.cols.split(" ").length, b(T, ".wi-grid .sub").length > 0, b(T, "[data-station=ws] .tm").length > 0, b(T, ".wi-grid .md-code pre").length]).toEqual([T, 2, true, true, 1]);
    for (const k of Object.keys(screens).map((x) => `${x}@${px}`)) {
      expect([k, L[k]!.iw, L[k]!.sw]).toEqual([k, px, px]);
      for (const sel of PANES) for (const x of b(k, sel)) expect([k, sel, x.sw <= x.cw]).toEqual([k, sel, true]);
    }
    const grid = b(T, ".wi-grid")[0]!, kids = b(T, ".wi-grid > *"), ts = tracks(grid);
    for (const [i, x] of kids.entries()) {
      expect([T, i, ts.some((t) => inside(x, t))]).toEqual([T, i, true]);
      for (const y of kids.slice(i + 1)) expect([T, i, overlap(x, y)]).toEqual([T, i, false]);
    }
    // the content stays in its column: subtasks, rail rows and their timestamps, the code block (which scrolls)
    for (const sel of [".wi-grid .sub", ".lane .ev", ".lane .ev .tm", ".wi-grid .md-code pre"])
      for (const x of b(T, sel)) expect([T, sel, kids.some((c) => inside(x, [c.x, c.x + c.w]))]).toEqual([T, sel, true]);
    // the branch's station: its name ellipsized, its timestamp shown
    expect([T, b(T, "[data-station=ws] .tm").map((x) => x.w > 0)]).toEqual([T, [true]]);
    expect(b(T, ".wi-grid .md-code pre")[0]!.sw).toBeGreaterThan(b(T, ".wi-grid .md-code pre")[0]!.cw);
  }
}, 30_000);
