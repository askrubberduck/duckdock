// One `opencode serve` per session, bound to loopback with a random Basic-auth password; HTTP + SSE.
import { exitOf } from "../hostd/proc.ts";
import { askFit, type Adapter, type AdapterEvent, type AdapterFactory, type AdapterImage, type AdapterStart, type AgentAuth, type AgentUsage, type ApprovalDecision, type ListModels, type ListUsage, type ModelInfo, type PermissionMode, type SlashCommand } from "../protocol.ts";

const CAP = 4000;
const cap = (s: string) => (s.length > CAP ? s.slice(0, CAP) + "…" : s);

// Session rules are appended after the user's config and PATCH appends too; the last match wins, so each
// set starts with `*`. Task subagents get their own session without these rules, so ask denies them.
export function opencodeRules(p: PermissionMode) {
  const r = (permission: string, action: "allow" | "ask" | "deny") => ({ permission, pattern: "*", action });
  if (p === "bypass") return [r("*", "allow"), r("question", "deny")];
  return [
    r("*", "ask"),
    ...["read", "glob", "grep", "list", "lsp", "todoread", "todowrite", "skill"].map((x) => r(x, "allow")),
    r("task", "deny"),
    r("question", "deny"),
  ];
}
// A prompt's parts: the text, then each image as a file part with a data URL.
export const opencodeParts = (text: string, images?: AdapterImage[]) => [
  ...(text || !images?.length ? [{ type: "text", text }] : []),
  ...(images ?? []).map((i) => ({ type: "file", mime: i.mime, url: `data:${i.mime};base64,${i.data}`, filename: i.path.slice(i.path.lastIndexOf("/") + 1) })),
];
// An approval's input: patterns whole (what "always" grants), metadata's strings up to ASK_CAP in all (askFit; an
// edit's metadata holds the file before and after).
export function askInput(patterns: unknown, metadata: unknown): { input: unknown; hidden?: number } {
  const b = askFit();
  const walk = (v: unknown): unknown =>
    typeof v === "string" ? b.fit(v)
    : Array.isArray(v) ? v.map(walk)
    : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]))
    : v;
  const input = { patterns, metadata: walk(metadata) };
  return b.hidden ? { input, hidden: b.hidden } : { input };
}
export const replyOf = (d: ApprovalDecision) => (d === "allow" ? "once" : d === "always" ? "always" : "reject");

export interface OpencodeState {
  sid: string;
  assistant: Set<string>; // message ids of real assistant replies (not compaction summaries)
  seen: Set<string>; // part ids / tool call ids already emitted
  cost: number; // this turn
  busy: boolean;
  compactions: number; // since the last tool call this turn
  model?: string; // provider/model of the last assistant reply
  limits: Record<string, number>; // provider/model -> context window, from /config/providers
}
// A prompt near the model's input limit (often MCP tool definitions) compacts, continues and compacts again forever.
export const COMPACTION_LOOP = "opencode: compaction loop (prompt too large for the model; check MCP servers)";
export const newState = (sid = "", limits: Record<string, number> = {}): OpencodeState => ({ sid, assistant: new Set(), seen: new Set(), cost: 0, busy: false, compactions: 0, limits });

