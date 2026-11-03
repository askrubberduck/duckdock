import { exitOf } from "../hostd/proc.ts";
import { kindOf, type AdapterEvent, type AdapterFactory, type AdapterStart, type FileDiff, type ListModels, type Location, type ModelInfo } from "../protocol.ts";
import { readFileSync, statSync } from "node:fs";
import { basename, dirname } from "node:path";
import { capDiff, content, hunk, unified } from "../diff.ts";

// Google Antigravity's CLI (agy) in print mode over stream-json: one long-lived process runs a turn per stdin line.
// It cannot ask for approval headless: an "ask" chat runs without --dangerously-skip-permissions, so agy denies on its
// own what its settings.json does not allow, and the result's denied_actions become an error event.
// -p= goes last: -p takes the next argument as its prompt otherwise.
export const agyArgs = (o: Pick<AdapterStart, "binary" | "permission" | "model" | "effort" | "resume">) => [
  o.binary ?? "agy", "--input-format", "stream-json", "--output-format", "stream-json",
  ...(o.permission === "bypass" ? ["--dangerously-skip-permissions"] : []),
  ...(o.model ? ["--model", o.model] : []),
  ...(o.effort ? ["--effort", o.effort] : []),
  ...(o.resume ? ["--conversation", o.resume] : []),
  "-p=",
];

// text: an agent_response's streamed deltas by step index; tools: tool steps shown ACTIVE; said: the turn has text.
// before: an edit step's files as they were before it (null: none yet), for its diff; seen: files' text as the last
// read or edit step left them; read: a file's text; base: git's index copy of a file (undefined: not in git).
export const newAgyState = (read: (path: string) => string | null = readText, base: (path: string) => string | undefined = gitBase) =>
  ({ text: new Map<number, string>(), tools: new Set<number>(), said: false, before: new Map<number, (string | null)[]>(), seen: new Map<string, string | null>(), read, base });
// ponytail: a file past MAX_READ (or not text) gets no diff; stream it if big generated files matter.
const MAX_READ = 1 << 20;
function readText(path: string) {
  try {
    if (statSync(path).size > MAX_READ) return null;
    const s = readFileSync(path, "utf8");
    return s.includes("\0") ? null : s;
  } catch {
    return null;
  }
}
function gitBase(path: string) {
  try {
    const r = Bun.spawnSync(["git", "show", `:./${basename(path)}`], { cwd: dirname(path), stdout: "pipe", stderr: "ignore" });
    return r.exitCode === 0 && r.stdout.length <= MAX_READ ? r.stdout.toString() : undefined;
  } catch {
    return undefined; // its directory is gone
  }
}
const str = (v: unknown) => (typeof v === "string" ? v : v == null ? "" : JSON.stringify(v));

// The files a step names: its parameters' path-like strings (Path, AbsolutePath, TargetFile, …).
const locationsOf = (params: Record<string, unknown>): Location[] =>
  Object.entries(params).flatMap(([k, v]) => (/(path|file)$/i.test(k) && typeof v === "string" && v ? [{ path: v }] : []));

