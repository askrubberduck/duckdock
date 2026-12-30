/** @jsxImportSource react */
// The Work screen's item page (Item): the ticket's one place, its workspaces, chats, PRs and $ on its execution rail.
import { useEffect, useState, type ReactNode } from 'react'

import { currentTodo, todoCount } from '../../client/chat/steps.ts'
import { doAct, askForeman } from '../../client/factory/act.ts'
import { foremanOf, mainAct } from '../../client/factory/foreman.ts'
import {
  blockersOf,
  checklistOf,
  critsOf,
  itemOf,
  pagePips,
  railOf,
  dropAsk,
  resolveActs,
  resolveLabel,
  shownNeed,
  reviewLine,
  runsOf,
  type Station,
  stationLabel as label,
  whyLine,
  roundLine,
  stationWord,
  outcomeText,
} from '../../client/factory/lane.ts'
import { readFactory, useFactoryLists, useReviews } from '../../client/factory/reads.ts'
import { CRITERION_LOOK, REVIEW_ROLE, spent, usd, agentName } from '../../client/look.ts'
import { notify } from '../../client/notices.ts'
import { forgeName } from '../../client/prs/prs.ts'
import { peekLists } from '../../client/scope.ts'
import { askOf, chatMark, state } from '../../client/store.ts'
import { kindsFor } from '../../client/tickets/edit.ts'
import { hasPr } from '../../client/tickets/lane.ts'
import { trackerLabel } from '../../client/tickets/links.ts'
import { when } from '../../client/time.ts'
import { cardHost, type Card, type WorkWs } from '../../client/work.ts'
import { kindName, t } from '../../i18n/index.ts'
import { builderOf, reviewerOf, type PullRequest, type Session, type TodoItem, placeOf } from '../../protocol.ts'
import { onLineOf, otherRepo, ticketId, type Ticket } from '../../trackers/shared.ts'
import type { WsClient } from '../app-types.ts'
import { AskCard, Dispute, DocCard, LineQuestion, StatePip, Verdict } from '../chat/cards.tsx'
import { LinkHost, links, Markdown, TicketScope } from '../chat/markdown.tsx'
import { AmendAct, ForemanNeed } from '../factory/foreman.tsx'
import { classTag, Findings, NeedActs, Pips, TicketNeed } from '../factory/lane.tsx'
import { useAsk } from '../hooks/use-ask.ts'
import { MarkGlyph } from '../marks.tsx'
import { PrBadge } from '../pr/parts.tsx'
import { Err, useLoad } from '../settings/kit.tsx'
import { lab } from '../shared-prefs.ts'
import { Icon } from '../ui/icons.tsx'
import { ConfirmDialog, IconButton } from '../ui/ui.tsx'
import { TicketTalk } from './ticket-talk.tsx'
import { TicketEdit, TicketActs } from './ticket.tsx'

// As the usage report writes it: ≈ estimated from the price table, + some turns without a price.
export const cardUsd = (c: Card) =>
  c.costUsd === undefined ? '—' : `${c.estimated ? '≈' : ''}${usd(c.costUsd)}${c.unpriced ? '+' : ''}`

