/** @jsxImportSource react */
// The Factory screen (overlay "factory"): every connected host's factory line (factory.list, polled while open), by
// project: its items with their state, turns, $ and why they are where they are, the andon (factory.halt), the human's
// answers to a waiting item (factory.resolve), and the log. Needs you, on top: each item waiting for the human, asking
// (its builder's question, answered here through session.answer) or with a watchdog note, with why. Enqueueing is the human's act of trust in the prompt
// (protocol.ts factory.*): the form shows the ticket's text (draftOf) to read and edit before it goes. A project's line
// is set up in its settings (setUp: Settings, on its Factory section). Each project's outcomes line (factory.metrics):
// its held rate always with its interval, never a bare percentage. The Gate: each proposal (a line agent's, untrusted
// text shown to read, never run) with its source and why it did not pass by itself, and the human's verdict on it.
import { useEffect, useRef, useState } from "react";
import { ago, state } from "../client/store.ts";
import { acceptanceOf, draftOf, type Ticket, type TicketView } from "../tickets.ts";
import type { FactoryItem, FactoryMetrics, FactorySettings, FactoryState, Result, Session } from "../protocol.ts";
import { t } from "../i18n/index.ts";
import { QuestionCard } from "./chat.tsx";
import { links } from "./markdown.tsx";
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
const RUNNING = new Set<FactoryState>(["working", "claimed", "inspecting"]);
const whyNow = (i: FactoryItem) => [i.ask && t("factory.asks", { ago: ago(Date.now() - i.ask.ts) }), i.watch, i.state === "waiting-human" && i.reason].filter(Boolean).join(" · ");

