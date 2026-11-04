import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ASK_CAP, askNote, type AdapterStart, type SessionEvent } from "../protocol.ts";
import { openDb } from "./db.ts";
import { createSessions } from "./sessions.ts";
import { createSettings } from "./settings.ts";

// What an agent's events become in hostd: a chat whose adapter is the test, its emit at hand.
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
async function chat(secrets: Record<string, string>) {
  const home = mkdtempSync(join(tmpdir(), "dd-append-")), dir = mkdtempSync(join(tmpdir(), "dd-append-ws-"));
  dirs.push(home, dir);
  const db = openDb(home), live: SessionEvent[] = [];
  const settings = createSettings(db, home, () => {});
  for (const [name, value] of Object.entries(secrets)) settings.secretSet({ name, value });
  db.insertProject({ id: "p", path: dir, name: "p", git: false, createdAt: Date.now() });
  db.insertWorkspace({ id: "w", projectId: "p", repoPath: dir, dir, mode: "folder", name: "w", branch: null, baseBranch: null }, false);
  let opts!: AdapterStart;
  const sessions = createSessions(db, home, () => async (o) => ((opts = o), { send() {}, stop: async () => {} }) as any, (e) => live.push(e), () => {}, settings, { withRuns: (w: unknown) => w } as any, {} as any);
  const s = await sessions.create({ workspace: "w", agent: "opencode", permission: "ask" });
  await sessions.send({ session: s.id, text: "go" });
  const events = () => ({ stored: db.events(s.id, 0), read: sessions.events({ session: s.id, since: 0 }) as SessionEvent[], live });
  return { opts, settings, events, close: async () => (await sessions.stopAll(), db.close()) };
}

test("a multi-line secret's line as a tool or approval input key is redacted; the protocol's own keys never are", async () => {
  const line = "PRIVATE-LINE-0123456789";
  const c = await chat({ PEM: `header-value\n${line}\nfooter-value`, T: "aaaa\ntype\nbbbb" }); // T's line "type" is a key too
  try {
    c.opts.emit({ type: "tool_call", id: "c", name: "MCP", input: { records: [{ [line]: "safe" }], type: "x" } });
    c.opts.emit({ type: "approval_request", id: "a", tool: "MCP", input: { [line]: "safe" } });
    for (const [where, es] of Object.entries(c.events())) {
      expect([where, JSON.stringify(es).includes(line)]).toEqual([where, false]);
      const call = es.find((e) => e.type === "tool_call")!, ask = es.find((e) => e.type === "approval_request")!;
      expect(Object.keys(call).sort()).toEqual(["id", "input", "name", "seq", "session", "ts", "type"]);
      expect(Object.keys(ask).sort()).toEqual(["id", "input", "seq", "session", "tool", "ts", "type"]);
      expect(call.input).toEqual({ records: [{ "${secret:PEM:2}": "safe" }], "${secret:T:2}": "x" });
    }
  } finally {
    await c.close();
  }
});

test("a subagent's progress report is redacted like every event: stored, read back and sent live", async () => {
  const c = await chat({ TOKEN: "sk-progress-0123456789" });
  try {
    c.opts.emit({ type: "progress", text: "curl -H sk-progress-0123456789", tools: 2, parent: "toolu_a" });
    for (const [where, es] of Object.entries(c.events())) expect([where, (es.at(-1) as any).text]).toEqual([where, "curl -H ${secret:TOKEN}"]);
  } finally {
    await c.close();
  }
});

test("an approval's input is redacted once: hostd's placeholders are never matched again", async () => {
  const c = await chat({ K: "abcdefghij\ncret\nsecr" }); // its lines "cret" and "secr" are in "${secret:K:1}"
  try {
    c.opts.emit({ type: "approval_request", id: "a", tool: "write", input: { patterns: [], metadata: { content: "abcdefghij" } } });
    expect((c.events().stored.at(-1) as any).input.metadata.content).toBe("${secret:K:1}");
  } finally {
    await c.close();
  }
});

test("an approval's input is fitted to ASK_CAP once redacted: 300 of them fit one answer, whatever a secret grows to", async () => {
  const c = await chat({ TOKEN: "abcdefgh" }); // 8 characters whose placeholder takes 15
  try {
    const raw = "abcdefgh".repeat(ASK_CAP / 8); // ASK_CAP raw, 93,750 redacted
    c.opts.emit({ type: "approval_request", id: "a", tool: "write", input: { patterns: [], metadata: { content: raw } } });
    const e = c.events().stored.at(-1) as any, content: string = e.input.metadata.content;
    expect(content.length).toBe(ASK_CAP + 2 + askNote(e.hidden).length);
    expect(e.hidden).toBe((ASK_CAP / 8) * 15 - ASK_CAP);
    expect(JSON.stringify({ id: 1, result: Array(300).fill(e) }).length).toBeLessThan(16 << 20);
  } finally {
    await c.close();
  }
});

test("an approval's input cut anywhere around ASK_CAP shows no part of a secret: redacted first", async () => {
  const K = "Zq7w-0123456789-mnbvcxlkjh";
  const c = await chat({ K, P: K.slice(1, 9) }); // P: a piece of K
  const leak = (x: string) => Array.from({ length: K.length - 5 }, (_, i) => K.slice(i, i + 6)).find((f) => x.includes(f)) ?? null;
  try {
    for (let d = -K.length - 2; d <= 2; d++) { // K ends d characters after ASK_CAP raw
      c.opts.emit({ type: "approval_request", id: `a${d}`, tool: "write", input: { patterns: [], metadata: { diff: `${"x".repeat(ASK_CAP - K.length + d)}${K} after` } } });
      expect([d, leak(JSON.stringify(c.events().stored.at(-1)))]).toEqual([d, null]);
    }
  } finally {
    await c.close();
  }
});

test("a 16 MiB tool output is redacted only as far as it is kept, in bounded memory", async () => {
  const c = await chat({ K: "01234567" });
  try {
    const raw = "01234567".repeat((16 << 20) / 8); // all secret
    const rss = process.memoryUsage().rss, t = process.threadCpuUsage(); // CPU, not the wall: under load the wall counts the waits for a core
    c.opts.emit({ type: "tool_result", id: "huge", output: raw, isError: false });
    const cpu = process.threadCpuUsage(t), ms = (cpu.user + cpu.system) / 1000, grew = (process.memoryUsage().rss - rss) / (1 << 20);
    const e = c.events().stored.at(-1) as any;
    expect([e.output.length, e.output.includes("0123"), e.output.endsWith("…")]).toEqual([4001, false, true]);
    expect(grew).toBeLessThan(64); // was 338 MiB redacting it all
    expect(ms).toBeLessThan(150); // was 174 ms
  } finally {
    await c.close();
  }
});
