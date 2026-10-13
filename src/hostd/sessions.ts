import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import type {
  Adapter,
  AdapterEvent,
  AdapterFactory,
  AgentEvent,
  AgentKind,
  Params,
  Session,
  SessionEvent,
  SessionStatus,
  Workspace,
} from "../protocol.ts";
import type { Db } from "./db.ts";
import { checkpoint, diffRefs, diffWorking, git, head, removeCheckpoints, toplevel, worktreeAdd, worktreeRemove } from "./git.ts";

export interface Notify {
  event(e: SessionEvent): void;
  session(s: Session): void;
  removed(id: string): void;
}

interface Live {
  adapter?: Promise<Adapter>;
  instance?: Adapter;
  gen?: object; // identifies the current adapter; events from stopped ones are dropped
  turn: number;
  startTaken: boolean;
  approvals: Set<string>; // pending approval_request ids of the current adapter
  ending?: Promise<void>;
}

export function createSessions(db: Db, home: string, factory: (a: AgentKind) => AdapterFactory, notify: Notify) {
  const lives = new Map<string, Live>();
  const live = (id: string) => {
    let l = lives.get(id);
    if (!l) lives.set(id, (l = { turn: db.turns(id), startTaken: false, approvals: new Set() }));
    return l;
  };
  const must = (id: string) => {
    const s = db.get(id);
    if (!s) throw new Error(`no session ${id}`);
    return s;
  };
  // append and notify stay synchronous together: session.events reads the backlog and subscribes
  // in one tick, so a subscriber can neither miss nor double-see an event.
  const append = (id: string, e: AgentEvent) => notify.event(db.appendEvent(id, e));
  const setStatus = (id: string, status: SessionStatus) => {
    db.setStatus(id, status);
    notify.session(must(id));
  };

  const ref = (id: string, turn: number, at: "start" | "end") => `${id}-${turn}-${at}`;
  async function safeCheckpoint(id: string, name: string) {
    try {
      return await checkpoint(must(id).workspace.dir, name);
    } catch (e) {
      append(id, { type: "error", message: `checkpoint ${name} failed: ${(e as Error).message}` });
      return null;
    }
  }

  function syncAgentId(id: string, a: Adapter) {
    const s = db.get(id);
    if (s && a.agentSessionId && a.agentSessionId !== s.agentSessionId) {
      db.setAgentSessionId(id, a.agentSessionId);
      notify.session(must(id));
    }
  }

  function onEvent(id: string, e: AdapterEvent) {
    const l = live(id);
    if (l.instance) syncAgentId(id, l.instance);
    if (e.type === "turn_complete") {
      l.ending = endTurn(id, e.costUsd);
      return;
    }
    if (e.type === "exit") {
      append(id, { type: "error", message: e.message });
      setStatus(id, "error");
      void stopAdapter(id); // next send resumes a fresh process
      return;
    }
    append(id, e);
    if (e.type === "approval_request") {
      l.approvals.add(e.id);
      setStatus(id, "needs-approval");
    }
  }

  async function endTurn(id: string, costUsd?: number) {
    const l = live(id);
    l.approvals.clear();
    const { dir } = must(id).workspace;
    const end = await safeCheckpoint(id, ref(id, l.turn, "end"));
    let diffstat;
    if (end && l.startTaken) {
      diffstat = await diffRefs(dir, ref(id, l.turn, "start"), ref(id, l.turn, "end")).then((d) => d.stat, () => undefined);
    }
    if (!db.has(id)) return;
    append(id, { type: "turn_end", turn: l.turn, costUsd, diffstat });
    setStatus(id, "idle");
  }

  function adapterFor(s: Session): Promise<Adapter> {
    const l = live(s.id);
    if (l.adapter) return l.adapter;
    const gen = (l.gen = {});
    const p = factory(s.agent)({
      cwd: s.workspace.dir,
      permission: s.permission,
      resume: s.agentSessionId ?? undefined,
      emit: (e) => l.gen === gen && onEvent(s.id, e),
      beforeTool: async () => {
        if (l.gen !== gen || l.startTaken) return;
        l.startTaken = true;
        await safeCheckpoint(s.id, ref(s.id, l.turn, "start"));
      },
    }).then(
      (a) => {
        l.instance = a;
        syncAgentId(s.id, a);
        return a;
      },
      (e) => {
        l.adapter = l.gen = undefined;
        append(s.id, { type: "error", message: `agent start failed: ${(e as Error).message}` });
        setStatus(s.id, "error");
        throw e;
      },
    );
    return (l.adapter = p);
  }

  async function stopAdapter(id: string) {
    const l = lives.get(id);
    const p = l?.adapter;
    if (!l || !p) return;
    l.adapter = l.instance = l.gen = undefined;
    l.approvals.clear();
    await (await p.catch(() => null))?.stop();
  }

  function newId() {
    let id;
    do id = randomBytes(2).toString("hex");
    while (db.has(id) || lives.has(id));
    live(id); // reserve while create awaits git
    return id;
  }

  async function insert(id: string, agent: AgentKind, permission: Session["permission"], workspace: Workspace, title: string, agentSessionId: string | null) {
    db.insert({ id, agent, agentSessionId, status: "idle", permission, workspace, title, createdAt: Date.now() });
    const s = must(id);
    notify.session(s);
    return s;
  }

  // hostd restarted: nothing is running any more.
  for (const s of db.list()) {
    if (s.status === "working" || s.status === "needs-approval") {
      append(s.id, { type: "error", message: "hostd restarted" });
      db.setStatus(s.id, "idle");
    }
  }

  const api = {
    list: () => db.list(),

    async create(p: Params<"session.create">) {
      const id = newId();
      try {
        const path = resolve(p.path);
        if (!existsSync(path)) throw new Error(`no such directory: ${path}`);
        let ws: Workspace;
        if (p.mode === "worktree") {
          const repo = await toplevel(path);
          if (!repo) throw new Error(`not a git repo: ${path}`);
          const branch = p.branch ?? `duckdock/${id}`;
          const dir = join(home, "wt", `${basename(repo)}-${id}`);
          const baseSha = await head(repo);
          await worktreeAdd(repo, dir, branch);
          ws = { id, repoPath: repo, dir, mode: "worktree", branch, baseSha };
        } else {
          ws = { id, repoPath: path, dir: path, mode: "folder", branch: null, baseSha: await head(path) };
        }
        await insert(id, p.agent, p.permission ?? "bypass", ws, p.prompt?.slice(0, 60) || basename(ws.dir), null);
        if (p.prompt) await api.send({ session: id, text: p.prompt });
        return must(id);
      } catch (e) {
        if (!db.has(id)) lives.delete(id);
        throw e;
      }
    },

    async import(p: Params<"session.import">) {
      const { findAgentSession } = await import("../adapters/import.ts");
      const found = await findAgentSession(p.agent, p.agentSessionId);
      if (!found) throw new Error(`${p.agent} session ${p.agentSessionId} not found`);
      const id = newId();
      const ws: Workspace = { id, repoPath: found.cwd, dir: found.cwd, mode: "folder", branch: null, baseSha: await head(found.cwd) };
      const s = await insert(id, p.agent, p.permission ?? "bypass", ws, `${p.agent} ${p.agentSessionId.slice(0, 8)}`, p.agentSessionId);
      await adapterFor(s);
      return must(id);
    },

    async send(p: Params<"session.send">) {
      await live(p.session).ending;
      const s = must(p.session);
      if (s.status === "released") throw new Error(`session ${s.id} is released; reclaim it first`);
      append(s.id, { type: "user", text: p.text });
      if (s.status !== "working" && s.status !== "needs-approval") {
        const l = live(s.id);
        l.turn = db.turns(s.id) + 1;
        l.startTaken = false;
        append(s.id, { type: "turn_start", turn: l.turn });
        setStatus(s.id, "working");
      }
      (await adapterFor(s)).send(p.text);
      return {};
    },

    async interrupt(p: Params<"session.interrupt">) {
      must(p.session);
      await (await lives.get(p.session)?.adapter)?.interrupt();
      return {};
    },

    async approve(p: Params<"session.approve">) {
      must(p.session);
      const l = lives.get(p.session);
      // Pending requests die with their adapter (stop, exit, hostd restart).
      if (!l?.adapter || !l.approvals.delete(p.id)) throw new Error(`no pending approval ${p.id} in session ${p.session}`);
      append(p.session, { type: "approval_resolved", id: p.id, decision: p.decision });
      setStatus(p.session, "working");
      (await l.adapter).approve(p.id, p.decision);
      return {};
    },

    // Synchronous on purpose, see append.
    events: (p: Params<"session.events">) => (must(p.session), db.events(p.session, p.since)),

    async diff(p: Params<"session.diff">) {
      const { workspace: w } = must(p.session);
      if (p.turn === undefined) return diffWorking(w.dir, w.baseSha);
      return diffRefs(w.dir, ref(p.session, p.turn, "start"), ref(p.session, p.turn, "end"));
    },

    async release(p: Params<"session.release">) {
      await stopAdapter(must(p.session).id);
      setStatus(p.session, "released");
      const s = must(p.session);
      return { agentSessionId: s.agentSessionId, dir: s.workspace.dir };
    },

    async reclaim(p: Params<"session.reclaim">) {
      const s = must(p.session);
      await stopAdapter(s.id);
      setStatus(s.id, "idle");
      await adapterFor(s);
      return {};
    },

    async remove(p: Params<"session.remove">) {
      const s = must(p.session);
      const w = s.workspace;
      await stopAdapter(s.id);
      // Cleanup failures (e.g. dir already gone) leave leftovers rather than blocking the removal.
      await removeCheckpoints(w.repoPath, s.id).catch(() => {});
      if (w.mode === "worktree" && !p.keepWorktree) {
        await worktreeRemove(w.repoPath, w.dir).catch(() => {});
        await git(w.repoPath, ["worktree", "prune"]).catch(() => {}); // dir deleted by hand: unregister so branch -D works
        if (w.branch === `duckdock/${s.id}`) await git(w.repoPath, ["branch", "-D", w.branch]).catch(() => {});
      }
      db.remove(s.id);
      lives.delete(s.id);
      notify.removed(s.id);
      return {};
    },

    async stopAll() {
      await Promise.all([...lives.keys()].map(stopAdapter));
    },
  };
  return api;
}

export type Sessions = ReturnType<typeof createSessions>;
