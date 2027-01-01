// Stand-in for `opencode serve` (v2): checks Basic auth and replays streams recorded from a real 2.0.32 serve
// (opencode-v2-*.jsonl) over SSE, under its own session id. A session created with ask rules gets the recorded ask
// turn, which waits at permission.asked for a reply (a "reject" plays the recorded rejection). The prompt "loop" sends
// one malformed event, then automatic compactions until interrupted. "question": the recorded question turn (2.2.5),
// which waits at form.created for a reply (a cancel plays the recorded dismissal). "seq"/"par": one shell call that asks twice
// (external_directory, then shell), one ask at a time or both at once; "twice": two shell calls asking for echo; "edit": a ticket_edit call and its ask; "withdraw": two asks and a form that opencode itself closes (one ask allowed) (permission.replied,
// form.cancelled: its own TUI's answer, an interrupt's rejection), shapes as 2.3.2 sends them. Each request is appended to $FAKE_OPENCODE_LOG.
// A session update with a title echoes session.renamed. "hang": a turn that only an interrupt ends; "die": the serve
// exits with 3 mid-turn; "bad": a malformed event, then the bypass turn. /generate answers a two-line text after
// $FAKE_OPENCODE_GENERATE_MS. "resub": the recorded sub-agent turn, then more work for that sub-agent.
// FAKE_OPENCODE_SESSIONS: a json file of { info, messages } by session id, which GET /api/session/:id and its message
// pages (oldest first; the cursor is an index) answer.
import { appendFileSync } from "node:fs";
import { join } from "node:path";

const SID = "ses_fake";
const read = async (name: string) => {
  const ls = (await Bun.file(join(import.meta.dir, `opencode-v2-${name}.jsonl`)).text()).trim().split("\n");
  const sid = ls.map((l) => JSON.parse(l)).find((e) => e.type === "session.execution.started")?.data.sessionID;
  return ls.filter((l) => JSON.parse(l).type !== "server.connected").map((l) => (sid ? l.replaceAll(sid, SID) : l));
};
const turns = { bypass: await read("bypass"), ask: await read("ask"), reject: await read("reject"), command: await read("command"), compact: await read("compact"), question: await read("question"), subagent: await read("subagent"), dismissed: await read("question-reject") };
const stored: Record<string, { info: object; messages: object[] }> = process.env.FAKE_OPENCODE_SESSIONS ? await Bun.file(process.env.FAKE_OPENCODE_SESSIONS).json() : {};
const fixture = (n: string) => new Response(Bun.file(join(import.meta.dir, n)));

const auth = `Basic ${btoa(`opencode:${process.env.OPENCODE_SERVER_PASSWORD}`)}`;
const enc = new TextEncoder();
let sse: ReadableStreamDefaultController | null = null;
let mode: "bypass" | "ask" = "bypass";
let replied: (reply: string) => void = () => {};
let listedOnce = 0;
let modelsAsked = 0;
const answers = new Map<string, (reply: string) => void>(); // permission id -> its waiting ask
const ask = ([id, call, action, resource, save]: readonly string[]) => {
  const { promise, resolve } = Promise.withResolvers<string>();
  answers.set(id!, resolve);
  event("permission.asked", { id, action, resources: [resource], save: [save], source: { type: "tool", messageID: "msg_fake", id: call } });
  return promise;
};
const ASKS = {
  outside: ["per_out", "call_one", "external_directory", "/outside/*", "/outside/*"],
  shell: ["per_sh", "call_one", "shell", "ls /outside", "ls *"],
  a: ["per_a", "call_a", "shell", "echo a", "echo *"],
  b: ["per_b", "call_b", "shell", "echo b", "echo *"],
} as const;
async function asks(how: "seq" | "par" | "twice") {
  event("session.execution.started", {});
  const [x, y] = how === "twice" ? [ASKS.a, ASKS.b] : [ASKS.outside, ASKS.shell];
  if (how === "par") await Promise.all([ask(x), ask(y)]);
  else await ask(x), await ask(y);
  event("session.execution.succeeded", {});
}
const send = (l: string) => sse?.enqueue(enc.encode(`data: ${l}\n\n`));
const event = (type: string, data: object) => send(JSON.stringify({ type, data: { sessionID: SID, ...data } }));

