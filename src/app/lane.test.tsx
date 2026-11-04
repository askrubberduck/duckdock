import { expect, test } from "bun:test";
import { testRender } from "@opentui/react/test-utils";
import { act, type ReactNode } from "react";
import { createMockClient, mockTickets } from "../client/mock.ts";
import { needOf } from "../client/ticket-lane.ts";
import { state } from "../client/store.ts";
import type { FactoryItem, FactoryReview, Session } from "../protocol.ts";
import { all, html } from "./factory-harness.tsx";
import { EventCard, laneFeed, LanePin, NeedCard, TaskCard, useLane, type Lane } from "./lane.tsx";

// useLane in OpenTUI's test renderer (as factory-harness), the lane read without a DOM.
async function mount(client: never, s: Session) {
  const v: { lane: Lane | null; need: ReactNode } = { lane: null, need: null };
  function Host() {
    v.lane = useLane(client, "local", s, { tracker: false });
    v.need = v.lane && NeedCard({ lane: v.lane }); // its hooks are Host's
    return <text>lane</text>;
  }
  const r = await testRender(<Host />, { width: 20, height: 2 });
  const settle = () => act(async () => { await Bun.sleep(80); await r.renderOnce(); });
  await settle();
  return { v, settle, done: () => r.renderer.destroy() };
}

test("a ticket's chat shows the pin and the task card first; a chat without a ticket shows none", async () => {
  const mock = createMockClient();
  state.hosts = mock.hosts();
  const client = { tickets: mockTickets(), call: mock.call } as never;
  const local = state.hosts.find((h) => h.name === "local")!, chat = (id: string) => local.sessions.find((s) => s.id === id)!;
  const m = await mount(client, chat("f00e")); // ENG-166's builder (mock)
  const pin = html(<LanePin pin={m.v.lane!.pin} open={() => {}} />);
  expect(pin).toContain('data-ticket="ENG-166"');
  expect(pin).toContain("needs you: a question to you");
  const feed = laneFeed(m.v.lane!, []);
  expect(all(feed.head).some((e) => e.type === TaskCard)).toBe(true);
  m.done();
  const none = await mount(client, chat("b004")); // no branch
  expect(none.v.lane).toBeNull();
  none.done();
});

test("answering needs-you from the chat's card clears it in the chat and in the Factory's queue", async () => {
  const mock = createMockClient();
  state.hosts = mock.hosts();
  const sent: unknown[] = [];
  const call = (h: string, m: string, p: any) => (m !== "factory.list" && sent.push([m, p]), (mock.call as (h: string, m: string, p: unknown) => Promise<unknown>)(h, m, p));
  const client = { tickets: mockTickets(), call } as never;
  const s = state.hosts.find((h) => h.name === "local")!.sessions.find((x) => x.id === "f00e")!;
  const m = await mount(client, s);
  expect(m.v.lane!.pin.need?.k).toBe("answer");
  const field = all(m.v.need).find((e) => e.type === "input")!;
  await act(async () => field.props.onChange({ target: { value: "Drop legacy_id." } }));
  await m.settle();
  await act(async () => all(m.v.need).find((e) => e.type === "button" && e.props.children === "Answer")!.props.onClick());
  await m.settle();
  expect(sent).toEqual([["factory.answer", { project: "p1", key: "ENG-166", text: "Drop legacy_id." }]]);
  expect(m.v.lane!.pin.need).toBeNull(); // re-read after the answer: the pin's banner is gone
  expect(m.v.need).toBeNull();
  // the Factory's Needs you lists by the same needOf, from the same hostd
  const list = await mock.call("local", "factory.list", {}) as { items: FactoryItem[] };
  expect(list.items.filter((i) => needOf(i)).map((i) => i.key)).not.toContain("ENG-166");
  m.done();
});

test("a review round card lists its findings with file:line and status, and links the reviewer's conversation", async () => {
  const mock = createMockClient();
  const [r1, r2] = await mock.call("local", "factory.reviews", { project: "p1", key: "ENG-160" }) as FactoryReview[];
  const h = html(<EventCard c={{ k: "review", ts: r1!.ts, r: r1! }} />); // an open finding: opened
  expect(h).toContain("Review r1");
  expect(h).toContain("codex-reviewer");
  expect(h).toContain("CHANGES");
  expect(h).toMatch(/fixed<\/span><span class="what">legacy_id is dropped from the header<\/span><span class="loc mono">src\/export.ts:41/);
  expect(h).toMatch(/open<\/span><span class="what">no test covers 10k rows<\/span><span class="loc mono">src\/export.test.ts:12/);
  expect(h).toContain('href="https://github.com/me/demo/pull/48#pullrequestreview-1"');
  const h2 = html(<EventCard c={{ k: "review", ts: r2!.ts, r: r2! }} />); // all clear: one line
  expect(h2).toContain("changed since r1: 2 files");
  expect(h2).toContain("APPROVE");
  expect(h2).not.toContain('class="eb"');
});
