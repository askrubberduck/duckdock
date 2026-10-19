/** @jsxImportSource react */
// Right panel for the selected workspace: a PR header (stack position, number, state, Ready for review), then
// All files, Changes (diff.tsx), Checks (the PR), Status, Scripts. Refetches when `tick` moves (manual refresh, a
// turn_end or a script exit in this workspace, or a script run).
import { lazy, Suspense, useEffect, useState } from "react";
import { ANSI, notify, setupText, tail, type Key } from "../client/store.ts";
import type { Client } from "../client/types.ts";
import { locale, t, usd } from "../i18n/index.ts";
import type { FileContent, PrCheck, PullRequest, Result, Workspace, WorkspaceStatus } from "../protocol.ts";
import { prOf, stackOf } from "../client/prs.ts";
import { links, Markdown } from "./markdown.tsx";
import { prefs, setPrefs, useLoad } from "./settings.tsx";
import { Icon, type IconName } from "./ui/icons.tsx";
import { IconButton, Resizer } from "./ui/ui.tsx";

const DiffView = lazy(() => import("./diff.tsx"));
const bytes = (n: number) => new Intl.NumberFormat(locale(), { style: "unit", unit: "byte", unitDisplay: "long" }).format(n);
export type PanelTab = "changes" | "files" | "status" | "scripts" | "pr"; // pr: the Checks tab
export type Confirm = (text: string, label: string, act: () => Promise<unknown>) => void;

type Tree = Map<string, Tree | null>; // null = file
function tree(files: string[]): Tree {
  const root: Tree = new Map();
  for (const f of files) {
    const parts = f.split("/");
    let t = root;
    for (const dir of parts.slice(0, -1)) {
      if (!t.get(dir)) t.set(dir, new Map());
      t = t.get(dir)!;
    }
    t.set(parts.at(-1)!, null);
  }
  return root;
}

// A folder's rows are built only once it is opened: a big repo's tree costs what is shown.
function TreeView({ t: node, prefix, open }: { t: Tree; prefix: string; open: (path: string) => void }) {
  const [shown, setShown] = useState<Set<string>>(new Set());
  const entries = [...node].sort(([a, x], [b, y]) => Number(!x) - Number(!y) || a.localeCompare(b)); // dirs first
  const flip = (name: string) => setShown((s) => (s.has(name) ? (s.delete(name), new Set(s)) : new Set(s.add(name))));
  return (
    <>
      {entries.map(([name, sub]) => sub ? (
        <div key={name} className="dir">
          <button className="row" aria-expanded={shown.has(name)} onClick={() => flip(name)}>
            <Icon name={shown.has(name) ? "chevronDown" : "chevronRight"} size={12} /><Icon name="folder" size={14} /><span className="name">{name}</span>
          </button>
          {shown.has(name) && <div className="kids"><TreeView t={sub} prefix={`${prefix}${name}/`} open={open} /></div>}
        </div>
      ) : (
        <button key={name} className="row file" onClick={() => open(prefix + name)}><Icon name="file" size={14} /><span className="name">{name}</span></button>
      ))}
    </>
  );
}

function Files({ client, host, ws, tick, editor }: { client: Client; host: string; ws: Workspace; tick: number; editor: (file?: string) => void }) {
  const [list, err] = useLoad(() => client.call(host, "workspace.files", { id: ws.id }), [host, ws.id, tick]);
  useEffect(() => void (err && notify(`✕ ${err}`)), [err]);
  const [path, setPath] = useState<string | null>(null);
  const [file, setFile] = useState<FileContent | null>(null);
  useEffect(() => setPath(null), [ws.id]);
  useEffect(() => {
    if (!path) return;
    let live = true;
    setFile(null);
    client.call(host, "workspace.read", { id: ws.id, path }).then(
      (r) => live && setFile(r),
      (e) => live && (setPath(null), notify(`✕ ${e?.message ?? e}`)),
    );
    return () => void (live = false);
  }, [host, ws.id, path, tick]);

  if (path) {
    return (
      <div className="fileview">
        <div className="panel-tools">
          <button onClick={() => setPath(null)}>{t("panel.back")}</button>
          <span className="name mono" title={path}>{path}</span>
          <button title={t("panel.openTip")} onClick={() => editor(path)}>{t("panel.open")}</button>
        </div>
        {!file ? <div className="dim pad">{t("common.loading")}</div>
          : file.binary ? <div className="dim pad">{t("panel.binary", { size: bytes(file.size) })}</div>
          : <>
              {file.truncated && <div className="banner warn flat">{t("panel.truncated", { size: bytes(file.size) })}</div>}
              <pre className="code">{file.text}</pre>
            </>}
      </div>
    );
  }
  return (
    <div className="files">
      {!list ? <div className="dim pad">{t("common.loading")}</div> : !list.files.length ? <div className="dim pad">{t("panel.noFiles")}</div> : <TreeView t={tree(list.files)} prefix="" open={setPath} />}
      {list?.truncated && <div className="dim pad">{t("panel.listTruncated")}</div>}
    </div>
  );
}

