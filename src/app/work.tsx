/** @jsxImportSource react */
// The Work screen (overlay "work"): every work item of every host on one board, its five columns derived (work.ts), and
// an item's page (Item): the ticket's one place, its workspaces, chats, PRs and $ on its execution rail. Start work opens New
// workspace for the item's project, asking which one first when that is not settled; To factory opens the Factory
// screen's enqueue form on it. A mapped project's filter carries its tickets' scope (tickets.ts RepoMap).
import { useEffect, useState, type DragEvent, type KeyboardEvent, type ReactNode } from 'react'

import {
  blockersOf,
  checklistOf,
  critsOf,
  needOf,
  pagePips,
  railOf,
  reviewLine,
  runsOf,
  type Station,
} from '../client/lane.ts'
import { CRITERION_LOOK, spent } from '../client/look.ts'
import { factMark, factText } from '../client/ready.ts'
import { groups, type Group } from '../client/sidebar.ts'
import { chatMark, key, loadPrs, loadTickets, marksOf, notify, state, wsLabel } from '../client/store.ts'
import {
  bodyOf,
  kindsFor,
  linksOfView,
  OFF_LINE,
  saveTicket,
  splitBody,
  type Changed,
  type Rel,
} from '../client/ticket-edit.ts'
import { hasPr, usePolled } from '../client/ticket-lane.ts'
import type { HostState } from '../client/types.ts'
import { feed } from '../client/views.ts'
import { closed, COLUMNS, dropAct, matches, workCards, type Card, type Column, type WorkWs } from '../client/work.ts'
import { kindName, locale, t, tn } from '../i18n/index.ts'
import type { FactoryItem, Project, PullRequest, Result, Session, TodoItem, Workspace } from '../protocol.ts'
import { readyRowOf, type RepoMap, type Ticket, type TicketView } from '../tickets-shared.ts'
import type { Confirm } from './changes.tsx'
import { AskCard, Dispute, DocCard, LineQuestion, StatePip, Verdict } from './chat.tsx'
import type { Enqueue } from './factory.tsx'
import { Findings, Pips, TicketNeed } from './lane.tsx'
import { links, Markdown } from './markdown.tsx'
import { type Client, run } from './modals.tsx'
import { lab } from './models.tsx'
import { PrBadge, prAct, TicketBadge } from './panel.tsx'
import { usePhone } from './phone.tsx'
import { Err, msg, useLoad } from './settings.tsx'
import { MarkGlyph } from './side.tsx'
import { copy } from './tauri.ts'
import { Icon } from './ui/icons.tsx'
import { type Anchor, type MenuItems, MenuButton, Seg } from './ui/menu.tsx'
import { ConfirmDialog, Empty, IconButton, Stat } from './ui/ui.tsx'
export { Pips }

// As the usage report writes it: ≈ estimated from the price table, + some turns without a price.
const usd = (c: Card) =>
  c.costUsd === undefined ? '—' : `${c.estimated ? '≈' : ''}$${c.costUsd.toFixed(2)}${c.unpriced ? '+' : ''}`

