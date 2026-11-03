import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import type { AdapterEvent, SessionEvent } from "../protocol.ts";
import { recordedEdits } from "../adapters/recorded-edits.ts";
import { stepOf } from "../client/steps.ts";
import { Chat, FileDiffs } from "./chat.tsx";

const evs = (es: AdapterEvent[]) => [{ type: "user", text: "go" }, { type: "turn_start", turn: 1 }, ...es, { type: "turn_end", turn: 1 }]
  .map((e, i) => ({ ...e, session: "s", seq: i + 1, ts: 1000 * (i + 1) }) as SessionEvent);
const html = (events: SessionEvent[]) => renderToString(createElement(Chat, {
  k: "h/s", agent: "claude", status: "idle", ws: "w", dir: "/w", approve: () => {}, changes: () => {}, link: () => ({ title: "" }), image: () => new Promise<never>(() => {}), events,
}));
// One edit call with its result: its row (closed), and what it shows open (its change, file by file).
const edit = (es: AdapterEvent[], path: string) => {
  const c = es.find((e) => e.type === "tool_call" && e.kind === "edit" && e.locations?.[0]?.path === path) as Extract<SessionEvent, { type: "tool_call" }>;
  const r = es.find((e) => e.type === "tool_result" && e.id === c.id) as Extract<SessionEvent, { type: "tool_result" }>;
  return { row: html(evs([c, r])), body: renderToString(createElement(FileDiffs, { ch: stepOf(c, r).change! })).replaceAll("<!-- -->", "") };
};

test("every agent's recorded edit: its row names the file at its line with the counts; open, the diff's lines", async () => {
  const all = await recordedEdits();
  for (const agent of ["claude", "opencode", "antigravity"] as const) {
    const a = edit(all[agent], "/tmp/proj/a.txt"), b = edit(all[agent], "/tmp/proj/b.txt");
    expect(a.row, agent).toContain('<span class="sum">/tmp/proj/a.txt:3</span>');
    expect(a.row, agent).toMatch(/<span class="add">\+<!-- -->1<\/span> <span class="del">−<!-- -->1<\/span>/);
    expect(a.body, agent).toContain('<div class="del">3 - three</div>');
    expect(a.body, agent).toContain('<div class="add">3 + THREE</div>');
    expect(b.row, agent).toContain('<span class="sum">/tmp/proj/b.txt:1</span>');
    expect(b.body, agent).toContain('<div class="add">2 + world</div>');
  }
  // codex: one call over three files, each under its own path:line
  const cx = edit(all.codex, "/tmp/proj/a.txt");
  expect(cx.row).toContain('<span class="sum">/tmp/proj/a.txt:3, /tmp/proj/b.txt:1, /tmp/proj/c.txt:1</span>');
  expect(cx.body.match(/class="ask-path mono small">[^<]+/g)?.map((m) => m.replace(/.*>/, ""))).toEqual(["/tmp/proj/a.txt:3", "/tmp/proj/b.txt:1", "/tmp/proj/c.txt:1"]);
  expect(cx.body).toContain('<div class="add">3 + THREE</div>');
  expect(cx.body).toContain('<div class="del">1 - gone</div>');
});
