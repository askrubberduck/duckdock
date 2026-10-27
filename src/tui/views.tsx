import { getLinkId, MouseButton, TargetChannel, type MouseEvent, type OptimizedBuffer, type SyntaxStyle } from "@opentui/core";
import { useRenderer, type BoxProps } from "@opentui/react";
import { memo, useEffect, useRef, useState, type ReactNode } from "react";
import { VERSION, type Project, type PullRequest, type ScriptState, type SessionEvent, type SessionStatus, type SettingsView, type Workspace, type WorkspaceStatus } from "../protocol.ts";
import { prOf, stackOf } from "../client/prs.ts";
import { ago, byActivity, chatMark, fmtDuration, fuzzy, imgExt, isAgentTool, kb, key, marksOf, report, setupText, state, summary, wsActive, wsLabel, type Key, type Mark } from "../client/store.ts";
import { agentNow, agentUses, agentWho, omittedOf, stepOf, thinkStep, withWho, type StepKind } from "../client/steps.ts";
import { changeOf, readLines, toolArg, toolLabel, type Change } from "../client/tools.ts";
import type { HostState } from "../client/types.ts";
import type { ChangedFile } from "../client/changes.ts";
import { t, tn, usd } from "../i18n/index.ts";
import { choiceLine, cut, cutStart, shortVer, SPIN, tabBorder, width as cols, windowStart } from "./keys.ts";
import { endsCustom, mdNode } from "./md.ts";

// The app's dark theme (app/ui/tokens.css): graphite and duck orange. Idle reads grey: accent only for focus, the
// selection, the active tab and the duck; warn only for what needs the user; err only for errors.
export const C = { dim: "#8a8a93", text: "#e8e8ec", accent: "#ee6b2b", link: "#8fb3d9", warn: "#f2c35b", err: "#f47c8a", ok: "#5fd38d", merged: "#b392f0", shell: "#f08bb0", selBg: "#2c2c30", userBg: "#3a3a40", bright: "#ffffff", bg: "#1c1c1e", diffAdd: "#1f3326", diffDel: "#3a2228", synKeyword: "#c3a6ff", synNumber: "#f5a97f", synOperator: "#7fdccb" };

export const TRUST: Record<Project["trustColor"], string> = { green: C.ok, yellow: C.warn, red: C.err, grey: C.dim };

const GLYPH: Record<SessionStatus, [string, string]> = {
  working: ["●", C.dim],
  "needs-approval": ["◐", C.warn],
  idle: ["○", C.text],
  error: ["✕", C.err],
  released: ["◌", C.dim],
};

// #N in the colour of its state: draft and closed dim, merged purple, open by its checks (failing red, running
// plain with a dim … after it in the tree).
const prColor = (p: PullRequest) =>
  p.state === "merged" ? C.merged : p.state !== "open" || p.draft ? C.dim : p.checks === "fail" ? C.err : p.checks === "pending" ? C.text : C.ok;
export const prsOf = (host: string, project: string) => state.prs.get(key(host, project));

// One 120 ms tick for every spinner (marks, the ripple, the terminal title), running only while one is drawn.
const ticking = new Set<() => void>();
let ticker: ReturnType<typeof setInterval> | undefined;
export function onTick(f: () => void) {
  ticking.add(f);
  ticker ??= setInterval(() => ticking.forEach((g) => g()), 120);
  return () => {
    ticking.delete(f);
    if (!ticking.size) (clearInterval(ticker), (ticker = undefined));
  };
}
const useTick = (on: boolean) => {
  const [, tick] = useState(0);
  useEffect(() => (on ? onTick(() => tick((n) => n + 1)) : undefined), [on]);
};

// A chat's mark (store.ts markOf), or for a workspace the most urgent of its chats'. working spins while drawn.
// input is a warn badge " ! ", taking a space on each side from pre and post where they have one.
const MARK: Record<Mark, [string, string]> = { input: ["!", C.warn], working: ["", C.dim], error: ["✕", C.err], unread: ["●", C.text], bg: ["⧗", C.dim] };
function MarkText({ m, on, none = " ", pre = "", post = "", fg: over }: { m?: Mark; on: boolean; none?: string; pre?: string; post?: string; fg?: string }) {
  useTick(m === "working");
  const [g, fg] = m ? MARK[m] : [none, C.dim];
  if (m === "input" && on && !over) {
    const l = pre.endsWith(" ") ? 1 : 0, r = post.startsWith(" ") ? 1 : 0;
    return <text fg={C.dim} flexShrink={0}>{pre.slice(0, pre.length - l)}<span fg={C.bg} bg={C.warn}> ! </span>{post.slice(r)}</text>;
  }
  return <text fg={over ?? (on ? fg : C.dim)} flexShrink={0}>{pre}{m === "working" ? SPIN[Math.floor(Date.now() / 120) % SPIN.length] : g}{post}</text>;
}
// Project and host rows: their chats' most urgent mark after the name, and how many are unread.
const marksTail = (h: HostState, ss: HostState["sessions"], sel = false) => {
  const { mark: m, unread } = marksOf(h.name, ss);
  return <>{m && m !== "unread" && <MarkText m={m} on={h.connected} pre=" " />}{unread ? <text fg={sel && h.connected ? C.text : C.dim} flexShrink={0}> ●{unread}</text> : null}</>;
};
// A host row's hostd version: dim; a warn badge (R restarts it) when it and this client differ, * when only the
// build ids do.
function HostVer({ h }: { h: HostState }) {
  if (!h.version) return null;
  const v = shortVer(h.version), star = h.outdated && v === shortVer(VERSION) ? "*" : "";
  if (!h.outdated) return <span fg={C.dim}> {v}</span>;
  return <> <span fg={C.bg} bg={C.warn}> {t(h.outdated === "hostd" ? "side.hostdOld" : "side.hostdNewer", { v: v + star })}{h.connected && " R"} </span></>;
}

// A list row; only rows with an id can be selected. The selection shows as › so it reads without colour.
export interface Row { id?: string; node: (sel: boolean, focused: boolean) => ReactNode }
const mark = (sel: boolean) => (sel ? "›" : " ");
const bg = (sel: boolean, focused: boolean) => (sel && focused ? C.selBg : undefined);

