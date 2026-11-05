/** @jsxImportSource react */
// The Work screen (overlay "work"): every work item of every host on one board, its five columns derived (work.ts), and
// an item's page (Item): the ticket's one place, its workspaces, chats, PRs and $ on its execution rail. Start work opens New
// workspace for the item's project, asking which one first when that is not settled; To factory opens the Factory
// screen's enqueue form on it. A mapped project's filter carries its tickets' scope (tickets.ts RepoMap).
import { useEffect, useState, type ReactNode } from "react";
import { chatMark, loadTickets, marksOf, notify, state } from "../client/store.ts";
import { groups, type Group } from "../client/sidebar.ts";
import { COLUMNS, matches, workCards, type Card, type Column, type WorkWs } from "../client/work.ts";
import { blockersOf, checklistOf, critsOf, needOf, pagePips, railOf, runsOf, type Station } from "../client/lane.ts";
import { CRITERION_LOOK, spent } from "../client/look.ts";
import type { HostState } from "../client/types.ts";
import type { FactoryItem, Project, PullRequest, Result, Session, TodoItem } from "../protocol.ts";
import type { RepoMap, Ticket } from "../tickets.ts";
import { kindName, locale, t, tn } from "../i18n/index.ts";
import { links, Markdown } from "./markdown.tsx";
import { MarkGlyph } from "./side.tsx";
import { PrBadge, TicketBadge } from "./panel.tsx";
import { Err, msg, useLoad } from "./settings.tsx";
import { type MenuItems, MenuButton, Seg } from "./ui/menu.tsx";
import { Icon } from "./ui/icons.tsx";
import { Empty, IconButton, Stat } from "./ui/ui.tsx";
import type { Client } from "./modals.tsx";
import type { Enqueue } from "./factory.tsx";
import { lab } from "./models.tsx";
import { Pips, TicketNeed } from "./lane.tsx";
import { AskCard, Dispute, LineQuestion, StatePip, Verdict } from "./chat.tsx";
import { usePhone } from "./phone.tsx";
export { Pips };

// As the usage report writes it: ≈ estimated from the price table, + some turns without a price.
const usd = (c: Card) => (c.costUsd === undefined ? "—" : `${c.estimated ? "≈" : ""}$${c.costUsd.toFixed(2)}${c.unpriced ? "+" : ""}`);

