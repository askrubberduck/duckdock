/** @jsxImportSource react */
// The Work screen (overlay "work"): every work item of every host on one board, its five columns derived (work.ts), and
// an item's page (Item): the ticket's one place, its workspaces, chats, PRs and $ on its execution rail. Start work opens New
// workspace for the item's project, asking which one first when that is not settled; To factory opens the Factory
// screen's enqueue form on it. A mapped project's filter carries its tickets' scope (tickets.ts RepoMap).
import { useState, type DragEvent, type KeyboardEvent, type ReactNode } from 'react'

import { groups, urgentChat, type Group } from '../client/sidebar.ts'
import { key, loadPrs, loadTickets, marksOf, notify, state, waits, wsLabel, msg } from '../client/store.ts'
import type { HostState } from '../client/types.ts'
import { closed, COLUMNS, dropAct, matches, workCards, type Card, type Column, type WorkWs } from '../client/work.ts'
import { t, tn } from '../i18n/index.ts'
import type { Project, PullRequest, Session, Workspace } from '../protocol.ts'
import type { RepoMap, Ticket } from '../tickets-shared.ts'
import type { Confirm } from './changes.tsx'
import type { Enqueue } from './factory.tsx'
import { Pips } from './lane.tsx'
import { links } from './markdown.tsx'
import { type Client, run } from './modals.tsx'
import { lab } from './models.tsx'
import { PrBadge, prAct, TicketBadge } from './panel.tsx'
import { usePhone } from './phone.tsx'
import { useLoad } from './settings-kit.tsx'
import { MarkGlyph } from './side.tsx'
import { copy } from './tauri.ts'
import { Icon } from './ui/icons.tsx'
import { type Anchor, type MenuItems, MenuButton, Seg } from './ui/menu.tsx'
import { ConfirmDialog, Empty, IconButton, Stat } from './ui/ui.tsx'
import { Item, usd } from './work-item.tsx'
export { Pips }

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
    const ask = ss.find(waits),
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
                          const s = urgentChat(h.name, sessions)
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

const PHONE_COLS: readonly Column[] = ['needs', 'progress', 'review', 'backlog', 'merged']