async function replay(lines: string[]) {
  for (const l of lines) {
    send(l);
    const type = JSON.parse(l).type, rest = (t: string[]) => t.slice(t.findIndex((x) => JSON.parse(x).type === type) + 1);
    if (type !== "permission.asked" && type !== "form.created") continue;
    const reply = await new Promise<string>((r) => (replied = r));
    if (reply === "reject") return replay(rest(turns.reject));
    if (reply === "cancel") return replay(rest(turns.dismissed));
  }
}

const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(req) {
    if (req.headers.get("authorization") !== auth) return new Response("", { status: 401 });
    const { pathname } = new URL(req.url);
    const body = req.method === "GET" ? undefined : await req.text().then((t) => (t ? JSON.parse(t) : undefined));
    if (process.env.FAKE_OPENCODE_LOG) appendFileSync(process.env.FAKE_OPENCODE_LOG, JSON.stringify({ method: req.method, path: pathname, body }) + "\n");
    if (pathname === "/api/event")
      return new Response(new ReadableStream({ start: (c) => void ((sse = c), send('{"type":"server.connected","data":{}}')) }), {
        headers: { "content-type": "text/event-stream" },
      });
    if (pathname === "/api/session" && req.method === "POST") {
      mode = body.permissions[0].effect === "ask" ? "ask" : "bypass";
      return Response.json({ data: { id: SID } });
    }
    const got = req.method === "GET" && /^\/api\/session\/([^/]+)(\/message)?$/.exec(pathname);
    if (got && !stored[got[1]!]) return new Response(JSON.stringify({ name: "SessionNotFoundError" }), { status: 404 });
    if (got && !got[2]) return Response.json({ data: stored[got[1]!]!.info });
    if (got) {
      const q = new URL(req.url).searchParams, from = Number(q.get("cursor") ?? 0), data = stored[got[1]!]!.messages.slice(from, from + Number(q.get("limit") ?? 50));
      return Response.json({ data, cursor: { next: data.length ? String(from + data.length) : undefined } });
    }
    if (pathname === `/api/session/${SID}` && req.method === "PATCH") {
      if (body.title) event("session.renamed", { title: body.title });
      return Response.json({ data: { id: SID } });
    }
    // FAKE_OPENCODE_NOCMD: a serve without the command endpoint. FAKE_OPENCODE_LATE=n: the first n listings come
    // before the location has loaded its commands.
    if (pathname === "/api/command" && process.env.FAKE_OPENCODE_NOCMD) return new Response("", { status: 404 });
    if (pathname === "/api/command") return listedOnce++ < Number(process.env.FAKE_OPENCODE_LATE ?? 0) ? Response.json({ data: [] }) : fixture("opencode-v2-commands.json");
    // As a real serve's: none at first, then all but the last, which a local server brings later; each change announced.
    if (pathname === "/api/model") {
      if (modelsAsked < 2) sse?.enqueue(enc.encode(`data: ${JSON.stringify({ id: "evt_models", type: "model.updated", data: {} })}\n\n`));
      const { data } = await fixture("opencode-v2-models.json").json();
      return Response.json({ data: [[], data.slice(0, -1)][modelsAsked++] ?? data });
    }
    if (pathname === "/api/model/default") return fixture("opencode-v2-model-default.json");
    if (pathname === "/api/provider") return fixture("opencode-v2-providers.json");
    if (pathname === "/api/agent") return fixture("opencode-v2-agents.json");
    if (pathname === `/api/session/${SID}/agent`) return new Response(null, { status: 204 });
    if (pathname === `/api/session/${SID}/synthetic` || pathname === `/api/session/${SID}/model`) return Response.json({ data: {} });
    // A known command comes here, not to prompt.
    if (pathname === `/api/session/${SID}/command`) {
      if (body.name !== "hello" || body.text !== "duck") return new Response(JSON.stringify(body), { status: 400 });
      setTimeout(() => replay(turns.command), 10);
      return new Response(null, { status: 200 });
    }
    // A real one fails a turn on a model that it has not listed yet.
    if (pathname === `/api/session/${SID}/prompt` && modelsAsked < 2) return new Response("Model unavailable", { status: 400 });
    if (pathname === `/api/session/${SID}/prompt`) {
      if (body.text.startsWith("/hello")) return new Response("sent as a prompt", { status: 400 });
      if (body.text === "seq" || body.text === "par" || body.text === "twice") setTimeout(() => asks(body.text), 10);
      else if (body.text === "withdraw") setTimeout(async () => {
        event("session.execution.started", {});
        void ask(ASKS.a);
        void ask(ASKS.b);
        event("form.created", { form: { id: "frm_w", sessionID: SID, title: "Questions", fields: [{ key: "q0", title: "Go on?", type: "string", options: [{ value: "Yes", label: "Yes" }] }] } });
        await Bun.sleep(50);
        event("permission.replied", { requestID: "per_a", reply: "reject" });
        event("permission.replied", { requestID: "per_b", reply: "once" });
        event("form.cancelled", { id: "frm_w" });
        event("session.execution.succeeded", {});
      }, 10);
      else if (body.text === "odd") setTimeout(async () => { // an ask not of its shape: opencode waits for its reply all the same
        event("session.execution.started", {});
        const { promise, resolve } = Promise.withResolvers<string>();
        answers.set("per_odd", resolve);
        event("permission.asked", { id: "per_odd", action: 7, resources: "x" });
        await promise;
        event("session.execution.succeeded", {});
      }, 10);
      else if (body.text === "edit") setTimeout(async () => { // duckdock's ticket_edit: its call, then its ask, whose metadata has no arguments
        event("session.execution.started", {});
        event("session.tool.input.started", { id: "call_ed", name: "duckdock_ticket_edit" });
        event("session.tool.called", { id: "call_ed", input: { key: "DD-74", title: "New", body: "Kind: code" } });
        await ask(["per_ed", "call_ed", "duckdock_ticket_edit", "*", "*"]);
        event("session.execution.succeeded", {});
      }, 10);
      else if (body.text === "resub") setTimeout(async () => { // the recorded sub-agent, then a second round of its session
        await replay(turns.subagent);
        const sub = (type: string, data: object = {}) => event(type, { sessionID: "ses_19", ...data });
        sub("session.execution.started");
        sub("session.text.ended", { assistantMessageID: "msg_r2", ordinal: 0, text: "Round 2 done" });
        sub("session.execution.succeeded");
        event("session.execution.succeeded", {});
      }, 10);
      else if (body.text === "hang") setTimeout(() => event("session.execution.started", {}), 10);
      else if (body.text === "die") setTimeout(() => (event("session.execution.started", {}), process.exit(3)), 10);
      else if (body.text === "bad") setTimeout(() => (send("{bad json"), replay(turns[mode])), 10);
      else if (body.text === "loop") {
        send("{bad json");
        event("session.execution.started", {});
        for (let i = 0; i < 5; i++) event("session.compaction.started", { reason: "auto" });
      } else setTimeout(() => replay(body.text === "question" ? turns.question : turns[mode]), 10);
      return Response.json({ data: { id: "msg_fake", type: "user" } });
    }
    // a two-line answer and its spend, after $FAKE_OPENCODE_GENERATE_MS (default 0)
    if (pathname === `/api/session/${SID}/generate`) {
      await Bun.sleep(Number(process.env.FAKE_OPENCODE_GENERATE_MS ?? 0));
      return Response.json({ data: { text: " Run the tests\nthen push", cost: 0.01, tokens: { input: 20, output: 5, reasoning: 0, cache: { read: 80, write: 0 } } } });
    }
    if (pathname === `/api/session/${SID}/compact`) {
      setTimeout(() => replay(turns.compact), 10);
      return Response.json({ data: { type: "compaction" } });
    }
    if (pathname === `/api/session/${SID}/interrupt`) {
      event("session.execution.interrupted", { reason: "user" });
      return Response.json({ interrupted: true });
    }
    if (pathname.startsWith(`/api/session/${SID}/form/`)) {
      replied(req.method === "DELETE" ? "cancel" : "reply");
      return new Response(null, { status: 204 });
    }
    if (pathname.startsWith(`/api/session/${SID}/permission/`)) {
      const id = pathname.split("/")[5]!;
      if (answers.has(id)) answers.get(id)!(body.decision), answers.delete(id);
      else replied(body.decision);
      return new Response(null, { status: 200 });
    }
    return new Response("", { status: 404 });
  },
});
console.log(`server listening on http://127.0.0.1:${server.port}`);