// Workspaces panel: host > project (p:host/id) > workspace (w:host/id). A filter keeps matching workspaces
// and their project.
export function wsRows(q: string): Row[] {
  return state.hosts.flatMap((h) => {
    const on = h.connected;
    const projects = h.projects.map((p) => ({
      p,
      wss: byActivity(h, h.workspaces.filter((w) => w.projectId === p.id && (!q || fuzzy(q, `${h.name} ${p.name} ${wsLabel(w)} ${w.name} ${w.branch ?? ""}`)))),
    })).filter(({ p, wss }) => !q || wss.length || fuzzy(q, `${h.name} ${p.name}`));
    if (q && !projects.length) return [];
    const host: Row = {
      node: () => (
        <box key={h.name} flexDirection="row" height={1} flexShrink={0}><text fg={on ? C.text : C.dim} wrapMode="none" flexShrink={0}><b>{h.name}</b><HostVer h={h} />{on ? "" : ` (${t("common.disconnected")})`}{!on && h.error && <span fg={C.err}> · {h.error}</span>}</text>{marksTail(h, h.sessions)}</box>
      ),
    };
    return [host, ...projects.flatMap(({ p, wss }): Row[] => [
      {
        id: `p:${h.name}/${p.id}`,
        node: (sel, f) => (
          <box key={p.id} backgroundColor={bg(sel, f)} flexDirection="row" height={1} flexShrink={0}>
            <text fg={on ? C.text : C.dim} wrapMode="none" flexShrink={0}>{mark(sel)} {p.name}</text>
            {marksTail(h, h.sessions.filter((s) => s.workspace.projectId === p.id), sel)}
          </box>
        ),
      },
      ...wss.map((w): Row => ({
        id: `w:${h.name}/${w.id}`,
        node: (sel, f) => {
          const ss = h.sessions.filter((s) => s.workspace.id === w.id);
          const { mark: m, unread } = marksOf(h.name, ss);
          const pr = prOf(prsOf(h.name, p.id)?.prs ?? [], w.branch);
          const label = wsLabel(w), at = wsActive(h, w);
          return (
            <box key={w.id} backgroundColor={bg(sel, f)} flexDirection="row" height={1} flexShrink={0}>
              <MarkText m={m} on={on} none={ss.length ? " " : "·"} pre={`${mark(sel)} `} post=" " />
              <text fg={on && !w.archivedAt ? C.text : C.dim} flexGrow={1} wrapMode="none"><b>{label}</b></text>
              {w.archivedAt ? <text fg={C.dim} flexShrink={0}> {w.movedTo ? t("move.movedTo", { host: w.movedTo.host }) : t("tui.archived")}</text> : pr ? <text fg={on ? prColor(pr) : C.dim} flexShrink={0}> #{pr.number}{pr.state === "open" && pr.checks === "pending" && <span fg={C.dim}>…</span>}</text> : null}
              {w.setup?.state === "failed" ? <text fg={C.err} flexShrink={0}> {t("tui.setupFailed")}</text> : null}
              {w.running ? <text fg={on ? C.ok : C.dim} flexShrink={0}> ▶{w.running}</text> : null}
              {unread ? <text fg={sel && on ? C.text : C.dim} flexShrink={0}> {unread}</text> : null}
              {at ? <text fg={C.dim} flexShrink={0}> {ago(Date.now() - at)}</text> : null}
            </box>
          );
        },
      })),
    ])];
  });
}

// Anything clickable: a box that runs click on a press and takes the selection tone while the pointer is over it
// (the terminal's motion tracking, which the renderer turns on); its own background, a keyboard selection's, wins.
export function Click({ click, backgroundColor, children, ...p }: BoxProps & { click: (m: MouseEvent) => void }) {
  const [over, setOver] = useState(false);
  return (
    <box flexDirection="row" flexShrink={0} {...p} backgroundColor={backgroundColor ?? (over ? C.selBg : undefined)}
      onMouseDown={click} onMouseOver={() => setOver(true)} onMouseOut={() => setOver(false)}>{children}</box>
  );
}

// The open workspace's chats as tabs in the chat view's top border (keys.ts tabBorder), the chat's info dim at its
// right: ` n m title │`, n the digit alt opens it with. The open one is dark on the accent, which reads on dark and light
// terminals alike (selBg barely shows); the hidden ones are counted, then +. A click picks a tab (a count: the
// nearest hidden one); + starts a new chat. Then the workspace's other tabs (changes, scripts), each with a note in
// its colour (a count, a state).
export interface Extra { on: boolean; label: string; note?: string; noteFg?: string; click: () => void }
export const extraText = (x: Extra) => ` ${x.label}${x.note ? ` ${x.note}` : ""} `;
export function Tabs({ h, keys, open, width, head, info, focused, pick, add, extra }: {
  h: HostState; keys: Key[]; open: Key | undefined; width: number; head: string; info: string; focused: boolean; pick: (k: Key) => void; add: () => void;
  extra: Extra[]; // after the chats' (on: shown instead of the chat)
}) {
  const ss = keys.map((k) => h.sessions.find((s) => key(h.name, s.id) === k)!);
  const ms = ss.map((s) => chatMark(h.name, s));
  const at = keys.indexOf(open ?? "");
  const xw = extra.reduce((n, x) => n + cols(extraText(x)) + 1, 0); // each after a │
  const { b, info: shown, fill } = tabBorder(ss.map((s, i) => ({ title: s.title || s.id, mark: ms[i] })), at, head, info, width - xw);
  const on = h.connected, line = focused ? C.accent : C.dim;
  return (
    <box flexDirection="row" height={1} flexShrink={0}>
      <text fg={line} flexShrink={0} wrapMode="none">┌─<span fg={focused ? C.accent : C.text}>{head}</span></text>
      {b.left ? <Click click={() => pick(keys[b.left - 1]!)}><text fg={C.dim} wrapMode="none"> ‹ {b.left}{b.leftMark && <span fg={MARK[b.leftMark][1]}> {MARK[b.leftMark][0] || "◐"}</span>} </text></Click> : null}
      {b.shown.map(({ i, title }) => {
        const sel = i === at, fg = sel ? C.bg : undefined;
        return (
          <box key={keys[i]} flexDirection="row" flexShrink={0}>
            <Click click={() => pick(keys[i]!)} backgroundColor={sel ? (on ? C.accent : C.dim) : undefined}>
              <text fg={fg ?? C.dim} flexShrink={0} wrapMode="none"> {i < 9 ? i + 1 : " "}</text>
              <MarkText m={ms[i]} on={on} fg={fg} none={ss[i]!.status === "released" ? "◌" : " "} pre=" " post=" " />
              <text fg={fg ?? (!on ? C.dim : ms[i] === "input" ? C.warn : C.text)} flexShrink={0} wrapMode="none">{sel || ms[i] === "unread" ? <b>{title}</b> : title} </text>
            </Click>
            <text fg={C.dim} flexShrink={0} wrapMode="none">│</text>
          </box>
        );
      })}
      {b.right ? <Click click={() => pick(keys[keys.length - b.right]!)}><text fg={C.dim} wrapMode="none"> {b.rightMark && <span fg={MARK[b.rightMark][1]}>{MARK[b.rightMark][0] || "◐"} </span>}{b.right} › </text></Click> : null}
      <Click click={add}><text fg={C.dim} wrapMode="none"> + </text></Click>
      {extra.map((x) => (
        <box key={x.label} flexDirection="row" flexShrink={0}>
          <text fg={C.dim} flexShrink={0} wrapMode="none">│</text>
          <Click click={x.click} backgroundColor={x.on ? (on ? C.accent : C.dim) : undefined}>
            <text fg={x.on ? C.bg : C.text} flexShrink={0} wrapMode="none"> {x.on ? <b>{x.label}</b> : x.label}{x.note && <span fg={x.on ? C.bg : x.noteFg ?? C.dim}> {x.note}</span>} </text>
          </Click>
        </box>
      ))}
      <text fg={line} flexShrink={0} wrapMode="none">{"─".repeat(fill)}{shown && <span fg={C.dim}> {shown} </span>}─┐</text>
    </box>
  );
}

// A changed file's line, width columns: its status (coloured), name, dir (dim, its start cut), +N -M at the right.
const STATUS_FG = { A: C.ok, M: C.warn, D: C.err, R: C.text };
export function FileLine({ f, width: w, indent = "", dir, sel }: { f: ChangedFile; width: number; indent?: string; dir: boolean; sel: boolean }) {
  const stat = `+${f.added} -${f.removed}`, room = Math.max(1, w - cols(indent) - 2 - cols(stat) - 1);
  const name = cut(f.name, room), left = room - cols(name) - 1;
  const d = dir && f.dir && left > 2 ? cutStart(f.dir, left) : "";
  return (
    <text height={1} flexShrink={0} wrapMode="none">
      {indent}<span fg={STATUS_FG[f.status]}>{f.status}</span> <span fg={sel ? C.bright : C.text}><b>{name}</b></span>{d && <span fg={C.dim}> {d}</span>}
      {" ".repeat(Math.max(0, room - cols(name) - (d ? cols(d) + 1 : 0)))} <span fg={C.ok}>+{f.added}</span> <span fg={C.err}>-{f.removed}</span>
    </text>
  );
}

export const textRow = (id: string, left: string, right: string, fg = C.text): Row => ({
  id,
  node: (sel, f) => (
    <box key={id} backgroundColor={bg(sel, f)} flexDirection="row" height={1} flexShrink={0}>
      <text fg={fg} flexGrow={1} wrapMode="none">{mark(sel)} {left}</text>
      <text fg={C.dim} flexShrink={0} wrapMode="none"> {right}</text>
    </box>
  ),
});

// A side panel: a bordered list with an "N of M" footer at the bottom border's right, a dim note at its left (this
// client's version; its last word alone when narrow) while both fit.
export function Panel({ title, focused, height, width, rows, sel, pick, note = "" }: {
  title: string; focused: boolean; height: number; width: number; rows: Row[]; sel: string | undefined; pick: (id: string) => void; note?: string;
}) {
  const head = `${focused ? "» " : ""}${title}`;
  const inner = Math.max(1, height - 2);
  const i = rows.findIndex((r) => r.id !== undefined && r.id === sel);
  const ids = rows.filter((r) => r.id !== undefined);
  const start = windowStart(Math.max(i, 0), rows.length, inner);
  const at = ids.findIndex((r) => r.id === sel);
  // The bottom border is drawn here: a box's bottomTitle takes its title's colour, and the counter is dim.
  const line = focused ? C.accent : C.dim, n = ids.length ? cut(` ${at + 1}/${ids.length} `, width - 4) : "";
  const fits = (s: string) => !!s && cols(s) + 7 + cols(n) <= width; // its spaces and a ─ each side
  const short = note.split(" ").at(-1)!, v = fits(note) ? ` ${note} ` : fits(short) ? ` ${short} ` : ""; // "duckdock 0.2.45", else "0.2.45"
  return (
    <box height={height} flexShrink={0} flexDirection="column">
      <box border={["top", "left", "right"]} borderColor={line} title={cut(head, width - 4)} titleColor={focused ? C.accent : C.text} flexGrow={1} flexDirection="column">
        {rows.slice(start, start + inner).map((r) => r.id === undefined ? r.node(false, focused)
          : <Click key={r.id} flexDirection="column" click={() => pick(r.id!)}>{r.node(r.id === sel, focused)}</Click>)}
      </box>
      <text fg={line} height={1} flexShrink={0} wrapMode="none">└{v && <>─<span fg={C.dim}>{v}</span></>}{"─".repeat(Math.max(0, width - 3 - cols(n) - (v ? cols(v) + 1 : 0)))}<span fg={C.dim}>{n}</span>─┘</text>
    </box>
  );
}

// A handoff's other end: that chat on the host of chat `near`, or undefined once it is gone.
export const chatNear = (near: string, id: string) => state.hosts.find((h) => h.sessions.some((s) => s.id === near))?.sessions.find((s) => s.id === id);

// A transcript entry: an event, or a tool call with its result and (an Agent's) subagent steps. size counts the
// events in it, so a memo'd entry redraws only when one joined it; the tree is rebuilt per events change.
// of: on a background Agent's second result (its end, after the placeholder), the call; it is an entry of its own.
// end: a shell's shell_end. ms: on a turn_end, the turn's duration since its turn_start.
// step: an Agent call's latest progress event.
export interface Node { e: SessionEvent; res?: Extract<SessionEvent, { type: "tool_result" }>; end?: Extract<SessionEvent, { type: "shell_end" }>; kids: Node[]; size: number; up?: Node; of?: Node; ms?: number; step?: Extract<SessionEvent, { type: "progress" }> }
export function tree(es: SessionEvent[]): Node[] {
  const top: Node[] = [], calls = new Map<string, Node>(), shells = new Map<string, Node>();
  const bump = (n?: Node) => { for (; n; n = n.up) n.size++; };
  let start: number | undefined;
  for (const e of es) {
    if (e.type === "turn_start") start = e.ts;
    if (e.type === "shell_end") {
      const sh = shells.get(e.id);
      if (sh) (sh.end = e), sh.size++;
      continue;
    }
    if (e.type === "progress") {
      const c = calls.get(e.parent);
      if (c) (c.step = e), bump(c);
      continue;
    }
    const c = e.type === "tool_result" ? calls.get(e.id) : undefined;
    const end = c?.res && c.e.type === "tool_call" && isAgentTool(c.e.name);
    if (c && !end) { c.res = e as Node["res"]; bump(c); continue; }
    const up = "parent" in e && e.parent ? calls.get(e.parent) : undefined;
    const n: Node = { e, kids: [], size: 1, up, ...(end && { of: c }), ...(e.type === "turn_end" && start !== undefined && { ms: e.ts - start }) };
    if (e.type === "tool_call") calls.set(e.id, n);
    if (e.type === "shell") shells.set(e.id, n);
    (up ? up.kids : top).push(n);
    bump(up);
  }
  return top;
}
// A plain left click on a link (OpenTUI's markdown marks bare URLs and [label](url)) hands go its whole URL, even
// wrapped or cut: the press notes the cell and its link, any drag (it selects) forgets them, and the release on
// that cell opens the link only if it is still the one pressed. The link under the pointer is drawn bright.
const BRIGHTEN = new Float32Array([0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1]); // halfway to white
export function useLinkClick(go: (url: string) => void) {
  const r = useRenderer();
  const press = useRef<{ x: number; y: number; url: string } | null>(null);
  // The pointer's cell; its link is read off the frame being drawn, so text moving under a still pointer counts.
  // ponytail: a render per pointer move over the transcript.
  const over = useRef<{ x: number; y: number } | null>(null);
  useEffect(() => {
    const draw = (buf: OptimizedBuffer) => {
      const p = over.current;
      if (!p) return;
      const at = buf.buffers.attributes, id = getLinkId(at[p.y * buf.width + p.x] ?? 0), m: number[] = [];
      if (!id) return;
      for (let i = 0; i < at.length; i++) if (getLinkId(at[i]!) === id) m.push(i % buf.width, Math.floor(i / buf.width), 1);
      buf.colorMatrix(BRIGHTEN, new Float32Array(m), 1, TargetChannel.FG);
    };
    r.addPostProcessFn(draw);
    return () => r.removePostProcessFn(draw);
  }, []);
  const hover = (m: MouseEvent | null) => ((over.current = m && { x: m.x, y: m.y }), r.requestRender());
  return {
    onMouseMove: hover,
    onMouseOver: hover, // also after a render puts another renderable under the pointer
    onMouseOut: () => hover(null),
    onMouseDown: (m: MouseEvent) => {
      const url = m.button === MouseButton.LEFT && r.getLinkAt(m.x, m.y);
      press.current = url ? { x: m.x, y: m.y, url } : null;
    },
    onMouseDrag: () => void (press.current = null),
    onMouseUp: (m: MouseEvent) => {
      const p = press.current;
      press.current = null;
      if (p && p.x === m.x && p.y === m.y && r.getLinkAt(m.x, m.y) === p.url) go(p.url);
    },
  };
}
const MD = mdNode(C);
// A last block of mdNode's leaves a blank row below; the negative margin takes it back.
const Md = ({ text, syntax }: { text: string; syntax: SyntaxStyle }) =>
  <markdown content={text} syntaxStyle={syntax} fg={C.text} renderNode={MD} marginBottom={endsCustom(text) ? -1 : 0} />;
const Gutter = ({ g, fg, top = 0, children }: { g: string; fg: string; top?: number; children: ReactNode }) => (
  <box flexDirection="row" flexShrink={0} marginTop={top}><text fg={fg} width={g.length} flexShrink={0}>{g}</text><box flexGrow={1} flexShrink={1}>{children}</box></box>
);

// An edit's or write's summary line, then its lines (numbered when known, -/+ on red/green): the first DIFF, all when open.
const DIFF = 10;
function Diff({ ch, open }: { ch: Change; open: boolean }) {
  const ls = open ? ch.lines : ch.lines.slice(0, DIFF);
  const w = String(Math.max(0, ...ls.map((l) => l.n))).length;
  return (
    <box flexDirection="column" flexShrink={0}>
      <text fg={C.dim}>{ch.write ? tn("tool.wrote", ch.lines.length, { path: ch.path }) : t("tool.updated", { path: ch.path, adds: tn("tool.adds", ch.add), dels: tn("tool.dels", ch.del) })}</text>
      {ls.map((l, i) => (
        <text key={i} fg={C.text} bg={l.k === "+" ? C.diffAdd : l.k === "-" ? C.diffDel : undefined} wrapMode="none" flexShrink={0}>
          <span fg={C.dim}>{l.n ? String(l.n).padStart(w) : " ".repeat(w)}</span> {l.k === " " ? " " : <span fg={l.k === "+" ? C.ok : C.dim}>{l.k}</span>} {l.s}
        </text>
      ))}
      {ls.length < ch.lines.length ? <text fg={C.dim}>… {tn("count.lines", ch.lines.length - ls.length)}</text>
        : ch.capped && <text fg={C.dim}>… {t("tool.capped")}</text>}
    </box>
  );
}

// One codex change: an update's unified diff; an add or delete (kind "add" or { type: "add" }) sends the file's
// content instead, all + or all - lines.
function codexChange(c: Record<string, unknown>): Change | null {
  const to = (c.kind as { move_path?: unknown } | undefined)?.move_path; // a rename
  const path = `${typeof c.path === "string" ? c.path : ""}${typeof to === "string" && to ? ` → ${to}` : ""}`, diff = c.diff as string;
  const kind = typeof c.kind === "string" ? c.kind : (c.kind as { type?: unknown } | undefined)?.type;
  if (!diff) return { path, write: false, capped: false, add: 0, del: 0, lines: [] };
  if ((kind !== "add" && kind !== "delete") || /^@@ /m.test(diff)) {
    const ch = changeOf("Edit", { changes: [{ path }] }, diff);
    return ch && { ...ch, path };
  }
  const k = kind === "add" ? "+" : "-";
  const lines = diff.replace(/\n$/, "").split("\n").map((s, i) => ({ k, n: i + 1, s } as const));
  return { path, write: false, capped: false, add: k === "+" ? lines.length : 0, del: k === "-" ? lines.length : 0, lines };
}

// What a pending approval would do, in full: a command with all its lines (and cwd, reason), an edit or write as
// its diff (codex's fileChange: its unified diff, and the root it would open for writes), else the input as JSON.
// hidden: characters the adapter cut for transport, which allowing grants too.
function Asked({ tool, input, hidden }: { tool: string; input: unknown; hidden?: number }) {
  const o = (input ?? {}) as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === "string" ? v : undefined);
  // codex: changes [{ path, kind, diff }], or one diff for the lot
  const one = str(o.diff), changes = Array.isArray(o.changes) ? (o.changes as Record<string, unknown>[]) : [];
  // a change with no diff (cut whole for transport) still shows its path, unless one diff covers them all
  const shown = (c: Record<string, unknown>) => str(c.diff) || (!one && str(c.path));
  const chs = changes.some(shown) ? changes.flatMap((c) => (shown(c) ? [codexChange({ ...c, diff: str(c.diff) ?? "" })] : []))
    : one ? [changeOf("Edit", { changes: [{ path: str(o.path) ?? one.match(/^\+\+\+ b\/(.+)$/m)?.[1] ?? "" }] }, one)]
    : [changeOf(tool, input)];
  const ch = chs.filter((x) => x !== null);
  const note = (s: string | undefined) => s ? <text fg={C.dim}>{s}</text> : null;
  const net = o.network as Record<string, unknown> | undefined; // codex: a command's network ask
  return (
    <box flexDirection="column" flexShrink={0}>
      {ch.length ? ch.map((x, i) => <box key={i} flexDirection="column" flexShrink={0}><Diff ch={x} open />{!x.lines.length && <text fg={C.warn}>{t("ap.noDiff")}</text>}</box>)
        : str(o.command) !== undefined ? <text fg={C.text} wrapMode="char">{str(o.command)}</text>
        : <text fg={C.text} wrapMode="char">{typeof input === "string" ? input : JSON.stringify(input, null, 2)}</text>}
      {note(str(o.cwd))}
      {note(str(o.grantRoot) && t("tui.grantRoot", { root: str(o.grantRoot)! }))}
      {note(net && str(net.host) && t("ap.network", { url: `${str(net.protocol) ?? "https"}://${str(net.host)}` }))}
      {note(str(o.reason))}
      {!!hidden && <text fg={C.warn}>{tn("ap.hidden", hidden)}</text>}
    </box>
  );
}

