// Stand-in for `opencode serve`: checks Basic auth, replays opencode-turn.jsonl over SSE. A session created
// with ask rules gets the recorded ask turn, which waits at permission.asked for a "once" reply. The prompt
// "loop" sends one malformed event, then compacts over and over (the recorded summary message under new ids) until aborted.
// summarize reports busy and answers, with no idle.
import { join } from "node:path";

const lines = (await Bun.file(join(import.meta.dir, "opencode-turn.jsonl")).text()).trim().split("\n");
const idle = lines.flatMap((l, i) => (JSON.parse(l).type === "session.idle" ? [i] : []));
const turns = { bypass: lines.slice(1, idle[0]! + 1), ask: lines.slice(idle[0]! + 1, idle[1]! + 1) };
const of = (type: string) => lines.filter((l) => JSON.parse(l).type === type);
const summary = of("message.updated").find((l) => JSON.parse(l).properties.info.summary === true)!;
const sid = JSON.parse(lines.find((l) => JSON.parse(l).type === "session.created")!).properties.sessionID;

const auth = `Basic ${btoa(`opencode:${process.env.OPENCODE_SERVER_PASSWORD}`)}`;
const enc = new TextEncoder();
let sse: ReadableStreamDefaultController | null = null;
let mode: "bypass" | "ask" = "bypass";
let replied: (reply: string) => void = () => {};
const send = (l: string) => sse?.enqueue(enc.encode(`data: ${l}\n\n`));

async function replay() {
  for (const l of turns[mode]) {
    send(l);
    if (JSON.parse(l).type !== "permission.asked") continue;
    const reply = await new Promise<string>((r) => (replied = r));
    if (reply !== "once") send(JSON.stringify({ type: "session.error", properties: { sessionID: sid, error: { name: "Bad", data: { message: `reply ${reply}` } } } }));
  }
}

const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(req) {
    if (req.headers.get("authorization") !== auth) return new Response("", { status: 401 });
    const { pathname } = new URL(req.url);
    if (pathname === "/event")
      return new Response(new ReadableStream({ start: (c) => void ((sse = c), send('{"type":"server.connected","properties":{}}')) }), {
        headers: { "content-type": "text/event-stream" },
      });
    if (pathname === "/session") {
      mode = (await req.json()).permission[0].action === "ask" ? "ask" : "bypass";
      return Response.json({ id: sid });
    }
    if (pathname === "/command") return Response.json([{ name: "review", description: "review changes", source: "command", template: "x $ARGUMENTS", hints: ["$ARGUMENTS"] }, { name: "init", source: "command", template: "y", hints: [] }]);
    // A known command must come here, not to prompt_async; answers when its turn is over.
    if (pathname.endsWith("/command")) {
      const b = await req.json();
      if (b.command !== "review" || b.arguments !== "main") return new Response(JSON.stringify(b), { status: 400 });
      await replay();
      return Response.json({});
    }
    if (pathname.endsWith("/prompt_async")) {
      const text = (await req.json()).parts[0].text;
      if (text.startsWith("/review")) return new Response("sent as a prompt", { status: 400 });
      if (text === "loop") {
        send("{bad json");
        send(`{"type":"session.status","properties":{"sessionID":"${sid}","status":{"type":"busy"}}}`);
        for (let i = 0; i < 5; i++) send(summary.replace(/msg_\w+/, `msg_loop${i}`));
      } else setTimeout(replay, 10);
      return new Response(null, { status: 204 });
    }
    if (pathname.endsWith("/summarize")) {
      send(`{"type":"session.status","properties":{"sessionID":"${sid}","status":{"type":"busy"}}}`);
      return Response.json(true);
    }
    if (pathname === "/config/providers") return new Response(Bun.file(join(import.meta.dir, "opencode-providers.json")));
    if (pathname.endsWith("/abort")) {
      send(of("session.error")[0]!);
      send(of("session.idle").at(-1)!);
      return Response.json(true);
    }
    if (pathname.startsWith("/permission/")) {
      replied((await req.json()).reply);
      return Response.json(true);
    }
    return new Response("", { status: 404 });
  },
});
console.log(`opencode server listening on http://127.0.0.1:${server.port}`);