function Status({ client, host, ws, tick }: { client: Client; host: string; ws: Workspace; tick: number }) {
  const [st, err] = useLoad<WorkspaceStatus>(() => client.call(host, "workspace.status", { id: ws.id }), [host, ws.id, tick]);
  useEffect(() => void (err && notify(`✕ ${err}`)), [err]);
  if (!st) return <div className="dim pad">{t("common.loading")}</div>;
  const n = (x: number | null) => (x === null ? "—" : String(x));
  return (
    <div className="status pad">
      <dl>
        <dt>{t("common.mode")}</dt><dd>{ws.mode}</dd>
        <dt>{t("panel.dir")}</dt><dd className="mono">{ws.dir}</dd>
        <dt>{t("common.branch")}</dt><dd>{st.branch ?? "—"}</dd>
        <dt>{t("panel.base")}</dt><dd>{st.baseBranch ?? "—"} <span className="dim mono">{st.baseSha?.slice(0, 8)}</span></dd>
        <dt>{t("panel.aheadBehind")}</dt><dd>{n(st.ahead)} / {n(st.behind)}</dd>
        <dt>{t("panel.dirty")}</dt><dd>{n(st.dirty)}</dd>
      </dl>
      <h4>{t("panel.chats")}</h4>
      {!st.sessions.length && <div className="dim">{t("panel.none")}</div>}
      {st.sessions.map((s) => (
        <div key={s.id} className={`row st-${s.status}`}>
          <span className="name"><span className="sid">{s.id}</span> {s.title}</span>
          <span className="dim small">{s.agent} · {t(`status.${s.status}`)}{prefs().showCost ? ` · ${usd(s.costUsd)}` : ""}</span>
        </div>
      ))}
    </div>
  );
}

const SETUP: Record<string, string> = { running: "accent", ok: "ok", failed: "err" };

function Log({ text }: { text?: string }) {
  return text ? <pre className="log" ref={(el) => void (el && (el.scrollTop = el.scrollHeight))}>{text}</pre> : <div className="dim small">{t("panel.noOutput")}</div>;
}

// The log fetched via script.log replaces what streamed in before it: one socket keeps order, so later
// chunks arrive after the reply and append.
function Scripts({ client, host, ws, tick, refresh }: { client: Client; host: string; ws: Workspace; tick: number; refresh: () => void }) {
  const [list, setList] = useState<Result<"script.list"> | null>(null);
  const [err, setErr] = useState("");
  const [logs, setLogs] = useState<Record<string, string>>({});
  useEffect(() => {
    setList(null);
    setLogs({});
    return client.on((u) => {
      if (u.type === "script" && u.host === host && u.workspace === ws.id) setLogs((l) => ({ ...l, [u.name]: tail((l[u.name] ?? "") + u.chunk.replace(ANSI, "")) }));
    });
  }, [host, ws.id]);
  useEffect(() => {
    let live = true;
    client.call(host, "script.list", { workspace: ws.id }).then((r) => live && (setList(r), setErr("")), (e) => live && setErr(String(e?.message ?? e)));
    return () => void (live = false);
  }, [host, ws.id, tick]);
  const names = list ? ["setup", "teardown", ...list.run.map((r) => r.name)] : [];
  useEffect(() => {
    let live = true;
    for (const name of names) {
      client.call(host, "script.log", { workspace: ws.id, name }).then((r) => live && setLogs((l) => ({ ...l, [name]: tail(r.text.replace(ANSI, "")) })), () => {});
    }
    return () => void (live = false);
  }, [host, ws.id, tick, names.join("\0")]);
  const act = (p: Promise<unknown>) => p.then(refresh, (e) => notify(`✕ ${e?.message ?? e}`));
  const setup = ws.setup;

  if (err) return <div className="pad err">{err}</div>;
  if (!list) return <div className="dim pad">{t("common.loading")}</div>;
  return (
    <div className="scripts">
      <section>
        <div className="script-head">
          <span className={`badge ${SETUP[setup?.state ?? "none"] ?? ""}`}>{setupText(setup)}</span>
          <b>setup</b>
        </div>
        <Log text={logs.setup} />
      </section>
      {!list.run.length && <div className="dim pad">{t("panel.noRun")}</div>}
      {list.run.map((s) => (
        <section key={s.name}>
          <div className="script-head">
            <span className={`badge ${s.running ? "accent" : s.code == null ? "" : s.code === 0 ? "ok" : "err"}`}>
              {s.running ? t("script.running") : s.code === undefined ? t("script.idle") : s.code === null ? t("script.stopped") : t("script.exit", { code: s.code })}
            </span>
            <b>{s.name}</b>{s.default && <span className="dim small">{t("common.default")}</span>}
            <span className="mono dim name" title={s.command}>{s.command}</span>
            <button onClick={() => act(client.call(host, "script.run", { workspace: ws.id, name: s.name }))}>{s.running ? t("panel.restart") : t("panel.run")}</button>
            {s.running && <button onClick={() => act(client.call(host, "script.stop", { workspace: ws.id, name: s.name }))}>{t("panel.stop")}</button>}
          </div>
          <Log text={logs[s.name]} />
        </section>
      ))}
      <section>
        <div className="script-head"><b>teardown</b> <span className="dim small">{t("panel.teardownNote")}</span></div>
        <Log text={logs.teardown} />
      </section>
    </div>
  );
}