// SSE event -> adapter events. Permissions are handled by the adapter.
export function mapOpencodeEvent(ev: any, st: OpencodeState): AdapterEvent[] {
  const p = ev.properties ?? {};
  if (p.sessionID !== undefined && p.sessionID !== st.sid) return [];
  switch (ev.type) {
    case "message.updated":
      // A compaction summary is an assistant message with summary === true; user messages carry a summary object.
      if (p.info.role !== "assistant") return [];
      if (p.info.summary !== true) {
        st.assistant.add(p.info.id);
        if (p.info.providerID && p.info.modelID) st.model = `${p.info.providerID}/${p.info.modelID}`;
        return [];
      }
      if (st.seen.has(p.info.id)) return [];
      st.seen.add(p.info.id);
      return ++st.compactions === 3 ? [{ type: "error", message: COMPACTION_LOOP }] : [];
    case "session.status":
      if (p.status.type === "busy") st.busy = true;
      return [];
    case "session.error":
      return [{ type: "error", message: `opencode: ${p.error?.data?.message ?? p.error?.name ?? "error"}` }];
    case "session.idle": {
      if (!st.busy) return [];
      const costUsd = st.cost;
      st.busy = false;
      st.cost = 0;
      st.compactions = 0;
      return [{ type: "turn_complete", costUsd, ...(st.model && { model: st.model }) }];
    }
    case "message.part.updated":
      break;
    default:
      return [];
  }
  const part = p.part;
  if (part.type === "text" && st.assistant.has(part.messageID) && !part.synthetic && part.time?.end && !st.seen.has(part.id)) {
    st.seen.add(part.id);
    return [{ type: "assistant_text", text: part.text }];
  }
  if (part.type === "step-finish" && !st.seen.has(part.id)) {
    st.seen.add(part.id);
    st.cost += part.cost ?? 0;
    // The step's whole exchange stays in context (opencode's own context meter adds the same parts).
    // ponytail: no auto-compact point; opencode derives it from the model's input/output limits per version.
    const k = part.tokens, window = st.model && st.limits[st.model];
    if (k && window) return [{ type: "context", used: k.total || k.input + k.output + k.reasoning + k.cache.read + k.cache.write, window }];
  }
  if (part.type !== "tool") return [];
  const s = part.state;
  const out: AdapterEvent[] = [];
  if (s.status !== "pending" && !st.seen.has(part.callID)) {
    st.seen.add(part.callID);
    st.compactions = 0;
    out.push({ type: "tool_call", id: part.callID, name: part.tool, input: s.input });
  }
  // once per call: a re-sent finished part must not read as a second result (a background agent's end)
  if ((s.status === "completed" || s.status === "error") && !st.seen.has(`${part.callID}:end`)) {
    st.seen.add(`${part.callID}:end`);
    out.push(s.status === "completed"
      ? { type: "tool_result", id: part.callID, output: cap(s.output ?? ""), isError: (s.metadata?.exit ?? 0) !== 0 }
      : { type: "tool_result", id: part.callID, output: cap(s.error ?? ""), isError: true });
  }
  return out;
}

