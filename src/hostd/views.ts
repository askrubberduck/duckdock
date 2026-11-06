// Views (protocol.ts ViewSettings): an agent chat builds files in a directory, then the view's serve shows them on a
// host port. duckdock knows this contract only, nothing of what a view draws. The chat is an adapter of its own, not a
// session: a gate's worktree has no workspace, and a view's chat is not the user's to talk to.
import { type ChildProcess, spawn } from "node:child_process";
import { cpSync, existsSync } from "node:fs";
import { join } from "node:path";
import type { AdapterFactory, AgentKind, ViewSettings, ViewState } from "../protocol.ts";
import type { Settings } from "./settings.ts";

export const viewLimits = { buildMs: 30 * 60_000, listenMs: 20_000, logChars: 2000 };
type Vars = { ticket: string; range: string; stage: ViewState["stage"] };

export function createViews(settings: Settings, adapters: (a: AgentKind) => AdapterFactory) {
  const k = (dir: string, name: string) => `${dir}\n${name}`;
  const builds = new Map<string, Promise<ViewState>>(); // under way
  const last = new Map<string, ViewState>(); // this hostd run's last build in a dir
  const serves = new Map<string, { child: ChildProcess; port: number }>();
  const of = (project: string, name: string): ViewSettings => {
    const v = settings.effective(project).views?.[name];
    if (!v) throw new Error(`no view ${name} in this project's settings`);
    return v;
  };

  // keep from main (the project's checkout) first, then one turn of the view's chat in dir. Never throws.
  async function build(project: string, main: string, dir: string, name: string, vars: Vars): Promise<ViewState> {
    const done = (state: "ready" | "failed", log?: string): ViewState => ({ name, state, stage: vars.stage, ...(log && { log: log.slice(-viewLimits.logChars) }) });
    let secrets: Record<string, string> = {}, out = "";
    try {
      const v = of(project, name);
      if (v.keep && dir !== main && existsSync(join(main, v.keep))) cpSync(join(main, v.keep), join(dir, v.keep), { recursive: true });
      const agent = v.agent ?? "claude", s = settings.spawn(agent, project, { ...(v.model && { model: v.model }) });
      secrets = s.secrets;
      const prompt = v.prompt.replaceAll("{ticket}", vars.ticket).replaceAll("{range}", vars.range).replaceAll("{stage}", vars.stage);
      let failed = false, end!: (ok: boolean) => void;
      const ended = new Promise<boolean>((r) => (end = r));
      const a = await adapters(agent)({ cwd: dir, permission: "bypass", env: s.env, binary: s.binary, model: s.model, effort: s.effort, instructions: s.instructions, trusted: s.trusted,
        beforeTool: async () => {},
        emit: (e) => {
          if (e.type === "assistant_text") out += `${e.text}\n`;
          else if (e.type === "error") (out += `${e.message}\n`), (failed = true);
          else if (e.type === "exit") (out += `${e.message}\n`), end(false);
          else if (e.type === "turn_complete") end(!failed);
        } });
      const timer = setTimeout(() => ((out += `timed out after ${viewLimits.buildMs / 60_000} min\n`), end(false)), viewLimits.buildMs);
      a.send(prompt);
      const ok = await ended;
      clearTimeout(timer);
      await a.stop().catch(() => {});
      return done(ok ? "ready" : "failed", ok ? undefined : settings.redact(out.trim(), secrets) || "the view's chat failed");
    } catch (e) {
      return done("failed", settings.redact(`${out}${(e as Error).message}`, secrets));
    }
  }

  // A free port of the OS's.
  const freePort = () => {
    const l = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } }), p = l.port;
    l.stop(true);
    return p;
  };
  const listening = (port: number) => Bun.connect({ hostname: "127.0.0.1", port, socket: { data() {} } }).then((s) => (s.end(), true), () => false);
  const kill = (c: ChildProcess) => {
    try {
      process.kill(-c.pid!, "SIGTERM");
    } catch {} // gone
  };

  return {
    state: (dir: string, name: string) => builds.has(k(dir, name)) ? { name, state: "building" as const, stage: "manual" as const } : last.get(k(dir, name)),
    // A build under way in dir is joined. onStart: it started (not joined).
    run(project: string, main: string, dir: string, name: string, vars: Vars, onStart?: () => void): Promise<ViewState> {
      of(project, name);
      const at = k(dir, name), going = builds.get(at);
      if (going) return going;
      const b = build(project, main, dir, name, vars).then((s) => (last.set(at, s), s)).finally(() => builds.delete(at));
      builds.set(at, b);
      onStart?.();
      return b;
    },
    // Its serve in dir, started unless one runs; answers once it listens.
    async serve(project: string, dir: string, name: string, want?: number): Promise<number> {
      const at = k(dir, name), was = serves.get(at);
      if (was && was.child.exitCode === null && was.child.signalCode === null) return was.port;
      const v = of(project, name), port = want ?? freePort(), se = settings.scriptEnv(project, true);
      const shell = settings.effective(project).shell || process.env.SHELL || "/bin/sh";
      const child = spawn(shell, ["-lc", v.serve.replaceAll("$PORT", String(port))], { cwd: dir, env: { ...process.env, ...se.env, PORT: String(port) }, detached: true, stdio: ["ignore", "pipe", "pipe"] });
      let out = "";
      for (const s of [child.stdout!, child.stderr!]) s.on("data", (d: Buffer) => (out = (out + d).slice(-viewLimits.logChars)));
      child.on("error", (e) => (out += e.message));
      serves.set(at, { child, port });
      for (const t = Date.now(); Date.now() - t < viewLimits.listenMs; await Bun.sleep(100)) {
        if (child.exitCode !== null || child.signalCode !== null) throw new Error(`${name}: serve exited: ${settings.redact(out.trim(), se.secrets)}`);
        if (await listening(port)) return port;
      }
      kill(child);
      throw new Error(`${name}: serve did not listen on ${port} within ${viewLimits.listenMs / 1000} s`);
    },
    // Serves in dir (all without one) stopped, their process groups.
    stop(dir?: string) {
      for (const [at, s] of serves) if (dir === undefined || at.startsWith(`${dir}\n`)) (kill(s.child), serves.delete(at));
    },
  };
}
export type Views = ReturnType<typeof createViews>;
