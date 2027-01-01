// Stand-in for `codex app-server` in bypass mode: answers the handshake, replays codex-turn.jsonl on turn/start,
// pages model/list through codex-models.json, answers account/read and account/rateLimits/read from their fixtures
// (FAKE_CODEX_ACCOUNT, FAKE_CODEX_LIMITS: other answers, as JSON).
// FAKE_CODEX_MODEL: the model thread/start reports. FAKE_CODEX_TURN: another fixture to replay (its lines verbatim, a broken one too); FAKE_CODEX_LOG: a file each
// request is appended to. FAKE_CODEX_THREADS: a json file of threads by id, which thread/read answers (turns only when
// asked for); any other id is not found. thread/name/set echoes thread/name/updated. skills/list lists a user, a repo and
// a disabled skill; review/start replays the turn as turn/start does. Each thread/start makes th-<n>, th-1 first; thread/fork answers th-fork;
// turn/interrupt ends the turn (turn/completed, interrupted). thread/backgroundTerminals/terminate kills a terminal the
// turn started: its item/completed, failed with exit code 143. A turn/start whose text is "hang" starts a turn that only
// turn/interrupt ends; "die" starts one, then exits with 3; "bad" writes a line that is not JSON before the replay;
// "old" fails the turn: codex is too old for the model, as its error notification alone says.
// hooks/list lists the PreToolUse hook of a thread's thread/start config, trusted once its hooks.state names the hash.
// FAKE_CODEX_NO_HOOKS: it lists none.
// FAKE_CODEX_STEER_LATE=n: the first n turn/steer wait; the n-th ends the turn, then each of them is refused (no turn).
// thread/sample answers a two-line text and its tokens after FAKE_CODEX_SAMPLE_MS (default 0); thread/sample/cancel
// refuses it at once.
import { appendFileSync } from "node:fs";
import { join } from "node:path";

