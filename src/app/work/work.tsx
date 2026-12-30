/** @jsxImportSource react */
// The Work screen (overlay "work"): every work item of every host on one board, its five columns derived (work.ts), and
// an item's page (Item): the ticket's one place, its workspaces, chats, PRs and $ on its execution rail. Start work opens New
// workspace for the item's project, asking which one first when that is not settled; To factory opens the Factory
// screen's enqueue form on it. A mapped project's filter carries its tickets' scope (trackers/tickets.ts RepoMap).
import { useState, type DragEvent, type KeyboardEvent, type ReactNode } from 'react'

import { notify, run } from '../../client/notices.ts'
import { forgeName } from '../../client/prs/prs.ts'
import { peekLists, peekPrs } from '../../client/scope.ts'
import { groups, originOf, urgentChat, type Group } from '../../client/sidebar.ts'
import { loadPrs, loadTickets, state, waits, wsLabel } from '../../client/store.ts'
import { setTrackers } from '../../client/tickets/links.ts'
import type { HostState } from '../../client/types.ts'
import {
  cardHost,
  closed,
  COLUMNS,
  dropAct,
  matches,
  workCards,
  type Card,
  type Column,
  type WorkWs,
} from '../../client/work.ts'
import { en } from '../../i18n/en.ts'
import { t, tn } from '../../i18n/index.ts'
import type { Project, PullRequest, Session, Workspace } from '../../protocol.ts'
import { entryOf, mapsOf, parseTicketId, type RepoMap, type Ticket } from '../../trackers/shared.ts'
import { lab } from '../agents/models.tsx'
import type { WsClient } from '../app-types.ts'
import { links } from '../chat/markdown.tsx'
import type { Enqueue } from '../factory/factory.tsx'
import type { Confirm } from '../files/changes.tsx'
import { startItems } from '../items/work-start.ts'
import { TicketBadge } from '../panel/ticket.tsx'
import { usePhone } from '../phone/phone.tsx'
import { PrBadge, prAct } from '../pr/parts.tsx'
import { useLoad } from '../settings/kit.tsx'
import { copy } from '../tauri.ts'
import { Icon } from '../ui/icons.tsx'
import { type Anchor, type MenuItems, MenuButton, Seg, Select } from '../ui/menu.tsx'
import { Empty, IconButton, Stat } from '../ui/ui.tsx'
import { cardUsd, Item } from './item.tsx'