// The item's page: what needs the human on top (one banner, its acts in place), the header (pips, criteria, $, turns,
// runs, the last review), its blockers; then the task (the ticket: description folded, criteria with the latest
// verdict, subtasks, links) and the execution rail (client/factory/lane.ts), the rail first in a narrow window. The ticket is read
// when the page opens (trackers/tickets.ts caches the view); every connected host's factory.list, read while it is open (client/factory/reads.ts).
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
  client: WsClient
  c: Card
  setItem: (id?: string) => void
  openChat: (host: string, s: Session) => void
  head: ReactNode
  title: string
  chip: ReactNode
  acts: ReactNode
}) {
  const up = state.hosts.filter((h) => h.connected).map((h) => h.name)
  // a ticket this one names is in its repo or tracker; another repo's opens on its site
  const openKey = (key: string, url?: string) =>
    otherRepo(key) ? url && links.git(url, up[0]) : setItem(ticketId({ ...c, key }))
  const link = c.workspaces[0]?.ws.ticket ?? c.ticket
  const tracker = link?.tracker ?? c.tracker,
    tracked = !!tracker || (!c.key.includes(':') && Object.values(peekLists().tickets).some((l) => !l.unset)) // no tracker set up: nothing to read
  const origin = c.projects.flatMap((g) => g.on)[0]?.p.approvedOrigin ?? undefined
  const [v, err, reload] = useLoad(
    () => (tracked ? client.tickets.view(c.key, origin, false, tracker) : Promise.resolve(null)),
    [c.key, origin, tracker, tracked],
  )
  const lists = useFactoryLists(client, up, lab('factory'))
  const [more, setMore] = useState(false)
  const [editing, setEditing] = useState(false)
  const asks = useAsk<ReturnType<typeof dropAsk>>(() => i && `${i.key}/${placeOf(i)}`) // a Drop, asked first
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
        && !el?.closest?.('.menu, .modal')
      )
        (e.preventDefault(), setEditing(true))
    }
    document.addEventListener('keydown', on)
    return () => document.removeEventListener('keydown', on)
  }, [v, editing])
  const act = (p: Promise<unknown>) =>
    void p.then(
      () => up.forEach((h) => void readFactory(client.call, h).catch(() => {})),
      (e) => notify(e),
    )

  // a key's item, its subtasks' too: in one of the card's projects first (itemOf)
  const onLine = (key: string) =>
    itemOf(
      Object.entries(lists).map(([h, r]) => ({ h, r })),
      { ...c, key },
    )
  const f = onLine(c.key),
    i = f?.i,
    host = f?.h ?? '',
    via = host || cardHost(c) // the host its links go through
  // the project's kinds: its line's settings on a connected host, else the built-in ones
  const kinds = kindsFor(
    c.projects
      .flatMap((g) => g.on)
      .map(({ h, p }) => lists[h.name]?.projects[p.id]?.config)
      .find(Boolean),
  )
  const chatOf = (id: string | undefined) => state.hosts.find((h) => h.name === host)?.sessions.find((s) => s.id === id)
  const log = f?.log ?? []
  const pips = pagePips(i, c.ticket ?? v?.ticket)
  const crits = critsOf(v?.body ?? i?.prompt ?? '', i?.verdict, i?.amended),
    passed = crits.filter((x) => x.mark === 'pass').length
  const reviews = useReviews(client, host, i, hasPr(i, log))?.v
  const bl = blockersOf(v ?? undefined, i),
    rail = railOf(c, i, log, reviews ?? []),
    need = i && shownNeed(i),
    foreman = need ? foremanOf(i!) : null,
    asking = asks.live()
  const checks = checklistOf(v?.body ?? ''),
    review = c.prs.find((p) => p.review)?.review
  const reviewer = i && chatOf(reviewerOf(i)?.session)
  const firstChat = c.workspaces.flatMap((w) => w.sessions.map((s) => ({ w, s })))[0]
  const chip2 = (x: Ticket) => (
    <button
      key={x.key}
      className="chip"
      data-link={x.key}
      onClick={() => openKey(x.key, x.url)}
    >
      <b className="mono">{x.key}</b>
      <span className="muted trunc">{x.title}</span>
    </button>
  )
  const chats = (w: WorkWs) =>
    w.sessions.map((s) => (
      <button
        key={s.id}
        className="btn ghost chat-row"
        onClick={() => openChat(w.host.name, s)}
      >
        <MarkGlyph
          m={chatMark(w.host.name, s)}
          released={s.status === 'released'}
          ask={askOf(s)}
        />
        <span className="name trunc">{s.title || s.id}</span>
        <span className="muted">
          {agentName(s.agent)} · {t(`status.${s.status}`)}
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
        {t('pr.openOnGh', { forge: forgeName(p) })}{' '}
        <Icon
          name="arrowUpRight"
          size={12}
        />
      </button>
    </div>
  )
  const detail = (s: Station): string => {
    if (s.folded) return s.folded.map((x) => `${x.mark === 'x' ? '✕' : '✓'} ${stationWord(x)}`).join(' · ')
    if (s.kind === 'run' && s.item)
      return [
        s.ws && s.ws.sessions.find((x) => x.id === builderOf(s.item!)?.session)?.agent,
        spent(s.item.turns, s.item.costUsd),
      ]
        .filter(Boolean)
        .join(' · ')
    if (s.round) return roundLine(s.round)
    if (s.kind === 'review' && s.verdict)
      return t('page.verdict', { k: s.verdict.criteria.filter((x) => x.pass).length, n: s.verdict.criteria.length })
    if (s.review) return `${t(`lane.verdict.${s.review.verdict}`)} · ${reviewLine(s.review)}`
    if (s.kind === 'prReview' && s.pr?.review) return t(`pr.review.${s.pr.review}`)
    if (s.kind === 'merge' && s.reason && /^[0-9a-f]{40}$/.test(s.reason)) return s.reason.slice(0, 12)
    if (s.kind === 'ws') return s.ws!.host.name
    if (s.mark === 'f') return ''
    return s.reason && !s.reason.startsWith('https://') ? s.reason : ''
  }
  const plan = (p: TodoItem[]) => {
    const d = todoCount(p).done,
      now = currentTodo(p)
    return (
      <>
        <div className="r">
          <span className="meta">{t('page.plan')}</span>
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
      <TicketScope
        origin={origin}
        of={{ key: c.key, tracker }}
      >
        <section
          className="work"
          aria-label={t('work.title')}
          data-item={c.key}
        >
          <header
            className="topbar"
            data-tauri-drag-region
          >
            <div className="hrow gap-2">
              <IconButton
                icon="arrowLeft"
                label={`${t('work.back')} (esc)`}
                onClick={() => setItem()}
              />
              <span className="muted">{t('work.title')}</span>›
              <b className="trunc">{c.ticket?.key ?? (c.key.includes(':') ? title : c.key)}</b>
            </div>
            <div className="hrow gap-2">
              {v && !editing && (
                <button
                  className="btn sm"
                  data-edit
                  onClick={() => setEditing(true)}
                >
                  {t('ticket.edit')} <kbd>E</kbd>
                </button>
              )}
              {(c.ticket ?? v?.ticket) && (
                <button
                  className="btn sm"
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
          </header>
          <div className="wi-scroll">
            <div className="wi-head">
              <div className="wi-key">
                {head}
                {i && <span className="fac-kind">{kindName(i.kind)}</span>}
                {classTag(i)}
                {chip}
                {v?.parent && (
                  <span>
                    {t('ticket.parent')}{' '}
                    <button
                      className="link mono"
                      onClick={() => openKey(v.parent!, v.parentUrl)}
                    >
                      {v.parent}
                    </button>
                  </span>
                )}
                {(c.ticket ?? v?.ticket) && (
                  <span>
                    {(c.ticket ?? v!.ticket).assignee ?? t('ticket.unassigned')} ·{' '}
                    {trackerLabel((c.ticket ?? v!.ticket).tracker)}
                  </span>
                )}
              </div>
              <h1>{v?.ticket.title ?? title}</h1>
              <div className="wi-sum">
                <Pips
                  ps={pips}
                  i={i}
                />
                {i && <StatePip state={placeOf(i)} />}
                {need && (
                  <button
                    className="link"
                    onClick={() => document.querySelector('.work .needs')?.scrollIntoView({ block: 'center' })}
                  >
                    <span className="badge line accent">{t('page.needsYou')}</span>
                  </button>
                )}
                {i?.review && <span>{roundLine(i.review)}</span>}
                {i && chatOf(builderOf(i)?.session) && (
                  <button
                    className="link"
                    onClick={() => openChat(host, chatOf(builderOf(i)?.session)!)}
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
            {bl.list.length > 0 && (
              <div
                className="blk"
                data-blockers
              >
                <span className="meta">{t('ticket.blockedBy')}</span>
                {bl.list.map((b) => (
                  <button
                    key={b.key}
                    className={`chip ${b.open ? 'err' : 'ok'}`}
                    data-blocker={b.key}
                    data-open={b.open}
                    onClick={() => openKey(b.key, b.ticket?.url)}
                  >
                    <b className="mono">{b.key}</b>
                    <span>
                      {b.open ? (b.ticket?.state ?? t('page.open')) : `✓ ${b.ticket?.state ?? t('page.done')}`}
                    </span>
                    {b.ticket && <span className="muted trunc">{b.ticket.title}</span>}
                  </button>
                ))}
                {bl.holds && (
                  <span className="muted">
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
            {i && (
              <TicketTalk
                key={`${host}/${i.project}/${i.key}`}
                client={client}
                host={host}
                i={i}
                need={need}
                sessions={state.hosts.find((h) => h.name === host)?.sessions ?? []}
                off={!up.includes(host)}
              >
                {need && (
                  <div
                    className="needs"
                    data-need={need.kind}
                  >
                    <span className="badge line accent">{t('page.needsYou')}</span>
                    <div className="w">
                      {need.kind === 'question' ? (
                        <LineQuestion
                          key={`${need.id}/${foreman?.note ?? ''}`}
                          draft={foreman?.note}
                          wait={need.id}
                          question={need.text}
                          options={need.options}
                          live
                          answer={(x) => {
                            const a = doAct(client.call, host, i, { do: 'answer', text: x })
                            act(a)
                            return a
                          }}
                        />
                      ) : need.kind === 'dispute' ? (
                        <Dispute
                          criterion={need.criterion}
                          text={need.text}
                          why={need.why}
                          evidence={need.evidence}
                          live
                          foot={(['dropCriterion', 'keep'] as const).map((x) => (
                            <button
                              key={x}
                              className={x === (foreman?.pick ?? 'keep') ? 'btn sm solid' : 'btn sm'}
                              onClick={() => act(doAct(client.call, host, i, { do: x }))}
                            >
                              {t(`factory.${x}`)}
                            </button>
                          ))}
                        />
                      ) : need.kind === 'step' ? (
                        <DocCard
                          head={need.question || t('page.need.step')}
                          doc={i.result}
                          foot={need.outcomes.toReversed().map((x) => (
                            <button
                              key={x}
                              className={x === need.outcomes[0] ? 'btn sm solid' : 'btn sm'}
                              onClick={() => act(doAct(client.call, host, i, { do: 'choose', outcome: x }))}
                            >
                              {outcomeText(x)}
                            </button>
                          ))}
                        />
                      ) : (
                        <AskCard
                          head={t(`page.need.${need.kind}`)}
                          foot={
                            <>
                              {need.kind === 'hold'
                                && !foreman?.act
                                && resolveActs(i).map((x) => {
                                  if (x === 'amend')
                                    return (
                                      <AmendAct
                                        key={`${x}/${need.id}`}
                                        i={i}
                                        send={(a) => act(doAct(client.call, host, i, a))}
                                      />
                                    )
                                  const go = () => act(doAct(client.call, host, i, { do: x }))
                                  return (
                                    <button
                                      key={x}
                                      className={
                                        x === 'drop' ? 'btn danger sm' : x === mainAct(i) ? 'btn sm solid' : 'btn sm'
                                      }
                                      onClick={() => (x === 'drop' ? asks.ask(dropAsk(i.key, go)) : go())}
                                    >
                                      {resolveLabel(i, x)}
                                    </button>
                                  )
                                })}
                              {(need.kind === 'go' || need.kind === 'merge') && (
                                <NeedActs
                                  key={need.id}
                                  i={i}
                                  n={need}
                                  act={(x) => act(doAct(client.call, host, i, x))}
                                  ask={asks.ask}
                                />
                              )}
                              {asking && (
                                <ConfirmDialog
                                  text={asking.text}
                                  label={asking.label}
                                  act={asking.act}
                                  close={asks.close}
                                />
                              )}
                              {(need.kind === 'approval' || need.kind === 'watch') && chatOf(builderOf(i)?.session) && (
                                <button
                                  className="btn sm solid"
                                  onClick={() => openChat(host, chatOf(builderOf(i)?.session)!)}
                                >
                                  {t('work.openChat')}
                                </button>
                              )}
                            </>
                          }
                        >
                          {need.kind === 'approval' ? (
                            <span>{need.questions[0]?.text}</span>
                          ) : need.kind === 'watch' ? (
                            <span>{need.note}</span>
                          ) : (need.kind === 'hold' || need.kind === 'merge') && need.why ? (
                            <span>{whyLine(need.why)}</span>
                          ) : need.kind === 'go' && i.why ? (
                            <span>{whyLine(i.why)}</span>
                          ) : null}
                        </AskCard>
                      )}
                      {foreman && (
                        <ForemanNeed
                          key={`${foreman.id}/${foreman.note ?? ''}`}
                          f={foreman}
                          i={i}
                          send={(x) => act(doAct(client.call, host, i, x))}
                          resolve={(x) => {
                            const go = () => act(doAct(client.call, host, i, { do: x }))
                            return x === 'drop' ? asks.ask(dropAsk(i.key, go)) : go()
                          }}
                          ask={(text) => {
                            const a = askForeman(client.call, host, i, text)
                            act(a)
                            return a
                          }}
                        />
                      )}
                    </div>
                  </div>
                )}
              </TicketTalk>
            )}
            {/* no need of the item's own: the chat's (an approval, a question), the card its chat pins (factory/lane.tsx) */}
            {!need && firstChat?.w.host.connected && (
              <TicketNeed
                client={client}
                host={firstChat.w.host.name}
                s={firstChat.s}
              />
            )}
            <div className="wi-grid">
              <div className="sec wi-rail">
                <h4>{t('page.execution')}</h4>
                {!rail.length && <div className="muted">{t('work.noWorkspaces')}</div>}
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
                        <span className="muted">{detail(s)}</span>
                        {s.kind === 'run' && s.item && need && (
                          <span className="badge line accent">{t('page.needsYou')}</span>
                        )}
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
                            className="link"
                            onClick={() => setMore(!more)}
                          >
                            {t(more ? 'page.less' : 'page.more')}
                          </button>
                        )}
                      </>
                    ) : tracked ? (
                      <div className="muted">{t('common.loading')}</div>
                    ) : null}
                    {crits.length > 0 && (
                      <>
                        <h4>
                          {t('page.criteriaTitle')}
                          {i?.verdict && (
                            <span className="muted">
                              {' '}
                              · {t('page.verdictsFrom', { run: i.verdict.run, round: i.verdict.round })}
                            </span>
                          )}
                        </h4>
                        <ul className="crit-list">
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
                                  className="link"
                                  title={x.evidence}
                                  onClick={() => openChat(host, reviewer)}
                                >
                                  {t('page.evidence')}{' '}
                                  <Icon
                                    name="messageSquare"
                                    size={12}
                                  />
                                </button>
                              ) : (
                                <span className="muted">{x.mark === 'none' ? t('page.notYet') : ''}</span>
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
                            <span className="muted">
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
                              className="btn ghost sub"
                              data-sub={x.key}
                              onClick={() => openKey(x.key, x.url)}
                            >
                              <b className="mono">{x.key}</b>
                              <span className="t trunc">{x.title}</span>
                              <Pips
                                ps={pagePips(o, x)}
                                i={o}
                              />
                              {o ? <StatePip state={placeOf(o)} /> : <span className="badge">{x.state}</span>}
                            </button>
                          )
                        })}
                        {checks.length > 0 && (
                          <>
                            <div
                              className="sub"
                              data-checklist={`${checks.filter((x) => x.done).length}/${checks.length}`}
                            >
                              <span className="meta">{t('page.checklist')}</span>
                              <span className="grow" />
                              <span className="prog">
                                <i
                                  style={{ width: `${(100 * checks.filter((x) => x.done).length) / checks.length}%` }}
                                />
                              </span>
                              <span className="muted">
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
                          <div key={j}>
                            <b>{x.author}</b> <span className="muted">{when(Date.parse(x.createdAt))}</span>
                            <Markdown text={x.body} />
                          </div>
                        ))}
                      </details>
                    ) : null}
                    {v && (
                      <TicketActs
                        tracker={v.ticket.tracker}
                        client={client}
                        k={v.ticket.key}
                        origin={origin}
                        at={v.ticket.state}
                        done={reload}
                        open={openKey}
                      />
                    )}
                  </>
                )}
              </div>
            </div>
          </div>
        </section>
      </TicketScope>
    </LinkHost.Provider>
  )
}