// `opencode auth list` output (no TTY): "N credentials", plus "N environment variables" when provider keys are set.
export function opencodeAuthOf(out: string): AgentAuth {
  const s = out.replace(/\x1b\[[0-9;]*m/g, "");
  const cred = /(\d+) credentials?/.exec(s)?.[1];
  if (cred === undefined) return { auth: "unknown", detail: s.trim().split("\n")[0] || "opencode auth list failed" };
  const envs = Number(/(\d+) environment variables?/.exec(s)?.[1] ?? 0);
  const detail = `${cred} credentials, ${envs} environment variables (duckdock env and secrets are not seen here)`;
  const info: [string, string][] = [["credentials", cred], ["envKeys", String(envs)]];
  return Number(cred) + envs > 0 ? { auth: "ok", detail, info } : { auth: "missing", detail: `${detail}; run \`opencode auth login\` on this host`, info };
}

// GET /config/providers: the connected providers only. Picks fields: a provider row carries its API key.
// default maps each provider to its own default; which provider wins is opencode's call, so a default is
// marked only when one provider is connected.
export const opencodeLimits = (j: { providers: any[] }): Record<string, number> =>
  Object.fromEntries(j.providers.flatMap((p) => Object.values(p.models as Record<string, any>).flatMap((m) => (m.limit?.context ? [[`${p.id}/${m.id}`, m.limit.context]] : []))));
export function opencodeModels(j: { providers: any[]; default: Record<string, string> }): ModelInfo[] {
  return j.providers.flatMap((p) =>
    Object.values(p.models as Record<string, any>).map((m) => ({
      id: `${p.id}/${m.id}`,
      name: m.name,
      provider: p.name,
      efforts: Object.keys(m.variants ?? {}),
      ...(j.providers.length === 1 && j.default[p.id] === m.id && { isDefault: true }),
    })),
  );
}

// GET /command: its commands, skills and MCP prompts. hints are argument placeholders ($ARGUMENTS, $1), not a usage line.
export const opencodeCommands = (cs: { name: string; description?: string }[]): SlashCommand[] => cs.map((c) => ({ name: c.name, description: c.description ?? "" }));

// OpenCode has no account API. With an OpenRouter key in duckdock's env, the key's own credits are known;
// a key stored by `opencode auth login` is never read.
export function openrouterUsage(j: { data: { limit: number | null; limit_remaining: number | null; usage: number } }): Omit<AgentUsage, "fetchedAt"> {
  const d = j.data;
  return { windows: [], credits: { used: d.usage, limit: d.limit, ...(d.limit_remaining !== null && { balance: d.limit_remaining.toFixed(2) }), currency: "USD", source: "openrouter" } };
}
export const listUsage: ListUsage = async (o) => {
  const key = o.env?.OPENROUTER_API_KEY;
  if (!key) return { windows: [], error: "no usage API for opencode" };
  const r = await fetch("https://openrouter.ai/api/v1/key", { headers: { authorization: `Bearer ${key}` }, signal: AbortSignal.any([AbortSignal.timeout(10_000), ...(o.signal ? [o.signal] : [])]) });
  if (!r.ok) throw new Error(`openrouter: ${r.status}`);
  return openrouterUsage(await r.json());
};

async function listening(stdout: ReadableStream<Uint8Array>): Promise<string> {
  const dec = new TextDecoder();
  let buf = "";
  const reader = stdout.getReader();
  const timer = setTimeout(() => reader.cancel(), 30000);
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) throw new Error("opencode serve did not start");
      buf += dec.decode(value, { stream: true });
      const m = /listening on (http:\/\/\S+)/.exec(buf);
      if (m) return m[1]!;
    }
  } finally {
    clearTimeout(timer);
    reader.releaseLock();
  }
}

// Serves starting at once can fail on opencode.db ("database is locked"); one serve per session makes that likely.
async function retryLocked<T>(f: () => Promise<T>): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return await f();
    } catch (e) {
      if (i === 3 || !/database is locked/i.test(String(e))) throw e;
      await Bun.sleep(300 * i + Math.random() * 500);
    }
  }
}
export const opencode: AdapterFactory = (opts) => retryLocked(() => start(opts));

const splitModel = (m?: string) => {
  const x = m?.match(/^([^/]+)\/(.+)$/);
  if (m && !x) throw new Error(`opencode model must be provider/model, got ${m}`);
  return x ? { providerID: x[1]!, modelID: x[2]! } : undefined;
};

