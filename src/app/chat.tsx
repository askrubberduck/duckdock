/** @jsxImportSource react */
// The chat feed: events grouped into turns (user bubble, one agent head, tool rows, footer), runs of
// ≥3 tool calls folded, a live timer under the running turn, and a jump-to-latest button.
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { notify, received, summary, type Key } from "../client/store.ts";
import { locale, t, tn, usd } from "../i18n/index.ts";
import type { AgentKind, ApprovalDecision, SessionEvent, SessionStatus } from "../protocol.ts";

type Ev<T extends SessionEvent["type"]> = Extract<SessionEvent, { type: T }>;
// A tool_call, its tool_result and its approval share an id (claude: approval id = toolUseID); codex
// approvals have their own id and stay a row of their own.
export interface Tool { k: "tool"; seq: number; id: string; call?: Ev<"tool_call">; result?: Ev<"tool_result">; ask?: Ev<"approval_request">; decision?: ApprovalDecision }
export type Item =
  | { k: "user"; seq: number; e: Ev<"user">; steer: boolean }
  | { k: "text"; seq: number; e: Ev<"assistant_text"> }
  | { k: "error"; seq: number; e: Ev<"error"> }
  | Tool;
export interface Group { k: "group"; seq: number; items: Item[]; tools: number; msgs: number; failed: number; names: string[] }
export interface Turn { seq: number; n?: number; start: number; last: number; started: boolean; end?: Ev<"turn_end">; cut?: boolean; items: Item[] }

// A turn runs turn_start..turn_end; a user message right before turn_start opens it, one inside it is
// steering. Events outside any turn_start (imports) make a turn of their own without a footer. A turn_start
// while a started turn lacks its turn_end (adapter exit, hostd restart) cuts that turn; its trailing user
// messages open the new one. Tool and approval ids are per turn (codex reuses rpc ids per process).
export function groupTurns(events: SessionEvent[]): Turn[] {
  const turns: Turn[] = [];
  const tools = new Map<string, Tool>();
  let cur: Turn | undefined;
  const open = (e: SessionEvent) => {
    cur = { seq: e.seq, start: e.ts, last: e.ts, started: false, items: [] };
    turns.push(cur);
    tools.clear();
    return cur;
  };
  const tool = (c: Turn, id: string, seq: number) => {
    let x = tools.get(id);
    if (!x) tools.set(id, (x = { k: "tool", seq, id })), c.items.push(x);
    return x;
  };
  for (const e of events) {
    if (e.type === "status") continue;
    const live = cur && !cur.end;
    if (e.type === "turn_start") {
      if (live && !cur!.started && cur!.items.every((i) => i.k === "user")) Object.assign(cur!, { started: true, n: e.turn, start: e.ts });
      else {
        const dead = live && cur!.started ? cur! : undefined;
        const tail = dead ? dead.items.splice(dead.items.findLastIndex((i) => i.k !== "user") + 1) : [];
        if (dead) dead.cut = true;
        Object.assign(open(e), { started: true, n: e.turn }).items.push(...tail.map((i) => ({ ...i, steer: false })));
      }
    } else if (e.type === "user") (live && cur!.started ? cur! : open(e)).items.push({ k: "user", seq: e.seq, e, steer: !!(live && cur!.started) });
    else {
      const c = live ? cur! : open(e);
      if (e.type === "turn_end") c.end = e;
      else if (e.type === "assistant_text") c.items.push({ k: "text", seq: e.seq, e });
      else if (e.type === "error") c.items.push({ k: "error", seq: e.seq, e });
      else if (e.type === "tool_call") tool(c, e.id, e.seq).call = e;
      else if (e.type === "tool_result") tool(c, e.id, e.seq).result = e;
      else if (e.type === "approval_request") tool(c, e.id, e.seq).ask = e;
      else if (e.type === "approval_resolved") tool(c, e.id, e.seq).decision = e.decision;
    }
    cur!.last = e.ts;
  }
  return turns;
}

