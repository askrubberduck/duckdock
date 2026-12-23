import { doAct } from '../../client/factory-act.ts'
import { readTalk } from '../../client/factory-reads.ts'
import { blockersOf, itemOf, shownNeed, resolveActs } from '../../client/lane.ts'
import type { LinkKind } from '../../client/links.ts'
import { notify } from '../../client/notices.ts'
import { labOn, peekLists } from '../../client/scope.ts'
import { state, key } from '../../client/store.ts'
import { linksOfView, type Rel } from '../../client/ticket-edit.ts'
import { TICKET_KEY, ticketIdIn } from '../../client/ticket-links.ts'
import { type Client } from '../../client/types.ts'
import { type Card, workCards } from '../../client/work.ts'
import { t } from '../../i18n/index.ts'
import {
  actsOf,
  builderOf,
  type FactoryAct,
  type FactoryItem,
  type Result,
  type FactoryReview,
  type ProjectId,
} from '../../protocol.ts'
import { otherRepo } from '../../tickets-shared.ts'
import { parseTicketId, type Tickets, type TicketView, onLineOf, type Ticket } from '../../tickets.ts'
import { askAnswer } from '../cards.tsx'
import { type Nav } from '../hooks/use-nav.ts'
import { type TicketOps } from '../hooks/use-tickets.ts'
import { hasActs, type LaneData, needActs, stepKeys } from '../lane.ts'
import { connectedHosts } from '../nav.ts'
import { askKey, askOpt, draftOf, needOpts, resolveOpts } from './lane-answer.ts'
import { sure, type SetPop, type Run, type Pop } from './pop.ts'
import { talkPop } from './talk.ts'