export function mapAgyEvent(m: any, st: ReturnType<typeof newAgyState>): AdapterEvent[] {
  if (m.event === "step_update") {
    const s = m.step_update, i: number = s.step_index, done = s.state !== "ACTIVE";
    // A queued line's turn (a send while one ran) begins here; hostd opened the first already.
    if (s.step_type === "user_input") return done ? [{ type: "turn_started" }] : [];
    if (s.step_type === "agent_response") {
      const text = (st.text.get(i) ?? "") + (s.text_delta ?? "");
      if (!done) return st.text.set(i, text), [];
      st.text.delete(i);
      return text.trim() ? ((st.said = true), [{ type: "assistant_text", text: text.trimEnd() }]) : [];
    }
    if (s.step_type !== "tool") return [];
    const info = s.tool_info ?? {}, id = `${s.conversation_id}:${i}`, name: string = info.name ?? s.tool_name ?? "tool", input = info.parameters ?? {};
    const locations = locationsOf(input);
    const kind = kindOf(name), call: AdapterEvent = { type: "tool_call", id, name, input, kind, ...(locations.length && { locations }) };
    if (!done) {
      if (st.tools.has(i)) return [];
      // ACTIVE can come with DONE, after the edit: the text as agy last left it, else git's, is the surer before; a
      // write of a file neither knows is a new one
      if (kind === "edit") st.before.set(i, locations.map((l) => (st.seen.has(l.path) ? st.seen.get(l.path)! : st.base(l.path) ?? (/write/i.test(name) ? null : st.read(l.path)))));
      return st.tools.add(i), [call];
    }
    // agy's edit_file and write_file report no diff and no content, only the file: the diff is its text before the
    // step (see ACTIVE above) against its text now, on this host; an output holding a diff is taken as is. A step
    // seen only DONE has nothing to diff. ponytail: a file edited outside agy since it last read it diffs those edits
    // too; a file never read, out of git and edited before ACTIVE came shows no diff;
    // one so written over shows whole.
    const output = str(info.output), isError = s.state !== "DONE", before = st.before.get(i);
    st.before.delete(i);
    const files = isError ? [] : /^@@ -\d/m.test(output) ? unified(output, locations[0]?.path)
      : (before ?? []).flatMap((b, k): FileDiff[] => {
        const path = locations[k]!.path, a = st.read(path);
        st.seen.set(path, a);
        if (a === null || a === b) return [];
        return [b === null ? { path, write: true, hunks: content(a, "+") } : { path, hunks: [hunk(b.replace(/\n$/, ""), a.replace(/\n$/, ""), 1)] }];
      });
    const diff = capDiff(files);
    if (kind === "read" && !isError) for (const l of locations) st.seen.set(l.path, st.read(l.path));
    const result: AdapterEvent = { type: "tool_result", id, output, isError, ...diff };
    return st.tools.delete(i) ? [result] : [call, result];
  }
  if (m.event !== "result") return [];
  const r = m.result, said = st.said;
  st.said = false;
  const denied: string[] = (r.denied_actions ?? []).map((d: any) => d.display_name || d.action);
  return [
    ...(!said && r.response?.trim() ? [{ type: "assistant_text" as const, text: r.response.trimEnd() }] : []),
    ...(r.status !== "SUCCESS" ? [{ type: "error" as const, message: `antigravity: ${str(r.error) || r.status || "turn failed"}` }] : []),
    ...(denied.length ? [{ type: "error" as const, message: `antigravity denied ${denied.join(", ")}: agy cannot ask for approval; allow it under permissions.allow in agy's settings.json, or use a bypass chat` }] : []),
    { type: "turn_complete" },
  ];
}

// `agy models`: "id\tName" lines (after a "Fetching…" line on stderr). The effort is part of the id.
export const agyModels = (out: string): ModelInfo[] =>
  out.split("\n").flatMap((l) => {
    const [id, name] = l.split("\t");
    return id?.trim() && name?.trim() ? [{ id: id.trim(), name: name.trim(), efforts: [] }] : [];
  });

export const listModels: ListModels = async (o) => {
  const p = Bun.spawn([o.binary ?? "agy", "models"], { cwd: o.cwd, env: { ...process.env, ...o.env }, stdin: "ignore", stdout: "pipe", stderr: "pipe", signal: o.signal });
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  if (code !== 0) throw new Error(err.trim().split("\n").at(-1) || `agy models exited with ${code}`);
  return { models: agyModels(out) };
};