// archive: main.tsx's archiveWs (Undo in its toast; ask: its busy confirm, the board's own); menu: its right-click and ⋯ menus (menuOn, dots), at: one at a point.
export function Work({
  client,
  item,
  setItem,
  close,
  openChat,
  start,
  factory,
  archive,
  menu,
}: {
  client: Client
  item?: string
  setItem: (key?: string) => void
  close: () => void
  openChat: (host: string, s: Session) => void
  start: (host: string, p: Project, x: Ticket) => void
  factory: (pre?: Enqueue) => void
  archive: (h: HostState, w: Workspace, ask?: Confirm) => Promise<unknown>
  menu: {
    on: (items: () => MenuItems) => object
    dots: (items: () => MenuItems) => ReactNode
    at: (at: Anchor, items: MenuItems) => void
  }
}) {
  const [q, setQ] = useState('')
  const [proj, setProj] = useState('') // a group key; "-": no project; "": all
  // A phone: one column at a time, picked by its chip; Needs you first.
  const phone = usePhone()
  const [col, setCol] = useState<Column>('needs')
  const up = state.hosts.filter((h) => h.connected).map((h) => h.name)
  const [repos, , reload] = useLoad(() => client.tickets.config().then((v) => v.repos), [])
  // usage.byBranch: unknown to older hostds, their items show no $
  const [usage] = useLoad(
    () => Promise.all(up.map((h) => client.call(h, 'usage.byBranch', {}).catch(() => []))).then((x) => x.flat()),
    [up.join()],
  )
  const cards = workCards(state.hosts, state.prs, state.tickets, repos ?? {}, usage ?? [])
  const shown = cards.filter(
    (c) =>
      !closed(c)
      && matches(c, q)
      && (!proj
        || (proj === '-' ? c.rule === 'none' || c.rule === 'ambiguous' : c.projects.some((g) => g.key === proj))),
  )
  const rk = (g: Group) => (g.key.startsWith('o:') ? g.key.slice(2) : '') // sidebar.ts groupKey: o:<originKey>
  // the projects cards belong to, and mapped ones without any (their scope may be what hides their tickets)
  const projects = groups(state.hosts).filter(
    (g) => !!repos?.[rk(g)] || cards.some((c) => c.projects.some((x) => x.key === g.key)),
  ) // groups() makes new objects per call
  const sel = projects.find((g) => g.key === proj),
    m = sel && repos?.[rk(sel)]
  const scope = (g: Group, { scope: _, ...m }: RepoMap, s: '' | 'free' | 'all') =>
    void client.tickets
      .configure({ repos: { [rk(g)]: { ...m, ...(s && { scope: s }) } } })
      .then(reload)
      .then(
        () => g.on.forEach(({ p }) => p.origin && void loadTickets(client.tickets.list, p.origin)),
        (e: Error) => notify(msg(e), 'error'),
      )

  // Start work: the item's project when settled and on one connected host (that one item), else a menu's items: its
  // candidates, then the rest.
  const starts = (c: Card) => {
    if (!c.ticket) return undefined
    const x = c.ticket,
      on = (gs: typeof c.projects) => gs.flatMap((g) => g.on.filter(({ h, p }) => h.connected && p.git))
    const mine = on(c.projects),
      settled = c.rule === 'fixed' || c.rule === 'suggested'
    const item = (y: { h: HostState; p: Project }) => ({
      label: y.p.name,
      hint: y.h.name,
      act: () => start(y.h.name, y.p, x),
    })
    if (settled && mine.length === 1) return item(mine[0]!)
    const rest =
      settled && mine.length
        ? []
        : on(groups(state.hosts)).filter((y) => !mine.some((m) => m.h.name === y.h.name && m.p.id === y.p.id)) // new objects per groups() call
    return [...mine.map(item), ...(mine.length && rest.length ? [null] : []), ...rest.map(item)] satisfies MenuItems
  }
  const startBtn = (c: Card, label: string, cls = 'sm') => {
    const s = starts(c)
    return !s ? null : Array.isArray(s) ? (
      <MenuButton
        className={cls}
        label={label}
        items={() => s}
      >
        <Icon
          name="plus"
          size={12}
        />
        {label}
      </MenuButton>
    ) : (
      <button
        className={cls}
        onClick={s.act}
      >
        <Icon
          name="plus"
          size={12}
        />
        {label}
      </button>
    )
  }
  // To factory: the Factory screen's enqueue form on the ticket, at its project when settled.
  const toFactory = (c: Card) => {
    if (!c.ticket || !lab('factory')) return undefined
    const at =
      c.rule === 'fixed' || c.rule === 'suggested'
        ? c.projects[0]?.on.find(({ h, p }) => h.connected && p.git)
        : undefined
    return () => factory({ host: at?.h.name ?? '', project: at?.p.id ?? '', key: c.key })
  }

  // A card's action under way (a confirmed merge, an archive): its label, shown until it settles or the card moves on.
  const [pending, setPending] = useState(new Map<string, { col: Column; label: string }>())
  const pend = (c: Card, label: string, p: Promise<unknown>) => (
    setPending((m) => new Map(m).set(c.key, { col: c.column, label })),
    p.finally(() =>
      setPending((m) => {
        const n = new Map(m)
        n.delete(c.key)
        return n
      }),
    )
  )
  const pendOf = (c: Card) => {
    const x = pending.get(c.key)
    return x?.col === c.column ? x.label : undefined
  }
  // The board's own confirm: main.tsx's would replace this overlay.
  const [asking, setAsking] = useState<{
    text: string
    label: string
    danger?: false
    act: () => Promise<unknown>
  } | null>(null)
  const ask =
    (c: Card, label: string): Confirm =>
    (text, l, act, danger) =>
      setAsking({ text, label: l, danger, act: () => pend(c, label, act()) })
  const live = (c: Card) => c.workspaces.filter((w) => !w.ws.archivedAt)
  const openPrs = (c: Card) => c.prs.filter((p) => p.state === 'open')
  // A PR's host and project: a connected one whose pr.list has it.
  const prDo = (op: 'ready' | 'merge', c: Card, pr: PullRequest) => {
    const at = c.projects
      .flatMap((g) => g.on)
      .find(({ h, p }) => h.connected && state.prs.get(key(h.name, p.id))?.prs.some((x) => x.number === pr.number))
    if (!at) return notify(t('work.noPrHost', { n: pr.number }), 'error')
    prAct(
      op,
      client.call,
      ask(c, t(op === 'merge' ? 'work.pend.merge' : 'work.pend.ready', { n: pr.number })),
      at.h.name,
      at.p.id,
      pr,
      () => loadPrs(client, at.h.name, at.p.id, true),
    )
  }
  // The busy ones (archiveWs asks for each) asked once, together.
  const archiveAll = (c: Card) => {
    const busy: { w: WorkWs; text: string; label: string; act: () => Promise<unknown> }[] = []
    return run(
      pend(
        c,
        t('work.pend.archive'),
        Promise.all(
          live(c).map((w) => archive(w.host, w.ws, (text, label, act) => void busy.push({ w, text, label, act }))),
        ).then(
          () =>
            busy.length
            && ask(c, t('work.pend.archive'))(
              busy.length === 1
                ? busy[0]!.text
                : t('work.archiveBusyN', { names: busy.map((b) => wsLabel(b.w.ws)).join(', ') }),
              busy[0]!.label,
              () => Promise.all(busy.map((b) => b.act())),
            ),
        ),
      ),
    )
  }
  const cardMenu = (c: Card): MenuItems => {
    const s = starts(c),
      fac = toFactory(c),
      chat = c.workspaces.flatMap((w) => w.sessions.map((x) => ({ w, x })))[0]
    const open = openPrs(c),
      draft = open.find((p) => p.draft && !p.crossRepo),
      branch = live(c).find((w) => w.ws.branch)?.ws.branch
    const label = t(c.workspaces.length ? 'work.startAnother' : 'work.start'),
      busy = pending.has(c.key) // under way: no second action
    // kbd: the letter a focused card answers (cardKey)
    return [
      { label: t('work.menu.open'), kbd: '↵', act: () => setItem(c.key) },
      ...(s
        ? [
            Array.isArray(s)
              ? { label, kbd: 'S', sub: s, disabled: busy || !s.length }
              : { label, kbd: 'S', disabled: busy, act: s.act },
          ]
        : []),
      ...(fac ? [{ label: t('factory.toLine'), kbd: 'F', act: fac }] : []),
      ...(chat ? [{ label: t('work.openChat'), kbd: 'O', act: () => openChat(chat.w.host.name, chat.x) }] : []),
      ...(c.ticket ? [{ label: t('work.menu.openTicket'), act: () => links.open(c.ticket!.url) }] : []),
      ...c.prs
        .slice(0, 1)
        .map((p) => ({ label: t('work.menu.openPr', { n: p.number }), kbd: 'P', act: () => links.open(p.url) })),
      ...(draft
        ? [{ label: t('work.menu.ready', { n: draft.number }), disabled: busy, act: () => prDo('ready', c, draft) }]
        : []),
      ...(open.length === 1 && !open[0]!.draft
        ? [
            {
              label: t('work.menu.squash', { n: open[0]!.number }),
              disabled: busy,
              act: () => prDo('merge', c, open[0]!),
            },
          ]
        : []),
      null,
      ...(c.key.includes(':')
        ? []
        : [{ label: t('work.menu.copyKey'), kbd: 'C', hint: c.key, act: () => copy(c.key) }]),
      ...(branch ? [{ label: t('menu.copyBranch'), kbd: 'B', hint: branch, act: () => copy(branch) }] : []),
      ...(live(c).length
        ? [
            null,
            {
              label: tn('work.menu.archive', live(c).length),
              kbd: '⌫',
              danger: true,
              disabled: busy,
              act: () => archiveAll(c),
            },
          ]
        : []),
    ]
  }
  // A focused card: ⇧F10 opens its menu (the menu key fires contextmenu itself); the letters its menu shows act.
  const cardKey = (c: Card) => (e: KeyboardEvent<HTMLElement>) => {
    if (e.metaKey || e.ctrlKey || e.altKey || e.repeat) return
    const at = () => e.currentTarget.getBoundingClientRect()
    if (e.shiftKey && e.key === 'F10') return (e.preventDefault(), menu.at(at(), cardMenu(c)))
    const k =
      e.key === 'Backspace'
        ? '⌫'
        : e.key === 'Enter'
          ? e.target === e.currentTarget
            ? '↵'
            : ''
          : e.key.length === 1
            ? e.key.toUpperCase()
            : ''
    const x = k ? cardMenu(c).find((i) => i?.kbd === k) : undefined
    if (!x || x.disabled) return
    e.preventDefault()
    if (x.act) x.act()
    else if (x.sub) menu.at(at(), x.sub)
  }
  // The status in words: what the column's data says (the PR's review, the chat that needs you, the commits).
  const why = (c: Card) => {
    const pr = c.prs[0],
      ss = live(c).flatMap((w) => w.sessions)
    const ask = ss.find((x) => x.status === 'needs-approval'),
      err = ss.find((x) => x.status === 'error'),
      busy = ss.find((x) => x.status === 'working')
    const ahead = Math.max(
      0,
      ...live(c)
        .filter((w) => !w.pr)
        .map((w) => w.ws.diff?.ahead ?? 0),
    )
    if (c.column === 'merged') return t('pr.state.merged')
    if (c.column === 'review')
      return [
        pr!.draft ? t('work.st.draft') : pr!.review ? t(`pr.review.${pr!.review}`) : t('work.st.noReview'),
        ask && t('status.needs-approval'),
      ]
        .filter(Boolean)
        .join(' · ')
    if (c.column === 'needs')
      return ask
        ? `${t('status.needs-approval')} · ${ask.title}`
        : err
          ? t('work.st.failed', { title: err.title })
          : tn('work.st.idleAhead', ahead)
    if (c.column === 'progress') return busy ? `${t('status.working')} · ${busy.title}` : t('work.st.idle')
    return ''
  }
  const [colOpen, setColOpen] = useState<Partial<Record<Column, boolean>>>({})

  // Drag and drop: a drop is the target column's action (dropAct); the column follows the data, never the drop.
  const [dragKey, setDrag] = useState<string | null>(null)
  const drag = (dragKey && cards.find((c) => c.key === dragKey)) || null // the card as the data has it now
  const [over, setOver] = useState<Column | null>(null)
  const dropped = (c: Card, col: Column, e: DragEvent) => {
    const a = dropAct(c, col)
    // the project not settled: its candidates at the drop point (New workspace needs a project)
    if (a === 'start') {
      const s = starts(c)!
      return Array.isArray(s) ? menu.at({ x: e.clientX, y: e.clientY }, s) : s.act()
    }
    if (a === 'merge') return prDo('merge', c, openPrs(c)[0]!)
    if (a === 'archive') void archiveAll(c)
  }
  const hint = (c: Card, col: Column) => {
    const a = dropAct(c, col)
    return a === 'merge'
      ? t('work.drop.merge', { n: openPrs(c)[0]!.number })
      : a === 'archive'
        ? tn('work.drop.archive', live(c).length)
        : a && t('work.drop.start')
  }
  const projChip = (c: Card) =>
    c.rule === 'fixed' ? (
      c.projects.map((g) => (
        <span
          key={g.key}
          className="pj"
        >
          {g.name}
        </span>
      ))
    ) : c.rule === 'suggested' ? (
      <>
        <span className="pj sugg">{c.projects[0]!.name}</span>
        <span className="dim">{t('work.suggested')}</span>
      </>
    ) : c.rule === 'ambiguous' ? (
      <span
        className="pj ask"
        title={c.projects.map((g) => g.name).join(', ')}
      >
        {tn('work.ambiguous', c.projects.length)}
      </span>
    ) : (
      <span className="pj none">{t('work.noProject')}</span>
    )
  const head = (c: Card) =>
    c.ticket ? (
      <TicketBadge x={c.ticket} />
    ) : c.key.includes(':') ? (
      <span className="dim">{t(c.workspaces.length ? 'work.noTicket' : 'work.noWorkspace')}</span>
    ) : (
      <b className="mono">{c.key}</b>
    )
  const title = (c: Card, w = c.workspaces[0]) =>
    c.ticket?.title ?? c.prs[0]?.title ?? w?.ws.label ?? w?.sessions[0]?.title ?? w?.ws.name ?? c.key

  // A key no card has (a blocker, an epic, a done ticket): its page all the same.
  const open = item
    ? (cards.find((c) => c.key === item)
      ?? (item.includes(':')
        ? undefined
        : ({ key: item, rule: 'none', projects: [], workspaces: [], prs: [], column: 'backlog' } satisfies Card)))
    : undefined
  if (open)
    return (
      <Item
        client={client}
        c={open}
        setItem={setItem}
        openChat={openChat}
        head={head(open)}
        title={title(open)}
        chip={projChip(open)}
        acts={
          <>
            {startBtn(
              open,
              t(open.workspaces.length ? 'work.startAnother' : 'work.start'),
              open.workspaces.length ? 'sm' : 'primary sm',
            )}
            {toFactory(open) && (
              <button
                className="sm"
                onClick={toFactory(open)}
              >
                {t('factory.toLine')}
              </button>
            )}
          </>
        }
      />
    )

  return (
    <section
      className="work"
      aria-label={t('work.title')}
    >
      <div
        className="bar work-bar"
        data-tauri-drag-region
      >
        <span className="crumb">
          <b>{t('work.title')}</b> <span className="dim">{t('work.allHosts')}</span>
        </span>
        <span className="grow" />
        <IconButton
          icon="x"
          label={`${t('settings.close')} (esc)`}
          onClick={close}
        />
      </div>
      <div className="work-filters">
        <select
          aria-label={t('work.project')}
          value={proj}
          onChange={(e) => setProj(e.target.value)}
        >
          <option value="">{t('work.allProjects')}</option>
          {projects.map((g) => (
            <option
              key={g.key}
              value={g.key}
            >
              {g.name}
            </option>
          ))}
          <option value="-">{t('work.noProject')}</option>
        </select>
        {sel && m && !m.jql && (
          <Seg
            name="scope"
            value={m.scope ?? ''}
            onChange={(s) => scope(sel, m, s)}
            options={[
              { value: '' as const, label: t('trackers.scopeMine') },
              { value: 'free' as const, label: t('trackers.scopeFree') },
              { value: 'all' as const, label: t('trackers.scopeAll') },
            ]}
          />
        )}
        <input
          type="search"
          className="mono"
          aria-label={t('work.filter')}
          placeholder={t('work.filter')}
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        <span className="dim small">{tn('work.items', shown.length)}</span>
      </div>
      {phone && (
        <div
          className="work-chips"
          role="group"
          aria-label={t('phone.cols')}
        >
          {PHONE_COLS.map((c) => (
            <button
              key={c}
              className={`chip${c === 'needs' ? ' need' : ''}`}
              aria-pressed={c === col}
              onClick={() => setCol(c)}
            >
              {t(`work.col.${c}`)} <span className="n">{shown.filter((x) => x.column === c).length}</span>
            </button>
          ))}
        </div>
      )}
      {/* an empty column folds to a strip (a click opens it, its − folds it again); one that takes the drag stays open */}
      {(() => {
        const cols = (phone ? [col] : COLUMNS).map((col) => ({
          col,
          cs: shown.filter((c) => c.column === col),
          ok: !!drag && !!dropAct(drag, col),
        }))
        const folded = (x: (typeof cols)[number]) => !phone && !x.cs.length && !colOpen[x.col] && !x.ok
        return (
          <div
            className="board"
            style={{ gridTemplateColumns: cols.map((x) => (folded(x) ? '36px' : 'minmax(180px, 1fr)')).join(' ') }}
          >
            {cols.map(({ col, cs, ok }) =>
              folded({ col, cs, ok }) ? (
                <div
                  key={col}
                  className={`col folded${drag ? ' drop-no' : ''}`}
                  role="region"
                  aria-label={`${t(`work.col.${col}`)}, 0`}
                  data-col={col}
                >
                  <button
                    className="col-strip"
                    aria-expanded={false}
                    title={`${t(`work.col.${col}`)} · ${t(`work.why.${col}`)}`}
                    onClick={() => setColOpen((o) => ({ ...o, [col]: true }))}
                  >
                    <span className={`col-mark m-${col}`} />
                    <span className="v">{t(`work.col.${col}`)}</span>
                    <span className="n">0</span>
                  </button>
                </div>
              ) : (
                <div
                  key={col}
                  className={`col${drag ? (ok ? ' drop-ok' : ' drop-no') : ''}${ok && over === col ? ' over' : ''}`}
                  role="region"
                  aria-label={`${t(`work.col.${col}`)}, ${cs.length}`}
                  data-col={col}
                  onDragOver={(e) => ok && (e.preventDefault(), over !== col && setOver(col))}
                  onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node | null) && setOver(null)}
                  onDrop={(e) => (e.preventDefault(), drag && dropped(drag, col, e), setDrag(null), setOver(null))}
                >
                  <div
                    className="col-h"
                    title={t(`work.why.${col}`)}
                  >
                    <span className={`col-mark m-${col}`} />
                    <b className="t">{t(`work.col.${col}`)}</b>
                    <span className="n">{cs.length}</span>
                    {!cs.length && (
                      <IconButton
                        icon="minus"
                        className="col-fold"
                        label={t('work.fold', { col: t(`work.col.${col}`) })}
                        onClick={() => setColOpen((o) => ({ ...o, [col]: false }))}
                      />
                    )}
                  </div>
                  {ok && drag && <div className="drop-hint">{hint(drag, col)}</div>}
                  {!cs.length && <Empty>{t('work.empty')}</Empty>}
                  {cs.map((c) => {
                    const d = c.workspaces.reduce(
                      (n, w) => ({
                        added: n.added + (w.ws.diff?.added ?? 0),
                        removed: n.removed + (w.ws.diff?.removed ?? 0),
                      }),
                      { added: 0, removed: 0 },
                    )
                    const pend = pendOf(c),
                      pr = c.prs[0],
                      w = why(c)
                    return (
                      <article
                        key={c.key}
                        className={`wcard${c.ticket ? '' : ' unlinked'}${drag?.key === c.key ? ' dragging' : ''}${pend ? ' pending' : ''}`}
                        data-key={c.key}
                        data-pending={pend ? true : undefined}
                        aria-busy={pend ? true : undefined}
                        tabIndex={0}
                        onKeyDown={cardKey(c)}
                        {...menu.on(() => cardMenu(c))}
                        draggable={!pending.has(c.key)}
                        // setDrag after dragstart, as side.tsx's: rendering the drop zones in it would end the drag at once
                        onDragStart={(e) => (
                          e.dataTransfer.setData('text/x-dd-card', c.key),
                          (e.dataTransfer.effectAllowed = 'move'),
                          setTimeout(() => setDrag(c.key))
                        )}
                        onDragEnd={() => (setDrag(null), setOver(null))}
                      >
                        <div className="wcard-top">
                          {head(c)}
                          {pend ? (
                            <span className="pend">
                              <span className="spin" />
                              {pend}
                            </span>
                          ) : (
                            c.ticket && <span className="tk">{c.ticket.state}</span>
                          )}
                          <span className="grow" />
                          <span className="usd">{usd(c)}</span>
                          {menu.dots(() => cardMenu(c))}
                        </div>
                        <button
                          className="wcard-open"
                          onClick={() => setItem(c.key)}
                        >
                          {title(c)}
                        </button>
                        {w && <p className={`wcard-why${c.column === 'needs' ? ' need' : ''}`}>{w}</p>}
                        {live(c).map(({ host: h, ws, sessions }) => {
                          const s = sessions.find((x) => x.status !== 'idle') ?? sessions[0]
                          return (
                            <button
                              key={`${h.name}/${ws.id}`}
                              className="ghost ws-line"
                              disabled={!s}
                              onClick={() => s && openChat(h.name, s)}
                            >
                              <MarkGlyph m={marksOf(h.name, sessions).mark} />
                              <span className="nm">{ws.branch ?? ws.name}</span>
                              <span className="dim">{h.name}</span>
                            </button>
                          )
                        })}
                        <div className="wcard-foot">
                          {pr && <PrBadge pr={pr} />}
                          {pr?.state === 'open' && pr.checks && (
                            <span className="badge ck">{t(`pr.checks.${pr.checks}`)}</span>
                          )}
                          {d.added || d.removed ? (
                            <Stat
                              add={d.added}
                              del={d.removed}
                            />
                          ) : null}
                          <span className="grow" />
                          {projChip(c)}
                          {/* touch: no right-click, hover or drag; the card keeps its Start */}
                          {phone && c.column === 'backlog' && startBtn(c, t('work.start'))}
                        </div>
                      </article>
                    )
                  })}
                </div>
              ),
            )}
          </div>
        )
      })()}
      {asking && (
        <ConfirmDialog
          text={asking.text}
          label={asking.label}
          danger={asking.danger}
          act={() => run(asking.act())}
          close={() => setAsking(null)}
        />
      )}
    </section>
  )
}