// #N coloured by state (draft and closed grey, open green, merged purple), its checks as a dot.
const prState = (p: PullRequest) => (p.state === "open" && p.draft ? "draft" : p.state);
const CHECK = { pass: "ok", fail: "err", pending: "warn" } as const;
export function PrBadge({ pr }: { pr: PullRequest }) {
  const st = prState(pr);
  return (
    <span className={`badge pr-badge pr-${st}`} title={[`#${pr.number} ${pr.title}`, t(`pr.state.${st}`), pr.checks && t(`pr.checks.${pr.checks}`)].filter(Boolean).join(" · ")}>
      {pr.checks && pr.state === "open" && <span className={`dot ${CHECK[pr.checks]}`} />}#{pr.number}
    </span>
  );
}

// A check's run time: 6s, 2m, 1h 5m. Running ones count to now; never started: none.
export function duration(c: PrCheck, now = Date.now()) {
  if (!c.startedAt) return "";
  const s = Math.max(0, Math.round(((c.completedAt ? Date.parse(c.completedAt) : now) - Date.parse(c.startedAt)) / 1000));
  return s < 60 ? `${s}s` : s < 3600 ? `${Math.round(s / 60)}m` : `${Math.floor(s / 3600)}h ${Math.round((s % 3600) / 60)}m`;
}

// What the Changes tab can diff against, for an open PR: this PR's own branch (only what is not pushed to it), each
// PR below it in the stack, nearest first, then the trunk. value undefined: the workspace's own base, the nearest
// one below (the default).
export type DiffBase = { value?: string; label: string; hint: string };
export function diffBases(pr: PullRequest | undefined, stack: PullRequest[] | null): DiffBase[] {
  if (!pr || pr.state !== "open") return [];
  const below = stack ? stack.slice(0, stack.findIndex((p) => p.number === pr.number)).toReversed() : [];
  const trunk = (stack?.[0] ?? pr).base;
  return [
    ...(pr.crossRepo ? [] : [{ value: pr.head, label: `#${pr.number}`, hint: t("diff.hintOwn") }]),
    ...below.map((p, i) => (i ? { value: p.head, label: `#${p.number}`, hint: t("diff.hintBelow") } : { label: `#${p.number}`, hint: t("diff.hintPr") })),
    below.length ? { value: trunk, label: trunk, hint: t("diff.hintBelow") } : { label: trunk, hint: t("diff.hintPr") },
  ];
}

const STATE_ICON: Record<PrCheck["state"], [IconName | "spin", string]> = { pass: ["check", "ok"], fail: ["x", "err"], pending: ["spin", "warn"], skipped: ["minus", "dim"] };

