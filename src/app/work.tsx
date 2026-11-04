/** @jsxImportSource react */
// The Work screen (overlay "work"): every work item of every host on one board, its five columns derived (work.ts), and
// an item's page: its ticket, workspaces and chats (a click opens the chat), PRs, $ and turns. Start work opens New
// workspace for the item's project, asking which one first when that is not settled; To factory opens the Factory
// screen's enqueue form on it. A mapped project's filter carries its tickets' scope (tickets.ts RepoMap).
import { useState } from "react";
import { chatMark, loadTickets, marksOf, notify, state } from "../client/store.ts";
import { groups, type Group } from "../client/sidebar.ts";
import { COLUMNS, matches, workCards, type Card } from "../client/work.ts";
import type { HostState } from "../client/types.ts";
import type { Project, Session } from "../protocol.ts";
import type { RepoMap, Ticket } from "../tickets.ts";
import { t, tn } from "../i18n/index.ts";
import { links } from "./markdown.tsx";
import { MarkGlyph } from "./side.tsx";
import { PrBadge, TicketBadge, TicketDetails } from "./panel.tsx";
import { Err, msg, useLoad } from "./settings.tsx";
import { type MenuItems, MenuButton, Seg } from "./ui/menu.tsx";
import { Icon } from "./ui/icons.tsx";
import { Empty, IconButton, Stat } from "./ui/ui.tsx";
import type { Client } from "./modals.tsx";
import type { Enqueue } from "./factory.tsx";
import { lab } from "./models.tsx";
import { TicketNeed } from "./lane.tsx";

// As the usage report writes it: ≈ estimated from the price table, + some turns without a price.
const usd = (c: Card) => (c.costUsd === undefined ? "—" : `${c.estimated ? "≈" : ""}$${c.costUsd.toFixed(2)}${c.unpriced ? "+" : ""}`);