export type Lists = { h: string; r: Result<'factory.list'> }[]
export type Line = { host: string; project: ProjectId }
type LaneActions = Pick<TicketOps, 'showTicket' | 'toLine' | 'editTicket' | 'saveLinks' | 'roundsOf'> & {
  openLink: (u: string, kind: LinkKind, at?: string) => void
  tabTo: Nav['tabTo']
  setPop: SetPop
  call: Client['call']
  run: Run
  popRef: Nav['popRef']
  tickets: Tickets
}
// The key's Work card (work.ts), else a bare one; origin: the project's the key is read in.
export const cardOf = (k: string, origin: string | undefined) => {
  const id = ticketIdIn(k, origin),
    bare: Pick<Card, 'key' | 'repo' | 'workspaces' | 'prs' | 'projects' | 'costUsd'> = {
      ...parseTicketId(id),
      workspaces: [],
      prs: [],
      projects: [],
    }
  return workCards(state.hosts, peekLists().prs, peekLists().tickets).find((x) => x.id === id) ?? bare
}
// The page over these lists; relist: the same page over newer ones (as they are read again while it is open).
export function lanePop(
  {
    k,
    origin,
    start,
    up,
    v,
    lists,
    at,
    line,
    reviews = [],
  }: {
    k: string
    origin: string | undefined
    start: (() => unknown) | undefined
    up: Pop | undefined
    v: TicketView
    lists: Lists
    at: number
    line?: Line
    reviews?: FactoryReview[]
  },
  a: LaneActions,
): Pop {
  const { showTicket, toLine, editTicket, saveLinks, roundsOf, openLink, tabTo, setPop, call, run, popRef, tickets } = a
  const c = cardOf(k, origin)
  const f = itemOf(lists, k, c.projects, !!c.repo)
  const i = f?.i,
    host = f?.h ?? '',
    tHost = host || line?.host, // the ticket's host: its item's, else its line's
    again = () => showTicket(k, origin, start, line, { up }, v.ticket.tracker)
  const toLineKey = line && labOn('factory') && !onLineOf(i) ? () => run(toLine(line, k)) : undefined // free to go on (factory.enqueue's rule)
  const need = i && shownNeed(i)
  const lane: LaneData = {
    v,
    c,
    i,
    log: f?.log ?? [],
    reviews,
    kids: (key) => lists.flatMap((x) => x.r.items).find((y) => y.key === key),
    cost: c.costUsd ?? i?.costUsd,
  }
  const chat = i && state.hosts.find((h) => h.name === host)?.sessions.find((x) => x.id === builderOf(i)?.session)
  const blocker = blockersOf(v, i).list.find((b) => b.open)
  const go = (p: Promise<unknown>) => p.then(again)
  const send = (x: FactoryAct) => () => go(doAct(call, host, i!, x))
  const cx = { host, setPop, call, did: go, after: () => void setTimeout(again) }
  // h: its dialogue, over this page (up); relisted as the page is, and read again after a message
  const talk = async (now: FactoryItem, up: Pop | undefined): Promise<Pop> =>
    talkPop(
      { host, i: now, talk: await readTalk(call, host, now), up },
      {
        setPop,
        call,
        relist: (ls) => talk(itemOf(ls, k, c.projects, !!c.repo)?.i ?? now, up),
        again: () => run(talk(now, up).then(setPop)),
      },
    )
  const openTalk = async () => {
    const page = popRef.current ?? undefined,
      p = await talk(i!, page)
    if (popRef.current === (page ?? null)) setPop(p)
  }
  const answers: Record<string, () => unknown> = !need
    ? {}
    : {
        // the answer typed in a line; the page read again once it is in
        ...(need.kind === 'question' && {
          a: () =>
            setPop({
              k: 'rename',
              text: `${t('factory.question')} ${need.text.replace(/\s+/g, ' ')}${need.options ? ` ${need.options.map((o, k) => `${k + 1}. ${o.label}`).join(' · ')}` : ''}`,
              q: draftOf(i!),
              save: (text) =>
                text.trim()
                  ? doAct(call, host, i, { do: 'answer', text: askAnswer(text, need.options) }).then(
                      () => void setTimeout(again),
                    )
                  : Promise.resolve(),
            }),
        }),
        ...(need.kind === 'dispute' && {
          k: send({ do: 'keep' }),
          d: send({ do: 'dropCriterion' }),
          ...(actsOf(i, at).includes('stop') && {
            s: () => sure(setPop, t('factory.stopAsk', { key: i!.key }), send({ do: 'stop' })),
          }),
        }),
        ...(need.kind === 'step'
          && Object.fromEntries(stepKeys(need).map(([k, , outcome]) => [k, send({ do: 'choose', outcome })]))),
        ...(need.kind === 'report' && { n: send({ do: 'seen' }) }),
        ...(need.kind === 'hold' && resolveOpts(i!, resolveActs(i!), cx)),
        ...(askKey(i!) && { w: () => askOpt(i!, cx) }),
        ...(hasActs(need) && needOpts(i!, needActs(i!, need), cx)),
      }
  // The ticket's own acts (the app's TicketActs): m a comment, v a move to one of its tracker's statuses, t a new
  // ticket (title, description, epic: this one unless changed); the page read again after each.
  const tk = v.ticket.key,
    ask = (text: string, q: string, save: (x: string) => Promise<unknown>) => setPop({ k: 'rename', text, q, save })
  const acts: Record<string, () => unknown> = {
    m: () =>
      ask(t('tui.commentOn', { key: tk }), '', (x) =>
        x.trim()
          ? tickets
              .comment(tk, x, origin, false, undefined, v.ticket.tracker)
              .then(() => (notify(`✓ ${t('ticket.commented', { key: tk })}`), void setTimeout(again)))
          : Promise.resolve(),
      ),
    // every status the tracker offers, as a menu: type to filter, enter moves
    v: async () => {
      const page = popRef.current ?? undefined,
        sts = (await tickets.statuses(tk, origin, v.ticket.tracker)).filter((x) => x.name !== v.ticket.state)
      if (popRef.current !== (page ?? null)) return
      setPop({
        k: 'menu',
        kind: 'statuses',
        up: page,
        q: '',
        idx: 0,
        title: t('tui.moveTitle', { key: tk }),
        rows: sts.map((x) => ({
          left: x.name,
          right: t(`ticket.cat.${x.category}`),
          run: () =>
            run(
              tickets
                .moveTo(tk, x.id, origin, v.ticket.tracker)
                .then((r) => (notify(`✓ ${t('ticket.moved', { key: tk, state: r.state })}`), again())),
            ),
        })),
      })
    },
    // $VISUAL on a host (the item's, else the line's, else the first connected) on the ticket as one file
    e: () => editTicket(tHost || connectedHosts()[0], v, origin).then(again),
    // its links as a menu: enter on one removes it; the last two rows add one, asking for its key
    l: () => {
      const has = linksOfView(v),
        as = (r: Rel, ks: (l: string[]) => string[]) =>
          run(saveLinks(v, { ...has, [r]: ks(has[r]) }, origin).then(again))
      const addRow = (rel: 'blockedBy' | 'related', label: string) => ({
        left: label,
        right: '',
        run: () =>
          ask(
            t('tui.linkKeyAsk', { key: tk, rel: t(rel === 'blockedBy' ? 'ticket.blockedBy' : 'ticket.related') }),
            '',
            async (x) => {
              const k = x.trim().toUpperCase()
              if (!k) return
              if (!TICKET_KEY.test(k) || k === tk.toUpperCase()) return notify(t('ticket.badKey'), 'error')
              as(rel, (l) => [...l, k])
            },
          ),
      })
      const own = (xs: Ticket[] = []) => xs.filter((x) => !otherRepo(x.key)) // the others change on their site
      // that relation alone: another one to the same ticket stays (saveTicket)
      const row = (rel: Rel, label: string, x: Ticket) => ({
        left: `${label} ${x.key} ${x.title}`,
        right: t('tui.linkRemove'),
        run: () => as(rel, (l) => l.filter((k) => k !== x.key)),
      })
      setPop({
        k: 'menu',
        kind: 'statuses',
        q: '',
        idx: 0,
        title: t('tui.linksTitle', { key: tk }),
        rows: [
          ...own(v.blockedBy).map((x) => row('blockedBy', t('ticket.blockedBy'), x)),
          ...own(v.blocks).map((x) => row('blocks', t('ticket.blocks'), x)),
          ...own(v.related).map((x) => row('related', t('ticket.related'), x)),
          addRow('blockedBy', t('tui.linkAddBlocked')),
          addRow('related', t('tui.linkAddRelated')),
        ],
      })
    },
    t: () =>
      ask(t('tui.newTicketTitle'), '', (title) =>
        !title.trim()
          ? Promise.resolve()
          : (ask(
              t('tui.newTicketBody'),
              '',
              (body) => (
                ask(t('tui.newTicketParent'), tk, (parent) =>
                  tickets
                    .create(
                      [
                        {
                          ref: 'new',
                          title: title.trim(),
                          body,
                          ...(parent.trim() && { parent: parent.trim().toUpperCase() }),
                        },
                      ],
                      origin,
                    )
                    .then((r) => {
                      if (!r.created[0]) throw new Error(r.error ?? 'the ticket was not created')
                      notify(`✓ ${t('ticket.made', { key: r.created[0].key })}`)
                      void setTimeout(again)
                    }),
                ),
                Promise.resolve()
              ),
            ),
            Promise.resolve()),
      ),
  }
  return {
    k: 'choose',
    at,
    up,
    title: k,
    text: t('tui.ticketTitle', { key: k, state: v.ticket.state }),
    note: t('tui.ticketNote'),
    doc: '',
    lane,
    relist: async (ls: Lists) =>
      lanePop({ k, origin, start, up, v, lists: ls, at, line, reviews: await roundsOf(ls, k, origin) }, a), // its rounds read again, the run's as it is now
    hint: [
      `↑↓ ${t('factory.scroll')}`,
      i && `h ${t('talk.title')}`,
      `o ${t('tui.k.open')}`,
      `e ${t('tui.k.edit')}`,
      `m ${t('tui.k.comment')}`,
      `v ${t('tui.k.move')}`,
      `l ${t('tui.k.link')}`,
      `t ${t('tui.k.newTicket')}`,
      start && !answers.s && `s ${t('tui.ticketStart')}`, // a dispute's s Stop wins (the needs-you bar's)
      blocker && `b ${blocker.key}`,
      chat && !answers.c && `c ${t('work.openChat')}`,
      toLineKey && `f ${t('factory.toLine')}`,
    ]
      .filter(Boolean)
      .join(' · '),
    opts: {
      o: () => openLink(v.ticket.url, 'git', tHost || c.workspaces[0]?.host.name || 'local'), // never the open chat's
      ...acts,
      ...(i && { h: openTalk }),
      ...(start && { s: start }),
      ...(blocker && {
        b: () =>
          otherRepo(blocker.key)
            ? blocker.ticket && openLink(blocker.ticket.url, 'git', tHost || 'local')
            : showTicket(blocker.key, origin, undefined, line, undefined, v.ticket.tracker),
      }),
      ...(toLineKey && { f: toLineKey }),
      ...(chat && { c: () => tabTo(key(host, chat.id)) }),
      ...answers,
    },
  }
}