// Always shown: user messages, errors, a pending approval, the turn's last text and, while it runs, its
// last tool. What lies between folds into a group once it holds ≥3 tools.
export function collapse(turn: Turn): (Item | Group)[] {
  const lastText = turn.items.findLast((i) => i.k === "text");
  const lastTool = turn.end ? undefined : turn.items.findLast((i) => i.k === "tool");
  const keep = (i: Item) => i.k === "user" || i.k === "error" || i === lastText || i === lastTool || (i.k === "tool" && !!i.ask && !i.decision && !turn.end);
  const out: (Item | Group)[] = [];
  let run: Item[] = [];
  const flush = () => {
    const tools = run.filter((i): i is Tool => i.k === "tool");
    if (tools.length < 3) out.push(...run);
    else out.push({
      k: "group", seq: run[0]!.seq, items: run, tools: tools.length, msgs: run.length - tools.length,
      failed: tools.filter((x) => x.result?.isError).length, names: [...new Set(tools.map(toolName))],
    });
    run = [];
  };
  for (const i of turn.items) keep(i) ? (flush(), out.push(i)) : run.push(i);
  flush();
  return out;
}

const toolName = (x: Tool) => x.call?.name ?? x.ask?.tool ?? "?";
export const duration = (turn: Turn) => (turn.end?.ts ?? turn.last) - turn.start;

const fmt = (o: Intl.DateTimeFormatOptions, ts: number) => new Intl.DateTimeFormat(locale(), o).format(ts);
const DAY = 86_400_000;
// Today: 14:32; within a week: Wed 14:32; else Oct 14, 14:32 (+ year when it differs).
export function fmtTime(ts: number, now = Date.now()) {
  const time = fmt({ hour: "2-digit", minute: "2-digit", hourCycle: "h23" }, ts);
  const day = (x: number) => new Date(x).setHours(0, 0, 0, 0);
  const days = Math.round((day(now) - day(ts)) / DAY);
  if (days === 0) return time;
  if (days > 0 && days < 7) return `${fmt({ weekday: "short" }, ts)} ${time}`;
  const year = new Date(ts).getFullYear() !== new Date(now).getFullYear();
  return `${fmt({ day: "numeric", month: "short", ...(year && { year: "numeric" }) }, ts)}, ${time}`;
}
const fullTime = (ts: number) => fmt({ dateStyle: "full", timeStyle: "medium" }, ts);

export function fmtDuration(ms: number) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return t("dur.s", { s });
  if (s < 3600) return t("dur.ms", { m: Math.floor(s / 60), s: s % 60 });
  return t("dur.hm", { h: Math.floor(s / 3600), m: String(Math.floor(s / 60) % 60).padStart(2, "0") });
}
// 0:07, 12:03, 1:02:03
export function clock(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const mm = Math.floor(s / 60) % 60, ss = String(s % 60).padStart(2, "0");
  return s < 3600 ? `${mm}:${ss}` : `${Math.floor(s / 3600)}:${String(mm).padStart(2, "0")}:${ss}`;
}

export function Elapsed({ from }: { from: number }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const i = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(i);
  }, []);
  return <span className="mono">{clock(now - from)}</span>;
}

const copy = (s: string) => navigator.clipboard.writeText(s).then(() => notify(t("chat.copied")), (e) => notify(`✕ ${e?.message ?? e}`));
const CopyBtn = ({ text }: { text: string }) => <button className="x copy" title={t("chat.copy")} onClick={() => copy(text)}>⧉</button>;

const QUESTION: Record<string, "ap.bash" | "ap.edit" | "ap.web"> = { Bash: "ap.bash", Write: "ap.edit", Edit: "ap.edit", MultiEdit: "ap.edit", NotebookEdit: "ap.edit", WebFetch: "ap.web", WebSearch: "ap.web" };

function Approval({ x, keys, approve }: { x: Tool; keys: boolean; approve: (d: ApprovalDecision, id: string) => void }) {
  const { tool, input } = x.ask!;
  const cmd = (input as { command?: unknown } | null)?.command;
  return (
    <div className="ask">
      <div className="ask-q">{QUESTION[tool] ? t(QUESTION[tool]) : t("ap.tool", { tool })}</div>
      <pre className="ask-what">{typeof cmd === "string" ? cmd : `${tool} ${summary(input)}`}</pre>
      <div className="actions">
        <button className="primary" onClick={() => approve("allow", x.id)}>{t("ev.allowBtn")}{keys && <kbd>y</kbd>}</button>
        <button onClick={() => approve("deny", x.id)}>{t("ev.denyBtn")}{keys && <kbd>n</kbd>}</button>
        <button onClick={() => approve("always", x.id)}>{t("ev.alwaysBtn")}{keys && <kbd>a</kbd>}</button>
      </div>
    </div>
  );
}

