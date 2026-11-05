// decide() (decide.ts): the schema, the votes, the http backend's logprobs, and no backend handing the model a tool;
// ask(): typed questions, systemone's one call as its recorded fixture.
// fetch faked; no model is called.
import { afterEach, expect, test } from "bun:test";
import { oneShotOptions } from "../adapters/claude.ts";
import { answerTop, ask, askerOf, backendOf, decide, httpBody, loopAsker, parse, SYSTEMONE_SYSTEM, systemoneAnswers, UNCLEAR, type Backend, type Question, fromTop } from "./decide.ts";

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

test("no backend gives the model a tool: claude one turn with tools [] and no settings, http a bare completion; codex (an agent with tools) is none", () => {
  const o = oneShotOptions({ system: "s", model: "claude-haiku-5-5", exe: "/bin/claude", cwd: "/tmp", abortController: new AbortController() });
  expect(o).toMatchObject({ tools: [], maxTurns: 1, settingSources: [], persistSession: false, systemPrompt: "s" });
  expect(o.mcpServers).toBeUndefined();
  expect(o.permissionMode).toBeUndefined();
  expect(() => backendOf("codex:gpt-6-sol", env)).toThrow("not claude:<model> or http:<model>@<baseUrl>");
  expect(Object.keys(httpBody("m", "s", "u")).sort()).toEqual(["logprobs", "max_tokens", "messages", "model", "top_logprobs"]);
});

test("malformed logprobs are no evidence: a missing or positive logprob gives no probability, never a sure answer", () => {
  expect(fromTop([{ token: "ok" } as never], ["ok", "no"]).ok).toBe(0);
  expect(fromTop([{ token: "ok", logprob: 3 }], ["ok", "no"]).ok).toBe(0);
  expect(fromTop([{ token: "ok", logprob: Math.log(0.95) }], ["ok", "no"]).ok).toBeCloseTo(0.95);
});

test("systemone: one POST of the state and all questions, as the recorded fixture; its answers typed, each with p; the key FACTORY_DECIDE_KEY", async () => {
  const fx = await Bun.file(new URL("./fixtures/systemone.json", import.meta.url)).json();
  const calls: any[] = [];
  globalThis.fetch = (async (url: string, init: RequestInit) => (calls.push({ url, init, body: JSON.parse(String(init.body)) }), Response.json(fx.response))) as typeof fetch;
  const qs: Question[] = [{ id: "one_task", type: "yesno", text: "Is this one task for one agent session?" },
    { id: "duplicate", type: "choice", text: "Is it the same task as one of the open ones?", options: ["none", "DD-10"] },
    { id: "size", type: "score", text: "How big is it?", options: ["an hour", "a day", "a week"] }];
  const a = askerOf("systemone:jev-latest@https://api.typesafe.ai/v1/", { ...env, secret: (n) => (n === "FACTORY_DECIDE_KEY" ? "dk" : undefined) }, "FACTORY_DECIDE_KEY", 5);
  const out = await ask(fx.state, qs, a);
  expect(calls.length).toBe(1);
  expect(calls[0].url).toBe("https://api.typesafe.ai/v1/systemone");
  expect((calls[0].init.headers as Record<string, string>).authorization).toBe("Bearer dk");
  expect(calls[0].body.state).toBe(`${SYSTEMONE_SYSTEM}\n\n${fx.state}`);
  expect(calls[0].body).toEqual(fx.request); // what it sends now is what was sent live
  expect(out.answers.map(({ id, answer, p }) => ({ id, answer, p }))).toEqual([{ id: "one_task", answer: "yes", p: 0.65 }, { id: "duplicate", answer: "DD-10", p: 1 }, { id: "size", answer: "0", p: 0.79 }]);
  // A no: 1 − P(true); a broken or missing answer, a failed call, no key: unclear with p 0.
  expect(systemoneAnswers({ answers: { one_task: { noul: 0.02 } } }, qs.slice(0, 1))).toEqual([{ id: "one_task", answer: "no", p: 0.98, reason: "" }]);
  globalThis.fetch = (async () => Response.json({ answers: { one_task: { noul: 7 }, duplicate: { choice: "DD-99", probabilities: { "DD-99": 1 } } } })) as unknown as typeof fetch;
  expect((await ask("s", qs, a)).answers.map((x) => [x.answer, x.p])).toEqual([[UNCLEAR, 0], [UNCLEAR, 0], [UNCLEAR, 0]]);
  globalThis.fetch = (async () => new Response("down", { status: 503 })) as unknown as typeof fetch;
  expect((await ask("s", qs, a)).answers[0]).toMatchObject({ answer: UNCLEAR, p: 0, reason: "decide: HTTP 503" });
  expect((await ask("s", qs, askerOf("systemone:m@https://x", { ...env, secret: () => undefined }, "FACTORY_DECIDE_KEY", 5))).answers[0]!.reason).toBe("no host secret FACTORY_DECIDE_KEY");
});

test("claude and http: ask loops decide() a question at a time; a score's levels are its options by index", async () => {
  const seen: { user: string; options: string[] }[] = [];
  const b: Backend = { model: "m", call: async (_s, user, options) => (seen.push({ user, options }), { text: `{"answer": "${options[0]}", "reason": "r"}`, usd: 0.01 }) };
  const out = await ask("STATE", [{ id: "a", type: "yesno", text: "A?" }, { id: "s", type: "score", text: "S?", options: ["low", "high"] }], loopAsker(b, 1));
  expect(out.answers.map((x) => [x.id, x.answer, x.p])).toEqual([["a", "yes", 1], ["s", "0", 1]]);
  expect(out.usd).toBeCloseTo(0.02, 6);
  expect(seen.map((x) => x.options)).toEqual([["yes", "no", UNCLEAR], ["0", "1", UNCLEAR]]);
  expect(seen[1]!.user).toContain("Levels:\n0: low\n1: high");
  expect(seen[0]!.user.startsWith("STATE")).toBe(true);
});
