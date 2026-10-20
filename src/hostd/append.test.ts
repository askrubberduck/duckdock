import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { askInput } from "../adapters/opencode.ts";
import type { AdapterStart, SessionEvent } from "../protocol.ts";
import { openDb } from "./db.ts";
import { createSessions } from "./sessions.ts";
import { createSettings } from "./settings.ts";

// What an agent's events become in hostd: a chat whose adapter is the test, its emit and cutAt at hand.
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
async function chat(secrets: Record<string, string>) {
  const home = mkdtempSync(join(tmpdir(), "dd-append-")), dir = mkdtempSync(join(tmpdir(), "dd-append-ws-"));
  dirs.push(home, dir);
  const db = openDb(home), live: SessionEvent[] = [];
  const settings = createSettings(db, home, () => {});
  for (const [name, value] of Object.entries(secrets)) settings.secretSet({ name, value });
  db.insertProject({ id: "p", path: dir, name: "p", git: false, createdAt: Date.now() });
  db.insertWorkspace({ id: "w", projectId: "p", repoPath: dir, dir, mode: "folder", name: "w", branch: null, baseSha: null }, false);
  let opts!: AdapterStart;
  const sessions = createSessions(db, home, () => async (o) => ((opts = o), { send() {}, stop: async () => {} }) as any, (e) => live.push(e), () => {}, settings, {} as any, {} as any);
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

test("an approval's input is redacted once: hostd's placeholders are never matched again", async () => {
  const c = await chat({ K: "abcdefghij\ncret\nsecr" }); // its lines "cret" and "secr" are in "${secret:K:1}"
  try {
    // the cut hook hostd hands adapters, as opencode's adapter uses it (an earlier one redacted there: the second pass)
    const hook = c.opts as { cutAt?: unknown; redact?: unknown };
    c.opts.emit({ type: "approval_request", id: "a", tool: "write", ...askInput([], { content: "abcdefghij" }, (hook.cutAt ?? hook.redact) as never) });
    const e = c.events().stored.at(-1) as any;
    expect(e.input.metadata.content).toBe("${secret:K:1}");
  } finally {
    await c.close();
  }
});

test("a 16 MiB tool output is redacted only as far as it is kept, in bounded memory", async () => {
  const c = await chat({ K: "01234567" });
  const redact = c.settings.redact, longest: number[] = [];
  const size = (v: unknown): number => (typeof v === "string" ? v.length : v && typeof v === "object" ? Math.max(0, ...Object.values(v).map(size)) : 0);
  c.settings.redact = (v, x) => (longest.push(size(v)), redact(v, x));
  try {
    const raw = "01234567".repeat((16 << 20) / 8); // all secret
    const rss = process.memoryUsage().rss;
    c.opts.emit({ type: "tool_result", id: "huge", output: raw, isError: false });
    const grew = (process.memoryUsage().rss - rss) / (1 << 20);
    const e = c.events().stored.at(-1) as any;
    expect([e.output.length, e.output.includes("0123"), e.output.endsWith("…")]).toEqual([4001, false, true]);
    expect(Math.max(...longest)).toBeLessThan(8192); // TEXT_CAP and a few secrets' lengths, never the 16 MiB
    expect(grew).toBeLessThan(64); // was 338 MiB redacting it all
  } finally {
    await c.close();
  }
});
