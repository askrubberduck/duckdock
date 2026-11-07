// The desktop's layout (DD-70), measured as phone-layout.test measures the phone: the ticket page, the Work board and the
// Factory's views at 1280 and 1440 px, with the long fixtures (a 200-char unbreakable title, a 120-char branch, a wide
// code block). Nothing scrolls sideways; the ticket page's columns neither overlap nor leave their tracks.
import { afterAll, expect, test } from "bun:test";
import { mount } from "./factory-harness.tsx";
import { Decisions } from "./factory.tsx";
import { setLinks } from "./models.tsx";
import { board, host, html, layout, misfits, mockClient, width } from "./phone-harness.tsx";

afterAll(() => (width(1280), setLinks({ labs: [] })));
const shell = (over: string) =>
  `<div class="app on-work"><aside class="side"></aside><main class="main"></main>${over}</div>`;

test("the ticket page, the board and the factory at 1280 and 1440 px: long text stays in its column", async () => {
  setLinks({ labs: ["factory"] }); // the ticket page's rail reads the line: its runs, their times
  const screens: Record<string, string> = {};
  for (const long of [false, true]) {
    const s = long ? "Long" : "";
    // ENG-142's workspace on the rail, ENG-163's run with its times, ENG-150's subtasks
    for (const [k, key] of [
      ["ticket", "ENG-142"],
      ["run", "ENG-163"],
      ["epic", "ENG-150"],
    ]) {
      const it = await board(key, {}, long);
      for (let i = 0; i < 3; i++) await it.settle(); // the line's list
      screens[`${k}${s}`] = shell(html(it.el()));
      it.done();
    }
    const w = await board(undefined, {}, long);
    screens[`work${s}`] = shell(html(w.el()));
    w.done();
    const c = mockClient(long),
      client = { tickets: c.tickets, call: c.call } as never;
    const f = await mount(client);
    screens[`line${s}`] = shell(html(f.v.el));
    for (const v of ["needs", "gate"] as const) (await f.view(v), (screens[`${v}${s}`] = shell(html(f.v.el))));
    f.done();
    const j = await host(() => Decisions({ client, projects: [{ host: "local", id: "p1", name: "demo" }], tick: 0 }));
    for (let i = 0; i < 60 && !j.find((e) => e.props["data-journal"]).length; i++) await j.settle();
    screens[`decisions${s}`] = shell(`<section class="work factory">${html(j.el())}</section>`);
    j.done();
  }
  for (const w of [1280, 1440]) {
    const L = await layout([".wi-grid", ".wi-grid > *", ".lane .ev b", ".lane .ev .tm", ".work .sub .t"], screens, {
      w,
      h: 900,
      phone: false,
    });
    const inRail = (k: string, sel: string) => {
      const rail = L[k]!.boxes[".wi-grid > *"]!.find((x) => x.x > w / 3)!; // the right column
      return L[k]!.boxes[sel]!.filter((t) => t.w > 0).map((t) => t.x >= rail.x - 1 && t.x + t.w <= rail.x + rail.w + 1);
    };
    // the ticket page side by side; the rail's long branch cut short inside it, a run's times shown; the subtasks cut short
    for (const k of ["ticket", "ticketLong", "runLong", "epicLong"])
      expect([k, L[k]!.boxes[".wi-grid"]![0]!.cols.split(" ").length]).toEqual([k, 2]);
    expect(inRail("ticketLong", ".lane .ev b")).toContain(true);
    expect(inRail("ticketLong", ".lane .ev b")).not.toContain(false);
    expect(L.ticketLong!.boxes[".lane .ev b"]!.some((b) => b.sw > b.cw)).toBe(true); // ellipsized
    for (const k of ["run", "runLong"])
      expect([k, inRail(k, ".lane .ev .tm").length > 0, inRail(k, ".lane .ev .tm").every(Boolean)]).toEqual([
        k,
        true,
        true,
      ]);
    expect(L.epicLong!.boxes[".work .sub .t"]!.filter((t) => t.sw > t.cw).length).toBeGreaterThan(0);
    expect([w, Object.entries(L).flatMap(([k, f]) => misfits(k, f))]).toEqual([w, []]);
  }
}, 60_000);