export function Factory({ client, pre, close, openChat, setUp }: {
  client: Client; pre?: Enqueue; close: () => void; openChat: (host: string, s: Session) => void; setUp: SetUp;
}) {
  const [lists, setLists] = useState<Lists>({});
  const [metrics, setMetrics] = useState<Record<string, FactoryMetrics[]>>({}); // by host
  const [err, setErr] = useState("");
  const [tick, setTick] = useState(0);
  const [notes, setNotes] = useState<Record<string, string>>({}); // a gate item's note, by host/project/key
  const up = state.hosts.filter((h) => h.connected).map((h) => h.name);
  // Each host's list as it comes (a slow host holds back no other); the next poll once all answered.
  useEffect(() => {
    let live = true, timer: Timer | undefined;
    Promise.all(up.flatMap((h) => [client.call(h, "factory.list", {}).then((r) => live && setLists((m) => ({ ...m, [h]: r })), () => {}),
      client.call(h, "factory.metrics", {}).then((r) => live && setMetrics((m) => ({ ...m, [h]: r })), () => {})])) // an older hostd has none
      .then(() => void (live && (timer = setTimeout(() => setTick((n) => n + 1), POLL_MS))));
    return () => void ((live = false), clearTimeout(timer));
  }, [tick, up.join()]);
  const act = (p: Promise<unknown>) => p.then(() => (setErr(""), setTick((n) => n + 1)), (e) => setErr(msg(e)));

  // A project shows while its line is set up, has items or is halted; its name from the host's list.
  const shown = Object.entries(lists).filter(([host]) => up.includes(host));
  const projects = shown.flatMap(([host, r]) => {
    const h = state.hosts.find((x) => x.name === host);
    const ids = [...new Set([...Object.keys(r.configured), ...r.items.map((i) => i.project), ...r.halted])];
    return ids.map((id) => ({ host, id, metrics: metrics[host]?.find((m) => m.project === id), name: h?.projects.find((p) => p.id === id)?.name ?? id, halted: r.halted.includes(id), config: r.configured[id], items: r.items.filter((i) => i.project === id), log: r.log.filter((l) => l.project === id) }));
  });
  const candidates = state.hosts.filter((h) => h.connected).flatMap((h) => h.projects.filter((p) => p.git).map((p) => ({ host: h.name, p })));
  const chatOf = (host: string, i: FactoryItem) => state.hosts.find((h) => h.name === host)?.sessions.find((s) => s.id === i.session);
  const needs = projects.flatMap((p) => p.items.filter((i) => i.state === "waiting-human" || i.ask || i.watch).map((i) => ({ p, i })));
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
        {needs.length > 0 && (
          <div className="sec fac-needs">
            <h4>{t("factory.needs")}</h4>
            {needs.map(({ p, i }) => (
              <div key={`${p.host}/${p.id}/${i.key}`} data-need={i.key}>
                <div className="wsb-h"><b className="mono">{i.key}</b><span className="dim small">{p.name} · {p.host}</span><span className="small fac-why">{whyNow(i)}</span></div>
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
                <div className="wsb-h"><b className="mono">{i.key}</b><span className={`badge fac-${i.state}`}>{t(`factory.state.${i.state}`)}</span>{i.spawnedFrom && <span className="dim small">{t("factory.from", { key: i.spawnedFrom })}</span>}<span className="dim small">{p.name} · {p.host}</span><span className="small fac-why">{i.reason ?? ""}</span></div>
                <pre className="small">{i.prompt}</pre>
                <div className="fac-acts">
                  <input aria-label={t("factory.note")} placeholder={t("factory.note")} value={notes[k] ?? ""} onChange={(e) => setNotes({ ...notes, [k]: e.target.value })} />
                  {(["go", "clarify", "defer", "kill"] as const).filter((v) => i.state === "proposed" || v === "go" || v === "kill").map((v) => (
                    <button key={v} className={v === "go" ? "sm primary" : "sm"} onClick={() => act(client.call(p.host, "factory.gate", { project: p.id, key: i.key, verdict: v, ...(notes[k]?.trim() && { note: notes[k] }) }).then(() => setNotes((n) => ({ ...n, [k]: "" }))))}>{t(`factory.${v}`)}</button>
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
              <span className="grow" />
              <button className="sm" onClick={() => act(client.call(p.host, "factory.halt", { project: p.id, on: !p.halted }))}>{t(p.halted ? "factory.resume" : "factory.halt")}</button>
              <IconButton icon="settings" label={t("factory.settings")} onClick={() => setUp(p.host, p.id)} />
            </div>
            {p.metrics && <div className="dim small fac-metrics">{outcomes(p.metrics)}</div>}
            {p.config && !p.items.length && <Empty>{t("factory.lineEmpty")}</Empty>}
            {p.items.length > 0 && (
              <table className="table fac-items">
                <thead><tr>{(["key", "state", "turns", "cost", "why", "updated", ""] as const).map((c) => <th key={c} className={c === "turns" || c === "cost" ? "num" : undefined}>{c && t(`factory.col.${c}`)}</th>)}</tr></thead>
                <tbody>{p.items.map((i) => {
                  const chat = chatOf(p.host, i), link = url(i.reason);
                  return (
                    <tr key={i.key} data-key={i.key} data-state={i.state}>
                      <td><b className="mono">{i.key}</b>{i.run > 1 ? <span className="dim small"> #{i.run}</span> : null}</td>
                      <td><span className={`badge fac-${i.state}${GH[i.state] ? ` gh-label ${GH[i.state]}` : ""}`}>{t(`factory.state.${i.state}`)}</span>{i.attempts ? <span className="dim small"> ↺{i.attempts}</span> : null}</td>
                      <td className="num">{i.turns}</td>
                      <td className="num">${i.costUsd.toFixed(2)}</td>
                      <td className="fac-why">{link ? <button className="link" onClick={() => links.open(link)}>{link} <Icon name="arrowUpRight" size={12} /></button> : <span className="dim small">{i.reason ?? ""}</span>}</td>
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
      </div>
    </section>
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
      await client.call(o!.h, "factory.enqueue", { project: o!.p.id, key: k.key, prompt: k.prompt }).catch((e) => failed.push(`${k.key}: ${msg(e)}`));
    }
    if (asked.current === at) setKids(kids.filter((x) => !x.on || failed.some((f) => f.startsWith(`${x.key}:`))));
    if (failed.length) throw new Error(failed.join("; "));
    done();
  });
  const enqueue = () => run(async () => {
    await client.call(o!.h, "factory.enqueue", { project: o!.p.id, key: key.trim().toUpperCase(), prompt });
    setKey(""), setPrompt(""), done();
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