// The workspace's PR: title and body, its git state, CI checks, and the stack around it. A stack row switches this
// workspace to that PR, or opens the workspace that has it.
function PrView({ client, host, ws, tick, pr, stack, others, switchTo, jump, archive, ready }: {
  client: Client; host: string; ws: Workspace; tick: number; pr: PullRequest; stack: PullRequest[] | null; others: Workspace[];
  switchTo: (pr: PullRequest) => void; jump: (w: Workspace) => void; archive: () => void; ready: () => void;
}) {
  const [fresh, setFresh] = useState(0);
  const [v, err] = useLoad<Result<"pr.view">>(() => client.call(host, "pr.view", { project: ws.projectId, number: pr.number, ...(fresh && { refresh: true }) }), [host, ws.projectId, pr.number, tick, fresh]);
  const holder = (p: PullRequest) => others.find((w) => w.id !== ws.id && !w.archivedAt && prOf([p], w.branch));
  const ps = prState(pr);
  const checks = v?.checks ?? [];
  return (
    <div className="pr-view pad">
      <div className="pr-title"><b>{pr.title}</b></div>
      <div className="dim small">{t("pr.by", { author: pr.author, head: pr.head, base: pr.base })}</div>
      {(err || v?.error) && <div className="banner err">{err || v?.error}</div>}
      {v?.body ? <div className="pr-body"><Markdown text={v.body} /></div> : v && !v.error && <div className="dim small">{t("pr.noBody")}</div>}
      <section>
        <h4>{t("pr.gitStatus")}</h4>
        <div className="pr-line">
          <Icon name={ps === "merged" ? "pullRequest" : ps === "draft" ? "circle" : "check"} size={14} />
          <span className="grow">{t(`pr.line.${ps}`)}</span>
          {ps === "draft" && !pr.crossRepo && <button onClick={ready}>{t("pr.ready")}</button>}
        </div>
        <div className="chips small">
          {pr.review && <span className={`badge ${pr.review === "approved" ? "ok" : pr.review === "changes" ? "err" : ""}`}>{t(`pr.review.${pr.review}`)}</span>}
          {pr.state === "open" && <span className={`badge ${pr.mergeable === "clean" ? "ok" : pr.mergeable === "conflict" ? "err" : ""}`}>{t(`pr.merge.${pr.mergeable}`)}</span>}
        </div>
        {pr.state === "merged" && ws.mode === "worktree" && !ws.archivedAt && (
          <div className="banner">{t("pr.merged")} <button onClick={archive}>{t("cmd.archive")}</button></div>
        )}
      </section>
      <section>
        <h4 className="pr-h">{t("pr.checks")}<span className="grow" /><IconButton icon="refresh" label={t("pr.refreshChecks")} onClick={() => setFresh((n) => n + 1)} /></h4>
        {!v ? !err && <div className="dim small">{t("common.loading")}</div> : !checks.length ? <div className="dim small">{t("pr.noChecks")}</div> : (
          <div className="checks">
            {checks.map((c, i) => {
              const [icon, tone] = STATE_ICON[c.state];
              return (
                <div key={i} className={`row check${c.url ? "" : " off"}`} role={c.url ? "link" : undefined} tabIndex={c.url ? 0 : -1} title={c.url ? t("pr.openCheck") : undefined}
                  onClick={() => c.url && links.open(c.url)} onKeyDown={(e) => e.key === "Enter" && c.url && links.open(c.url)}>
                  <span className={`state ${tone}`}>{icon === "spin" ? <span className="spin" /> : <Icon name={icon} size={14} />}</span>
                  <span className="name">{c.name}</span>
                  <span className="dim small">{c.state === "skipped" ? t("pr.skipped") : duration(c)}</span>
                </div>
              );
            })}
          </div>
        )}
      </section>
      {stack && (
        <section className="pr-stack">
          <h4>{t("pr.stack")}</h4>
          <div className="dim small">{t("pr.stackNote")}</div>
          <div className="stack-trunk dim small mono">{stack[0]!.base}</div>
          {stack.map((p) => {
            const here = p.number === pr.number;
            const other = here ? undefined : holder(p);
            const off = !here && !other && p.state !== "open";
            return (
              <div key={p.number} role="button" tabIndex={off || here ? -1 : 0} aria-disabled={off} aria-current={here || undefined} className={`row stack-row${here ? " sel" : ""}${off ? " off" : ""}`}
                title={off ? t("pr.mergedRow", { n: p.number }) : p.head}
                onClick={() => (here || off ? undefined : other ? jump(other) : switchTo(p))}
                onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), e.currentTarget.click())}>
                <PrBadge pr={p} />
                <span className="name">{p.title}</span>
                <span className="dim small">{here ? t("pr.here") : other ? t("pr.inWs", { name: other.name }) : p.head}</span>
              </div>
            );
          })}
        </section>
      )}
    </div>
  );
}