// archive: main.tsx's archiveWs (Undo in its toast; ask: takes its busy confirm); menu: its right-click and ⋯ menus (menuOn, dots), at: one at a point.
export function Work({
  client,
  item,
  setItem,
  close,
  nav,
  openChat,
  start,
  factory,
  archive,
  confirm,
  menu,
}: {
  client: WsClient
  item?: string
  setItem: (id?: string) => void
  close: () => void
  nav?: ReactNode
  openChat: (host: string, s: Session) => void
  start: (host: string, p: Project, x: Ticket) => void
  factory: (pre?: Enqueue) => void
  archive: (h: HostState, w: Workspace, ask?: Confirm) => Promise<unknown>
  confirm: Confirm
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
  const [, , reload] = useLoad(() => client.tickets.config().then(setTrackers), []) // another client's change too
  const { repos } = peekLists()
  // a host that fails usage.byBranch adds none: its items show no $
  const [usage] = useLoad(
    () => Promise.all(up.map((h) => client.call(h, 'usage.byBranch', {}).catch(() => []))).then((x) => x.flat()),
    [up.join()],
  )
  const cards = workCards(state.hosts, peekLists().prs, peekLists().tickets, repos, usage ?? [])
  const shown = cards.filter(
    (c) =>
      !closed(c)
      && matches(c, q)
      && (!proj
        || (proj === '-' ? c.rule === 'none' || c.rule === 'ambiguous' : c.projects.some((g) => g.key === proj))),
  )
  const rk = (g: Group) => originOf(g) ?? ''
  // the projects cards belong to, and mapped ones without any (their scope may be what hides their tickets)
  const projects = groups(state.hosts).filter(
    (g) => !!repos[rk(g)] || cards.some((c) => c.projects.some((x) => x.key === g.key)),
  ) // groups() makes new objects per call
  const sel = projects.find((g) => g.key === proj),
    ms = mapsOf(sel ? repos[rk(sel)] : undefined)
  const scope = (g: Group, maps: RepoMap[], s: '' | 'free' | 'all') =>
    void client.tickets
      .configure({
        repos: {
          [rk(g)]: entryOf(maps.map(({ scope: _, ...m }) => ({ ...m, ...(s && { scope: s }) }))),
        },
      })
      .then(reload)
      .then(
        () => g.on.forEach(({ p }) => p.approvedOrigin && void loadTickets(client.tickets.list, p.approvedOrigin)),
        (e: Error) => notify(e),
      )

  const starts = (c: Card) =>
    startItems(
      { card: c, all: groups(state.hosts), trackersOf: (g) => mapsOf(repos[rk(g)]).map((m) => m.tracker) },
      { start },
    )
  const startBtn = (c: Card, label: string, cls = 'btn sm') => {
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
    setPending((m) => new Map(m).set(c.id, { col: c.column, label })),
    p.finally(() =>
      setPending((m) => {
        const n = new Map(m)
        n.delete(c.id)
        return n
      }),
    )
  )
  const pendOf = (c: Card) => {
    const x = pending.get(c.id)
    return x?.col === c.column ? x.label : undefined
  }
  // a yes marks the card pending
  const ask =
    (c: Card, label: string): Confirm =>
    (text, l, act, danger) =>
      confirm(text, l, () => pend(c, label, act()), danger)
  const live = (c: Card) => c.workspaces.filter((w) => !w.ws.archivedAt)
  const openPrs = (c: Card) => c.prs.filter((p) => p.state === 'open')
  // A PR's host and project: a connected one whose pr.list has it.
  const prDo = (op: 'ready' | 'merge', c: Card, pr: PullRequest) => {
    const at = c.projects
      .flatMap((g) => g.on)
      .find(({ h, p }) => h.connected && peekPrs(h.name, p.id)?.prs.some((x) => x.url === pr.url))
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
      busy = pending.has(c.id) // under way: no second action
    // kbd: the letter a focused card answers (cardKey)
    return [
      { label: t('work.menu.open'), kbd: '↵', act: () => setItem(c.id) },
      ...(s
        ? [
            Array.isArray(s)
              ? { label, kbd: 'S', sub: s, disabled: busy || !s.length }
              : { label, kbd: 'S', disabled: busy, act: s.act },
          ]
        : []),
      ...(fac ? [{ label: t('factory.toLine'), kbd: 'F', act: fac }] : []),
      ...(chat ? [{ label: t('work.openChat'), kbd: 'O', act: () => openChat(chat.w.host.name, chat.x) }] : []),
      ...(c.ticket ? [{ label: t('work.menu.openTicket'), act: () => links.git(c.ticket!.url, cardHost(c)) }] : []),
      ...c.prs.slice(0, 1).map((p) => ({
        label: t('work.menu.openPr', { n: p.number, forge: forgeName(p) }),
        kbd: 'P',
        act: () => links.git(p.url, cardHost(c)),
      })),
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
    // a chat's title only where it says more than the card's own
    const of = (s: Session) => (s.title && s.title !== title(c) ? ` · ${s.title}` : '')
    if (c.column === 'merged') return '' // the column says it
    if (c.column === 'review')
      return [
        pr!.draft ? t('work.st.draft') : pr!.review ? t(`pr.review.${pr!.review}`) : t('work.st.noReview'),
        ask && t('status.needs-approval'),
      ]
        .filter(Boolean)
        .join(' · ')
    if (c.column === 'needs')
      return ask
        ? t('status.needs-approval') + of(ask)
        : err
          ? t('work.st.failed') + of(err)
          : tn('work.st.idleAhead', ahead)
    if (c.column === 'progress') return busy ? t('status.working') + of(busy) : t('work.st.idle')
    return ''
  }
  const [colOpen, setColOpen] = useState<Partial<Record<Column, boolean>>>({})

  // Drag and drop: a drop is the target column's action (dropAct); the column follows the data, never the drop.
  const [dragKey, setDrag] = useState<string | null>(null)
  const drag = (dragKey && cards.find((c) => c.id === dragKey)) || null // the card as the data has it now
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
          className="badge line"
        >
          {g.name}
        </span>
      ))
    ) : c.rule === 'suggested' ? (
      <>
        <span className="badge line">{c.projects[0]!.name}</span>
        <span className="muted">{t('work.suggested')}</span>
      </>
    ) : c.rule === 'ambiguous' ? (
      <span
        className="badge line warn"
        title={c.projects.map((g) => g.name).join(', ')}
      >
        {tn('work.ambiguous', c.projects.length)}
      </span>
    ) : (
      <span className="badge">{t('work.noProject')}</span>
    )
  const projWords = (c: Card) =>
    c.rule === 'fixed'
      ? c.projects.map((g) => g.name).join(', ')
      : c.rule === 'suggested'
        ? c.projects[0]!.name
        : c.rule === 'ambiguous'
          ? tn('work.ambiguous', c.projects.length)
          : t('work.noProject')
  const head = (c: Card) =>
    c.ticket ? (
      <TicketBadge x={c.ticket} />
    ) : c.key.includes(':') ? (
      <span className="muted">{t(c.workspaces.length ? 'work.noTicket' : 'work.noWorkspace')}</span>
    ) : (
      <b className="mono">{c.key}</b>
    )
  const title = (c: Card, w = c.workspaces[0]) =>
    c.ticket?.title ?? c.prs[0]?.title ?? w?.ws.label ?? w?.sessions[0]?.title ?? w?.ws.name ?? c.key

  // A key no card has (a blocker, an epic, a done ticket): its page all the same.
  const bare = (id: string): Card => {
    const at = parseTicketId(id),
      on = at.repo ? groups(state.hosts).filter((g) => originOf(g) === at.repo) : []
    return { ...at, id, rule: on.length ? 'fixed' : 'none', projects: on, workspaces: [], prs: [], column: 'backlog' }
  }
  const open = item ? (cards.find((c) => c.id === item) ?? (item.includes(':') ? undefined : bare(item))) : undefined
  if (open)
    return (
      <Item
        key={open.id}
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
              open.workspaces.length ? 'btn sm' : 'btn solid sm',
            )}
            {toFactory(open) && (
              <button
                className="btn sm"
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
      <header
        className="topbar"
        data-tauri-drag-region
      >
        <div className="hrow gap-2">
          {nav}
          <div className="hrow gap-2 items-baseline">
            <h1 className="title">{t('work.title')}</h1>
            <span className="xs muted">{t('work.allHosts')}</span>
          </div>
        </div>
        <div className="hrow gap-3">
          <span className="meta">{tn('work.items', shown.length)}</span>
          <IconButton
            icon="x"
            label={`${t('settings.close')} (esc)`}
            onClick={close}
          />
        </div>
      </header>
      <div className="work-filters">
        <Select
          label={t('work.project')}
          value={proj}
          onChange={setProj}
          options={[
            { value: '', label: t('work.allProjects') },
            ...projects.map((g) => ({ value: g.key, label: g.name })),
            { value: '-', label: t('work.noProject') },
          ]}
        />
        {sel
          && ms.length > 0
          && ms.every((m) => !m.jql)
          && ms.every((m) => (m.scope ?? '') === (ms[0]!.scope ?? '')) && (
            <Seg
              name="scope"
              value={ms[0]!.scope ?? ''}
              onChange={(s) => scope(sel, ms, s)}
              options={[
                { value: '' as const, label: t('trackers.scopeMine') },
                { value: 'free' as const, label: t('trackers.scopeFree') },
                { value: 'all' as const, label: t('trackers.scopeAll') },
              ]}
            />
          )}
        <input
          type="search"
          className="input"
          aria-label={t('work.filter')}
          placeholder={t('work.filter')}
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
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
                    <span className={`dot ${COL_DOT[col]}`} />
                    <span className="v">{t(`work.col.${col}`)}</span>
                    <span className="meta">0</span>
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
                    <span className={`dot ${COL_DOT[col]}`} />
                    {t(`work.col.${col}`)}
                    <span className="meta">{cs.length}</span>
                    {!cs.length && (
                      <IconButton
                        icon="minus"
                        className="col-fold"
                        label={t('work.fold', { col: t(`work.col.${col}`) })}
                        onClick={() => setColOpen((o) => ({ ...o, [col]: false }))}
                      />
                    )}
                  </div>
                  {ok && drag && <div className={`drop-zone${over === col ? ' is-over' : ''}`}>{hint(drag, col)}</div>}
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
                      ss = live(c).flatMap((w) => w.sessions),
                      ask = c.column === 'needs' && ss.some(waits),
                      tone = ask
                        ? ' accent'
                        : c.column === 'needs' && ss.some((x) => x.status === 'error')
                          ? ' err'
                          : ' muted',
                      ws = live(c)[0],
                      chat = ws && urgentChat(ws.host.name, ws.sessions),
                      id = c.ticket?.key ?? (c.key.includes(':') ? (ws?.ws.branch ?? ws?.ws.name) : c.key),
                      status = [
                        !sameAsCol(c.ticket?.state, col) && c.ticket?.state,
                        why(c) || (!ws && c.column === 'backlog' ? t('work.noWorkspace') : ''),
                        c.costUsd !== undefined && cardUsd(c),
                      ].filter(Boolean),
                      where = [projWords(c), ...new Set(live(c).map((w) => w.host.name))].join(' · ')
                    return (
                      <article
                        key={c.id}
                        className={`card${ask ? ' need' : ''}${drag?.id === c.id ? ' is-source' : ''}${pend ? ' pending' : ''}`}
                        data-key={c.key}
                        data-pending={pend ? true : undefined}
                        aria-busy={pend ? true : undefined}
                        tabIndex={0}
                        onKeyDown={cardKey(c)}
                        {...menu.on(() => cardMenu(c))}
                        draggable={!pending.has(c.id)}
                        // setDrag after dragstart, as sidebar.tsx's: rendering the drop zones in it would end the drag at once
                        onDragStart={(e) => (
                          e.dataTransfer.setData('text/x-dd-card', c.id),
                          (e.dataTransfer.effectAllowed = 'move'),
                          setTimeout(() => setDrag(c.id))
                        )}
                        onDragEnd={() => (setDrag(null), setOver(null))}
                      >
                        <button
                          className="wcard-title"
                          onClick={() => setItem(c.id)}
                        >
                          <span title={title(c)}>{title(c)}</span>
                        </button>
                        {menu.dots(() => cardMenu(c))}
                        <div className={`xs${pend ? ' muted' : tone}`}>
                          {pend ? (
                            <>
                              <span className="spin" /> {pend}
                            </>
                          ) : (
                            <>
                              {c.column === 'progress' && ss.some((x) => x.status === 'working') && (
                                <>
                                  <span className="ok">●</span>{' '}
                                </>
                              )}
                              {status.join(' · ')}
                              {pr?.state === 'open' && pr.checks && (
                                <span className={pr.checks === 'fail' ? 'err' : undefined}>
                                  {status.length ? ' · ' : ''}
                                  {t(`pr.checks.${pr.checks}`)}
                                </span>
                              )}
                              {d.added || d.removed ? (
                                <>
                                  {status.length || (pr?.state === 'open' && pr.checks) ? ' · ' : ''}
                                  <Stat
                                    add={d.added}
                                    del={d.removed}
                                  />
                                </>
                              ) : null}
                            </>
                          )}
                        </div>
                        <div className="wcard-foot">
                          <span className="hstack">
                            {pr && (
                              <PrBadge
                                pr={pr}
                                bare
                              />
                            )}
                            {id
                              && (chat ? (
                                <button
                                  className="link meta trunc"
                                  title={t('work.openChat')}
                                  onClick={() => openChat(ws.host.name, chat)}
                                >
                                  {id}
                                </button>
                              ) : (
                                <span className="meta trunc">{id}</span>
                              ))}
                          </span>
                          <span
                            className="meta trunc"
                            title={c.rule === 'suggested' ? t('work.suggested') : undefined}
                          >
                            {where}
                          </span>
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
    </section>
  )
}

// A tracker state that only repeats its column's name ("In Progress" in In progress), in either language.
const sameAsCol = (state: string | undefined, col: Column) =>
  !!state && [en[`work.col.${col}`], t(`work.col.${col}`)].some((x) => x.toLowerCase() === state.toLowerCase())

// the column's state colour, as the sidebar's mark for it
const COL_DOT: Record<Column, string> = {
  backlog: 'hollow',
  progress: 'ok',
  needs: 'accent',
  review: 'gh-success',
  merged: 'gh-done',
}

const PHONE_COLS: readonly Column[] = ['needs', 'progress', 'review', 'backlog', 'merged']