const SHELL = 20; // a shell's output lines shown while not open
// A collapsed output in one row: its first line, clipped by the row, then how many lines follow.
function FirstLine({ out, fg }: { out: string; fg: string }) {
  const ls = out.split("\n");
  return (
    <box flexDirection="row" height={1} flexShrink={0}>
      <text fg={fg} wrapMode="none" flexShrink={1}>{ls[0] || t("ev.noOutput")}</text>
      {ls.length > 1 && <text fg={fg} wrapMode="none" flexShrink={0}> ({tn("count.lines", ls.length - 1)})</text>}
    </box>
  );
}
const KIND: Record<StepKind, string> = { think: "✻", shell: "$", read: "≡", edit: "✎", search: "⌕", web: "◍", skill: "✦", agent: "◆", mcp: "⊞", todo: "☐", tool: "•" };
// Claude Code's look: ● text as markdown, ● Tool(arg) with ⎿ its result, a blank row between entries. open: results
// in full and subagent steps nested, else first lines and a count.
// width: the transcript's, for the one-line tool headers. A step is one row until open: its kind, title, preview and,
// at the right, an edit's +/- or a failure's line; a click on it (toggle) opens that one alone.
export const Entry = memo(function Entry({ n, pending, open, syntax, width, toggle }: { n: Node; pending: boolean; open: boolean; syntax: SyntaxStyle; width: number; toggle?: (seq: number) => void }): ReactNode {
  const e = n.e;
  switch (e.type) {
    case "user":
      return (
        <box flexDirection="column" marginTop={1} flexShrink={0}>
          <box backgroundColor={C.userBg} flexShrink={0}><text fg={C.bright}>❯ {e.text}</text></box>
          {e.images?.map((x) => <text key={x.id} fg={C.dim}>  {t("attach.sent", { ext: imgExt(x.mime), size: kb(x.bytes) })}</text>)}
        </box>
      );
    case "assistant_text":
      return <Gutter g="● " fg={C.text} top={1}><Md text={e.text} syntax={syntax} /></Gutter>;
    case "thinking": {
      const first = thinkStep(e.text).preview;
      return (
        <Click flexDirection="column" marginTop={1} click={(m) => m.button === MouseButton.LEFT && toggle?.(e.seq)}>
          <text fg={C.dim} wrapMode="none"><span fg={C.merged}>{KIND.think}</span> <b>{t("step.thinking")}</b>{!open && cut(`  ${first}`, width - 3 - t("step.thinking").length)}</text>
          {open && <Gutter g="  ⎿  " fg={C.dim}><text fg={C.dim}>{e.text.trim()}</text></Gutter>}
        </Click>
      );
    }
    case "tool_call": {
      const r = n.res, arg = toolArg(e.name, e.input);
      const agent = n.kids.length > 0 || isAgentTool(e.name), calls = n.kids.flatMap((k) => (k.e.type === "tool_call" ? [k.e] : []));
      const now = agentNow(n.step, calls.at(-1)), uses = agentUses(calls.length, n.step);
      if (!open && !agent) {
        const s = stepOf(e.name, e.input, r), ch = s.change;
        const right = s.error ? ` ${s.error}` : ch ? ` +${ch.add} -${ch.del}` : e.name === "Read" && r ? ` ${tn("tool.read", readLines(r.output))}` : "";
        const rw = Math.min(right.length, Math.floor(width / 3)), title = cut(s.title, width - 2 - rw);
        return (
          <Click marginTop={1} click={(m) => m.button === MouseButton.LEFT && toggle?.(e.seq)}>
            <text fg={s.isError ? C.err : C.text} wrapMode="none" flexShrink={0}><span fg={!r ? C.dim : s.isError ? C.err : C.ok}>{KIND[s.kind]}</span> <b>{title}</b></text>
            <text fg={C.dim} wrapMode="none" flexGrow={1} flexShrink={1}>{cut(`  ${s.preview}`, Math.max(0, width - 2 - title.length - rw))}</text>
            {right && <text fg={s.isError ? C.err : C.dim} wrapMode="none" flexShrink={0}>{ch ? <> <span fg={C.ok}>+{ch.add}</span> <span fg={C.dim}>-{ch.del}</span></> : cut(right, rw)}</text>}
          </Click>
        );
      }
      const out = r ? report(r.output).trimEnd() : "";
      const ch = r && !r.isError && !agent ? changeOf(e.name, e.input, r.output, r.patch, r.patchCut) : null;
      const read = e.name === "Read" && r && !r.isError;
      const name = ch && !ch.write ? "Update" : toolLabel(e.name), what = ch?.path || arg, who = agent ? agentWho(e.input) : undefined, room = width - 2 - name.length;
      return (
        <box flexDirection="column" marginTop={1} flexShrink={0}>
          <Click click={(m) => m.button === MouseButton.LEFT && toggle?.(e.seq)}><text fg={C.text} wrapMode="none" flexGrow={1}><span fg={!r ? C.dim : r.isError ? C.err : C.ok}>●</span> <b>{cut(name, width - 2)}</b>{who ? <>{cut("(", room)}<span fg={C.text}>{cut(who, room - 1)}</span>{cut(` · ${what})`, room - 1 - who.length)}</> : cut(what ? `(${what})` : "", room)}</text></Click>
          {agent && (open
            ? <box flexDirection="column" paddingLeft={2} flexShrink={0}>{n.kids.map((k) => <Entry key={k.e.seq} n={k} pending={false} open syntax={syntax} width={width - 2} />)}</box>
            : <text fg={C.dim} wrapMode="none">{cut(`  ⎿  ${tn("count.toolUses", uses)} · ${t(!r ? "ev.running" : r.isError ? "ev.failed" : "ev.done")}${!r && now ? ` · ${now}` : ""}`, width)}</text>)}
          {r && <Gutter g="  ⎿  " fg={r.isError ? C.err : C.dim} top={open && n.kids.length ? 1 : 0}>
            {ch ? <Diff ch={ch} open={open} />
              : open && agent && !r.isError ? <Md text={out} syntax={syntax} />
              : open || read ? <text fg={r.isError ? C.err : C.dim}>{open ? out || t("ev.noOutput") : tn("tool.read", readLines(out))}</text>
              : <FirstLine out={out} fg={r.isError ? C.err : C.dim} />}
          </Gutter>}
        </box>
      );
    }
    case "tool_result": { // a background agent's end, else one whose call is not in the log
      const call = n.of?.e;
      if (call?.type !== "tool_call") return <Gutter g="  ⎿  " fg={e.isError ? C.err : C.dim}><FirstLine out={report(e.output)} fg={e.isError ? C.err : C.dim} /></Gutter>;
      const out = report(e.output).trim(), done = t(e.isError ? "ev.failed" : "ev.finished"), lead = withWho(agentWho(call.input), "");
      return (
        <box flexDirection="column" marginTop={1} flexShrink={0}>
          <text fg={C.text} wrapMode="none"><span fg={e.isError ? C.err : C.ok}>●</span> {call.name} <b fg={C.text}>{lead}"{cut(summary(call.input), width - 6 - call.name.length - done.length - lead.length)}"</b> {done}</text>
          <Gutter g="  ⎿  " fg={C.dim}>
            {open ? <Md text={out} syntax={syntax} />
              : <FirstLine out={out} fg={C.dim} />}
          </Gutter>
        </box>
      );
    }
    case "shell": { // ! command, then its output (dim, the first SHELL lines unless open) and a failed exit
      const end = n.end, lines = end?.output.trimEnd().split("\n") ?? [], shown = open ? lines : lines.slice(0, SHELL);
      const bad = !!end && end.exitCode !== 0;
      return (
        <box flexDirection="column" marginTop={1} flexShrink={0}>
          <text fg={C.text} wrapMode="none"><span fg={!end ? C.dim : bad ? C.err : C.ok}>!</span> <b>{cut(e.command.split("\n")[0]!, width - 2)}</b></text>
          <Gutter g="  ⎿  " fg={bad ? C.err : C.dim}>
            <text fg={C.dim}>{!end ? t("ev.running")
              : `${end.cut ? `… ${t("shell.cut")}\n` : ""}${shown.join("\n") || t("ev.noOutput")}${shown.length < lines.length ? `\n… ${tn("count.lines", lines.length - shown.length)}` : ""}`}</text>
            {bad && <text fg={C.err}>{end!.exitCode === null ? t("shell.killed") : t("shell.exit", { code: end!.exitCode })}</text>}
          </Gutter>
        </box>
      );
    }
    case "shell_end":
      return null;
    case "approval_request":
      return pending
        ? <box flexDirection="column" marginTop={1} flexShrink={0}>
          <text fg={C.warn} bg={C.selBg}>◐ {t("ev.allow")} {toolLabel(e.tool)}?</text>
          <Gutter g="  ⎿  " fg={C.warn}><Asked tool={e.tool} input={e.input} hidden={e.hidden} /></Gutter>
        </box>
        : <text fg={C.dim} marginTop={1}>◐ {t("ev.approval")}: {toolLabel(e.tool)} {summary(e.input)}</text>;
    case "approval_resolved":
      return <text fg={C.dim}>  ⎿  {t(`decision.${e.decision}`)}</text>;
    case "turn_start":
      return null;
    case "turn_end": {
      const stat = e.diffstat ?? [];
      const add = stat.reduce((n, d) => n + d.added, 0);
      const del = stat.reduce((n, d) => n + d.removed, 0);
      const parts = [t("ev.turnDone", { n: e.turn }), ...(n.ms !== undefined ? [fmtDuration(n.ms)] : [])];
      if (e.costUsd !== undefined) parts.push(usd(e.costUsd));
      if (stat.length) parts.push(`${tn("count.files", stat.length)} +${add} -${del}`);
      return <text fg={C.dim} marginTop={1}>── {parts.join(" · ")}</text>;
    }
    case "status":
      return null;
    case "error":
      return <text fg={C.err} marginTop={1}>✕ {e.message}</text>;
    case "handoff":
      return <text fg={C.dim} marginTop={1}>↪ {t("handoff.to", { title: chatNear(e.session, e.to)?.title || e.to, agent: e.agent })}</text>;
    case "branch_switch":
      return <text fg={C.dim} marginTop={1} wrapMode="none">⎇ {e.from ? t("pr.switchLine", { from: e.from, to: e.to }) : t("pr.switchLineDetached", { to: e.to })}</text>;
    case "moved":
      return <text fg={C.dim} marginTop={1} wrapMode="none">⇄ {t("move.line", { host: e.fromHost })}</text>;
    case "cleared":
      return <text fg={C.dim} marginTop={1}>○ {t("chat.cleared")}</text>;
    case "rewound":
      return <text fg={C.dim} marginTop={1}>○ {t("fork.line")}</text>;
    case "forked":
      return <text fg={C.dim} marginTop={1}>↪ {t("fork.from", { title: chatNear(e.session, e.from)?.title || e.from })}</text>;
    case "agent_stopped":
      return <text fg={C.warn} marginTop={1}>■ {tn("stop.line", e.tasks, { why: t(`stop.${e.reason}`) })}</text>;
  }
}, (a, b) => a.n.e === b.n.e && a.n.size === b.n.size && a.pending === b.pending && a.open === b.open && a.syntax === b.syntax && a.width === b.width);