function ToolRow({ x, running }: { x: Tool; running: boolean }) {
  const bad = !!x.result?.isError || x.decision === "deny";
  const mark = bad ? "✕" : !x.call && x.ask ? "◐" : !x.result && running ? "◌" : "●";
  const out = x.result?.output ?? "";
  const [first, ...rest] = out.split("\n");
  const head = (
    <>
      <span className={`mark${bad ? " err" : mark === "◌" ? " run" : ""}`} title={mark === "◌" ? t("chat.running") : undefined}>{mark}</span>
      {" "}{toolName(x)} <span className="dim">{summary(x.call?.input ?? x.ask?.input)}</span>
      {x.decision && <span className={x.decision === "deny" ? "err" : "dim"}> · {t(`decision.${x.decision}`)}</span>}
      {!rest.length && first && <span className="res"> {first}</span>}
    </>
  );
  return rest.length
    ? <details className={`tool${x.result?.isError ? " bad" : ""}`}><summary>{head} <span className="dim">({tn("count.lines", rest.length)})</span></summary><pre>{out}</pre></details>
    : <div className="tool">{head}</div>;
}

type Approve = (d: ApprovalDecision, id: string) => void;
function ItemView({ i, running, pending, keys, approve }: { i: Item; running: boolean; pending: boolean; keys?: Tool; approve: Approve }) {
  switch (i.k) {
    case "user":
      return (
        <div className="msg-user">
          <div className="bubble">{i.e.text}</div>
          <div className="who dim">
            {i.steer && `${t("chat.steer")} · `}{t("chat.you")} · <span title={fullTime(i.e.ts)}>{fmtTime(i.e.ts)}</span> <CopyBtn text={i.e.text} />
          </div>
        </div>
      );
    case "text":
      return <div className="prose">{i.e.text}</div>;
    case "error":
      return <div className="ev-err"><pre>{i.e.message}</pre><CopyBtn text={i.e.message} /></div>;
    case "tool":
      return pending && i.ask && !i.decision ? <Approval x={i} keys={i === keys} approve={approve} /> : <ToolRow x={i} running={running} />;
  }
}

function GroupRow({ g, open, toggle, running }: { g: Group; open: boolean; toggle: () => void; running: boolean }) {
  const names = g.names.length > 4 ? `${g.names.slice(0, 4).join(", ")} +${g.names.length - 4}` : g.names.join(", ");
  return (
    <div className="group">
      <button className="group-head" aria-expanded={open} onClick={toggle}>
        {open ? "▾" : "▸"} {tn("chat.tools", g.tools)} · <span className="mono">{names}</span>
        {g.failed ? <span className="err" title={t("chat.failed", { n: g.failed })}> ✕{g.failed}</span> : null}
        {g.msgs ? <span> · {tn("chat.msgs", g.msgs)}</span> : null}
      </button>
      {open && <div className="group-body">{g.items.map((i) => <ItemView key={i.seq} i={i} running={running} pending={false} approve={() => {}} />)}</div>}
    </div>
  );
}

function TurnFooter({ turn, live, changes }: { turn: Turn; live: boolean; changes: () => void }) {
  const end = turn.end;
  if (!end) {
    return !live && (turn.cut || turn.items.some((i) => i.k === "error"))
      ? <div className="foot err">{t("chat.interrupted")} · {fmtDuration(duration(turn))}</div>
      : null;
  }
  const stat = end.diffstat ?? [];
  const final = turn.items.findLast((i) => i.k === "text");
  return (
    <div className="foot dim" title={t("chat.turnTip", { n: end.turn, start: fullTime(turn.start), end: fullTime(end.ts) })}>
      {fmtDuration(duration(turn))} · {fmtTime(end.ts)}
      {end.costUsd !== undefined && ` · ${usd(end.costUsd)}`}
      {stat.length > 0 && <> · <button className="link" title={stat.map((d) => d.path).join("\n")} onClick={changes}>{tn("count.files", stat.length)} <span className="add">+{stat.reduce((n, d) => n + d.added, 0)}</span> <span className="del">−{stat.reduce((n, d) => n + d.removed, 0)}</span></button></>}
      {final?.k === "text" && <CopyBtn text={final.e.text} />}
    </div>
  );
}