export function Work({ client, item, setItem, close, openChat, start, factory }: {
  client: Client; item?: string; setItem: (key?: string) => void; close: () => void;
  openChat: (host: string, s: Session) => void; start: (host: string, p: Project, x: Ticket) => void; factory: (pre?: Enqueue) => void;
}) {
  const [q, setQ] = useState("");
  const [proj, setProj] = useState(""); // a group key; "-": no project; "": all
  // A phone: one column at a time, picked by its chip; Needs you first.
  const phone = usePhone();
  const [col, setCol] = useState<Column>("needs");
  const up = state.hosts.filter((h) => h.connected).map((h) => h.name);
  const [repos, , reload] = useLoad(() => client.tickets.config().then((v) => v.repos), []);
  // usage.byBranch: unknown to older hostds, their items show no $
  const [usage] = useLoad(() => Promise.all(up.map((h) => client.call(h, "usage.byBranch", {}).catch(() => []))).then((x) => x.flat()), [up.join()]);
  const cards = workCards(state.hosts, state.prs, state.tickets, repos ?? {}, usage ?? []);
  const shown = cards.filter((c) => matches(c, q) && (!proj || (proj === "-" ? c.rule === "none" || c.rule === "ambiguous" : c.projects.some((g) => g.key === proj))));
  const rk = (g: Group) => (g.key.startsWith("o:") ? g.key.slice(2) : ""); // sidebar.ts groupKey: o:<originKey>
  // the projects cards belong to, and mapped ones without any (their scope may be what hides their tickets)
  const projects = groups(state.hosts).filter((g) => !!repos?.[rk(g)] || cards.some((c) => c.projects.some((x) => x.key === g.key))); // groups() makes new objects per call
  const sel = projects.find((g) => g.key === proj), m = sel && repos?.[rk(sel)];
  const scope = (g: Group, { scope: _, ...m }: RepoMap, s: "" | "free" | "all") =>
    void client.tickets.configure({ repos: { [rk(g)]: { ...m, ...(s && { scope: s }) } } }).then(reload)
      .then(() => g.on.forEach(({ p }) => p.origin && void loadTickets(client.tickets.list, p.origin)), (e: Error) => notify(msg(e), "error"));

  // Start work: the item's project when settled and on one connected host, else a menu: its candidates, then the rest.
  const startBtn = (c: Card, label: string, cls = "sm") => {
    if (!c.ticket) return null;
    const x = c.ticket, on = (gs: typeof c.projects) => gs.flatMap((g) => g.on.filter(({ h, p }) => h.connected && p.git));
    const mine = on(c.projects), settled = c.rule === "fixed" || c.rule === "suggested";
    const go = ({ h, p }: { h: HostState; p: Project }) => start(h.name, p, x);
    if (settled && mine.length === 1) return <button className={cls} onClick={() => go(mine[0]!)}><Icon name="plus" size={12} />{label}</button>;
    const item = (y: { h: HostState; p: Project }) => ({ label: y.p.name, hint: y.h.name, act: () => go(y) });
    const rest = settled && mine.length ? [] : on(groups(state.hosts)).filter((y) => !mine.some((m) => m.h.name === y.h.name && m.p.id === y.p.id)); // new objects per groups() call
    const items: MenuItems = [...mine.map(item), ...(mine.length && rest.length ? [null] : []), ...rest.map(item)];
    return <MenuButton className={cls} label={label} items={() => items}><Icon name="plus" size={12} />{label}</MenuButton>;
  };
  const projChip = (c: Card) =>
    c.rule === "fixed" ? c.projects.map((g) => <span key={g.key} className="pj">{g.name}</span>)
    : c.rule === "suggested" ? <><span className="pj sugg">{c.projects[0]!.name}</span><span className="dim">{t("work.suggested")}</span></>
    : c.rule === "ambiguous" ? <span className="pj ask" title={c.projects.map((g) => g.name).join(", ")}>{tn("work.ambiguous", c.projects.length)}</span>
    : <span className="pj none">{t("work.noProject")}</span>;
  const head = (c: Card) => c.ticket ? <TicketBadge x={c.ticket} />
    : c.key.includes(":") ? <span className="dim">{t(c.workspaces.length ? "work.noTicket" : "work.noWorkspace")}</span> : <b className="mono">{c.key}</b>;
  const title = (c: Card, w = c.workspaces[0]) => c.ticket?.title ?? c.prs[0]?.title ?? w?.ws.label ?? w?.sessions[0]?.title ?? w?.ws.name ?? c.key;

  // A key no card has (a blocker, an epic, a done ticket): its page all the same.
  const open = item ? cards.find((c) => c.key === item) ?? (item.includes(":") ? undefined : { key: item, rule: "none", projects: [], workspaces: [], prs: [], column: "backlog" } satisfies Card) : undefined;
  if (open) return <Item client={client} c={open} setItem={setItem} openChat={openChat} head={head(open)} title={title(open)} chip={projChip(open)}
    acts={<>
      {startBtn(open, t(open.workspaces.length ? "work.startAnother" : "work.start"), open.workspaces.length ? "sm" : "primary sm")}
      {open.ticket && lab("factory") && (() => {
        const at = open.rule === "fixed" || open.rule === "suggested" ? open.projects[0]?.on.find(({ h, p }) => h.connected && p.git) : undefined;
        return <button className="sm" onClick={() => factory({ host: at?.h.name ?? "", project: at?.p.id ?? "", key: open.key })}>{t("factory.toLine")}</button>;
      })()}
    </>} />;

  return (
    <section className="work" aria-label={t("work.title")}>
      <div className="bar work-bar" data-tauri-drag-region>
        <span className="crumb"><b>{t("work.title")}</b> <span className="dim">{t("work.allHosts")}</span></span>
        <span className="grow" />
        <IconButton icon="x" label={`${t("settings.close")} (esc)`} onClick={close} />
      </div>
      <div className="work-filters">
        <select aria-label={t("work.project")} value={proj} onChange={(e) => setProj(e.target.value)}>
          <option value="">{t("work.allProjects")}</option>
          {projects.map((g) => <option key={g.key} value={g.key}>{g.name}</option>)}
          <option value="-">{t("work.noProject")}</option>
        </select>
        {sel && m && !m.jql && <Seg name="scope" value={m.scope ?? ""} onChange={(s) => scope(sel, m, s)}
          options={[{ value: "" as const, label: t("trackers.scopeMine") }, { value: "free" as const, label: t("trackers.scopeFree") }, { value: "all" as const, label: t("trackers.scopeAll") }]} />}
        <input type="search" className="mono" aria-label={t("work.filter")} placeholder={t("work.filter")} value={q} onChange={(e) => setQ(e.target.value)} />
        <span className="dim small">{tn("work.items", shown.length)}</span>
      </div>
      {phone && (
        <div className="work-chips" role="group" aria-label={t("phone.cols")}>
          {PHONE_COLS.map((c) => <button key={c} className={`chip${c === "needs" ? " need" : ""}`} aria-pressed={c === col} onClick={() => setCol(c)}>
            {t(`work.col.${c}`)} <span className="n">{shown.filter((x) => x.column === c).length}</span></button>)}
        </div>
      )}
      <div className="board">
        {(phone ? [col] : COLUMNS).map((col) => {
          const cs = shown.filter((c) => c.column === col);
          return (
            <div key={col} className="col" role="region" aria-label={`${t(`work.col.${col}`)}, ${cs.length}`} data-col={col}>
              <div className="col-h"><b>{t(`work.col.${col}`)} <span className="dim">{cs.length}</span></b><span className="dim small">{t(`work.why.${col}`)}</span></div>
              {!cs.length && <Empty>{t("work.empty")}</Empty>}
              {cs.map((c) => {
                const d = c.workspaces.reduce((n, w) => ({ added: n.added + (w.ws.diff?.added ?? 0), removed: n.removed + (w.ws.diff?.removed ?? 0) }), { added: 0, removed: 0 });
                return (
                  <article key={c.key} className={`wcard${c.ticket ? "" : " unlinked"}`} data-key={c.key}>
                    <div className="wcard-top">{head(c)}<span className="grow" /><span className="mono small">{usd(c)}</span></div>
                    <div className="wcard-proj">{projChip(c)}</div>
                    <button className="wcard-open" onClick={() => setItem(c.key)}>{title(c)}</button>
                    {c.workspaces.filter((w) => !w.ws.archivedAt).map(({ host: h, ws, sessions }) => (
                      <div key={`${h.name}/${ws.id}`} className="ws-line">
                        <MarkGlyph m={marksOf(h.name, sessions).mark} /><span className="nm">{ws.branch ?? ws.name}</span><span className="dim">{h.name}</span>
                      </div>
                    ))}
                    <div className="wcard-foot">
                      {d.added || d.removed ? <Stat add={d.added} del={d.removed} /> : null}
                      {c.prs.map((p) => <PrBadge key={p.number} pr={p} />)}
                      <span className="grow" />
                      {col === "backlog" && startBtn(c, t("work.start"))}
                    </div>
                  </article>
                );
              })}
            </div>
          );
        })}
      </div>
    </section>
  );
}