// Under an entry, a line for each of its events with a part not shown; a click opens it (dump).
export const Omitted = ({ n, dump }: { n: Node; dump: (seq: number) => void }) =>
  omittedOf(n.e, n.res, n.end).map((e) => (
    <Click key={e.seq} click={(m) => m.button === MouseButton.LEFT && dump(e.seq)}><text fg={C.dim} wrapMode="none">  ⎿  {t("ev.omitted", { what: e.omitted! })}</text></Click>
  ));

// Under a running turn: a rippling glyph, the turn's verb and age, and a tip; mounted only while it runs, so it
// leaves the tick with it. No token count: the events carry none mid-turn.
const RIPPLE = ["·", "∘", "○", "◯", "○", "∘"];
// The chat's Remote Control link (session.remote), opened by a click as the transcript's links are (useLinkClick).
export const RemoteLine = ({ url }: { url: string }) => <text fg={C.dim} flexShrink={0}>⇄ {t("remote.title")}: <a href={url}><span fg={C.link}><u>{url}</u></span></a></text>;

export function Working({ from, turn }: { from: number; turn: number }) {
  useTick(true);
  const now = Date.now();
  const verbs = t("work.verbs").split("\n"), tips = t("work.tipsTui").split("\n");
  return (
    <box flexDirection="column" marginTop={1} flexShrink={0}>
      <text fg={C.text}><span fg={C.dim}>{RIPPLE[Math.floor(now / 120) % RIPPLE.length]}</span> {verbs[turn % verbs.length]}… <span fg={C.dim}>({fmtDuration(now - from)})</span></text>
      <text fg={C.dim}>  ⎿  {t("work.tip")}: {tips[turn % tips.length]}</text>
    </box>
  );
}

