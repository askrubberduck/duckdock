import { expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { Database } from "bun:sqlite";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import type { AdapterEvent, ApprovalDecision } from "../protocol.ts";
import { opencode } from "./opencode.ts";
import { until } from "../test-hostd.ts";

// The adapter against a real opencode v2 serve and its free model (no credentials): opt in with OPENCODE_REAL=1
// where an opencode v2 is on PATH (run in a container: it reaches opencode.ai's free inference).
const opted = process.env.OPENCODE_REAL === "1"; // checked first: no opencode is run otherwise
const version = (() => {
  if (!opted) return "";
  try {
    return Bun.spawnSync(["opencode", "--version"], { env: process.env }).stdout.toString().trim();
  } catch {
    return "";
  }
})();
const real = opted && /^(opencode )?v?2\./.test(version);
if (opted && !real) console.warn(`skip the real opencode test: opencode --version says ${JSON.stringify(version)}`);

function repo() {
  const dir = mkdtempSync(join(tmpdir(), "dd-ocreal-"));
  Bun.spawnSync(["git", "init", "-q"], { cwd: dir });
  mkdirSync(join(dir, ".opencode/commands"), { recursive: true });
  writeFileSync(join(dir, ".opencode/commands/duckhi.md"), "---\ndescription: a repo command\n---\nSay hi.\n");
  return dir;
}
async function chat(cwd: string, trusted: boolean, decide: ApprovalDecision = "allow") {
  const log: AdapterEvent[] = [];
  let ended = Promise.withResolvers<void>();
  const a = await opencode({
    cwd,
    permission: "ask",
    trusted,
    model: "opencode/big-pickle",
    instructions: "Answer in as few words as you can.",
    emit(e) {
      log.push(e);
      if (e.type === "approval_request") a.approve(e.id, decide);
      if (e.type === "turn_complete") ended.resolve();
    },
    beforeTool: async () => {},
  });
  const turn = async (text: string) => {
    ended = Promise.withResolvers<void>();
    log.length = 0;
    a.send(text);
    await ended.promise;
    return [...log];
  };
  return { a, log, turn };
}

test.skipIf(!real)(
  "real opencode v2: an approved shell call, an interrupt, and the trust guard on the repo's own commands",
  async () => {
    const dir = repo();
    try {
      // Untrusted: the repo's .opencode is not loaded (OPENCODE_DISABLE_PROJECT_CONFIG); trusted: it is.
      for (const trusted of [false, true]) {
        const { a } = await chat(dir, trusted);
        const names = (await a.commands!()).map((c) => c.name);
        expect([trusted, names.includes("duckhi"), names.includes("review")]).toEqual([trusted, trusted, true]);
        await a.stop();
      }

      const { a, log, turn } = await chat(dir, false);
      const t1 = await turn(
        "Run the shell command `echo duckdock-real` with your shell tool, then reply with the single word done.",
      );
      // The model calls shell itself, or through codemode's `execute` (a script that calls it): either asks for shell.
      expect(t1.find((e) => e.type === "tool_call")).toMatchObject({
        name: expect.stringMatching(/^(shell|execute)$/),
      });
      expect(t1.find((e) => e.type === "approval_request")).toMatchObject({
        tool: "shell",
        always: expect.stringContaining("until this chat's agent stops"),
      });
      expect(t1.find((e) => e.type === "tool_result" && e.output.includes("duckdock-real"))).toMatchObject({
        isError: false,
      });
      expect(t1.some((e) => e.type === "assistant_text")).toBe(true);
      expect(t1.at(-1)).toMatchObject({ type: "turn_complete", model: "opencode/big-pickle" });
      expect(t1.some((e) => e.type === "context")).toBe(true);

      // Interrupt mid-tool: the turn ends, the tool reports it.
      const second = turn(
        "Run the shell command `sleep 30` with your shell tool, then reply with the single word done.",
      );
      await until(() => log.some((e) => e.type === "tool_call"), 60_000, "the shell call");
      await Bun.sleep(1500);
      await a.interrupt();
      const t2 = await second;
      expect(t2.find((e) => e.type === "tool_result")).toMatchObject({ isError: true }); // "Tool execution interrupted"
      expect(t2.at(-1)!.type).toBe("turn_complete");
      await a.stop();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
  240_000,
);

// shell outside the project asks external_directory, then shell, under one tool call: two approvals. "Always" answers
// the same asks itself next time, and nothing of it reaches opencode's stored session rules.
test.skipIf(!real)(
  "real opencode v2: two asks of one call, always kept in duckdock only",
  async () => {
    const dir = repo();
    let stop = async () => {};
    try {
      const { a, turn } = await chat(dir, false, "always");
      stop = () => a.stop();
      const run =
        "Run the shell command `cd /etc && ls hostname` with your shell tool, then reply with the single word done.";
      const asks = (t: AdapterEvent[]) =>
        t.flatMap((e) => (e.type === "approval_request" ? [`${e.tool} ${e.id}`] : []));
      const t1 = asks(await turn(run));
      expect(t1.map((x) => x.split(" ")[0])).toEqual(expect.arrayContaining(["external_directory", "shell"]));
      expect(new Set(t1.map((x) => x.split(" ")[1])).size).toBe(t1.length);
      expect(asks(await turn(run))).toEqual([]); // granted: answered once by the adapter
      const sid = a.agentSessionId;
      await stop();
      stop = async () => {};
      const db = new Database(
        join(process.env.XDG_DATA_HOME ?? join(homedir(), ".local/share"), "opencode/opencode.db"),
        { readonly: true },
      );
      const stored = JSON.parse(
        (db.query("select permission from session_v2 where id = ?").get(sid) as { permission: string }).permission,
      );
      db.close();
      expect(
        stored.filter(
          (r: { action: string; effect: string }) =>
            r.effect === "allow" && ["shell", "external_directory"].includes(r.action),
        ),
      ).toEqual([]);
    } finally {
      await stop();
      rmSync(dir, { recursive: true, force: true });
    }
  },
  240_000,
);