const all = (await Bun.file(join(import.meta.dir, process.env.FAKE_CODEX_TURN ?? "codex-turn.jsonl")).text()).trim().split("\n");
const turn = process.env.FAKE_CODEX_TURN ? all : all.filter((l) => JSON.parse(l).id === undefined);
const pages: { nextCursor: string | null }[] = await Bun.file(join(import.meta.dir, "codex-models.json")).json();
const results: Record<string, unknown> = {
  "config/read": { config: { mcp_servers: { duckdock: {}, external: {} }, sandbox_workspace_write: { network_access: true } } },
  initialize: {}, "thread/start": { thread: { id: "th-1" }, model: process.env.FAKE_CODEX_MODEL }, "thread/resume": { thread: { id: "th-1" } }, "thread/fork": { thread: { id: "th-fork" } }, "turn/start": { turn: { id: "tu-1" } },
  "review/start": { turn: { id: "tu-1" }, reviewThreadId: "th-1" },
  "skills/list": {
    data: [{ cwd: "/x", errors: [], skills: [
      { name: "fix-it", description: "Fix the failing tests", path: "/u/fix-it/SKILL.md", enabled: true, scope: "user", interface: { shortDescription: "Fix tests" } },
      { name: "deploy", description: "Ship it", path: "/x/.agents/skills/deploy/SKILL.md", enabled: true, scope: "repo" },
      { name: "old", description: "Off", path: "/u/old/SKILL.md", enabled: false, scope: "user" },
    ] }],
  },
  "account/read": process.env.FAKE_CODEX_ACCOUNT ? JSON.parse(process.env.FAKE_CODEX_ACCOUNT) : await Bun.file(join(import.meta.dir, "codex-account.json")).json(),
  "account/rateLimits/read": process.env.FAKE_CODEX_LIMITS ? JSON.parse(process.env.FAKE_CODEX_LIMITS) : await Bun.file(join(import.meta.dir, "codex-rate-limits.json")).json(),
};
const threads: Record<string, { turns: unknown[] }> = process.env.FAKE_CODEX_THREADS ? await Bun.file(process.env.FAKE_CODEX_THREADS).json() : {};
let starts = 0;
const late: number[] = [];
const configs: Record<string, any> = {};
const HOOK = "/<session-flags>/config.toml:pre_tool_use:0:0";
const samples = new Map<number, Timer>();
for await (const line of console) {
  const m = line.trim() ? JSON.parse(line) : {};
  if (m.id === undefined) continue;
  if (process.env.FAKE_CODEX_LOG) appendFileSync(process.env.FAKE_CODEX_LOG, line + "\n");
  if (m.method === "thread/read") {
    const t = threads[m.params.threadId];
    console.log(JSON.stringify(t ? { id: m.id, result: { thread: { ...t, turns: m.params.includeTurns ? t.turns : [] } } } : { id: m.id, error: { code: -32600, message: `no rollout found for thread id ${m.params.threadId}` } }));
    continue;
  }
  if (m.method === "thread/backgroundTerminals/terminate") {
    const it = turn.map((l) => JSON.parse(l).params?.item).find((x) => x?.processId === m.params.processId);
    console.log(JSON.stringify({ id: m.id, result: { terminated: !!it } }));
    if (it) console.log(JSON.stringify({ method: "item/completed", params: { threadId: m.params.threadId, turnId: "tu-1", item: { ...it, status: "failed", exitCode: 143 } } }));
    continue;
  }
  if (m.method === "thread/sample") {
    const sample = { sourceTurnId: m.params.expectedTurnId, responseId: "r-1", text: " Run the tests\nthen push", inputTokens: 100, cachedInputTokens: 80, outputTokens: 5 };
    samples.set(m.id, setTimeout(() => (samples.delete(m.id), console.log(JSON.stringify({ id: m.id, result: sample }))), Number(process.env.FAKE_CODEX_SAMPLE_MS ?? 0)));
    continue;
  }
  if (m.method === "thread/sample/cancel") {
    clearTimeout(samples.get(m.params.requestId));
    if (samples.delete(m.params.requestId)) console.log(JSON.stringify({ id: m.params.requestId, error: { code: -32800, message: "sample cancelled" } }));
    console.log(JSON.stringify({ id: m.id, result: {} }));
    continue;
  }
  if (m.method === "hooks/list") {
    const h = configs[m.params.threadId]?.hooks;
    const trusted = h?.state?.[HOOK]?.trusted_hash === "sha256:fake";
    const hooks = h && !process.env.FAKE_CODEX_NO_HOOKS ? [{ key: HOOK, source: "sessionFlags", eventName: "preToolUse", currentHash: "sha256:fake", trustStatus: trusted ? "trusted" : "untrusted" }] : [];
    console.log(JSON.stringify({ id: m.id, result: { data: [{ cwd: "/x", hooks, warnings: [], errors: [] }] } }));
    continue;
  }
  if (m.method === "turn/steer" && late.length < Number(process.env.FAKE_CODEX_STEER_LATE ?? 0)) {
    late.push(m.id);
    if (late.length < Number(process.env.FAKE_CODEX_STEER_LATE)) continue;
    console.log(JSON.stringify({ method: "turn/completed", params: { threadId: m.params.threadId, turn: { id: "tu-1", items: [], status: "completed", error: null } } }));
    for (const id of late) console.log(JSON.stringify({ id, error: { code: -32600, message: "no active turn to steer" } }));
    continue;
  }
  const page = m.method === "model/list" && pages[m.params.cursor ? pages.findIndex((p) => p.nextCursor === m.params.cursor) + 1 : 0];
  const started = m.method === "thread/start" && { ...(results[m.method] as object), thread: { id: `th-${++starts}`, ephemeral: m.params.ephemeral ?? false },
    approvalPolicy: m.params.approvalPolicy,
    activePermissionProfile: { id: process.env.FAKE_CODEX_PROFILE ?? m.params.permissions },
    sandbox: { type: "readOnly", networkAccess: false },
  };
  if (started) configs[started.thread.id] = m.params.config;
  console.log(JSON.stringify({ id: m.id, result: page || started || (results[m.method] ?? {}) }));
  const said = m.method === "turn/start" && m.params.input?.[0]?.text;
  if (said === "hang" || said === "die") {
    console.log(JSON.stringify({ method: "turn/started", params: { threadId: m.params.threadId, turn: { id: "tu-1", items: [], status: "inProgress", error: null } } }));
    if (said === "die") process.exit(3);
  } else if (said === "old") {
    const error = { message: "The 'gpt-9' model requires a newer version of Codex. Please upgrade to the latest app or CLI and try again." };
    console.log(JSON.stringify({ method: "error", params: { threadId: m.params.threadId, turnId: "tu-1", willRetry: false, error } }));
    console.log(JSON.stringify({ method: "turn/completed", params: { threadId: m.params.threadId, turn: { id: "tu-1", items: [], status: "failed", error: null } } }));
  } else if (m.method === "turn/start" || m.method === "review/start") {
    if (said === "bad") console.log("this line is not JSON");
    // {"fakeSleep":ms}: a pause in the replay, as codex's own between messages
    for (const l of turn) {
      if (l.startsWith('{"fakeSleep"')) await Bun.sleep(JSON.parse(l).fakeSleep);
      else if (process.env.FAKE_CODEX_TITLE_END && l.includes('"turn/completed"')) {
        if (process.env.FAKE_CODEX_TITLE_END === "wait") continue;
        const n = JSON.parse(l);
        n.params.turn.status = "failed";
        n.params.turn.error = { message: "model unavailable" };
        console.log(JSON.stringify(n));
      } else console.log(l);
    }
  }
  if (m.method === "turn/interrupt") console.log(JSON.stringify({ method: "turn/completed", params: { threadId: m.params.threadId, turn: { id: m.params.turnId, items: [], status: "interrupted", error: null } } }));
  if (m.method === "thread/name/set") console.log(JSON.stringify({ method: "thread/name/updated", params: { threadId: m.params.threadId, threadName: m.params.name } }));
}
