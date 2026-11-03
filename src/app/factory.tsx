/** @jsxImportSource react */
// The Factory screen (overlay "factory"): every connected host's factory line (factory.list, polled while open), by
// project: its items with their state, turns, $ and why they are where they are, the andon (factory.halt), the human's
// answers to a waiting item (factory.resolve), and the log. Needs you, on top: each item waiting for the human, asking
// (its builder's question, answered here through session.answer) or with a watchdog note, with why. Enqueueing is the human's act of trust in the prompt
// (protocol.ts factory.*): the form shows the ticket's text (draftOf) to read and edit before it goes. A project's line
// is set up in its settings (setUp: Settings, on its Factory section). Each project's outcomes line (factory.metrics):
// its held rate always with its interval, never a bare percentage. The Gate: each proposal (a line agent's, untrusted
// text shown to read, never run) with its source and why it did not pass by itself, and the human's verdict on it. A
// document kind's delivered item waits in Needs you with its document (the agent's markdown, rendered as a chat's, never
// run) for the human's accept or reject (factory.accept). A builder's question to the human (factory.ask, untrusted
// text) waits there too, for the human's answer (factory.answer); one to a role shows in its row and the log. So does a
// builder's dispute of a criterion (untrusted why, the inspector's evidence) for keep or drop (factory.dispute), and a
// document a role accepted under role+report, till the human has seen it (factory.accept seen); one a role accepts
// waits for the role, not the human. A project's product decides first what would wait for the human: its decision
// pending the human (no watch: to confirm; blocked or doubted by the watch, with its reason; escalated) waits in Needs
// you (factory.confirm), a matter with the product meanwhile does not. Decisions: the journal (factory.decisions),
// searched and by project. A project's autopass paused after blocks in a row shows so, with Resume (factory.resume).
// A revision (factory.revise) links the decision it revises. A project's watch shows its admission (admitted k/n, or
// shadow: the human confirms each decision); one a weekly run took waits in Needs you, to evaluate again. Lessons: a
// project's (factory.lessons), active with their counts, proposed (a model's wording: untrusted, edited and approved or
// rejected here, factory.lesson; they wait in Needs you too), retired. Kinds: the built-in ones and the project's own
// ([factory.kinds]), to pick at enqueue and the gate. The router line (factory.route): by kind, each builder model's
// share with its interval and $, and the best one.
import { useEffect, useRef, useState } from "react";
import { ago, state } from "../client/store.ts";
import { acceptanceOf, draftOf, type Ticket, type TicketView } from "../tickets.ts";
import { FACTORY_KINDS, MAX_LESSON, WATCH_MODEL, type FactoryDecision, type FactoryItem, type FactoryLesson, type FactoryKind, type FactoryMetrics, type FactoryRoute, type FactoryRouteModel, type FactorySettings, type FactoryState, type Result, type Session } from "../protocol.ts";
import { kindName, t } from "../i18n/index.ts";
import { QuestionCard } from "./chat.tsx";
import { links, Markdown } from "./markdown.tsx";
import { msg } from "./settings.tsx";
import { Icon } from "./ui/icons.tsx";
import { Empty, IconButton } from "./ui/ui.tsx";
import type { Client } from "./modals.tsx";

export interface Enqueue { host: string; project: string; key: string } // host, project: "" when not settled
type Lists = Record<string, Result<"factory.list">>; // by host

const POLL_MS = 3000;
const url = (s: string | null) => (s && /^https:\/\/\S+$/.test(s) ? s : undefined);

type SetUp = (host: string, project: string) => void;
const summary = (c: FactorySettings) => t("factory.summary", { wip: c.wip!, turns: c.maxTurns!, usd: c.maxUsd!, agent: [c.agent ?? "claude", c.model].filter(Boolean).join(" ") });

// The PR states in GitHub's label colours (look.ts prRole).
const GH: Partial<Record<FactoryState, string>> = { pr: "gh-neutral", merged: "gh-done", kept: "gh-done", escaped: "gh-danger", closed: "gh-danger" };
const pct = (x: number) => Math.round(x * 100);
const outcomes = (m: FactoryMetrics) => m.held
  ? t("factory.metrics", { days: m.days, k: m.held.k, n: m.held.n, lo: pct(m.held.lo), hi: pct(m.held.hi), usd: m.usdPerKept === null ? "—" : `$${m.usdPerKept.toFixed(2)}`, win: m.inWindow })
  : t("factory.metricsNone", { days: m.days, win: m.inWindow });
const kindsLine = (m: FactoryMetrics) => (m.kinds ?? []).map((k) => t("factory.kindMetrics", { kind: kindName(k.kind), a: k.accepted, r: k.rejected, e: k.escaped, usd: k.usdPerAccepted === null ? "—" : `$${k.usdPerAccepted.toFixed(2)}` })).join(" · ");
// The router's line: by kind, each builder model's share, interval and $, then the best (none: n < minN for all).
const modelName = (m: FactoryRouteModel) => `${m.agent} ${m.model ?? t("common.default")}`;
const routeLine = (r: FactoryRoute) => t("factory.routeLine", { days: r.days, auto: r.auto ? t("factory.routeAuto") : "", kinds: r.kinds.map((k) => `${kindName(k.kind)}: ${k.models.map((m) =>
  t("factory.routeModel", { model: modelName(m), k: m.k, n: m.n, lo: pct(m.lo), hi: pct(m.hi), usd: m.usdPerOk === null ? "—" : `$${m.usdPerOk.toFixed(2)}` })).join(", ")} → ${k.best ? modelName(k.best) : t("factory.routeNoBest", { minN: r.minN })}`).join(" · ") });