// ponytail: no project prompt (instructions) nor duckdock's MCP server: agy takes neither on its command line.
export const antigravity: AdapterFactory = async (opts) => {
  let { model, effort } = opts;
  let conversation = opts.resume ?? null;
  let proc: { p: Bun.Subprocess<"pipe", "pipe", "pipe">; killed: boolean } | null = null;
  let running = 0; // lines sent whose result has not come
  let restart = false; // configure changed a flag: the next idle send starts a new process
  let queue = Promise.resolve();
  let stopped = false;
  let epoch = 0; // sends queued before an interrupt or stop are dropped
  // The written line's turn: a queued send waits for its result (or an interrupt, exit, stop) before its checkpoint.
  let turn = Promise.resolve(), endTurn = () => {};

  function start() {
    const p = Bun.spawn(agyArgs({ ...opts, model, effort, resume: conversation ?? undefined }), {
      cwd: opts.cwd,
      env: { ...process.env, ...opts.env },
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
      detached: !!opts.spawned,
    });
    const me = { p, killed: false };
    const gone = opts.spawned?.(p.pid);
    const st = newAgyState();
    let inited = false, errTail = "";
    void (async () => {
      const dec = new TextDecoder();
      for await (const c of p.stderr) errTail = (errTail + dec.decode(c, { stream: true })).slice(-2000);
    })();
    void (async () => {
      let buf = "";
      const dec = new TextDecoder();
      for await (const chunk of p.stdout) {
        buf += dec.decode(chunk, { stream: true });
        let i;
        while ((i = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, i);
          buf = buf.slice(i + 1);
          if (!line.trim() || me.killed) continue;
          let m: any;
          try {
            m = JSON.parse(line);
          } catch {
            continue; // not an event: agy's own chatter
          }
          if (m.event === "init") (inited = true), (conversation = m.conversation_id ?? conversation);
          if (m.event === "result") (running = Math.max(0, running - 1)), endTurn();
          for (const e of mapAgyEvent(m, st)) opts.emit(e.type === "turn_complete" && model ? { ...e, model } : e);
        }
      }
    })();
    void exitOf(p).then((code) => {
      gone?.();
      if (proc === me) proc = null;
      if (me.killed || stopped) return;
      running = 0;
      endTurn();
      const why = errTail.trim().split("\n").at(-1);
      opts.emit({ type: "exit", message: `agy exited${code === null ? "" : ` with ${code}`}${why ? `: ${why}` : ""}`, ...(opts.resume && !inited && { resume: true as const }) });
    });
    return me;
  }
  function kill(me: NonNullable<typeof proc>) {
    me.killed = true;
    try {
      process.kill(-me.p.pid, "SIGTERM");
    } catch {
      me.p.kill();
    }
  }

  proc = start();
  return {
    get agentSessionId() {
      return conversation;
    },
    send(text, images) {
      if (images?.length) opts.emit({ type: "error", message: "antigravity: images are not sent; agy takes text only here" });
      if (restart && !running && proc) kill(proc), (proc = null), (restart = false);
      running++;
      const e = epoch;
      // No pre-tool hook: the start checkpoint precedes the whole turn.
      const live = () => e === epoch && !stopped;
      queue = queue.then(() => turn).then(() => (live() ? opts.beforeTool() : undefined)).then(() => {
        if (!live()) return;
        proc ??= start();
        turn = new Promise((r) => (endTurn = r));
        proc.p.stdin.write(JSON.stringify({ event: "user", message: { role: "user", content: text } }) + "\n");
        proc.p.stdin.flush();
      }).catch((err) => {
        // No result will follow a line that was not written.
        endTurn();
        if (!live()) return;
        running = Math.max(0, running - 1);
        opts.emit({ type: "error", message: `antigravity: ${err.message}` });
        opts.emit({ type: "turn_complete", ...(model && { model }) });
      });
    },
    // ponytail: agy has no interrupt over stream-json; the process is killed and the next send resumes the
    // conversation (--conversation) in a new one. Queued lines go with it, and sends still waiting on their checkpoint.
    async interrupt() {
      epoch++;
      const me = proc;
      if (!running) return;
      running = 0;
      // A send in the wait queues behind this turn's turn_complete, so hostd opens its turn after the idle; then it
      // starts a fresh agy (proc cleared), not this dying one.
      const end = endTurn, held = Promise.withResolvers<void>();
      turn = held.promise;
      endTurn = () => {};
      end();
      if (me) {
        kill(me);
        if (proc === me) proc = null;
        await exitOf(me.p);
      }
      opts.emit({ type: "turn_complete", ...(model && { model }) });
      held.resolve();
    },
    approve() {}, // never asks
    async configure(c) {
      ({ model, effort } = c);
      restart = true;
    },
    async stop() {
      stopped = true;
      endTurn();
      if (!proc) return;
      kill(proc);
      await exitOf(proc.p);
    },
  };
};