export function Chat({ k, events, agent, status, ws, dir, approve, changes }: {
  k: Key;
  events: SessionEvent[];
  agent: AgentKind;
  status: SessionStatus;
  ws: string;
  dir: string;
  approve: Approve; // y/n/a answer the latest pending approval (store.pendingApproval); its card shows the keys
  changes: () => void; // open the Changes panel
}) {
  const el = useRef<HTMLDivElement>(null);
  const [stuck, setStuck] = useState(true);
  const seen = useRef(0); // events when the user scrolled away
  const [open, setOpen] = useState<Set<number>>(new Set());
  const turns = useMemo(() => groupTurns(events).map((turn) => ({ turn, shown: collapse(turn) })), [events]);
  const busy = status === "working" || status === "needs-approval";

  useLayoutEffect(() => {
    if (stuck && el.current) el.current.scrollTop = el.current.scrollHeight;
  });
  const onScroll = () => {
    const c = el.current!;
    const atEnd = c.scrollHeight - c.scrollTop - c.clientHeight < 40;
    if (!atEnd && stuck) seen.current = events.length;
    if (atEnd !== stuck) setStuck(atEnd);
  };
  const toggle = (seq: number) => setOpen((s) => {
    const n = new Set(s);
    n.has(seq) ? n.delete(seq) : n.add(seq);
    return n;
  });
  const keys = turns.at(-1)?.turn.items.findLast((i): i is Tool => i.k === "tool" && !!i.ask && !i.decision);
  // hostd's clock may differ from ours: count from when this UI got the turn_start, else from its ts (capped at now)
  const start = events.findLast((e) => e.type === "turn_start");
  const lastStart = (start && received.get(`${k}#${start.seq}`)) ?? Math.min(Date.now(), start?.ts ?? turns.at(-1)?.turn.start ?? Date.now());

  return (
    <div className="chat-wrap">
      <div className="chat" ref={el} onScroll={onScroll}>
        {!events.length && (
          <div className="chat-start">
            <b>{agent} · {ws}</b>
            <p className="dim">{t("chat.start", { agent, dir })}</p>
          </div>
        )}
        {turns.map(({ turn, shown }, n) => {
          const live = busy && n === turns.length - 1;
          const head = shown.findIndex((i) => i.k !== "user");
          return (
            <section key={turn.seq} className="turn">
              {shown.map((i, j) => (
                <div key={i.seq} className="turn-row">
                  {j === head && <div className={`agent a-${agent}`}>◆ {agent}{!turn.end && turn.started && <span className="dim"> · {fmtTime(turn.start)}</span>}</div>}
                  {i.k === "group"
                    ? <GroupRow g={i} open={open.has(i.seq)} toggle={() => toggle(i.seq)} running={live} />
                    : <ItemView i={i} running={live} pending={live && !turn.end} keys={keys} approve={approve} />}
                </div>
              ))}
              <TurnFooter turn={turn} live={live} changes={changes} />
            </section>
          );
        })}
        {busy && <div className="working dim">{status === "working" ? "◌" : "◐"} {t(status === "working" ? "chat.working" : "chat.waiting")} <Elapsed from={lastStart} /></div>}
        {status === "released" && <div className="working dim">◌ {t("chat.released")}</div>}
      </div>
      {!stuck && (
        <button className="jump" onClick={() => (el.current!.scrollTop = el.current!.scrollHeight, setStuck(true))}>
          {t("chat.jump")}{events.length > seen.current ? ` · ${events.length - seen.current}` : ""}
        </button>
      )}
    </div>
  );
}