// The kinds to pick: the built-in ones, then the project's own.
const kindsFor = (c?: FactorySettings) => [...FACTORY_KINDS, ...Object.keys(c?.kinds ?? {}).filter((k) => !(FACTORY_KINDS as readonly string[]).includes(k)).sort()];
// A document kind's badge; code, the default, has none.
const Kind = ({ i }: { i: FactoryItem }) => (i.kind !== "code" ? <span className="badge fac-kind">{kindName(i.kind)}</span> : null);
// Its links: what it waits for (or waited for), what it was spawned from, and which items wait for it.
const Links = ({ i, items }: { i: FactoryItem; items: FactoryItem[] }) => <>
  {i.blockedBy.map((k) => <span key={`b${k}`} className="badge fac-link" data-link="blocker">{t(i.blocked ? "factory.waits" : "factory.after", { key: k })}</span>)}
  {i.spawnedFrom && <span className="badge fac-link" data-link="from">{t("factory.from", { key: i.spawnedFrom })}</span>}
  {items.filter((x) => x.blocked && x.blockedBy.includes(i.key)).map((x) => <span key={`w${x.key}`} className="badge fac-link" data-link="waiter">{t("factory.blocks", { key: x.key })}</span>)}
</>;
// "ENG-1, eng-2 ENG-3": the keys, upper case.
const keysOf = (s: string) => s.split(/[\s,]+/).filter(Boolean).map((k) => k.toUpperCase());
const RUNNING = new Set<FactoryState>(["working", "claimed", "inspecting"]);
const askee = (i: FactoryItem) => (i.asking?.to === "human" ? t("factory.human") : i.asking?.to ?? "");
const roleOf = (a: string) => a.replace(/^role(\+report)?:/, "");
// The watch of the same family as the product (claude, its only agent): no independent check.
const sameFamily = (c?: FactorySettings) => { const m = c?.product && c.watch?.model ? WATCH_MODEL.exec(c.watch.model) : null; return !!m && (m[1] === "claude" || /claude|anthropic/i.test(m[3] ?? "")); };
const watchLine = (d: FactoryDecision) => d.watch && t("factory.watchSaid", { answer: d.watch.answer, p: pct(d.watch.p), point: t(`factory.point.${d.watch.point as "journal" | "goal" | "limits" | "loop"}`), reason: d.watch.reason });
// A matter of the item still the product's or the watch's (pending ones wait in Needs you, its reason says so).
const withProduct = (ds: FactoryDecision[], i: FactoryItem) => { const d = ds.find((x) => x.key === i.key && !x.pending); return d && t(`factory.outcome.${d.outcome}`); };
const whyNow = (i: FactoryItem) => [i.ask && t("factory.asks", { ago: ago(Date.now() - i.ask.ts) }), i.dispute && t("factory.disputes", { id: i.dispute.criterion }), i.asking && `${t("factory.asksTo", { to: askee(i) })} · ${ago(Date.now() - i.asking.ts)}`, i.watch, i.state === "waiting-human" && i.reason].filter(Boolean).join(" · ");