// The workspace's PR (by its live branch) and the open stack around it, bottom to top; [ and ] step through it.
export function wsStack(h: HostState, w: Workspace, st: WorkspaceStatus | null) {
  const list = prsOf(h.name, w.projectId);
  const pr = prOf(list?.prs ?? [], st?.branch ?? w.branch);
  return { list, pr, stack: pr ? stackOf(list!.prs, pr) : null };
}

// Main view on a workspace row: what the tree knows about it, then workspace.status once loaded.
export function WsInfo({ h, w, st }: { h: HostState; w: Workspace; st: WorkspaceStatus | null }) {
  const ss = h.sessions.filter((s) => s.workspace.id === w.id);
  const line = (k: string, v: string) => <text key={k} fg={C.text} flexShrink={0}><span fg={C.dim}>{k}: </span>{v}</text>;
  const { list, pr, stack } = wsStack(h, w, st);
  const holder = (p: PullRequest) => h.workspaces.find((x) => x.id !== w.id && x.projectId === w.projectId && !x.archivedAt && prOf([p], x.branch));
  const prState = (p: PullRequest) => t(`pr.state.${p.state === "open" && p.draft ? "draft" : p.state}`);
  return (
    <box flexDirection="column">
      {line(t("common.host"), h.name)}
      {w.branch ? line(t("common.branch"), w.branch) : null}
      {line(t("common.path"), w.dir)}
      {w.port === undefined ? null : line(t("tui.portLabel"), String(w.port))}
      {line("setup", setupText(w.setup))}
      {st && (st.baseBranch ?? st.baseSha) ? line(t("tui.base"), `${st.baseBranch ?? st.baseSha!.slice(0, 8)}${st.ahead === null ? "" : ` ↑${st.ahead} ↓${st.behind ?? 0}`}`) : null}
      {st?.dirty ? <text fg={C.warn} flexShrink={0}>{t("tui.dirty", { n: st.dirty })}</text> : null}
      {w.archivedAt ? <text fg={C.warn} flexShrink={0}>{t("side.archivedNote")}</text> : null}
      {list?.error && w.branch ? <text fg={C.err} flexShrink={0}>PR: {list.error}</text> : null}
      {pr ? (
        <text fg={C.text} flexShrink={0} wrapMode="none"><span fg={C.dim}>PR: </span><span fg={prColor(pr)}>#{pr.number}</span> {pr.title} <span fg={C.dim}>
          {[prState(pr), pr.checks && t(`pr.checks.${pr.checks}`), pr.review && t(`pr.review.${pr.review}`)].filter(Boolean).join(" · ")}</span></text>
      ) : null}
      {pr ? <text fg={C.dim} flexShrink={0} wrapMode="none">    {pr.url}</text> : null}
      {stack ? <text fg={C.dim} marginTop={1} flexShrink={0}>{t("pr.stack")} · [ ] · {stack[0]!.base}</text> : null}
      {stack?.map((p) => {
        const other = p === pr ? undefined : holder(p);
        return (
          <text key={p.number} fg={p === pr ? C.accent : C.text} flexShrink={0} wrapMode="none">{p === pr ? "›" : " "} <span fg={prColor(p)}>#{p.number}</span> {p.title} <span fg={C.dim}>
            {p === pr ? t("pr.here") : other ? t("pr.inWs", { name: other.name }) : p.head}</span></text>
        );
      })}
      <text fg={C.dim} marginTop={1} flexShrink={0}>{tn("count.chats", ss.length)}</text>
      {ss.map((s) => {
        const cost = st?.sessions.find((x) => x.id === s.id)?.costUsd;
        return <text key={s.id} fg={C.text} flexShrink={0}>  {GLYPH[s.status][0]} {s.id} {s.title} <span fg={C.dim}>{s.agent}{cost ? ` · ${usd(cost)}` : ""}</span></text>;
      })}
    </box>
  );
}