// `opencode serve` on loopback with a random password. url is set once it listens (see listening).
// spawned: its own process group, recorded so a hostd crash does not leave it running (it reads no stdin to notice).
// untrusted: OPENCODE_DISABLE_PROJECT_CONFIG skips the repo's opencode.json, .opencode (plugins, tools, agents,
// commands) and AGENTS.md (checked in 1.19.1's source and run); the user's own config still loads.
function serve(o: { binary?: string; cwd: string; env?: Record<string, string>; signal?: AbortSignal; spawned?: (pid: number) => () => void; untrusted?: boolean }) {
  const password = Buffer.from(crypto.getRandomValues(new Uint8Array(24))).toString("hex");
  const p = Bun.spawn([o.binary ?? "opencode", "serve", "--port", "0", "--hostname", "127.0.0.1"], {
    cwd: o.cwd,
    env: { ...process.env, ...o.env, OPENCODE_SERVER_PASSWORD: password, ...(o.untrusted && { OPENCODE_DISABLE_PROJECT_CONFIG: "1" }) },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    signal: o.signal,
    detached: !!o.spawned,
  });
  const gone = o.spawned?.(p.pid);
  if (gone) void exitOf(p).then(gone);
  const s = {
    p,
    url: "",
    stderr: "", // tail, for start errors
    auth: { authorization: `Basic ${btoa(`opencode:${password}`)}` },
    api: async (method: string, path: string, body?: unknown) => {
      const r = await fetch(`${s.url}${path}?directory=${encodeURIComponent(o.cwd)}`, {
        method,
        headers: { ...s.auth, "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      if (!r.ok) throw new Error(`${method} ${path}: ${r.status} ${(await r.text()).slice(0, 200)}`);
      return r.status === 204 ? null : r.json();
    },
    // Kills serve; the error gains stderr's tail.
    async failed(e: unknown): Promise<never> {
      p.kill();
      await Promise.race([drained, Bun.sleep(1000)]);
      const tail = s.stderr.trim().split("\n").slice(-5).join("\n");
      throw Object.assign(new Error(`${(e as Error).message}${tail ? `\n${tail}` : ""}`), (e as { resume?: true }).resume && { resume: true });
    },
  };
  const drained = (async () => {
    const dec = new TextDecoder();
    for await (const c of p.stderr) s.stderr = (s.stderr + dec.decode(c, { stream: true })).slice(-2000);
  })();
  return s;
}

export const listModels: ListModels = (o) =>
  retryLocked(async () => {
    const s = serve(o);
    try {
      s.url = await listening(s.p.stdout);
      return opencodeModels(await s.api("GET", "/config/providers"));
    } catch (e) {
      return s.failed(e);
    } finally {
      s.p.kill();
    }
  });

async function start(opts: AdapterStart): Promise<Adapter> {
  let model = splitModel(opts.model);
  let effort = opts.effort;
  const srv = serve({ ...opts, untrusted: !opts.trusted });
  const { p, auth, api } = srv;
  let stopped = false;
  const st = newState();
  const pending = new Map<string, string>(); // approval id -> permission request id
  const fail = (e: Error) => opts.emit({ type: "error", message: `opencode: ${e.message}` });

  function onEvent(ev: any) {
    if (ev.type === "permission.asked") {
      const q = ev.properties;
      if (opts.permission === "bypass") return void api("POST", `/permission/${q.id}/reply`, { reply: "once" }).catch(fail);
      const id: string = q.tool?.callID ?? q.id; // the tool's id, so the approval joins its tool row
      pending.set(id, q.id);
      // "always" adds these patterns to the serve process's rules, until it stops.
      const always = Array.isArray(q.always) && q.always.length ? `${q.permission} matching ${q.always.join(", ")} until this chat's agent stops` : undefined;
      return opts.emit({ type: "approval_request", id, tool: q.permission, ...askInput(q.patterns, q.metadata), ...(always && { always }) });
    }
    for (const e of mapOpencodeEvent(ev, st)) {
      opts.emit(e);
      // The abort ends the turn: session.error (Aborted) + idle follow.
      if (e.type === "error" && e.message === COMPACTION_LOOP) api("POST", `/session/${st.sid}/abort`).catch(fail);
    }
  }

  let gone = false;
  const exit = (message: string) => {
    if (gone || stopped || !st.sid) return; // before that, start fails instead
    gone = true;
    p.kill();
    opts.emit({ type: "exit", message });
  };
  void exitOf(p).then(() => exit("opencode serve exited"));

  try {
    const url = (srv.url = await listening(p.stdout));
    (async () => {
      for await (const _ of p.stdout); // drain
    })();
    const events = await fetch(`${url}/event?directory=${encodeURIComponent(opts.cwd)}`, { headers: auth });
    if (!events.ok || !events.body) throw new Error(`GET /event: ${events.status}`);
    (async () => {
      const dec = new TextDecoder();
      let buf = "";
      for await (const chunk of events.body!) {
        buf += dec.decode(chunk, { stream: true });
        let i;
        while ((i = buf.indexOf("\n\n")) >= 0) {
          const data = buf.slice(0, i).split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5)).join("\n");
          buf = buf.slice(i + 2);
          if (!data) continue;
          try {
            onEvent(JSON.parse(data));
          } catch (e) {
            fail(e as Error); // one bad event must not end the stream
          }
        }
      }
    })()
      .catch(() => {})
      .finally(() => exit("opencode event stream ended"));
    const permission = opencodeRules(opts.permission);
    // On resume (reclaim) PATCH appends to the stored rules; ours start with `*`, so they win. Grants made with
    // "always" live in the old serve process and are gone after a reclaim, deliberately.
    const s = opts.resume
      ? await api("PATCH", `/session/${opts.resume}`, { permission }).catch((e: Error) => Promise.reject(Object.assign(e, { resume: true })))
      : await api("POST", "/session", { permission });
    st.sid = s.id;
    st.limits = await api("GET", "/config/providers").then(opencodeLimits, () => ({})); // without them no context is reported
  } catch (e) {
    stopped = true;
    return srv.failed(e);
  }

  let chain: Promise<unknown> = Promise.resolve(); // keeps prompts in order behind the checkpoint
  let listed: Promise<SlashCommand[]> | undefined;
  const commands = () => (listed = api("GET", "/command").then(opencodeCommands, (e) => ((listed = undefined), Promise.reject(e))));
  const prompt = async (text: string, images?: AdapterImage[]) => {
    const c = /^\/(\S+)\s*([\s\S]*)$/.exec(text);
    if (c && (await (listed ?? commands()).catch(() => [])).some((x) => x.name === c[1])) {
      // Answers only when its turn ends; the event stream reports the turn meanwhile. Takes no system prompt.
      void api("POST", `/session/${st.sid}/command`, { command: c[1], arguments: c[2], ...(model && { model: `${model.providerID}/${model.modelID}` }), ...(effort && { variant: effort }) })
        .catch((e) => {
          fail(e);
          if (st.busy) (st.busy = false), opts.emit({ type: "turn_complete" });
        });
      return;
    }
    return api("POST", `/session/${st.sid}/prompt_async`, {
      parts: opencodeParts(text, images),
      ...(model && { model }),
      ...(effort && { variant: effort }),
      // Appended after the agent's prompt (opencode 1.19 session/llm/request.ts: `...(input.user.system ? [input.user.system] : [])`).
      ...(opts.instructions && { system: opts.instructions }),
    });
  };

  return {
    get agentSessionId() {
      return st.sid;
    },
    send(text, images) {
      if (st.busy) {
        // Mid-turn prompts join the running turn at its next step.
        chain = chain.then(() => prompt(text, images)).catch(fail);
        return;
      }
      st.busy = true;
      // No pre-tool hook in bypass, so the start checkpoint precedes the whole turn.
      chain = chain
        .then(() => opts.beforeTool())
        .then(() => prompt(text, images))
        .catch((e) => {
          st.busy = false;
          fail(e);
          opts.emit({ type: "turn_complete" });
        });
    },
    async interrupt() {
      if (st.busy) await api("POST", `/session/${st.sid}/abort`);
    },
    approve(id, decision) {
      const req = pending.get(id);
      pending.delete(id);
      if (req) api("POST", `/permission/${req}/reply`, { reply: replyOf(decision) }).catch(fail);
    },
    // summarize names a model; synchronous in opencode, while session.status/idle report it as a turn. Without
    // that idle by its response, the response ends the turn (a late idle then finds it not busy).
    compact() {
      const m = model ?? splitModel(st.model);
      if (!m) return (fail(new Error("no model to summarize with yet")), opts.emit({ type: "turn_complete" }));
      st.busy = true;
      chain = chain
        .then(() => api("POST", `/session/${st.sid}/summarize`, m))
        .then(() => mapOpencodeEvent({ type: "session.idle", properties: {} }, st).forEach(opts.emit))
        .catch((e) => {
          st.busy = false;
          fail(e);
          opts.emit({ type: "turn_complete" });
        });
    },
    commands,
    // Each prompt names its model and variant.
    async configure(c) {
      model = splitModel(c.model);
      effort = c.effort;
    },
    async stop() {
      stopped = true;
      // SIGTERM alone orphans a running bash tool (own process group); abort kills it.
      if (st.busy) await api("POST", `/session/${st.sid}/abort`).catch(() => {});
      p.kill();
      await exitOf(p);
    },
  };
}
