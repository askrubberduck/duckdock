import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import type { AdapterEvent, FileDiff, SessionEvent } from "../protocol.ts";
import { capDiff } from "../diff.ts";
import { recordedEdits } from "../adapters/recorded-edits.ts";
import { stepOf } from "../client/steps.ts";
import { Chat, FileDiffs } from "./chat.tsx";

// One edit call over files whose diff an adapter capped (capDiff), as codex would send it.
const mapCodexLike = (files: FileDiff[]): AdapterEvent[] => [
  {
    type: "tool_call",
    id: "c",
    name: "Edit",
    input: {},
    kind: "edit",
    locations: files.map((f) => ({ path: f.path })),
  },
  { type: "tool_result", id: "c", output: "", isError: false, ...capDiff(files) },
];
const evs = (es: AdapterEvent[]) =>
  [{ type: "user", text: "go" }, { type: "turn_start", turn: 1 }, ...es, { type: "turn_end", turn: 1 }].map(
    (e, i) => ({ ...e, session: "s", seq: i + 1, ts: 1000 * (i + 1) }) as SessionEvent,
  );
const html = (events: SessionEvent[]) =>
  renderToString(
    createElement(Chat, {
      k: "h/s",
      agent: "claude",
      status: "idle",
      ws: "w",
      dir: "/w",
      approve: () => {},
      changes: () => {},
      link: () => ({ title: "" }),
      image: () => new Promise<never>(() => {}),
      events,
    }),
  );
// One edit call with its result: its row (closed), and what it shows open (its change, file by file).
const edit = (es: AdapterEvent[], path: string) => {
  const c = es.find((e) => e.type === "tool_call" && e.kind === "edit" && e.locations?.[0]?.path === path) as Extract<
    SessionEvent,
    { type: "tool_call" }
  >;
  const r = es.find((e) => e.type === "tool_result" && e.id === c.id) as Extract<SessionEvent, { type: "tool_result" }>;
  return {
    row: html(evs([c, r])),
    body: renderToString(createElement(FileDiffs, { ch: stepOf(c, r).change! })).replaceAll("<!-- -->", ""),
  };
};

test("every agent's recorded edit: its row names the file at its line with the counts; open, the diff's lines", async () => {
  const all = await recordedEdits();
  for (const agent of ["claude", "opencode"] as const) {
    const a = edit(all[agent], "/tmp/proj/a.txt"),
      b = edit(all[agent], "/tmp/proj/b.txt");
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
  expect(cx.body.match(/class="ask-path mono small">[^<]+/g)?.map((m) => m.replace(/.*>/, ""))).toEqual([
    "/tmp/proj/a.txt:3",
    "/tmp/proj/b.txt:1",
    "/tmp/proj/c.txt:1",
  ]);
  expect(cx.body).toContain('<div class="add">3 + THREE</div>');
  expect(cx.body).toContain('<div class="del">1 - gone</div>');
  // antigravity reports no diff: its row names the file alone, its output open
  const agy = html(evs(all.antigravity.slice(0, 2)));
  expect(agy).toContain('<span class="sum">/tmp/proj/a.txt</span>');
  expect(agy).not.toContain('class="stat"');
});

test("a diff cut short across files: each cut file says so, a file with none of its lines shown is no empty change", () => {
  const diff = [
    { path: "a", hunks: [{ oldStart: 1, newStart: 1, lines: ["-x", "+y"] }] },
    { path: "b", hunks: [{ oldStart: 1, newStart: 1, lines: Array(500).fill("+z") }] },
  ];
  const r = mapCodexLike(diff);
  const row = html(evs(r));
  expect(row).toMatch(/<span class="add">\+<!-- -->501<\/span> <span class="del">−<!-- -->1<\/span>/); // the whole totals
  const body = edit(r, "a").body;
  expect(body).toMatch(
    /class="ask-path mono small">a:1<\/div><pre class="log diff"><div class="del">1 - x<\/div><div class="add">1 \+ y<\/div><\/pre>/,
  ); // a whole, no note
  expect(body).toMatch(
    /class="ask-path mono small">b<\/div><pre class="log diff"><div class="faint">… diff cut short<\/div><\/pre>/,
  );
});