export function Work({ client, item, setItem, close, openChat, start, factory }: {
  client: Client; item?: string; setItem: (key?: string) => void; close: () => void;
  openChat: (host: string, s: Session) => void; start: (host: string, p: Project, x: Ticket) => void; factory: (pre?: Enqueue) => void;
}) {
  const [q, setQ] = useState("");
  const [proj, setProj] = useState(""); // a group key; "-": no project; "": all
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

  const open = item ? cards.find((c) => c.key === item) : undefined;
  if (open) {
    const c = open, chats = c.workspaces.flatMap((w) => w.sessions.map((s) => ({ h: w.host, s })));
    const first = chats.find((x) => chatMark(x.h.name, x.s)) ?? chats[0];
    return (
      <section className="work" aria-label={t("work.title")}>
        <div className="bar work-bar" data-tauri-drag-region>
          <IconButton icon="arrowLeft" label={`${t("work.back")} (esc)`} onClick={() => setItem()} />
          <span className="crumb"><span className="dim">{t("work.title")}</span> › <b>{c.ticket?.key ?? title(c)}</b></span>
        </div>
        <div className="wi-scroll">
          <div className="wi-head">
            <div className="wi-key">
              {head(c)}
              {c.ticket && <span>{c.ticket.assignee ?? t("ticket.unassigned")} · {c.ticket.tracker}</span>}
              {projChip(c)}
              {c.ticket && <button className="link" onClick={() => links.open(c.ticket!.url)}>{t("ticket.open")} <Icon name="arrowUpRight" size={12} /></button>}
            </div>
            <h1>{title(c)}</h1>
            <div className="wi-acts">
              {first && <button className="primary sm" onClick={() => openChat(first.h.name, first.s)}>{t("work.openChat")}</button>}
              {startBtn(c, t(c.workspaces.length ? "work.startAnother" : "work.start"), c.workspaces.length ? "sm" : "primary sm")}
              {c.prs[0] && <button className="sm" onClick={() => links.open(c.prs[0]!.url)}>{t("pr.openOnGh")} <Icon name="arrowUpRight" size={12} /></button>}
              {c.ticket && lab("factory") && (() => {
                const at = c.rule === "fixed" || c.rule === "suggested" ? c.projects[0]?.on.find(({ h, p }) => h.connected && p.git) : undefined;
                return <button className="sm" onClick={() => factory({ host: at?.h.name ?? "", project: at?.p.id ?? "", key: c.key })}>{t("factory.toLine")}</button>;
              })()}
            </div>
          </div>
          {chats[0]?.h.connected && <TicketNeed client={client} host={chats[0].h.name} s={chats[0].s} />}
          <div className="wi-grid">
            <div className="sec">
              {/* by the card's key, listed or not (done, reassigned); no tracker set up: nothing to read */}
              {!c.key.includes(":") && [...state.tickets.values()].some((l) => !l.unset) && <ItemTicket client={client} k={c.key} origin={c.projects.flatMap((g) => g.on)[0]?.p.origin ?? undefined} />}
              <h4>{t("work.workspaces")}</h4>
              {!c.workspaces.length && <div className="dim small">{t("work.noWorkspaces")}</div>}
              {c.workspaces.map(({ host: h, ws, sessions, pr }) => (
                <div key={`${h.name}/${ws.id}`} className="wsb">
                  <div className="wsb-h">
                    <Icon name="gitBranch" size={12} /><b className="mono">{ws.branch ?? ws.name}</b><span className="dim">{h.name}</span>
                    {ws.archivedAt && <span className="badge">{t("work.archived")}</span>}
                    <span className="grow" />
                    {pr && <PrBadge pr={pr} />}
                    {ws.diff && (ws.diff.added || ws.diff.removed) ? <Stat add={ws.diff.added} del={ws.diff.removed} /> : null}
                  </div>
                  {sessions.map((s) => (
                    <button key={s.id} className="ghost chat-row" onClick={() => openChat(h.name, s)}>
                      <MarkGlyph m={chatMark(h.name, s)} released={s.status === "released"} />
                      <span className="name">{s.title || s.id}</span>
                      <span className="dim small">{s.agent} · {t(`status.${s.status}`)}</span>
                      <Icon name="chevronRight" size={12} />
                    </button>
                  ))}
                </div>
              ))}
            </div>
            <div className="sec">
              <div className="stats">
                <div><b>{usd(c)}</b><span>{t("work.spent")}</span></div>
                <div><b>{c.turns ?? "—"}</b><span>{t("work.turns")}</span></div>
                <div><b>{c.workspaces.length}</b><span>{tn("work.nWs", c.workspaces.length)} · {tn("count.chats", chats.length)}</span></div>
                <div><b>{t(`work.col.${c.column}`)}</b><span>{t("work.column")}</span></div>
              </div>
              <h4>{t("work.pr")}</h4>
              {!c.prs.length && <div className="dim small">{t("work.noPr")}</div>}
              {c.prs.map((p) => (
                <div key={p.number} className="wi-pr">
                  <div className="pr-line"><PrBadge pr={p} /><b className="grow">{p.title}</b></div>
                  <div className="dim small mono">{p.head} → {p.base}</div>
                  <div className="chips small">
                    {p.checks && <span className="badge">{t(`pr.checks.${p.checks}`)}</span>}
                    {p.review && <span className="badge">{t(`pr.review.${p.review}`)}</span>}
                    <button className="sm" onClick={() => links.open(p.url)}>{t("pr.openOnGh")} <Icon name="arrowUpRight" size={12} /></button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      </section>
    );
  }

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
      <div className="board">
        {COLUMNS.map((col) => {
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

// The item's ticket as the Ticket tab shows it, read when the page opens (tickets.ts caches the view).
function ItemTicket({ client, k, origin }: { client: Client; k: string; origin?: string }) {
  const [v, err, reload] = useLoad(() => client.tickets.view(k, origin), [k, origin]);
  return (
    <>
      <h4>{t("work.ticket")}</h4>
      {err ? <Err e={err} retry={reload} /> : v ? <div className="pr-view wi-ticket"><TicketDetails v={v} /></div> : <div className="dim small">{t("common.loading")}</div>}
    </>
  );
}
