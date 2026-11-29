/** @jsxImportSource react */
// The Work screen's item page (Item): the ticket's one place, its workspaces, chats, PRs and $ on its execution rail.
import { useEffect, useState, type ReactNode } from 'react'

import {
  blockersOf,
  checklistOf,
  classTip,
  critsOf,
  needKind,
  pagePips,
  railOf,
  reviewLine,
  runsOf,
  type Station,
  stationLabel as label,
  whyLine,
  roundLine,
} from '../client/lane.ts'
import { CRITERION_LOOK, REVIEW_ROLE, spent, usd } from '../client/look.ts'
import { peekLists } from '../client/scope.ts'
import { chatMark, state, notifyError } from '../client/store.ts'
import { kindsFor } from '../client/ticket-edit.ts'
import { hasPr, usePolled } from '../client/ticket-lane.ts'
import { feed } from '../client/views.ts'
import { cardHost, type Card, type WorkWs } from '../client/work.ts'
import { kindName, locale, t } from '../i18n/index.ts'
import type { FactoryItem, PullRequest, Result, Session, TodoItem } from '../protocol.ts'
import { onLineOf, type Ticket } from '../tickets-shared.ts'
import { AskCard, Dispute, DocCard, LineQuestion, StatePip, Verdict } from './chat-cards.tsx'
import { Findings, Pips, TicketNeed } from './lane.tsx'
import { LinkHost, links, Markdown } from './markdown.tsx'
import type { Client } from './modals.tsx'
import { lab } from './models.tsx'
import { PrBadge } from './panel.tsx'
import { Err, useLoad } from './settings-kit.tsx'
import { MarkGlyph } from './side.tsx'
import { Icon } from './ui/icons.tsx'
import { IconButton } from './ui/ui.tsx'
import { TicketEdit, TicketActs } from './work-ticket.tsx'

// How often an open item page asks factory.list again. Mutable for tests.
export const workPoll = { ms: 3000 }

// As the usage report writes it: ≈ estimated from the price table, + some turns without a price.
export const cardUsd = (c: Card) =>
  c.costUsd === undefined ? '—' : `${c.estimated ? '≈' : ''}${usd(c.costUsd)}${c.unpriced ? '+' : ''}`

// The item's page: what needs the human on top (one banner, its acts in place), the header (pips, criteria, $, turns,
// runs, the last review), its blockers; then the task (the ticket: description folded, criteria with the latest
// verdict, subtasks, links) and the execution rail (lane.ts), the rail first in a narrow window. The ticket is read
// when the page opens (tickets.ts caches the view); every connected host's factory.list, polled while it is open.
export function Item({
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
  const tracked = !c.key.includes(':') && Object.values(peekLists().tickets).some((l) => !l.unset) // no tracker set up: nothing to read
  const origin = c.projects.flatMap((g) => g.on)[0]?.p.approvedOrigin ?? undefined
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
    ).then(() => void (live && (timer = setTimeout(() => setTick((n) => n + 1), workPoll.ms))))
    return () => void ((live = false), clearTimeout(timer))
  }, [tick, up.join()])
  const act = (p: Promise<unknown>) =>
    void p.then(
      () => setTick((n) => n + 1),
      (e) => notifyError(e),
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
    host = f?.host ?? '',
    via = host || cardHost(c) // the host its links go through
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
    need = i && needKind(i)
  const checks = checklistOf(v?.body ?? ''),
    review = c.prs.find((p) => p.review)?.review
  const reviewer = i && chatOf(i.reviewer)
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
      <span className="t trunc">{x.title}</span>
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
        <span className="name trunc">{s.title || s.id}</span>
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
        onClick={() => links.git(p.url, via)}
      >
        {t('pr.openOnGh')}{' '}
        <Icon
          name="arrowUpRight"
          size={12}
        />
      </button>
    </div>
  )
  const detail = (s: Station): string => {
    if (s.folded) return s.folded.map((x) => `${x.mark === 'x' ? '✕' : '✓'} ${t(`page.st.${x.kind}`)}`).join(' · ')
    if (s.kind === 'run' && s.item)
      return [s.ws && s.ws.sessions.find((x) => x.id === s.item!.session)?.agent, spent(s.item.turns, s.item.costUsd)]
        .filter(Boolean)
        .join(' · ')
    if (s.round) return roundLine(s.round)
    if (s.kind === 'reviewers' && s.verdict)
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
    <LinkHost.Provider value={via}>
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
              onClick={() => links.git((c.ticket ?? v!.ticket).url, via)}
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
              {i?.class && (
                <span
                  className="fac-kind"
                  data-class={i.class}
                  title={classTip(i)}
                >
                  {i.class}
                </span>
              )}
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
              {i?.review && <span>{roundLine(i.review)}</span>}
              {i && chatOf(i.session) && (
                <button
                  className="link"
                  onClick={() => openChat(host, chatOf(i.session)!)}
                >
                  {t('page.inChat')} ›
                </button>
              )}
              {crits.length > 0
                && !i?.review && ( // a round under way: the last round's count would read as its own
                  <span>
                    {t('page.criteria')}{' '}
                    <b data-criteria>
                      {passed}/{crits.length}
                    </b>
                  </span>
                )}
              <span>
                {t('work.spent')} <b>{cardUsd(c)}</b>
              </span>
              <span>
                {t('work.turns')} <b>{c.turns ?? i?.turns ?? '—'}</b>
              </span>
              <span>
                {t('page.runs')} <b>{runsOf(i, log)}</b>
              </span>
              {review && (
                <span>
                  {t('page.review')} <b className={REVIEW_ROLE[review]}>{t(`pr.review.${review}`)}</b>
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
                            act(
                              client.call(host, 'factory.accept', { project: i.project, key: i.key, verdict: 'seen' }),
                            )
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
                    ) : need === 'waiting' && i.why ? (
                      <span>{whyLine(i.why)}</span>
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
                  {b.ticket && <span className="t trunc">{b.ticket.title}</span>}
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
                      <b
                        className="trunc"
                        title={label(s)}
                      >
                        {label(s)}
                      </b>
                      <span className="dim">{detail(s)}</span>
                      {s.kind === 'run' && s.item && need && <span className="tag need">{t('page.needsYou')}</span>}
                      <span className="tm">{when(s.ts)}</span>
                    </div>
                    {!s.folded
                      && (s.ws
                        || s.plan
                        || (s.pr && s.kind === 'pr')
                        || (s.verdict && !s.verdict.pass)
                        || s.review) && (
                        <div className="evd">
                          {s.review && (
                            <Findings
                              r={s.review}
                              host={via}
                            />
                          )}
                          {s.plan && plan(s.plan)}
                          {s.verdict && !s.verdict.pass && (
                            <Verdict
                              criteria={s.verdict.criteria}
                              notes={s.verdict.notes}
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
                  onLine={onLineOf(i)}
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
                            <span className={`m ${x.mark}`}>{CRITERION_LOOK[x.mark].glyph}</span>
                            <span>
                              {x.text}
                              {x.mark === 'fail' && x.evidence && <span className="why">{x.evidence}</span>}
                            </span>
                            {x.mark !== 'none' && reviewer ? (
                              <button
                                className="link small"
                                title={x.evidence}
                                onClick={() => openChat(host, reviewer)}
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
                            <span className="t trunc">{x.title}</span>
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
    </LinkHost.Provider>
  )
}