// Stack position, the PR's number (opens it on GitHub), its state, and Ready for review for a draft.
function PrHead({ pr, stack, ready }: { pr: PullRequest; stack: PullRequest[] | null; ready: () => void }) {
  const ps = prState(pr);
  return (
    <div className="panel-head">
      {stack && <span className="badge" title={t("pr.stackPos")}><Icon name="layers" size={12} />{stack.findIndex((p) => p.number === pr.number) + 1}/{stack.length}</span>}
      <button className={`pr-link pr-${ps}`} title={t("pr.openOnGh")} onClick={() => links.open(pr.url)}>#{pr.number}<Icon name="arrowUpRight" size={12} /></button>
      <b className="name">{t(`pr.head.${ps}`)}</b>
      {ps === "draft" && !pr.crossRepo && <button className="ready" onClick={ready}><Icon name="pullRequest" size={14} />{t("pr.ready")}</button>}
    </div>
  );
}

export function Panel({ client, host, ws, chat, tick, tab, setTab, refresh, editor, close, pr, confirm }: {
  client: Client;
  host: string;
  ws: Workspace;
  chat?: { id: string; k: Key };
  tick: number;
  tab: PanelTab;
  setTab: (t: PanelTab) => void;
  refresh: () => void;
  editor: (file?: string) => void;
  close: () => void;
  pr: { list?: Result<"pr.list"> } & Pick<Parameters<typeof PrView>[0], "others" | "switchTo" | "jump" | "archive">;
  confirm: Confirm;
}) {
  // The PR by the live branch (workspace.status) once loaded, else Workspace.branch.
  const [st] = useLoad<WorkspaceStatus>(() => client.call(host, "workspace.status", { id: ws.id }), [host, ws.id, ws.branch, tick]);
  const branch = st?.branch ?? ws.branch;
  const { list, ...prActs } = pr;
  const thePr = list && !list.error ? prOf(list.prs, branch) : undefined;
  const stack = thePr ? stackOf(list!.prs, thePr) : null;
  const [count, setCount] = useState<number | null>(null);
  useEffect(() => setCount(null), [ws.id]);
  const ready = () => thePr && confirm(t("pr.readyConfirm", { n: thePr.number, title: thePr.title }), t("pr.ready"), async () => {
    await client.call(host, "pr.ready", { project: ws.projectId, number: thePr.number });
    notify(t("pr.readyDone", { n: thePr.number }));
    refresh();
  });
  const label = (x: PanelTab) => (x === "changes" && count !== null ? <>{t("panel.tab.changes")} <span className="count">{count}</span></> : t(`panel.tab.${x}`));
  return (
    <aside className="panel" style={{ width: prefs().panelWidth }}>
      <Resizer edge="left" set={(w) => setPrefs({ panelWidth: w })} min={280} max={() => innerWidth * 0.6} label={t("panel.resize")} />
      {thePr && <PrHead pr={thePr} stack={stack} ready={ready} />}
      <div className="bar">
        <div className="tabs">
          {(["files", "changes", "pr", "status", "scripts"] as const).map((x) => (
            <button key={x} className={tab === x ? "on" : ""} onClick={() => setTab(x)}>{label(x)}</button>
          ))}
        </div>
        <div className="acts">
          <IconButton icon="refresh" label={t("panel.refresh")} onClick={refresh} />
          <IconButton icon="x" label={t("panel.hide")} onClick={close} />
        </div>
      </div>
      {tab === "changes" && (
        <Suspense fallback={<div className="dim pad">{t("panel.loadingDiff")}</div>}>
          <DiffView client={client} host={host} ws={ws.id} branch={branch} chat={chat} tick={tick} bases={diffBases(thePr, stack)} confirm={confirm} onCount={setCount} canRevert={ws.mode === "worktree"} />
        </Suspense>
      )}
      {tab === "files" && <Files client={client} host={host} ws={ws} tick={tick} editor={editor} />}
      {tab === "status" && <Status client={client} host={host} ws={ws} tick={tick} />}
      {tab === "scripts" && <Scripts client={client} host={host} ws={ws} tick={tick} refresh={refresh} />}
      {tab === "pr" && (!branch ? <div className="dim pad">{t("pr.noBranch")}</div>
        : !list ? <div className="dim pad">{t("common.loading")}</div>
        : list.error ? <div className="pad"><div className="banner err">{list.error}</div></div>
        : !thePr ? <div className="dim pad">{t("pr.none", { branch })}</div>
        : <PrView client={client} host={host} ws={ws} tick={tick} pr={thePr} stack={stack} ready={ready} {...prActs} />)}
    </aside>
  );
}