export interface Field {
  key: string;
  label: string;
  choices?: string[]; // cycled with left/right
  shown?: string; // read-only text; enter opens a menu for it
  node?: (focused: boolean) => ReactNode; // its own editor in place of the one-line input (rows tall)
  rows?: number;
}

// width: the popup's inside; a choices row too wide for it shows a window around the pick (keys.ts choiceLine).
export function Form({ fields, values, focus, width, onInput, onSubmit, pick }: {
  fields: Field[];
  width: number;
  values: Record<string, string>;
  focus: number;
  onInput: (k: string, v: string) => void;
  onSubmit: (k: string, v: string) => void;
  pick: (i: number) => void;
}) {
  const lw = Math.max(...fields.map((f) => f.label.length)) + 3;
  return (
    <box flexDirection="column" flexGrow={1}>
      {fields.map((f, i) => (
        <Click key={f.key} height={f.rows ?? 1} flexShrink={1} click={() => pick(i)}>
          <text fg={i === focus ? C.accent : C.dim} width={lw} flexShrink={0} wrapMode="none">{i === focus ? "›" : " "} {f.label}</text>
          {f.node ? f.node(i === focus) : f.shown !== undefined ? <text fg={C.text} wrapMode="none">{f.shown}{i === focus ? <span fg={C.dim}>  enter ›</span> : null}</text>
            : f.choices
            ? <text fg={C.text} wrapMode="none">{choiceLine(f.choices, values[f.key], width - lw)}</text>
            : <input focused={i === focus} value={values[f.key] ?? ""} flexGrow={1} onInput={(v) => onInput(f.key, v)} onSubmit={(v: unknown) => onSubmit(f.key, v as string)} />}
        </Click>
      ))}
    </box>
  );
}