const PHONE_COLS: readonly Column[] = ["needs", "progress", "review", "backlog", "merged"];

// The item's page: what needs the human on top (one banner, its acts in place), the header (pips, criteria, $, turns,
// runs, the last review), its blockers; then the task (the ticket: description folded, criteria with the latest
// verdict, subtasks, links) and the execution rail (lane.ts), the rail first in a narrow window. The ticket is read
// when the page opens (tickets.ts caches the view); every connected host's factory.list, polled while it is open.
function Item({ client, c, setItem, openChat, head, title, chip, acts }: {
  client: Client; c: Card; setItem: (key?: string) => void; openChat: (host: string, s: Session) => void; head: ReactNode; title: string; chip: ReactNode; acts: ReactNode;
}) {
  const up = state.hosts.filter((h) => h.connected).map((h) => h.name);
  const tracked = !c.key.includes(":") && [...state.tickets.values()].some((l) => !l.unset); // no tracker set up: nothing to read
  const origin = c.projects.flatMap((g) => g.on)[0]?.p.origin ?? undefined;
  const [v, err, reload] = useLoad(() => (tracked ? client.tickets.view(c.key, origin) : Promise.resolve(null)), [c.key, origin, tracked]);
  const [lists, setLists] = useState<Record<string, Result<"factory.list">>>({});
  const [tick, setTick] = useState(0);
  const [more, setMore] = useState(false);
  useEffect(() => {
    if (!lab("factory")) return;
    let live = true, timer: Timer | undefined;
    Promise.all(up.map((h) => client.call(h, "factory.list", {}).then((r) => live && setLists((m) => ({ ...m, [h]: r })), () => {})))
      .then(() => void (live && (timer = setTimeout(() => setTick((n) => n + 1), 3000))));
    return () => void ((live = false), clearTimeout(timer));
  }, [tick, up.join()]);
  const act = (p: Promise<unknown>) => void p.then(() => setTick((n) => n + 1), (e) => notify(msg(e), "error"));

  // The key's item: in one of the card's projects first, then the latest.
  const mine = (host: string, i: FactoryItem) => c.projects.some((g) => g.on.some(({ h, p }) => h.name === host && p.id === i.project));
  const onLine = (key: string) => Object.entries(lists).filter(([h]) => up.includes(h)).flatMap(([host, r]) => r.items.filter((i) => i.key === key).map((i) => ({ host, i, log: r.log })))
    .sort((a, b) => Number(mine(b.host, b.i)) - Number(mine(a.host, a.i)) || b.i.updatedAt - a.i.updatedAt)[0];
  const f = onLine(c.key), i = f?.i, host = f?.host ?? "";
  const chatOf = (id: string | null) => state.hosts.find((h) => h.name === host)?.sessions.find((s) => s.id === id);
  const log = f?.log ?? [];
  const pips = pagePips(i, c.ticket ?? v?.ticket);
  const crits = critsOf(v?.body ?? i?.prompt ?? "", i?.verdict), passed = crits.filter((x) => x.mark === "pass").length;
  const bl = blockersOf(v ?? undefined, i), rail = railOf(c, i, log), need = i && needOf(i);
  const checks = checklistOf(v?.body ?? ""), review = c.prs.find((p) => p.review)?.review;
  const inspector = i && chatOf(i.inspector);
  const firstChat = c.workspaces.flatMap((w) => w.sessions.map((s) => ({ w, s })))[0];
  const when = (ms?: number) => (ms ? new Date(ms).toLocaleString(locale(), { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "");
  const chip2 = (x: Ticket) => <button key={x.key} className="bchip" data-link={x.key} onClick={() => setItem(x.key)}><b className="mono">{x.key}</b><span className="t">{x.title}</span></button>;
  const chats = (w: WorkWs) => w.sessions.map((s) => (
    <button key={s.id} className="ghost chat-row" onClick={() => openChat(w.host.name, s)}>
      <MarkGlyph m={chatMark(w.host.name, s)} released={s.status === "released"} />
      <span className="name">{s.title || s.id}</span>
      <span className="dim small">{s.agent} · {t(`status.${s.status}`)}</span>
      <Icon name="chevronRight" size={12} />
    </button>
  ));
  const prLine = (p: PullRequest) => <div className="r"><PrBadge pr={p} /><span className="grow">{p.title}</span>{p.checks && <span className="badge">{t(`pr.checks.${p.checks}`)}</span>}
    <button className="link" onClick={() => links.open(p.url)}>{t("pr.openOnGh")} <Icon name="arrowUpRight" size={12} /></button></div>;
  const label = (s: Station) => s.kind === "run" ? t("page.st.run", { n: s.run ?? 1 }) : s.kind === "ws" ? s.ws!.ws.branch ?? s.ws!.ws.name : t(`page.st.${s.kind}`);
  const detail = (s: Station): string => {
    if (s.folded) return s.folded.map((x) => `${x.mark === "x" ? "✗" : "✓"} ${t(`page.st.${x.kind}`)}`).join(" · ");
    if (s.kind === "run" && s.item) return [s.ws && s.ws.sessions.find((x) => x.id === s.item!.session)?.agent, spent(s.item.turns, s.item.costUsd)].filter(Boolean).join(" · ");
    if (s.kind === "inspect" && s.verdict) return t("page.verdict", { k: s.verdict.criteria.filter((x) => x.pass).length, n: s.verdict.criteria.length });
    if (s.kind === "review" && s.pr?.review) return t(`pr.review.${s.pr.review}`);
    if (s.kind === "merge" && s.reason && /^[0-9a-f]{40}$/.test(s.reason)) return s.reason.slice(0, 12);
    if (s.kind === "ws") return s.ws!.host.name;
    if (s.mark === "f") return "";
    return s.reason && !/^https:\/\//.test(s.reason) ? s.reason : "";
  };
  const plan = (p: TodoItem[]) => { const d = p.filter((x) => x.status === "done").length, now = p.find((x) => x.status === "active"); return (
    <><div className="r"><span className="lab">{t("page.plan")}</span><span className="prog"><i style={{ width: `${(100 * d) / p.length}%` }} /></span><span>{d}/{p.length}</span></div>
      {now && <div className="r">▸ {now.text}</div>}</>
  ); };

  return (
    <section className="work" aria-label={t("work.title")} data-item={c.key}>
      <div className="bar work-bar" data-tauri-drag-region>
        <IconButton icon="arrowLeft" label={`${t("work.back")} (esc)`} onClick={() => setItem()} />
        <span className="crumb"><span className="dim">{t("work.title")}</span> › <b>{c.ticket?.key ?? (c.key.includes(":") ? title : c.key)}</b></span>
        <span className="grow" />
        {(c.ticket ?? v?.ticket) && <button className="sm" onClick={() => links.open((c.ticket ?? v!.ticket).url)}>{t("ticket.open")} <Icon name="arrowUpRight" size={12} /></button>}
      </div>
      <div className="wi-scroll">
        <div className="wi-head">
          <div className="wi-key">
            {head}
            {i && <span className="fac-kind">{kindName(i.kind)}</span>}
            {chip}
            {v?.parent && <span>{t("ticket.parent")} <button className="link mono" onClick={() => setItem(v.parent)}>{v.parent}</button></span>}
            {(c.ticket ?? v?.ticket) && <span>{(c.ticket ?? v!.ticket).assignee ?? t("ticket.unassigned")} · {(c.ticket ?? v!.ticket).tracker}</span>}
          </div>
          <h1>{v?.ticket.title ?? title}</h1>
          <div className="wi-sum">
            <Pips ps={pips} />
            {i && <StatePip state={i.state} />}
            {crits.length > 0 && <span>{t("page.criteria")} <b data-criteria>{passed}/{crits.length}</b></span>}
            <span>{t("work.spent")} <b>{usd(c)}</b></span>
            <span>{t("work.turns")} <b>{c.turns ?? i?.turns ?? "—"}</b></span>
            <span>{t("page.runs")} <b>{runsOf(i, log)}</b></span>
            {review && <span>{t("page.review")} <b>{t(`pr.review.${review}`)}</b></span>}
          </div>
          <div className="wi-acts">{acts}</div>
        </div>
        {i && need && <div className="needs" data-need={need}>
          <span className="tag need">{t("page.needsYou")}</span>
          <div className="w">
            {need === "asking" ? <LineQuestion key={i.asking!.ts} to="human" question={i.asking!.question} unanswered={i.asking!.unanswered} live
              answer={(x) => { const a = client.call(host, "factory.answer", { project: i.project, key: i.key, text: x }); act(a); return a; }} />
            : need === "dispute" ? <Dispute criterion={i.dispute!.criterion} text={i.dispute!.text} why={i.dispute!.why} evidence={i.dispute!.evidence} live
              foot={(["drop", "keep"] as const).map((x) => <button key={x} className={x === "keep" ? "sm primary" : "sm"} onClick={() => act(client.call(host, "factory.dispute", { project: i.project, key: i.key, verdict: x }))}>{t(x === "keep" ? "factory.keep" : "factory.dropCriterion")}</button>)} />
            : <AskCard head={t(`page.need.${need}`)} foot={<>
              {need === "delivered" && (["reject", "accept"] as const).map((x) => <button key={x} className={x === "accept" ? "sm primary" : "sm"} onClick={() => act(client.call(host, "factory.accept", { project: i.project, key: i.key, verdict: x }))}>{t(`factory.${x}`)}</button>)}
              {need === "report" && <button className="sm primary" onClick={() => act(client.call(host, "factory.accept", { project: i.project, key: i.key, verdict: "seen" }))}>{t("factory.seen")}</button>}
              {need === "waiting" && (["dropped", "queued"] as const).map((x) => <button key={x} className={x === "queued" ? "sm primary" : "sm"} onClick={() => act(client.call(host, "factory.resolve", { project: i.project, key: i.key, to: x }))}>{t(x === "queued" ? "factory.requeue" : "factory.drop")}</button>)}
              {(need === "ask" || need === "watch") && chatOf(i.session) && <button className="sm primary" onClick={() => openChat(host, chatOf(i.session)!)}>{t("work.openChat")}</button>}
            </>}>
              {need === "ask" ? <span>{i.ask!.questions[0]?.text}</span> : need === "watch" ? <span>{i.watch}</span> : need === "waiting" && i.reason ? <span>{i.reason}</span> : null}
            </AskCard>}
          </div>
        </div>}
        {/* no need of the item's own: the chat's (an approval, a question), the card its chat pins (lane.tsx) */}
        {!need && firstChat?.w.host.connected && <TicketNeed client={client} host={firstChat.w.host.name} s={firstChat.s} />}
        {bl.list.length > 0 && <div className="blk" data-blockers>
          <span className="lab">{t("ticket.blockedBy")}</span>
          {bl.list.map((b) => (
            <button key={b.key} className={`bchip ${b.open ? "open" : "done"}`} data-blocker={b.key} data-open={b.open} onClick={() => setItem(b.key)}>
              <b className="mono">{b.key}</b><span className="s">{b.open ? b.ticket?.state ?? t("page.open") : `✓ ${b.ticket?.state ?? t("page.done")}`}</span>{b.ticket && <span className="t">{b.ticket.title}</span>}
            </button>
          ))}
          {bl.holds && <span className="dim">· {t(`page.holds.${bl.holds}`, { keys: bl.list.filter((b) => b.open).map((b) => b.key).join(", ") })}</span>}
        </div>}
        <div className="wi-grid">
          <div className="sec wi-rail">
            <h4>{t("page.execution")}</h4>
            {!rail.length && <div className="dim small">{t("work.noWorkspaces")}</div>}
            <ul className="lane">
              {rail.map((s, j) => (
                <li key={j} className={s.mark} data-station={s.kind} data-mark={s.mark} data-run={s.run}>
                  <span className="n" />
                  <div className="ev"><b>{label(s)}</b><span className="dim">{detail(s)}</span>{s.kind === "run" && s.item && need && <span className="tag need">{t("page.needsYou")}</span>}<span className="tm">{when(s.ts)}</span></div>
                  {!s.folded && (s.ws || s.plan || (s.pr && s.kind === "pr") || (s.verdict && !s.verdict.pass)) && <div className="evd">
                    {s.plan && plan(s.plan)}
                    {s.verdict && !s.verdict.pass && <Verdict criteria={s.verdict.criteria} notes={s.verdict.notes} open />}
                    {s.ws && chats(s.ws)}
                    {s.pr && s.kind === "pr" && prLine(s.pr)}
                  </div>}
                </li>
              ))}
            </ul>
          </div>
          <div className="sec wi-task">
            <h4>{t("page.task")}</h4>
            {err ? <Err e={err} retry={reload} /> : v ? <>
              <div className={`wi-desc${more ? " open" : ""}`}><Markdown text={v.body.trim() || t("ticket.noBody")} /></div>
              {(v.body.split("\n").length > 6 || v.body.length > 480) && <button className="link small" onClick={() => setMore(!more)}>{t(more ? "page.less" : "page.more")}</button>}
            </> : tracked ? <div className="dim small">{t("common.loading")}</div> : null}
            {crits.length > 0 && <>
              <h4>{t("page.criteriaTitle")}{i?.verdict && <span className="dim"> · {t("page.verdictsFrom", { run: i.verdict.run, round: i.verdict.round })}</span>}</h4>
              <ul className="crit">
                {crits.map((x, j) => (
                  <li key={j} data-crit={x.mark}>
                    <span className={`m ${x.mark}`}>{x.mark === "none" ? "○" : CRITERION_LOOK[x.mark].glyph}</span>
                    <span>{x.text}{x.mark === "fail" && x.evidence && <span className="why">{x.evidence}</span>}</span>
                    {x.mark !== "none" && inspector ? <button className="link small" title={x.evidence} onClick={() => openChat(host, inspector)}>{t("page.evidence")} <Icon name="arrowUpRight" size={12} /></button> : <span className="dim small">{x.mark === "none" ? t("page.notYet") : ""}</span>}
                  </li>
                ))}
              </ul>
            </>}
            {(v?.children?.length || checks.length) ? <>
              <h4>{t("page.subtasks")}{v?.children?.length ? <span className="dim"> · {t("page.nDone", { k: v.children.filter((x) => x.category === "done").length, n: v.children.length })}</span> : null}</h4>
              {v?.children?.map((x) => { const o = onLine(x.key)?.i; return (
                <button key={x.key} className="ghost sub" data-sub={x.key} onClick={() => setItem(x.key)}>
                  <b className="mono">{x.key}</b><span className="t">{x.title}</span><Pips ps={pagePips(o, x)} />{o ? <StatePip state={o.state} /> : <span className="badge">{x.state}</span>}
                </button>
              ); })}
              {checks.length > 0 && <>
                <div className="sub" data-checklist={`${checks.filter((x) => x.done).length}/${checks.length}`}><span className="lab">{t("page.checklist")}</span><span className="grow" />
                  <span className="prog"><i style={{ width: `${(100 * checks.filter((x) => x.done).length) / checks.length}%` }} /></span><span className="dim">{checks.filter((x) => x.done).length}/{checks.length}</span></div>
                <ul className="chk">{checks.map((x, j) => <li key={j} className={x.done ? "d" : ""}>{x.done ? "☑" : "☐"} {x.text}</li>)}</ul>
              </>}
            </> : null}
            {(v?.blocks?.length || v?.related?.length) ? <>
              <h4>{t("page.links")}</h4>
              <div className="links">
                {v.blocks?.length ? <><span>{t("ticket.blocks")}</span>{v.blocks.map(chip2)}</> : null}
                {v.related?.length ? <><span>{t("ticket.related")}</span>{v.related.map(chip2)}</> : null}
              </div>
            </> : null}
            {v?.comments.length ? <details className="wi-comments">
              <summary>{t("ticket.comments")} ({v.comments.length})</summary>
              {v.comments.map((x, j) => <div key={j} className="small"><b>{x.author}</b> <span className="dim">{when(Date.parse(x.createdAt))}</span><Markdown text={x.body} /></div>)}
            </details> : null}
          </div>
        </div>
      </div>
    </section>
  );
}
