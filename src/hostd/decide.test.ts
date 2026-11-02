// decide() (decide.ts): the schema, the votes, the http backend's logprobs, and no backend handing the model a tool.
// fetch faked; no model is called.
import { afterEach, expect, test } from "bun:test";
import { oneShotOptions } from "../adapters/claude.ts";
import { answerTop, backendOf, codexArgs, decide, httpBody, parse, UNCLEAR, type Backend } from "./decide.ts";

const real = globalThis.fetch;
afterEach(() => void (globalThis.fetch = real));
const env = { env: () => ({ env: {} }), secret: () => "k", cwd: "/tmp" };

test("a broken answer is unclear: not JSON, an answer outside the options, no reason; a fenced one is read", () => {
  const o = ["ok", "no", UNCLEAR];
  expect(parse("sure, ok", o).answer).toBe(UNCLEAR);
  expect(parse('{"answer": "maybe", "reason": "x"}', o).answer).toBe(UNCLEAR);
  expect(parse('{"answer": "ok"}', o).answer).toBe(UNCLEAR);
  expect(parse('{"answer": "no", "reason": " a dupe "}', o)).toEqual({ answer: "no", reason: "a dupe" });
  expect(parse('```json\n{"answer": "ok", "reason": "fine"}\n```', o).answer).toBe("ok");
});

test("votes: the plurality's share of runs is p; a broken or failed run is an unclear vote; unclear is always an option", async () => {
  const replies = ['{"answer":"ok","reason":"a"}', '{"answer":"ok","reason":"b"}', "garbage", '{"answer":"ok","reason":"c"}', null];
  let n = 0, options: string[] = [];
  const b: Backend = { model: "m", call: async (_s, _u, o) => { options = o; const r = replies[n++]; if (r === null) throw new Error("down"); return { text: r!, usd: 0.01 }; } };
  const d = await decide("Q?", ["ok", "no"], "ctx", b, 5);
  expect(d).toMatchObject({ answer: "ok", p: 0.6, reason: "a", calls: 5 });
  expect(d.usd).toBeCloseTo(0.04, 6);
  expect(options).toEqual(["ok", "no", UNCLEAR]);
  n = 0;
  replies.splice(0, 5, "x", "y", "z");
  expect(await decide("Q?", ["ok", "no"], "ctx", b, 3)).toMatchObject({ answer: UNCLEAR, p: 1 });
});

test("http: one call with logprobs gives p from the answer's first token; without them, votes; the key is the host secret's", async () => {
  const calls: any[] = [];
  let withLogprobs = true;
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    calls.push({ url, init, body: JSON.parse(String(init.body)) });
    const tokens = ['{"', "answer", '": "', "no", '", "reason": "', "dupe", '"}'];
    return Response.json({ choices: [{ message: { content: tokens.join("") }, ...(withLogprobs && { logprobs: { content: tokens.map((token, i) => ({ token, logprob: 0, top_logprobs: i === 3 ? [{ token: "no", logprob: Math.log(0.8) }, { token: " ok", logprob: Math.log(0.15) }, { token: "\"", logprob: Math.log(0.05) }] : [] })) } }) }] });
  }) as typeof fetch;
  const b = backendOf("http:gpt-6-luna@https://watch.example/v1/", env);
  const d = await decide("Q?", ["ok", "no"], "ctx", b, 5);
  expect(d.answer).toBe("no");
  expect(d.p).toBeCloseTo(0.8, 6);
  expect(d.calls).toBe(1);
  expect(calls[0].url).toBe("https://watch.example/v1/chat/completions");
  expect((calls[0].init.headers as Record<string, string>).authorization).toBe("Bearer k");
  expect(calls[0].body).toMatchObject({ model: "gpt-6-luna", logprobs: true, top_logprobs: 5 });
  withLogprobs = false;
  expect(await decide("Q?", ["ok", "no"], "ctx", b, 3)).toMatchObject({ answer: "no", p: 1, calls: 3 });
  expect(answerTop([{ token: '{"answer":"' }, { token: "ok", top_logprobs: [{ token: "ok", logprob: 0 }] }])).toEqual([{ token: "ok", logprob: 0 }]);
  expect(answerTop([{ token: "ok" }])).toBeNull();
  await expect(backendOf("http:m@https://x", { ...env, secret: () => undefined }).call("s", "u", [])).rejects.toThrow("no host secret FACTORY_WATCH_KEY");
  expect(() => backendOf("gpt-4", env)).toThrow("not claude:<model>");
});

test("no backend gives the model a tool: claude one turn with tools [] and no settings, codex read-only in its own dir, http a bare completion", () => {
  const o = oneShotOptions({ system: "s", model: "claude-haiku-5-5", exe: "/bin/claude", cwd: "/tmp", abortController: new AbortController() });
  expect(o).toMatchObject({ tools: [], maxTurns: 1, settingSources: [], persistSession: false, systemPrompt: "s" });
  expect(o.mcpServers).toBeUndefined();
  expect(o.permissionMode).toBeUndefined();
  const a = codexArgs("gpt-6-sol", "/tmp/w");
  expect(a.slice(0, 3)).toEqual(["exec", "--sandbox", "read-only"]);
  expect(a).toEqual(expect.arrayContaining(["--ignore-user-config", "--ignore-rules", "--ephemeral", "-C", "/tmp/w", 'approval_policy="never"']));
  expect(a.some((x) => x.includes("dangerously") || x === "workspace-write")).toBe(false);
  expect(Object.keys(httpBody("m", "s", "u")).sort()).toEqual(["logprobs", "max_tokens", "messages", "model", "top_logprobs"]);
});