// An empty chat view's one duck (as the app's empty chat), its beak in the accent, and a line under it.
const DUCK = ["    __", "___( o)", "\\ <_. )", " `---'"];
export function Duck({ line }: { line: string }) {
  const pad = " ".repeat(Math.max(0, Math.floor((cols(line) - 8) / 2))); // the duck over the line's middle
  return (
    <box flexGrow={1} justifyContent="center" alignItems="center">
      <box flexDirection="column" flexShrink={0}>
        {[...DUCK, "", line].map((l, i) => <text key={i} height={1} fg={C.dim} flexShrink={0} wrapMode="none">{i < DUCK.length ? pad : ""}{l}{i === 1 && <span fg={C.accent}>{">"}</span>}</text>)}
      </box>
    </box>
  );
}

export const scriptState = (s: ScriptState) =>
  s.running ? t("script.running") : s.code === undefined ? t("script.idle") : s.code === null ? t("script.stopped") : t("script.exit", { code: s.code });

export function Trust({ p, v }: { p: Project; v: SettingsView | null }) {
  const tr = v?.trust;
  return (
    <box flexDirection="column" flexGrow={1}>
      <text flexShrink={0} fg={TRUST[p.trustColor]}>● {t(`trust.${p.trustColor}`)}</text>
      {(["trusted", "ask", "unsafe"] as const).map((m) => (
        <text key={m} flexShrink={0} fg={m === p.trustMode ? C.accent : C.dim}>{m === p.trustMode ? "›" : " "} {t(`trust.mode.${m}`)} <span fg={C.dim}>{t(`settings.project.${m}`)}</span></text>
      ))}
      {v ? (
        <>
          <text flexShrink={0} marginTop={1} fg={C.text}>{v.source ?? t("settings.project.none")}{tr ? ` · ${t(`settings.project.state.${tr.state}`)}` : ""}{tr?.hash ? ` · ${tr.hash.slice(0, 12)}` : ""}</text>
          {v.error ? <text flexShrink={0} fg={C.err}>{v.error}</text> : null}
          {v.warning ? <text flexShrink={0} fg={C.warn}>{v.warning}</text> : null}
          {p.trustMode === "unsafe" && v.fileText !== undefined ? <text flexShrink={0} fg={C.err}>{t("settings.project.unsafeIgnored")}</text> : null}
          <box border borderColor={C.dim} flexGrow={1}>
            <scrollbox flexGrow={1}><text flexShrink={0} fg={v.fileText === undefined ? C.dim : C.text}>{v.fileText ?? t("settings.project.noFile")}</text></scrollbox>
          </box>
        </>
      ) : <text flexShrink={0} fg={C.dim}>…</text>}
    </box>
  );
}