// The ticket's own acts, the phone's too (serve --remote allows these): a move to one of its tracker's statuses, a
// comment, a new ticket (title, body, a parent: this one unless changed). done: the page reads the ticket again.
export function TicketActs({
  client,
  k,
  origin,
  at,
  done,
  open,
}: {
  client: Client
  k: string
  origin?: string
  at: string
  done: () => unknown
  open: (key: string) => void
}) {
  const [sts] = useLoad(() => client.tickets.statuses(k, origin), [k, origin, at])
  const [text, setText] = useState('')
  const [draft, setDraft] = useState<{ title: string; body: string; parent: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const go = <T,>(p: Promise<T>, ok: (r: T) => void) => (
    setBusy(true),
    void p.then(ok, (e) => notify(msg(e), 'error')).finally(() => setBusy(false))
  )
  const set = (f: 'title' | 'body' | 'parent') => (e: { target: { value: string } }) =>
    setDraft((d) => d && { ...d, [f]: e.target.value })
  return (
    <div
      className="wi-tacts"
      data-ticket-acts
    >
      <h4>{t('ticket.acts')}</h4>
      <label className="r">
        <span className="lab">{t('ticket.moveTo')}</span>
        <select
          aria-label={t('ticket.moveTo')}
          value=""
          disabled={busy || !sts?.length}
          onChange={(e) =>
            e.target.value
            && go(
              client.tickets.move(k, e.target.value, origin),
              (r) => (notify(t('ticket.moved', { key: k, state: r.state }), 'ok'), done()),
            )
          }
        >
          <option value="">{at}</option>
          {sts
            ?.filter((s) => s.name !== at)
            .map((s) => (
              <option
                key={s.id}
                value={s.id}
              >
                {s.name}
              </option>
            ))}
        </select>
      </label>
      <textarea
        rows={3}
        value={text}
        aria-label={t('ticket.comment')}
        placeholder={t('ticket.commentPlaceholder')}
        onChange={(e) => setText(e.target.value)}
      />
      <div className="r">
        <button
          className="sm"
          aria-expanded={!!draft}
          onClick={() => setDraft(draft ? null : { title: '', body: '', parent: k })}
        >
          {t('ticket.new')}
        </button>
        <span className="grow" />
        <button
          className="sm primary"
          disabled={busy || !text.trim()}
          onClick={() =>
            go(
              client.tickets.comment(k, text, origin),
              () => (setText(''), notify(t('ticket.commented', { key: k }), 'ok'), done()),
            )
          }
        >
          {t('ticket.comment')}
        </button>
      </div>
      {draft && (
        <div
          className="wi-tnew"
          data-ticket-new
        >
          <input
            value={draft.title}
            aria-label={t('ticket.newTitle')}
            placeholder={t('ticket.newTitle')}
            onChange={set('title')}
          />
          <textarea
            rows={4}
            value={draft.body}
            aria-label={t('ticket.newBody')}
            placeholder={t('ticket.newBody')}
            onChange={set('body')}
          />
          <label className="r">
            <span className="lab">{t('ticket.parent')}</span>
            <input
              className="mono"
              value={draft.parent}
              aria-label={t('ticket.parent')}
              placeholder={t('ticket.noParent')}
              onChange={set('parent')}
            />
          </label>
          <div className="r">
            <span className="grow" />
            <button
              className="sm primary"
              disabled={busy || !draft.title.trim()}
              onClick={() =>
                go(
                  client.tickets.create(
                    {
                      title: draft.title,
                      body: draft.body,
                      ...(draft.parent.trim() && { parent: draft.parent.trim() }),
                    },
                    origin,
                  ),
                  (r) => (setDraft(null), notify(t('ticket.made', { key: r.key }), 'ok'), open(r.key)),
                )
              }
            >
              {t('ticket.create')}
            </button>
          </div>
        </div>
      )}
    </div>
  )
}

// Edit (E): the ticket page as a form, the owner's own (no gate): title, Kind (the project's kinds), criteria as rows,
// the rest of the description as Markdown, status, links (add blocked by or relates, remove). The factory's readiness
// facts follow the form. Save (⌘↵, client/ticket-edit.ts saveTicket): the ticket changed in the tracker since v was
// read, nothing is written and what changed shows; else done. onLine: the key's state on the line, "" free.
export function TicketEdit({
  client,
  v,
  origin,
  kinds,
  onLine,
  close,
  done,
}: {
  client: Client
  v: TicketView
  origin?: string
  kinds: string[]
  onLine: string
  close: () => void
  done: () => void
}) {
  const [s0] = useState(() => splitBody(v.body))
  const [title, setTitle] = useState(v.ticket.title)
  const [kind, setKind] = useState(s0.kind)
  const [crits, setCrits] = useState(s0.crits)
  const [rest, setRest] = useState(s0.rest)
  const [status, setStatus] = useState('') // a status id; "": as it is
  // the relations wanted, a key once per how; a removed one alone goes (saveTicket makes the others to its key again)
  const [rels, setRels] = useState<{ key: string; rel: Rel }[]>(() =>
    Object.entries(linksOfView(v)).flatMap(([rel, ks]) => ks.map((key) => ({ key, rel: rel as Rel }))),
  )
  const [read, setRead] = useState<Record<string, Ticket>>({}) // a blocker added here, as the tracker gave it
  const [add, setAdd] = useState<{ rel: 'blockedBy' | 'related'; key: string }>({ rel: 'blockedBy', key: '' })
  const [changed, setChanged] = useState<Changed[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [sts] = useLoad(() => client.tickets.statuses(v.ticket.key, origin), [v.ticket.key, origin])
  const body = bodyOf(v.body, kind, crits, rest),
    st = sts?.find((x) => x.id === status)
  const known = new Map([...(v.blockedBy ?? []), ...(v.related ?? []), ...Object.values(read)].map((x) => [x.key, x]))
  const blocked = rels
    .filter((l) => l.rel === 'blockedBy')
    .map((l) => known.get(l.key) ?? ({ key: l.key, state: '', category: 'todo' } as Ticket)) // a new one: open till read
  const row = readyRowOf(
    {
      ...v,
      body,
      ticket: { ...v.ticket, title, ...(st && { state: st.name, category: st.category }) },
      blockedBy: blocked,
    },
    kinds,
    onLine,
  )
  const ks = kind && !kinds.includes(kind) ? [...kinds, kind] : kinds
  const save = () => {
    if (busy || !title.trim()) return
    setBusy(true)
    const of = (r: Rel) => rels.filter((l) => l.rel === r).map((l) => l.key)
    const e = {
      title,
      body,
      ...(status && { status }),
      links: { blockedBy: of('blockedBy'), related: of('related'), blocks: of('blocks') },
    }
    void saveTicket(client.tickets, v, e, origin)
      .then(
        (r) => {
          if ('changed' in r) return setChanged(r.changed)
          if (r.wrote.length) notify(t('ticket.saved', { key: v.ticket.key }), 'ok')
          done()
        },
        (x) => notify(msg(x), 'error'),
      )
      .finally(() => setBusy(false))
  }
  const addLink = () => {
    const k = add.key.trim().toUpperCase()
    if (!/^[A-Z][A-Z0-9]+-\d+$/.test(k) || k === v.ticket.key.toUpperCase()) return notify(t('ticket.badKey'), 'error')
    ;(setRels((ls) => [...ls.filter((l) => l.key !== k || l.rel !== add.rel), { key: k, rel: add.rel }]),
      setAdd({ ...add, key: '' }))
    // its state for the readiness facts: open till read, a done or canceled one no blocker
    if (add.rel === 'blockedBy' && !known.has(k))
      void client.tickets.view(k, origin).then(
        (x) => setRead((m) => ({ ...m, [k]: { ...x.ticket, key: k } })),
        () => {},
      )
  }
  const keys = (e: KeyboardEvent) => {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) (e.preventDefault(), save())
    else if (e.key === 'Escape') (e.preventDefault(), e.stopPropagation(), close())
  }
  return (
    <div
      className="wi-edit"
      data-ticket-edit
      onKeyDown={keys}
    >
      <div className="r">
        <h4>{t('ticket.editing')}</h4>
        <span className="grow" />
        <button
          className="sm"
          onClick={close}
        >
          {t('ticket.cancel')} <kbd>esc</kbd>
        </button>
        <button
          className="sm primary"
          disabled={busy || !title.trim()}
          onClick={save}
        >
          {t('ticket.save')} <kbd>⌘↵</kbd>
        </button>
      </div>
      {changed && (
        <div
          className="needs"
          data-changed={changed.map((x) => x.field).join(' ')}
        >
          <span className="tag need">{t('ticket.changedTitle')}</span>
          <div className="w">
            <ul className="small">
              {changed.map((x) => (
                <li key={x.field}>
                  <b>{t(`ticket.f.${x.field}`)}</b>
                  {x.field === 'body' ? (
                    ''
                  ) : (
                    <>
                      {' '}
                      <span className="dim">{x.was || '—'}</span> → {x.now || '—'}
                    </>
                  )}
                </li>
              ))}
            </ul>
            <span className="dim small">{t('ticket.changedNote')}</span>
          </div>
        </div>
      )}
      <label className="f">
        <span className="lab">{t('ticket.newTitle')}</span>
        <input
          value={title}
          aria-label={t('ticket.newTitle')}
          onChange={(e) => setTitle(e.target.value)}
        />
      </label>
      <label className="f">
        <span className="lab">{t('ticket.kind')}</span>
        <select
          aria-label={t('ticket.kind')}
          value={kind}
          onChange={(e) => setKind(e.target.value)}
        >
          <option value="">{t('ticket.noKind')}</option>
          {ks.map((k) => (
            <option
              key={k}
              value={k}
            >
              {kindName(k)}
            </option>
          ))}
        </select>
      </label>
      <div className="f">
        <span className="lab">{t('page.criteriaTitle')}</span>
        {crits.map((c, j) => (
          <div
            key={j}
            className="crow"
            data-crow={j}
          >
            <span className="dim mono">{j + 1}</span>
            <input
              value={c}
              aria-label={t('ticket.criterion', { n: j + 1 })}
              onChange={(e) => setCrits((cs) => cs.map((x, i) => (i === j ? e.target.value : x)))}
            />
            <IconButton
              icon="x"
              label={t('ticket.remove')}
              onClick={() => setCrits((cs) => cs.filter((_, i) => i !== j))}
            />
          </div>
        ))}
        <button
          className="sm ghost"
          onClick={() => setCrits((cs) => [...cs, ''])}
        >
          + {t('ticket.addCriterion')}
        </button>
      </div>
      <label className="f">
        <span className="lab">{t('ticket.newBody')}</span>
        <textarea
          rows={9}
          value={rest}
          aria-label={t('ticket.newBody')}
          onChange={(e) => setRest(e.target.value)}
        />
        <span className="dim small">{t('ticket.bodyNote')}</span>
      </label>
      <label className="f">
        <span className="lab">{t('ticket.status')}</span>
        <select
          aria-label={t('ticket.status')}
          value={status}
          disabled={!sts?.length}
          onChange={(e) => setStatus(e.target.value)}
        >
          <option value="">{v.ticket.state}</option>
          {sts
            ?.filter((s) => s.name !== v.ticket.state)
            .map((s) => (
              <option
                key={s.id}
                value={s.id}
              >
                {s.name}
              </option>
            ))}
        </select>
      </label>
      <div className="f">
        <span className="lab">{t('page.links')}</span>
        <div className="links">
          {rels.map((l) => (
            <button
              key={`${l.rel} ${l.key}`}
              className="bchip"
              data-elink={`${l.rel} ${l.key}`}
              title={t('ticket.remove')}
              onClick={() => setRels((ls) => ls.filter((x) => x !== l))}
            >
              <span>
                {t(
                  l.rel === 'blockedBy' ? 'ticket.blockedBy' : l.rel === 'related' ? 'ticket.related' : 'ticket.blocks',
                )}
              </span>
              <b className="mono">{l.key}</b> ×
            </button>
          ))}
        </div>
        <div className="r">
          <select
            aria-label={t('ticket.linkKind')}
            value={add.rel}
            onChange={(e) => setAdd({ ...add, rel: e.target.value as 'blockedBy' | 'related' })}
          >
            <option value="blockedBy">{t('ticket.blockedBy')}</option>
            <option value="related">{t('ticket.related')}</option>
          </select>
          <input
            className="mono"
            value={add.key}
            aria-label={t('ticket.linkKey')}
            placeholder={t('ticket.linkKey')}
            onChange={(e) => setAdd({ ...add, key: e.target.value })}
            onKeyDown={(e) => e.key === 'Enter' && !e.metaKey && !e.ctrlKey && addLink()}
          />
          <button
            className="sm"
            disabled={!add.key.trim()}
            onClick={addLink}
          >
            {t('ticket.addLink')}
          </button>
        </div>
      </div>
      <div
        className="f"
        data-readiness
      >
        <span className="lab">{t('ticket.readiness')}</span>
        <ul className="fac-dor">
          {row.facts
            .filter((f) => f.id !== 'factory')
            .map((f) => {
              const x = factText(f)
              return (
                <li
                  key={f.id}
                  data-fact={f.id}
                  data-ok={f.ok}
                  data-wait={factMark(f) === '⧗' || undefined}
                >
                  <b>{factMark(f)}</b>
                  <span>{x.label}</span>
                  <span className="dim">{x.text}</span>
                </li>
              )
            })}
        </ul>
      </div>
    </div>
  )
}

const PHONE_COLS: readonly Column[] = ['needs', 'progress', 'review', 'backlog', 'merged']

// The item's page: what needs the human on top (one banner, its acts in place), the header (pips, criteria, $, turns,
// runs, the last review), its blockers; then the task (the ticket: description folded, criteria with the latest
// verdict, subtasks, links) and the execution rail (lane.ts), the rail first in a narrow window. The ticket is read
// when the page opens (tickets.ts caches the view); every connected host's factory.list, polled while it is open.
function Item({
  client,
  c,
  setItem,
  openChat,
  head,
  title,
  chip,
  acts,
}: {
  client: Client
  c: Card
  setItem: (key?: string) => void
  openChat: (host: string, s: Session) => void
  head: ReactNode
  title: string
  chip: ReactNode
  acts: ReactNode
}) {
  const up = state.hosts.filter((h) => h.connected).map((h) => h.name)
  const tracked = !c.key.includes(':') && [...state.tickets.values()].some((l) => !l.unset) // no tracker set up: nothing to read
  const origin = c.projects.flatMap((g) => g.on)[0]?.p.origin ?? undefined
  const [v, err, reload] = useLoad(
    () => (tracked ? client.tickets.view(c.key, origin) : Promise.resolve(null)),
    [c.key, origin, tracked],
  )
  const [lists, setLists] = useState<Record<string, Result<'factory.list'>>>({})
  const [tick, setTick] = useState(0)
  const [more, setMore] = useState(false)
  const [editing, setEditing] = useState(false)
  // E: Edit, outside a field
  useEffect(() => {
    if (!v || editing) return
    const on = (e: globalThis.KeyboardEvent) => {
      const el = e.target as HTMLElement | null
      if (
        e.key.toLowerCase() === 'e'
        && !e.metaKey
        && !e.ctrlKey
        && !e.altKey
        && !(el && /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))
        && !el?.isContentEditable
      )
        (e.preventDefault(), setEditing(true))
    }
    document.addEventListener('keydown', on)
    return () => document.removeEventListener('keydown', on)
  }, [v, editing])
  useEffect(() => {
    if (!lab('factory')) return
    let live = true,
      timer: Timer | undefined
    void Promise.all(
      up.map((h) =>
        client.call(h, 'factory.list', {}).then(
          (r) => live && (feed(h, r.items), setLists((m) => ({ ...m, [h]: r }))),
          () => {},
        ),
      ),
    ).then(() => void (live && (timer = setTimeout(() => setTick((n) => n + 1), 3000))))
    return () => void ((live = false), clearTimeout(timer))
  }, [tick, up.join()])
  const act = (p: Promise<unknown>) =>
    void p.then(
      () => setTick((n) => n + 1),
      (e) => notify(msg(e), 'error'),
    )

  // The key's item: in one of the card's projects first, then the latest.
  const mine = (host: string, i: FactoryItem) =>
    c.projects.some((g) => g.on.some(({ h, p }) => h.name === host && p.id === i.project))
  const onLine = (key: string) =>
    Object.entries(lists)
      .filter(([h]) => up.includes(h))
      .flatMap(([host, r]) => r.items.filter((i) => i.key === key).map((i) => ({ host, i, log: r.log })))
      .sort((a, b) => Number(mine(b.host, b.i)) - Number(mine(a.host, a.i)) || b.i.updatedAt - a.i.updatedAt)[0]
  const f = onLine(c.key),
    i = f?.i,
    host = f?.host ?? ''
  // the project's kinds: its line's settings on a connected host, else the built-in ones
  const kinds = kindsFor(
    c.projects
      .flatMap((g) => g.on)
      .map(({ h, p }) => lists[h.name]?.configured[p.id])
      .find(Boolean),
  )
  const chatOf = (id: string | null) => state.hosts.find((h) => h.name === host)?.sessions.find((s) => s.id === id)
  const log = f?.log ?? []
  const pips = pagePips(i, c.ticket ?? v?.ticket)
  const crits = critsOf(v?.body ?? i?.prompt ?? '', i?.verdict),
    passed = crits.filter((x) => x.mark === 'pass').length
  const [reviews] = usePolled(
    i && hasPr(i, log) ? () => client.call(host, 'factory.reviews', { project: i.project, key: i.key }) : undefined,
    `${host}/${i?.project}/${i?.key}/${i?.run}`,
  )
  const bl = blockersOf(v ?? undefined, i),
    rail = railOf(c, i, log, reviews ?? []),
    need = i && needOf(i)
  const checks = checklistOf(v?.body ?? ''),
    review = c.prs.find((p) => p.review)?.review
  const inspector = i && chatOf(i.inspector)
  const firstChat = c.workspaces.flatMap((w) => w.sessions.map((s) => ({ w, s })))[0]
  const when = (ms?: number) =>
    ms
      ? new Date(ms).toLocaleString(locale(), { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
      : ''
  const chip2 = (x: Ticket) => (
    <button
      key={x.key}
      className="bchip"
      data-link={x.key}
      onClick={() => setItem(x.key)}
    >
      <b className="mono">{x.key}</b>
      <span className="t">{x.title}</span>
    </button>
  )
  const chats = (w: WorkWs) =>
    w.sessions.map((s) => (
      <button
        key={s.id}
        className="ghost chat-row"
        onClick={() => openChat(w.host.name, s)}
      >
        <MarkGlyph
          m={chatMark(w.host.name, s)}
          released={s.status === 'released'}
        />
        <span className="name">{s.title || s.id}</span>
        <span className="dim small">
          {s.agent} · {t(`status.${s.status}`)}
        </span>
        <Icon
          name="chevronRight"
          size={12}
        />
      </button>
    ))
  const prLine = (p: PullRequest) => (
    <div className="r">
      <PrBadge pr={p} />
      <span className="grow">{p.title}</span>
      {p.checks && <span className="badge">{t(`pr.checks.${p.checks}`)}</span>}
      <button
        className="link"
        onClick={() => links.open(p.url)}
      >
        {t('pr.openOnGh')}{' '}
        <Icon
          name="arrowUpRight"
          size={12}
        />
      </button>
    </div>
  )
  const label = (s: Station) =>
    s.kind === 'run'
      ? t('page.st.run', { n: s.run ?? 1 })
      : s.review
        ? t('lane.card.review', { round: s.review.round })
        : s.kind === 'ws'
          ? (s.ws!.ws.branch ?? s.ws!.ws.name)
          : t(`page.st.${s.kind}`)
  const detail = (s: Station): string => {
    if (s.folded) return s.folded.map((x) => `${x.mark === 'x' ? '✗' : '✓'} ${t(`page.st.${x.kind}`)}`).join(' · ')
    if (s.kind === 'run' && s.item)
      return [s.ws && s.ws.sessions.find((x) => x.id === s.item!.session)?.agent, spent(s.item.turns, s.item.costUsd)]
        .filter(Boolean)
        .join(' · ')
    if (s.kind === 'inspect' && s.verdict)
      return t('page.verdict', { k: s.verdict.criteria.filter((x) => x.pass).length, n: s.verdict.criteria.length })
    if (s.review) return `${t(`lane.verdict.${s.review.verdict}`)} · ${reviewLine(s.review)}`
    if (s.kind === 'review' && s.pr?.review) return t(`pr.review.${s.pr.review}`)
    if (s.kind === 'merge' && s.reason && /^[0-9a-f]{40}$/.test(s.reason)) return s.reason.slice(0, 12)
    if (s.kind === 'ws') return s.ws!.host.name
    if (s.mark === 'f') return ''
    return s.reason && !s.reason.startsWith('https://') ? s.reason : ''
  }
  const plan = (p: TodoItem[]) => {
    const d = p.filter((x) => x.status === 'done').length,
      now = p.find((x) => x.status === 'active')
    return (
      <>
        <div className="r">
          <span className="lab">{t('page.plan')}</span>
          <span className="prog">
            <i style={{ width: `${(100 * d) / p.length}%` }} />
          </span>
          <span>
            {d}/{p.length}
          </span>
        </div>
        {now && <div className="r">▸ {now.text}</div>}
      </>
    )
  }

  return (
    <section
      className="work"
      aria-label={t('work.title')}
      data-item={c.key}
    >
      <div
        className="bar work-bar"
        data-tauri-drag-region
      >
        <IconButton
          icon="arrowLeft"
          label={`${t('work.back')} (esc)`}
          onClick={() => setItem()}
        />
        <span className="crumb">
          <span className="dim">{t('work.title')}</span> ›{' '}
          <b>{c.ticket?.key ?? (c.key.includes(':') ? title : c.key)}</b>
        </span>
        <span className="grow" />
        {v && !editing && (
          <button
            className="sm"
            data-edit
            onClick={() => setEditing(true)}
          >
            {t('ticket.edit')} <kbd>E</kbd>
          </button>
        )}
        {(c.ticket ?? v?.ticket) && (
          <button
            className="sm"
            onClick={() => links.open((c.ticket ?? v!.ticket).url)}
          >
            {t('ticket.open')}{' '}
            <Icon
              name="arrowUpRight"
              size={12}
            />
          </button>
        )}
      </div>
      <div className="wi-scroll">
        <div className="wi-head">
          <div className="wi-key">
            {head}
            {i && <span className="fac-kind">{kindName(i.kind)}</span>}
            {chip}
            {v?.parent && (
              <span>
                {t('ticket.parent')}{' '}
                <button
                  className="link mono"
                  onClick={() => setItem(v.parent)}
                >
                  {v.parent}
                </button>
              </span>
            )}
            {(c.ticket ?? v?.ticket) && (
              <span>
                {(c.ticket ?? v!.ticket).assignee ?? t('ticket.unassigned')} · {(c.ticket ?? v!.ticket).tracker}
              </span>
            )}
          </div>
          <h1>{v?.ticket.title ?? title}</h1>
          <div className="wi-sum">
            <Pips ps={pips} />
            {i && <StatePip state={i.state} />}
            {crits.length > 0 && (
              <span>
                {t('page.criteria')}{' '}
                <b data-criteria>
                  {passed}/{crits.length}
                </b>
              </span>
            )}
            <span>
              {t('work.spent')} <b>{usd(c)}</b>
            </span>
            <span>
              {t('work.turns')} <b>{c.turns ?? i?.turns ?? '—'}</b>
            </span>
            <span>
              {t('page.runs')} <b>{runsOf(i, log)}</b>
            </span>
            {review && (
              <span>
                {t('page.review')} <b>{t(`pr.review.${review}`)}</b>
              </span>
            )}
          </div>
          <div className="wi-acts">{acts}</div>
        </div>
        {i && need && (
          <div
            className="needs"
            data-need={need}
          >
            <span className="tag need">{t('page.needsYou')}</span>
            <div className="w">
              {need === 'asking' ? (
                <LineQuestion
                  key={i.asking!.ts}
                  to="human"
                  question={i.asking!.question}
                  options={i.asking!.options}
                  unanswered={i.asking!.unanswered}
                  live
                  answer={(x) => {
                    const a = client.call(host, 'factory.answer', { project: i.project, key: i.key, text: x })
                    act(a)
                    return a
                  }}
                />
              ) : need === 'dispute' ? (
                <Dispute
                  criterion={i.dispute!.criterion}
                  text={i.dispute!.text}
                  why={i.dispute!.why}
                  evidence={i.dispute!.evidence}
                  live
                  foot={(['drop', 'keep'] as const).map((x) => (
                    <button
                      key={x}
                      className={x === 'keep' ? 'sm primary' : 'sm'}
                      onClick={() =>
                        act(client.call(host, 'factory.dispute', { project: i.project, key: i.key, verdict: x }))
                      }
                    >
                      {t(x === 'keep' ? 'factory.keep' : 'factory.dropCriterion')}
                    </button>
                  ))}
                />
              ) : need === 'delivered' || need === 'report' ? (
                <DocCard
                  head={t(`page.need.${need}`)}
                  doc={i.result}
                  foot={
                    need === 'delivered' ? (
                      (['reject', 'accept'] as const).map((x) => (
                        <button
                          key={x}
                          className={x === 'accept' ? 'sm primary' : 'sm'}
                          onClick={() =>
                            act(client.call(host, 'factory.accept', { project: i.project, key: i.key, verdict: x }))
                          }
                        >
                          {t(`factory.${x}`)}
                        </button>
                      ))
                    ) : (
                      <button
                        className="sm primary"
                        onClick={() =>
                          act(client.call(host, 'factory.accept', { project: i.project, key: i.key, verdict: 'seen' }))
                        }
                      >
                        {t('factory.seen')}
                      </button>
                    )
                  }
                />
              ) : (
                <AskCard
                  head={t(`page.need.${need}`)}
                  foot={
                    <>
                      {need === 'waiting'
                        && (['dropped', 'queued'] as const).map((x) => (
                          <button
                            key={x}
                            className={x === 'queued' ? 'sm primary' : 'sm'}
                            onClick={() =>
                              act(client.call(host, 'factory.resolve', { project: i.project, key: i.key, to: x }))
                            }
                          >
                            {t(x === 'queued' ? 'factory.requeue' : 'factory.drop')}
                          </button>
                        ))}
                      {(need === 'ask' || need === 'watch') && chatOf(i.session) && (
                        <button
                          className="sm primary"
                          onClick={() => openChat(host, chatOf(i.session)!)}
                        >
                          {t('work.openChat')}
                        </button>
                      )}
                    </>
                  }
                >
                  {need === 'ask' ? (
                    <span>{i.ask!.questions[0]?.text}</span>
                  ) : need === 'watch' ? (
                    <span>{i.watch}</span>
                  ) : need === 'waiting' && i.reason ? (
                    <span>{i.reason}</span>
                  ) : null}
                </AskCard>
              )}
            </div>
          </div>
        )}
        {/* no need of the item's own: the chat's (an approval, a question), the card its chat pins (lane.tsx) */}
        {!need && firstChat?.w.host.connected && (
          <TicketNeed
            client={client}
            host={firstChat.w.host.name}
            s={firstChat.s}
          />
        )}
        {bl.list.length > 0 && (
          <div
            className="blk"
            data-blockers
          >
            <span className="lab">{t('ticket.blockedBy')}</span>
            {bl.list.map((b) => (
              <button
                key={b.key}
                className={`bchip ${b.open ? 'open' : 'done'}`}
                data-blocker={b.key}
                data-open={b.open}
                onClick={() => setItem(b.key)}
              >
                <b className="mono">{b.key}</b>
                <span className="s">
                  {b.open ? (b.ticket?.state ?? t('page.open')) : `✓ ${b.ticket?.state ?? t('page.done')}`}
                </span>
                {b.ticket && <span className="t">{b.ticket.title}</span>}
              </button>
            ))}
            {bl.holds && (
              <span className="dim">
                ·{' '}
                {t(`page.holds.${bl.holds}`, {
                  keys: bl.list
                    .filter((b) => b.open)
                    .map((b) => b.key)
                    .join(', '),
                })}
              </span>
            )}
          </div>
        )}
        <div className="wi-grid">
          <div className="sec wi-rail">
            <h4>{t('page.execution')}</h4>
            {!rail.length && <div className="dim small">{t('work.noWorkspaces')}</div>}
            <ul className="lane">
              {rail.map((s, j) => (
                <li
                  key={j}
                  className={s.mark}
                  data-station={s.kind}
                  data-mark={s.mark}
                  data-run={s.run}
                >
                  <span className="n" />
                  <div className="ev">
                    <b title={label(s)}>{label(s)}</b>
                    <span className="dim">{detail(s)}</span>
                    {s.kind === 'run' && s.item && need && <span className="tag need">{t('page.needsYou')}</span>}
                    <span className="tm">{when(s.ts)}</span>
                  </div>
                  {!s.folded
                    && (s.ws || s.plan || (s.pr && s.kind === 'pr') || (s.verdict && !s.verdict.pass) || s.review) && (
                      <div className="evd">
                        {s.review && <Findings r={s.review} />}
                        {s.plan && plan(s.plan)}
                        {s.verdict && !s.verdict.pass && (
                          <Verdict
                            criteria={s.verdict.criteria}
                            notes={s.verdict.notes}
                            open
                          />
                        )}
                        {s.ws && chats(s.ws)}
                        {s.pr && s.kind === 'pr' && prLine(s.pr)}
                      </div>
                    )}
                </li>
              ))}
            </ul>
          </div>
          <div className="sec wi-task">
            <h4>{t('page.task')}</h4>
            {v && editing ? (
              <TicketEdit
                client={client}
                v={v}
                origin={origin}
                kinds={kinds}
                onLine={i && !OFF_LINE.includes(i.state) ? i.state : ''}
                close={() => setEditing(false)}
                done={() => (setEditing(false), reload())}
              />
            ) : (
              <>
                {err ? (
                  <Err
                    e={err}
                    retry={reload}
                  />
                ) : v ? (
                  <>
                    <div className={`wi-desc${more ? ' open' : ''}`}>
                      <Markdown text={v.body.trim() || t('ticket.noBody')} />
                    </div>
                    {(v.body.split('\n').length > 6 || v.body.length > 480) && (
                      <button
                        className="link small"
                        onClick={() => setMore(!more)}
                      >
                        {t(more ? 'page.less' : 'page.more')}
                      </button>
                    )}
                  </>
                ) : tracked ? (
                  <div className="dim small">{t('common.loading')}</div>
                ) : null}
                {crits.length > 0 && (
                  <>
                    <h4>
                      {t('page.criteriaTitle')}
                      {i?.verdict && (
                        <span className="dim">
                          {' '}
                          · {t('page.verdictsFrom', { run: i.verdict.run, round: i.verdict.round })}
                        </span>
                      )}
                    </h4>
                    <ul className="crit">
                      {crits.map((x, j) => (
                        <li
                          key={j}
                          data-crit={x.mark}
                        >
                          <span className={`m ${x.mark}`}>
                            {x.mark === 'none' ? '○' : CRITERION_LOOK[x.mark].glyph}
                          </span>
                          <span>
                            {x.text}
                            {x.mark === 'fail' && x.evidence && <span className="why">{x.evidence}</span>}
                          </span>
                          {x.mark !== 'none' && inspector ? (
                            <button
                              className="link small"
                              title={x.evidence}
                              onClick={() => openChat(host, inspector)}
                            >
                              {t('page.evidence')}{' '}
                              <Icon
                                name="arrowUpRight"
                                size={12}
                              />
                            </button>
                          ) : (
                            <span className="dim small">{x.mark === 'none' ? t('page.notYet') : ''}</span>
                          )}
                        </li>
                      ))}
                    </ul>
                  </>
                )}
                {v?.children?.length || checks.length ? (
                  <>
                    <h4>
                      {t('page.subtasks')}
                      {v?.children?.length ? (
                        <span className="dim">
                          {' '}
                          ·{' '}
                          {t('page.nDone', {
                            k: v.children.filter((x) => x.category === 'done').length,
                            n: v.children.length,
                          })}
                        </span>
                      ) : null}
                    </h4>
                    {v?.children?.map((x) => {
                      const o = onLine(x.key)?.i
                      return (
                        <button
                          key={x.key}
                          className="ghost sub"
                          data-sub={x.key}
                          onClick={() => setItem(x.key)}
                        >
                          <b className="mono">{x.key}</b>
                          <span className="t">{x.title}</span>
                          <Pips ps={pagePips(o, x)} />
                          {o ? <StatePip state={o.state} /> : <span className="badge">{x.state}</span>}
                        </button>
                      )
                    })}
                    {checks.length > 0 && (
                      <>
                        <div
                          className="sub"
                          data-checklist={`${checks.filter((x) => x.done).length}/${checks.length}`}
                        >
                          <span className="lab">{t('page.checklist')}</span>
                          <span className="grow" />
                          <span className="prog">
                            <i style={{ width: `${(100 * checks.filter((x) => x.done).length) / checks.length}%` }} />
                          </span>
                          <span className="dim">
                            {checks.filter((x) => x.done).length}/{checks.length}
                          </span>
                        </div>
                        <ul className="chk">
                          {checks.map((x, j) => (
                            <li
                              key={j}
                              className={x.done ? 'd' : ''}
                            >
                              {x.done ? '☑' : '☐'} {x.text}
                            </li>
                          ))}
                        </ul>
                      </>
                    )}
                  </>
                ) : null}
                {v?.blocks?.length || v?.related?.length ? (
                  <>
                    <h4>{t('page.links')}</h4>
                    <div className="links">
                      {v.blocks?.length ? (
                        <>
                          <span>{t('ticket.blocks')}</span>
                          {v.blocks.map(chip2)}
                        </>
                      ) : null}
                      {v.related?.length ? (
                        <>
                          <span>{t('ticket.related')}</span>
                          {v.related.map(chip2)}
                        </>
                      ) : null}
                    </div>
                  </>
                ) : null}
                {v?.comments.length ? (
                  <details className="wi-comments">
                    <summary>
                      {t('ticket.comments')} ({v.comments.length})
                    </summary>
                    {v.comments.map((x, j) => (
                      <div
                        key={j}
                        className="small"
                      >
                        <b>{x.author}</b> <span className="dim">{when(Date.parse(x.createdAt))}</span>
                        <Markdown text={x.body} />
                      </div>
                    ))}
                  </details>
                ) : null}
                {v && (
                  <TicketActs
                    client={client}
                    k={v.ticket.key}
                    origin={origin}
                    at={v.ticket.state}
                    done={reload}
                    open={setItem}
                  />
                )}
              </>
            )}
          </div>
        </div>
      </div>
    </section>
  )
}