export function Factory({ client, pre, close, openChat, setUp }: {
  client: Client; pre?: Enqueue; close: () => void; openChat: (host: string, s: Session) => void; setUp: SetUp;
}) {
  const [lists, setLists] = useState<Lists>({});
  const [metrics, setMetrics] = useState<Record<string, FactoryMetrics[]>>({}); // by host
  const [routes, setRoutes] = useState<Record<string, FactoryRoute[]>>({}); // by host
  const [err, setErr] = useState("");
  const [tick, setTick] = useState(0);
  const [notes, setNotes] = useState<Record<string, string>>({}); // a gate or delivered item's note, by host/project/key
  const [kinds, setKinds] = useState<Record<string, FactoryKind>>({}); // a gate item's kind as the human set it, by host/project/key
  const up = state.hosts.filter((h) => h.connected).map((h) => h.name);
  // Each host's list as it comes (a slow host holds back no other); the next poll once all answered.
  useEffect(() => {
    let live = true, timer: Timer | undefined;
    Promise.all(up.flatMap((h) => [client.call(h, "factory.list", {}).then((r) => live && setLists((m) => ({ ...m, [h]: r })), () => {}),
      client.call(h, "factory.metrics", {}).then((r) => live && setMetrics((m) => ({ ...m, [h]: r })), () => {}), // an older hostd has none
      client.call(h, "factory.route", {}).then((r) => live && setRoutes((m) => ({ ...m, [h]: r })), () => {})]))
      .then(() => void (live && (timer = setTimeout(() => setTick((n) => n + 1), POLL_MS))));
    return () => void ((live = false), clearTimeout(timer));
  }, [tick, up.join()]);
  const act = (p: Promise<unknown>) => p.then(() => (setErr(""), setTick((n) => n + 1)), (e) => setErr(msg(e)));

  // A project shows while its line is set up, has items or is halted; its name from the host's list.
  const shown = Object.entries(lists).filter(([host]) => up.includes(host));
  const projects = shown.flatMap(([host, r]) => {
    const h = state.hosts.find((x) => x.name === host);
    const ids = [...new Set([...Object.keys(r.configured), ...r.items.map((i) => i.project), ...r.halted])];
    return ids.map((id) => ({ host, id, metrics: metrics[host]?.find((m) => m.project === id), route: routes[host]?.find((x) => x.project === id), name: h?.projects.find((p) => p.id === id)?.name ?? id, halted: r.halted.includes(id), paused: (r.paused ?? []).includes(id), config: r.configured[id], items: r.items.filter((i) => i.project === id), log: r.log.filter((l) => l.project === id), decisions: (r.decisions ?? []).filter((d) => d.project === id), admission: r.admission?.[id] }));
  });
  const candidates = state.hosts.filter((h) => h.connected).flatMap((h) => h.projects.filter((p) => p.git).map((p) => ({ host: h.name, p })));
  const chatOf = (host: string, i: FactoryItem) => state.hosts.find((h) => h.name === host)?.sessions.find((s) => s.id === i.session);
  const needs = projects.flatMap((p) => p.items.filter((i) => i.state === "waiting-human" || (i.state === "delivered" && i.acceptor === "human") || i.report || (i.dispute && !i.dispute.product) || i.ask || (i.asking?.to === "human" && !i.asking.product) || i.watch).map((i) => ({ p, i, k: `${p.host}/${p.id}/${i.key}` })));
  const ruling = projects.flatMap((p) => p.decisions.filter((d) => d.pending).map((d) => ({ p, d })));
  const lost = projects.filter((p) => p.admission?.lost);
  const proposed = projects.flatMap((p) => (lists[p.host]?.lessons ?? []).filter((l) => l.project === p.id).map((l) => ({ p, l })));
  const gate = projects.flatMap((p) => p.items.filter((i) => i.state === "proposed" || i.state === "deferred").map((i) => ({ p, i, k: `${p.host}/${p.id}/${i.key}` })));

  return (
    <section className="work factory" aria-label={t("factory.title")}>
      <div className="bar work-bar" data-tauri-drag-region>
        <span className="crumb"><b>{t("factory.title")}</b> <span className="dim">{t("work.allHosts")}</span></span>
        <span className="grow" />
        <IconButton icon="x" label={`${t("settings.close")} (esc)`} onClick={close} />
      </div>
      <div className="wi-scroll">
        <EnqueueForm client={client} pre={pre} lists={lists} setUp={setUp} done={() => setTick((n) => n + 1)} />
        {err && <div className="err small" role="alert">{err}</div>}
        {needs.length + ruling.length + lost.length + proposed.length > 0 && (
          <div className="sec fac-needs">
            <h4>{t("factory.needs")}</h4>
            {lost.map((p) => (
              <div key={`${p.host}/${p.id}`} data-admission={p.id}>
                <div className="wsb-h"><b>{p.name}</b><span className="dim small">{p.host}</span>
                  <span className="small fac-why">{t("factory.admissionLost", { agree: p.admission!.eval?.agree ?? 0, n: p.admission!.eval?.n ?? 0, model: p.admission!.model })}</span></div>
                <div className="fac-acts"><button className="sm primary" onClick={() => act(client.call(p.host, "factory.watch_eval", { project: p.id }))}>{t("factory.evalAgain")}</button></div>
              </div>
            ))}
            {proposed.map(({ p, l }) => (
              <div key={`${p.host}/L${l.id}`} data-lesson={l.id}>
                <div className="wsb-h"><b className="mono">L{l.id}</b><span className="dim small">{p.name} · {p.host}</span><span className="small fac-why">{t("factory.lessonFrom", { key: l.source.key })}</span></div>
                {lessonActs(client, p.host, l, act, notes[`${p.host}/L${l.id}`] ?? l.text, (v) => setNotes((n) => ({ ...n, [`${p.host}/L${l.id}`]: v })))}
              </div>
            ))}
            {ruling.map(({ p, d }) => (
              <div key={`${p.host}/${d.id}`} data-decision={d.id}>
                <div className="wsb-h"><b className="mono">{d.key}</b><span className="dim small">{p.name} · {p.host}</span>
                  <span className="small fac-why">{t(`factory.ask.${d.outcome as "confirm" | "blocked" | "unsure" | "escalated"}`, { verdict: d.verdict ?? "", role: d.by.replace(/^product:/, "") })}{d.revises ? ` · ${t("factory.revises", { id: d.revises })}` : ""}</span></div>
                <div className="small">{d.reason}</div>
                {d.text && <pre className="small">{d.text}</pre>}
                {d.watch && <div className="dim small">{watchLine(d)}</div>}
                {d.outcome !== "escalated" && <div className="fac-acts">
                  <button className="sm primary" onClick={() => act(client.call(p.host, "factory.confirm", { project: p.id, decision: d.id, ok: true }))}>{t("factory.confirm")}</button>
                  <button className="sm" onClick={() => act(client.call(p.host, "factory.confirm", { project: p.id, decision: d.id, ok: false }))}>{t("factory.rejectDecision")}</button>
                </div>}
              </div>
            ))}
            {needs.map(({ p, i, k }) => (
              <div key={k} data-need={i.key}>
                <div className="wsb-h"><b className="mono">{i.key}</b><Kind i={i} /><span className="dim small">{p.name} · {p.host}</span><span className="small fac-why">{i.state === "delivered" ? t("factory.delivered") : i.report ? t("factory.report", { role: roleOf(i.acceptedBy ?? "") }) : whyNow(i)}</span></div>
                {i.state === "delivered" && <>
                  <div className="dim small">{t("factory.doc")}</div>
                  <div className="fac-doc"><Markdown text={i.result ?? ""} /></div>
                  <div className="fac-acts">
                    <input aria-label={t("factory.rejectNote")} placeholder={t("factory.rejectNote")} value={notes[k] ?? ""} onChange={(e) => setNotes({ ...notes, [k]: e.target.value })} />
                    {(["accept", "reject"] as const).map((v) => (
                      <button key={v} className={v === "accept" ? "sm primary" : "sm"} onClick={() => act(client.call(p.host, "factory.accept", { project: p.id, key: i.key, verdict: v, ...(notes[k]?.trim() && { note: notes[k] }) }).then(() => setNotes((n) => ({ ...n, [k]: "" }))))}>{t(`factory.${v}`)}</button>
                    ))}
                  </div>
                </>}
                {i.report && <>
                  <div className="dim small">{t("factory.doc")}</div>
                  <div className="fac-doc"><Markdown text={i.result ?? ""} /></div>
                  <div className="fac-acts"><button className="sm primary" onClick={() => act(client.call(p.host, "factory.accept", { project: p.id, key: i.key, verdict: "seen" }))}>{t("factory.seen")}</button></div>
                </>}
                {i.dispute && !i.dispute.product && <>
                  <div className="dim small">{t("factory.dispute", { id: i.dispute.criterion, text: i.dispute.text })}</div>
                  <pre className="small">{i.dispute.why}</pre>
                  <div className="dim small">{t("factory.evidence")}</div>
                  <pre className="small">{i.dispute.evidence}</pre>
                  <div className="fac-acts">
                    <input aria-label={t("factory.disputeNote")} placeholder={t("factory.disputeNote")} value={notes[k] ?? ""} onChange={(e) => setNotes({ ...notes, [k]: e.target.value })} />
                    {(["keep", "drop"] as const).map((v) => (
                      <button key={v} className={v === "keep" ? "sm primary" : "sm"} onClick={() => act(client.call(p.host, "factory.dispute", { project: p.id, key: i.key, verdict: v, ...(notes[k]?.trim() && { note: notes[k] }) }).then(() => setNotes((n) => ({ ...n, [k]: "" }))))}>{t(v === "keep" ? "factory.keep" : "factory.dropCriterion")}</button>
                    ))}
                  </div>
                </>}
                {i.asking?.to === "human" && !i.asking.product && <>
                  <div className="dim small">{t("factory.question")}{i.asking.unanswered ? ` ${t("factory.unanswered", { role: i.asking.unanswered })}.` : ""}</div>
                  <pre className="small">{i.asking.question}</pre>
                  <div className="fac-acts">
                    <input aria-label={t("factory.answerField")} placeholder={t("factory.answerField")} value={notes[k] ?? ""} onChange={(e) => setNotes({ ...notes, [k]: e.target.value })} />
                    <button className="sm primary" disabled={!notes[k]?.trim()} onClick={() => act(client.call(p.host, "factory.answer", { project: p.id, key: i.key, text: notes[k]! }).then(() => setNotes((n) => ({ ...n, [k]: "" }))))}>{t("factory.answer")}</button>
                  </div>
                </>}
                {i.ask && i.session && <QuestionCard key={`${i.session}/${i.ask.id}`} q={{ type: "question", id: i.ask.id, questions: i.ask.questions, session: i.session, seq: 0, ts: i.ask.ts }}
                  answer={(answers) => act(client.call(p.host, "session.answer", { session: i.session!, id: i.ask!.id, answers }))} />}
              </div>
            ))}
          </div>
        )}
        {gate.length > 0 && (
          <div className="sec fac-gate">
            <h4>{t("factory.gate")}</h4>
            <div className="dim small">{t("factory.untrusted")}</div>
            {gate.map(({ p, i, k }) => (
              <div key={k} data-gate={i.key}>
                <div className="wsb-h"><b className="mono">{i.key}</b><span className={`badge fac-${i.state}`}>{t(`factory.state.${i.state}`)}</span><Kind i={i} />{i.spawnedFrom && <span className="dim small">{t("factory.from", { key: i.spawnedFrom })}</span>}<span className="dim small">{p.name} · {p.host}</span><span className="small fac-why">{i.reason ?? ""}</span></div>
                <pre className="small">{i.prompt}</pre>
                <div className="fac-acts">
                  <input aria-label={t("factory.note")} placeholder={t("factory.note")} value={notes[k] ?? ""} onChange={(e) => setNotes({ ...notes, [k]: e.target.value })} />
                  <select aria-label={t("factory.kind")} value={kinds[k] ?? i.kind} onChange={(e) => setKinds({ ...kinds, [k]: e.target.value as FactoryKind })}>
                    {kindsFor(p.config).map((x) => <option key={x} value={x}>{kindName(x)}</option>)}
                  </select>
                  {(["go", "clarify", "defer", "research", "kill"] as const).filter((v) => i.state === "proposed" || v === "go" || v === "kill" || v === "research").map((v) => (
                    <button key={v} className={v === "go" ? "sm primary" : "sm"} onClick={() => act(client.call(p.host, "factory.gate", { project: p.id, key: i.key, verdict: v, ...(notes[k]?.trim() && { note: notes[k] }),
                      ...(v !== "research" && v !== "kill" && kinds[k] && kinds[k] !== i.kind && { kind: kinds[k] }) }).then(() => setNotes((n) => ({ ...n, [k]: "" }))))}>{t(`factory.${v}`)}</button>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}
        {shown.length > 0 && !projects.some((p) => p.config) && (
          <div className="sec fac-setup">
            <Empty>{t("factory.empty")}</Empty>
            {candidates.map(({ host, p }) => (
              <div key={`${host}/${p.id}`} className="wsb-h"><b>{p.name}</b><span className="dim">{host}</span><span className="grow" /><button className="sm" onClick={() => setUp(host, p.id)}>{t("factory.setUp")}</button></div>
            ))}
          </div>
        )}
        {projects.map((p) => (
          <div key={`${p.host}/${p.id}`} className="sec fac-proj">
            <div className="wsb-h">
              <b>{p.name}</b><span className="dim">{p.host}</span>
              {p.config ? <span className="dim small">{summary(p.config)}</span> : <span className="badge fac-halted">{t("factory.notSetUp")}</span>}
              {p.halted && <span className="badge fac-halted">{t("factory.halted")}</span>}
              {p.config?.product && <span className="dim small">{t("factory.productIs", { role: p.config.product.role, watch: p.config.watch?.model ?? t("factory.noWatch") })}</span>}
              {sameFamily(p.config) && <span className="badge fac-halted">{t("factory.sameFamily")}</span>}
              {p.admission && (p.admission.admitted ? <span className="dim small" data-admitted>{t("factory.admitted", { agree: p.admission.eval!.agree, n: p.admission.eval!.n })}</span>
                : <span className="badge fac-halted" data-admitted={false}>{t("factory.shadow")}</span>)}
              {p.paused && <><span className="badge fac-halted">{t("factory.paused")}</span><button className="sm" onClick={() => act(client.call(p.host, "factory.resume", { project: p.id }))}>{t("factory.resumeAuto")}</button></>}
              <span className="grow" />
              <button className="sm" onClick={() => act(client.call(p.host, "factory.halt", { project: p.id, on: !p.halted }))}>{t(p.halted ? "factory.resume" : "factory.halt")}</button>
              <IconButton icon="settings" label={t("factory.settings")} onClick={() => setUp(p.host, p.id)} />
            </div>
            {p.metrics && <div className="dim small fac-metrics">{outcomes(p.metrics)}</div>}
            {p.metrics?.kinds?.length ? <div className="dim small fac-metrics">{kindsLine(p.metrics)}</div> : null}
            {p.route?.kinds.length ? <div className="dim small fac-metrics" data-route>{routeLine(p.route)}</div> : null}
            {p.metrics?.watchUsd ? <div className="dim small fac-metrics">{t("factory.watchUsd", { usd: `$${p.metrics.watchUsd.toFixed(3)}` })}</div> : null}
            {p.config && !p.items.length && <Empty>{t("factory.lineEmpty")}</Empty>}
            {p.items.length > 0 && (
              <table className="table fac-items">
                <thead><tr>{(["key", "state", "turns", "cost", "why", "updated", ""] as const).map((c) => <th key={c} className={c === "turns" || c === "cost" ? "num" : undefined}>{c && t(`factory.col.${c}`)}</th>)}</tr></thead>
                <tbody>{p.items.map((i) => {
                  const chat = chatOf(p.host, i), link = url(i.reason);
                  return (
                    <tr key={i.key} data-key={i.key} data-state={i.state}>
                      <td><b className="mono">{i.key}</b>{i.run > 1 ? <span className="dim small"> #{i.run}</span> : null} <Kind i={i} /><Links i={i} items={p.items} /></td>
                      <td><span className={`badge fac-${i.state}${GH[i.state] ? ` gh-label ${GH[i.state]}` : ""}`}>{t(`factory.state.${i.state}`)}</span>{i.attempts ? <span className="dim small"> ↺{i.attempts}</span> : null}</td>
                      <td className="num">{i.turns}</td>
                      <td className="num">${i.costUsd.toFixed(2)}</td>
                      <td className="fac-why">{link ? <button className="link" onClick={() => links.open(link)}>{link} <Icon name="arrowUpRight" size={12} /></button> : <span className="dim small">{[withProduct(p.decisions, i), i.dispute && t("factory.disputes", { id: i.dispute.criterion }), i.asking && t("factory.asksTo", { to: askee(i) }),
                        i.state === "delivered" && i.acceptor !== "human" && t("factory.roleAccepts", { role: roleOf(i.acceptor) }), i.acceptedBy?.startsWith("role:") && t("factory.acceptedBy", { who: roleOf(i.acceptedBy) }), i.reason].filter(Boolean).join(" · ")}</span>}</td>
                      <td className="dim small">{ago(Date.now() - i.updatedAt)}</td>
                      <td><div className="fac-acts">
                        {chat && <button className="sm" onClick={() => openChat(p.host, chat)}>{t("work.openChat")}</button>}
                        {i.state === "waiting-human" && <>
                          <button className="sm primary" onClick={() => act(client.call(p.host, "factory.resolve", { project: p.id, key: i.key, to: "queued" }))}>{t("factory.requeue")}</button>
                          <button className="sm" onClick={() => act(client.call(p.host, "factory.resolve", { project: p.id, key: i.key, to: "dropped" }))}>{t("factory.drop")}</button>
                        </>}
                        {RUNNING.has(i.state) && <button className="sm" onClick={() => act(client.call(p.host, "factory.stop", { project: p.id, key: i.key }))}>{t("factory.stop")}</button>}
                        {i.state === "pr" && <button className="sm" onClick={() => act(client.call(p.host, "factory.resolve", { project: p.id, key: i.key, to: "dropped" }))}>{t("factory.drop")}</button>}
                      </div></td>
                    </tr>
                  );
                })}</tbody>
              </table>
            )}
            {p.config && <Lessons client={client} host={p.host} project={p.id} tick={tick} act={act} />}
            {p.log.length > 0 && (
              <details className="fac-log">
                <summary className="dim small">{t("factory.log")}</summary>
                {p.log.slice(-50).reverse().map((l) => ( // oldest first from hostd: the newest 50, newest first
                  <div key={`${l.key}/${l.run}/${l.ts}/${l.to}`} className="small mono">
                    <span className="dim">{new Date(l.ts).toLocaleString()}</span> {l.key}{l.run > 1 ? `#${l.run}` : ""} {l.from ?? "·"} → {l.to}{l.reason ? <span className="dim"> {l.reason}</span> : null}
                  </div>
                ))}
              </details>
            )}
          </div>
        ))}
        {projects.length > 0 && <Decisions client={client} projects={projects} tick={tick} />}
      </div>
    </section>
  );
}

type Act = (p: Promise<unknown>) => Promise<unknown>;
// A proposed lesson's text to edit, then Approve (the edit with it) or Reject (factory.lesson).
function lessonActs(client: Client, host: string, l: FactoryLesson, act: Act, text: string, setText: (v: string) => void) {
  const edited = text.trim() !== l.text && text.trim();
  return (
    <div className="fac-acts">
      <input aria-label={t("factory.lessonText")} value={text} maxLength={MAX_LESSON} onChange={(e) => setText(e.target.value)} />
      <button className="sm primary" disabled={!text.trim()} onClick={() => act(client.call(host, "factory.lesson", { project: l.project, id: l.id, verdict: "approve", ...(edited && { text: text.trim() }) }))}>{t("factory.approve")}</button>
      <button className="sm" onClick={() => act(client.call(host, "factory.lesson", { project: l.project, id: l.id, verdict: "reject" }))}>{t("factory.reject")}</button>
    </div>
  );
}

// A project's lessons (factory.lessons), read while open: by state, each with its number and counts.
export function Lessons({ client, host, project, tick, act }: { client: Client; host: string; project: string; tick: number; act: Act }) {
  const [open, setOpen] = useState(false);
  const [ls, setLs] = useState<FactoryLesson[]>([]);
  const [texts, setTexts] = useState<Record<number, string>>({});
  useEffect(() => {
    if (!open) return;
    let live = true;
    void client.call(host, "factory.lessons", { project }).then((r) => live && setLs(r), () => {});
    return () => void (live = false);
  }, [open, tick, host, project]);
  return (
    <details className="fac-lessons" onToggle={(e) => setOpen((e.target as HTMLDetailsElement).open)}>
      <summary className="dim small">{t("factory.lessons")}</summary>
      {open && !ls.length && <Empty>{t("factory.noLessons")}</Empty>}
      {(["active", "proposed", "retired"] as const).map((st) => ls.some((l) => l.state === st) && (
        <div key={st} data-lessons={st}>
          <div className="dim small">{t(`factory.lessonState.${st}`)}</div>
          {ls.filter((l) => l.state === st).map((l) => (
            <div key={l.id} data-lesson={l.id} className={st === "retired" ? "dim small" : "small"}>
              <b className="mono">L{l.id}</b> {st !== "proposed" && l.text} <span className="dim">{t("factory.lessonCounts", { helped: l.helped, harmed: l.harmed })}</span>
              {st === "active" && <button className="sm" onClick={() => act(client.call(host, "factory.lesson", { project, id: l.id, verdict: "retire" }))}>{t("factory.retire")}</button>}
              {st === "proposed" && lessonActs(client, host, l, act, texts[l.id] ?? l.text, (v) => setTexts((m) => ({ ...m, [l.id]: v })))}
            </div>
          ))}
        </div>
      ))}
    </details>
  );
}

// The journal (factory.decisions) of the shown projects' hosts, newest first: searched (key, verdict, reason, the
// matter) and by project; each with who decided, why, the watch's answer and what came of it. Read while open.
export function Decisions({ client, projects, tick }: { client: Client; projects: { host: string; id: string; name: string }[]; tick: number }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [proj, setProj] = useState(""); // host/project, "": all
  const [rows, setRows] = useState<{ host: string; d: FactoryDecision }[]>([]);
  const hosts = [...new Set(projects.map((p) => p.host))].filter((h) => !proj || proj.startsWith(`${h}/`));
  useEffect(() => {
    if (!open) return;
    let live = true;
    const timer = setTimeout(() => void Promise.all(hosts.map((h) => client.call(h, "factory.decisions", { ...(q.trim() && { query: q.trim() }), ...(proj && { project: proj.slice(h.length + 1) }) })
      .then((ds) => ds.map((d) => ({ host: h, d })), () => []))).then((r) => live && setRows(r.flat().sort((a, b) => b.d.ts - a.d.ts))), 200); // typing: one call once it stops
    return () => void ((live = false), clearTimeout(timer));
  }, [open, q, proj, tick, hosts.join()]);
  const nameOf = (host: string, id: string) => projects.find((p) => p.host === host && p.id === id)?.name ?? id;
  return (
    <details className="sec fac-decisions" onToggle={(e) => setOpen((e.target as HTMLDetailsElement).open)}>
      <summary><h4>{t("factory.decisions")}</h4></summary>
      <div className="work-filters">
        <input aria-label={t("factory.searchDecisions")} placeholder={t("factory.searchDecisions")} value={q} onChange={(e) => setQ(e.target.value)} />
        <select aria-label={t("work.project")} value={proj} onChange={(e) => setProj(e.target.value)}>
          <option value="">{t("factory.allProjects")}</option>
          {projects.map((p) => <option key={`${p.host}/${p.id}`} value={`${p.host}/${p.id}`}>{p.name} · {p.host}</option>)}
        </select>
      </div>
      {open && !rows.length && <Empty>{t("factory.noDecisions")}</Empty>}
      {rows.map(({ host, d }) => (
        <div key={`${host}/${d.id}`} id={`fac-dec-${host}-${d.id}`} data-journal={d.id} className="fac-dec">
          <div className="wsb-h"><b className="mono">{d.key}</b><span className="dim small">{nameOf(host, d.project)} #{d.id} · {new Date(d.ts).toLocaleString()} · {t(`factory.subject.${d.subject}`)}</span>
            {d.revises && <a className="link small" href={`#fac-dec-${host}-${d.revises}`}>{t("factory.revises", { id: d.revises })}</a>}
            <span className={`badge fac-out-${d.outcome}`}>{t(`factory.outcome.${d.outcome}`)}</span></div>
          <div className="small"><b>{d.verdict ?? "…"}</b> <span className="dim">{d.by === "human" ? t("factory.human") : d.by.replace(/^product:/, "")}</span>{d.reason ? `: ${d.reason}` : ""}</div>
          {d.text && <pre className="small">{d.text}</pre>}
          {d.watch && <div className="dim small">{watchLine(d)}</div>}
        </div>
      ))}
    </details>
  );
}

// project: "host/projectId" of a connected host's git project. Load ticket fills the prompt from the tracker (the
// project's origin picks the tracker setup), for the human to read before Enqueue. A project whose line is not set up
// (by its host's list, once it came) offers its setup instead of Enqueue. An epic's open child tickets (a breakdown's
// work items) come with it, each text under its row, to enqueue the checked ones at once.
export function EnqueueForm({ client, pre, lists, setUp, done }: { client: Client; pre?: Enqueue; lists: Lists; setUp: SetUp; done: () => void }) {
  const opts = state.hosts.filter((h) => h.connected).flatMap((h) => h.projects.filter((p) => p.git).map((p) => ({ v: `${h.name}/${p.id}`, h: h.name, p })));
  const [proj, setProj] = useState(opts.find((x) => x.v === `${pre?.host}/${pre?.project}`)?.v ?? opts[0]?.v ?? "");
  const [key, setKey] = useState(pre?.key ?? "");
  const [prompt, setPrompt] = useState("");
  const [after, setAfter] = useState(""); // a single item's blockers, keys
  const [kind, setKind] = useState<FactoryKind>("code");
  const [model, setModel] = useState(""); // the human's builder model for it; blank: the kind's, the router's or the project's
  const [kids, setKids] = useState<{ key: string; title: string; prompt: string; on: boolean; blockers: string[] }[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  // The project stays as picked: its host gone, nothing can be enqueued (never another project in its place). None
  // picked yet (no host was up when the form opened): the first that comes.
  const o = opts.find((x) => x.v === proj);
  const bare = (x: (typeof opts)[number]) => !!lists[x.h] && !lists[x.h]!.configured[x.p.id];
  useEffect(() => void (!proj && opts[0] && setProj(opts[0].v)), [proj, opts[0]?.v]);
  const asked = useRef(""); // the project and key on screen: a ticket's text arriving for others is dropped
  asked.current = `${o?.v} ${key.trim().toUpperCase()}`;
  // Cleared on a change at once: an answer landing before React renders it is dropped too.
  const changed = () => ((asked.current = ""), setKids([]));
  const run = (f: () => Promise<unknown>) => (setBusy(true), f().then(() => setErr(""), (e) => setErr(msg(e))).finally(() => setBusy(false)));
  const load = () => run(async () => {
    const at = asked.current, origin = o?.p.origin ?? undefined, v = await client.tickets.view(key.trim().toUpperCase(), origin);
    const live = (x: Ticket) => x.category === "todo" || x.category === "started";
    const open = (v.children ?? []).filter(live);
    const ks = await Promise.all(open.map(async (x) => {
      const kv: Pick<TicketView, "ticket" | "body" | "comments" | "blockedBy"> = await client.tickets.view(x.key, origin).catch(() => ({ ticket: x, body: "", comments: [] }));
      return { key: x.key, title: x.title, on: true, prompt: draftOf(kv), blockers: (kv.blockedBy ?? []).filter(live).map((b) => b.key) };
    }));
    if (asked.current === at) (setPrompt(draftOf(v)), setKids(ks));
  });
  // One by one; one refused (already on the line) keeps its row, with why, the rest go.
  const enqueueKids = () => run(async () => {
    const at = asked.current, failed: string[] = [];
    for (const k of kids.filter((x) => x.on)) {
      await client.call(o!.h, "factory.enqueue", { project: o!.p.id, key: k.key, prompt: k.prompt, kind, ...(k.blockers.length && { blockedBy: k.blockers }) }).catch((e) => failed.push(`${k.key}: ${msg(e)}`));
    }
    if (asked.current === at) setKids(kids.filter((x) => !x.on || failed.some((f) => f.startsWith(`${x.key}:`))));
    if (failed.length) throw new Error(failed.join("; "));
    done();
  });
  const enqueue = () => run(async () => {
    await client.call(o!.h, "factory.enqueue", { project: o!.p.id, key: key.trim().toUpperCase(), prompt, kind, ...(keysOf(after).length && { blockedBy: keysOf(after) }), ...(model.trim() && { model: model.trim() }) });
    setKey(""), setPrompt(""), setAfter(""), setModel(""), done();
  });
  useEffect(() => void (pre?.key && load()), []);
  return (
    <form className="sec fac-enqueue" onSubmit={(e) => (e.preventDefault(), o && !bare(o) && key.trim() && prompt.trim() && enqueue())}>
      <h4>{t("factory.enqueue")}</h4>
      <div className="work-filters">
        <select aria-label={t("work.project")} value={proj} onChange={(e) => (setProj(e.target.value), changed())}>
          {!o && proj && <option value={proj}>{t("factory.gone", { project: proj })}</option>}
          {opts.map((x) => <option key={x.v} value={x.v}>{x.p.name} · {x.h}{bare(x) ? ` ${t("factory.notSetUpNote")}` : ""}</option>)}
        </select>
        <input className="mono" aria-label={t("factory.key")} placeholder="ENG-123" value={key} onChange={(e) => (setKey(e.target.value), changed())} />
        <button type="button" className="sm" disabled={busy || !key.trim()} onClick={load}>{t("factory.load")}</button>
        <input className="mono" aria-label={t("factory.afterField")} placeholder={t("factory.afterHint")} value={after} onChange={(e) => setAfter(e.target.value)} />
        <input className="mono" aria-label={t("factory.modelField")} placeholder={t("factory.modelHint")} value={model} onChange={(e) => setModel(e.target.value)} />
        <select aria-label={t("factory.kind")} value={kind} onChange={(e) => setKind(e.target.value as FactoryKind)}>
          {kindsFor(o && lists[o.h]?.configured[o.p.id]).map((x) => <option key={x} value={x}>{kindName(x)}</option>)}
        </select>
      </div>
      <textarea aria-label={t("factory.prompt")} placeholder={t("factory.promptHint")} rows={8} value={prompt} onChange={(e) => setPrompt(e.target.value)} />
      {prompt.trim() && !acceptanceOf(prompt).length && <div className="dim small">{t("factory.noCriteria")}</div>}
      {kids.length > 0 && (
        <div className="fac-kids">
          <div className="small">{t("factory.kids", { n: kids.length })}</div>
          {kids.map((k) => (
            <details key={k.key}>
              <summary><label className="check"><input type="checkbox" checked={k.on} onChange={(e) => setKids(kids.map((x) => (x.key === k.key ? { ...x, on: e.target.checked } : x)))} /> {k.key} {k.title}</label>{k.blockers.length > 0 && <span className="dim small"> · {t("ticket.blockedBy")} {k.blockers.join(", ")}</span>}{!acceptanceOf(k.prompt).length && <span className="dim small"> · {t("factory.noCriteriaShort")}</span>}</summary>
              <pre className="small">{k.prompt}</pre>
            </details>
          ))}
          <button type="button" className="sm" disabled={busy || !o || bare(o) || !kids.some((x) => x.on)} onClick={enqueueKids}>{t("factory.enqueueKids", { n: kids.filter((x) => x.on).length })}</button>
        </div>
      )}
      {err && <div className="err small" role="alert">{err}</div>}
      <div className="chips">{o && bare(o)
        ? <button type="button" className="link" onClick={() => setUp(o.h, o.p.id)}>{t("factory.setUpLine")}</button>
        : <button type="submit" className="primary sm" disabled={busy || !o || !key.trim() || !prompt.trim()}>{t("factory.enqueueBtn")}</button>}</div>
    </form>
  );
}