// The one popup frame (menu, confirm, form, tasks): centred over everything, esc closes.
export function Popup({ title, cols, rows, height, width = 100, hint, children }: {
  title: string; cols: number; rows: number; height: number; width?: number; hint: string; children: ReactNode;
}) {
  const w = Math.max(3, Math.min(cols - 4, width));
  const h = Math.max(3, Math.min(rows - 2, height));
  return (
    <box position="absolute" left={Math.max(0, Math.floor((cols - w) / 2))} top={Math.max(0, Math.floor((rows - h) / 2))} width={w} height={h} zIndex={10}
      border borderColor={C.accent} backgroundColor={C.bg} title={title.includes(" › ") ? cutStart(title, w - 4) : cut(title, w - 4)} flexDirection="column">
      <box flexDirection="column" flexGrow={1}>{children}</box>
      <text fg={C.dim} flexShrink={0} wrapMode="none">{cut(hint, w - 2)}</text>
    </box>
  );
}

// Menu body: a filter (or path) line, then the matching items with the selection in view.
export function MenuList({ q, items, idx, height, prompt = "/", pick }: { q: string; items: { left: string; right: string; fg?: string }[]; idx: number; height: number; prompt?: string; pick: (i: number) => void }) {
  const start = windowStart(idx, items.length, height);
  return (
    <>
      <text fg={q ? C.text : C.dim} flexShrink={0} wrapMode="none">{prompt} {q}</text>
      {items.length ? items.slice(start, start + height).map((it, i) => <Click key={start + i} flexDirection="column" click={() => pick(start + i)}>{textRow(String(start + i), it.left, it.right, it.fg).node(start + i === idx, true)}</Click>)
        : <text fg={C.dim} flexShrink={0}>{t("tui.nothing")}</text>}
    </>
  );
}
