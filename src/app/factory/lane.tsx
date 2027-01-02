/** @jsxImportSource react */
// The ticket lane in a chat (DD-41, client/tickets/lane.ts): the pin under the chat bar, the task card heading the feed, this
// run's event cards in it, the needs-you card with its answer, and the compact lane on the right panel's Ticket tab.
// factory.list of the chat's project is read while the chat shows a ticket (client/use-chat-lane.ts), and its run's review rounds once it has a PR; an answer goes
// to the same hostd call the Factory screen makes, so it clears there too.
import { Fragment, type ReactNode, useState } from 'react'

import { rowKey, TASK_KEY } from '../../client/chat/transcript.ts'
import { doAct, sendNoted } from '../../client/factory/act.ts'
import { adviceLine, foremanOf } from '../../client/factory/foreman.ts'
import type { ChatRef, KindLine } from '../../client/factory/kind-line.ts'
import {
  classTip,
  type Shown,
  type Pip,
  PIP_ROLE,
  pipsTitle,
  reviewLine,
  dropAsk,
  needText,
  roundLine,
  whyLine,
} from '../../client/factory/lane.ts'
import { readFactory } from '../../client/factory/reads.ts'
import { BLOCKED_GLYPH, CRITERION_LOOK, placeWord } from '../../client/look.ts'
import { notify } from '../../client/notices.ts'
import { useItemDrafts } from '../../client/scope.ts'
import {
  briefOf,
  type Card,
  type LaneData,
  opens,
  type Pin,
  type Task,
  taskScore,
  taskText,
} from '../../client/tickets/lane.ts'
import { fmtTime, fullTime } from '../../client/time.ts'
import { useChatLane } from '../../client/use-chat-lane.ts'
import { t } from '../../i18n/index.ts'
import {
  type FactoryAct,
  type FactoryItem,
  type FactoryReview,
  needOf,
  type Session,
  type SessionEvent,
  type SessionId,
  prNumber,
  placeOf,
} from '../../protocol.ts'
import { type Ticket } from '../../trackers/shared.ts'
import type { WsClient } from '../app-types.ts'
import { AskCard, DocCard, LineQuestion, roleClass, Verdict } from '../chat/cards.tsx'
import { Link } from '../chat/markdown.tsx'
import { Markdown, TicketText } from '../chat/markdown.tsx'
import { Row } from '../chat/rows.tsx'
import { useAsk } from '../hooks/use-ask.ts'
import { Chev } from '../ui/icons.tsx'
import { ConfirmDialog } from '../ui/ui.tsx'
import { answerActs } from './answer.tsx'
import { ItemVerdict } from './parts.tsx'

type Act = (a: FactoryAct, k?: string) => Promise<unknown> // k: the form whose note goes with it

// k: its item's drafts (host/project/key); subtasks: the tracker's children of the ticket; items: the project's line (factory.list), for its ticket links' cards
export type Lane = LaneData & { act: Act; k: string; subtasks: Ticket[]; items: FactoryItem[] }

// The chat's lane, or null when it belongs to no ticket.
export function useLane(
  client: WsClient,
  host: string,
  s: Session | undefined,
  opts: { origin?: string; tracker?: boolean },
): Lane | null {
  const { lane: d, view, fl } = useChatLane(client, client.tickets.view, host, s, opts)
  if (!d) return null
  // the call itself, re-read after it; refused, said and thrown on (the question's card keeps its text)
  const act: Act = (a, k) =>
    (k ? sendNoted(client.call, host, k, d.item!, a) : doAct(client.call, host, d.item!, a)).then(
      () => void readFactory(client.call, host, s?.workspace.projectId).catch(() => {}),
      (e: Error) => {
        notify(e)
        throw e
      },
    )
  return {
    ...d,
    act,
    k: `${host}/${d.item?.project}/${d.item?.key}`,
    subtasks: view?.children ?? [],
    items: fl?.items ?? [],
  }
}

// The pips of the item's steps (client/factory/lane.ts; i: none, a ticket off the line), the chat's pin, the Ticket tab and the Factory's queue alike.
export const Pips = ({ ps, i }: { ps: Pip[]; i?: FactoryItem }) => (
  <span
    className="pips"
    title={pipsTitle(i)}
    data-pips={ps.map((p) => p || '-').join('')}
  >
    {ps.map((p, n) => (
      <i
        key={n}
        className={p}
        data-role={PIP_ROLE[p]}
      />
    ))}
  </span>
)

// the needs-you answer in the feed, or the builder's own question card
const focusAnswer = () => {
  const el = document.querySelector<HTMLElement>(
    '.lane-need input, .lane-need button, .q-card textarea, .q-card input, .q-card button',
  )
  el?.scrollIntoView({ block: 'nearest' })
  el?.focus()
}

// A line chat's kind line (client/factory/kind-line.ts) in its pin's place, with the pin's needs-you; a human chat's checkers
// above its pin. open: a named chat's link (a gone one plain text); mine, ticket: as LanePin's.
export function KindPin({
  line,
  open,
  mine,
  ticket,
  restart,
}: {
  line: KindLine
  restart: () => void // hostd, asked first
  open: (id: SessionId) => void
  mine: boolean
  ticket: () => void
}) {
  const chat = (c: ChatRef) =>
    c.gone ? (
      <span key={c.id}>{c.name}</span>
    ) : (
      <button
        key={c.id}
        className="link"
        onClick={() => open(c.id)}
      >
        {c.name}
      </button>
    )
  return (
    <div
      className="lane-pin kind-pin"
      data-kind={line.glyph}
    >
      {line.glyph && (
        <b>
          {line.glyph} {line.label}
        </b>
      )}
      {line.ticket && <TicketText s={line.ticket} />}
      {line.round && <span>· {line.round}</span>}
      {line.of && (
        <span>
          {t('kind.checks')} {chat(line.of)}
        </span>
      )}
      {line.state && <span className={`badge fac-state ${roleClass(line.state.role)}`}>{line.state.text}</span>}
      <span className="grow" />
      {line.need && (
        <PinNeed
          need={line.need}
          mine={mine}
          open={ticket}
        />
      )}
      {line.stale && (
        <>
          <span className="need stale trunc">{t('lane.stale')}</span>
          <button
            className="btn sm solid"
            onClick={restart}
          >
            {t('confirm.restartBtn')}
          </button>
        </>
      )}
      {!!line.by.length && (
        <span className="muted">
          {t('check.by')}{' '}
          {line.by.map((c, n) => (
            <Fragment key={c.id}>
              {n > 0 && ' · '}
              {chat(c)}
            </Fragment>
          ))}
        </span>
      )}
    </div>
  )
}

// mine: the chat runs the item, its feed holds the answer; another chat on the ticket's branch answers on the Ticket tab.
export function LanePin({ pin, open, mine, heading }: { heading?: string; pin: Pin; open: () => void; mine: boolean }) {
  return (
    // the whole row opens for a pointer; its button (whose click bubbles here) for the keyboard, Answer beside it
    <div
      className="lane-pin"
      title={t('lane.pinTip')}
      onClick={open}
      data-ticket={pin.key}
    >
      <button
        type="button"
        className="pin-open"
      >
        <b className="mono">{pin.key}</b>
        <span className={pin.title === heading ? 'tt trunc repeated-title' : 'tt trunc'}>{pin.title}</span>
        {pin.pips && <Pips ps={pin.pips} />}
        {pin.criteria && <span className="muted">{t('lane.criteria', pin.criteria)}</span>}
        {pin.blockers.map((b) => (
          <span
            key={b}
            className="badge line err"
          >
            {BLOCKED_GLYPH} {b}
          </span>
        ))}
      </button>
      <span className="grow" />
      {pin.need && (
        <PinNeed
          need={pin.need}
          mine={mine}
          open={open}
        />
      )}
    </div>
  )
}
// The pin's needs-you and its Answer: in this chat's feed (mine), else on the Ticket tab (open).
const PinNeed = ({ need, mine, open }: { need: Shown; mine: boolean; open: () => void }) => (
  <>
    <span className="need trunc">{t('lane.needs', { what: needText(need) })}</span>
    {need.kind !== 'watch' && need.kind !== 'push' && (
      <button
        className="btn sm solid"
        onClick={(e) => (e.stopPropagation(), mine ? focusAnswer() : (open(), setTimeout(focusAnswer)))}
      >
        {t('lane.answer')}
      </button>
    )}
  </>
)

// A criterion's mark (look.ts CRITERION_LOOK); none yet: CRITERION_LOOK.none.
const Mark = ({ pass }: { pass?: boolean }) => {
  const m = CRITERION_LOOK[pass === undefined ? 'none' : pass ? 'pass' : 'fail']
  return <span className={m.role}>{m.glyph}</span>
}

// The chat's ticket: one line, its text and criteria on a click.
export function TaskCard({ task, item }: { task: Task; item?: FactoryItem }) {
  const score = taskScore(task),
    text = taskText(task)
  return (
    <Row
      at={TASK_KEY}
      line="fold-line"
      head={
        <>
          <Chev />
          <b className="mono">{task.key}</b>
          <span className="name trunc">{task.title}</span>
          {score && <span>· {score}</span>}
        </>
      }
    >
      <div className="group-body">
        <span
          className="xs muted"
          title={fullTime(task.read)}
        >
          {t('lane.read', { at: fmtTime(task.read) })}
        </span>
        {text && <Markdown text={text} />}
        {score && (
          <ul className="crit-list">
            {task.criteria.map((c) => (
              <li
                key={c.text}
                className="crit"
                data-pass={c.pass}
              >
                <Mark pass={c.pass} />
                <span>{c.text}</span>
              </li>
            ))}
          </ul>
        )}
        {task.left.length > 0 && item && (
          <div className="muted">{t('lane.left', { run: item.run - 1, what: task.left.join('; ') })}</div>
        )}
      </div>
    </Row>
  )
}

const head = (c: Card): [string, string, ReactNode] => {
  switch (c.k) {
    case 'check':
      return ['no', '✕', t('lane.card.check')]
    case 'reviewers':
      return [
        c.pass ? 'ok' : 'no',
        c.pass ? '✓' : '✕',
        <>
          {t('lane.card.reviewers')}
          {c.v && (
            <span className="muted">
              {' '}
              · {t('lane.criteria', { pass: c.v.criteria.filter((x) => x.pass).length, n: c.v.criteria.length })}
              {c.v.sha ? ` · ${c.v.sha.slice(0, 7)}` : ''}
            </span>
          )}
        </>,
      ]
    case 'parked':
      return ['mid', '!', c.paths ? t('lane.need.paths', { paths: c.paths }) : t('lane.card.parked')]
    case 'pr':
      return ['mid', '⇡', t('lane.card.pr')]
    case 'merged':
      return [
        'ok',
        '✓',
        <>
          {t('lane.card.merged')}
          {c.sha && <span className="muted mono"> · {c.sha.slice(0, 7)}</span>}
        </>,
      ]
    case 'closed':
      return ['no', '✕', t('lane.card.closed')]
    case 'reviewing':
      return ['mid', '◐', `${t('lane.card.reviewers')} ${roundLine(c)}`]
    case 'review':
      return [
        c.r.verdict === 'approve' ? 'ok' : c.r.verdict === 'changes' ? 'no' : 'mid',
        `r${c.r.round}`,
        <>
          {t('lane.card.review', { round: c.r.round })}
          <span className="muted"> · {reviewLine(c.r)}</span>
        </>,
      ]
    default:
      return ['ok', '✓', t(`lane.card.${c.k as 'delivered' | 'accepted'}`)]
  }
}
const prNum = (url: string) => {
  const n = prNumber(url)
  return n ? `#${n}` : url
}
// A finding's status as a kit badge: open outlined, fixed in ok, declined muted
const FIND_BADGE: Record<FactoryReview['findings'][number]['status'], string> = {
  open: 'badge line',
  fixed: 'badge ok',
  declined: 'badge',
}
// A round's findings, each at path:line with fixed/open/declined, and the reviewer's conversation on GitHub.
export const Findings = ({ r, host }: { r: FactoryReview; host?: string }) => (
  <>
    {r.findings.map((f, n) => (
      <div
        key={n}
        className="find"
        data-status={f.status}
      >
        <span className={FIND_BADGE[f.status]}>{t(`lane.find.${f.status}`)}</span>
        <span className="what">{f.text}</span>
        <span className="loc mono">
          {f.path}
          {f.line !== null ? `:${f.line}` : ''}
        </span>
      </div>
    ))}
    {r.url && (
      <Link
        href={r.url}
        kind="git"
        host={host}
      >
        {t('lane.review.chat')}
      </Link>
    )}
  </>
)
// One line; only a failed check or a park opens by itself (client/tickets/lane.ts opens), a review a click away.
export function EventCard({ c }: { c: Card }) {
  const [open, setOpen] = useState(opens(c))
  const [cls, ic, what] = head(c)
  const body =
    c.k === 'reviewers' ? (
      c.v ? (
        <Verdict
          criteria={c.v.criteria}
          notes={c.v.notes}
          open
        />
      ) : (
        c.why
      )
    ) : c.k === 'check' || c.k === 'parked' ? (
      <pre>{c.why}</pre>
    ) : c.k === 'review' ? (
      <Findings r={c.r} />
    ) : null
  return (
    <div
      className="card flush ecard"
      data-card={c.k}
    >
      <button
        className="row list-row"
        aria-expanded={body ? open : undefined}
        onClick={() => body && setOpen(!open)}
      >
        <span className={`ic ${cls}`}>{ic}</span>
        <b>{what}</b>
        <span className="grow" />
        {c.k === 'review' && (
          <span className={c.r.verdict === 'approve' ? 'badge ok' : c.r.verdict === 'changes' ? 'badge err' : 'badge'}>
            {t(`lane.verdict.${c.r.verdict}`)}
          </span>
        )}
        {(c.k === 'merged' || c.k === 'closed') && c.url && (
          <Link
            href={c.url}
            kind="git"
            className="no-ext"
            stop
          >
            {prNum(c.url)}
          </Link>
        )}
        {c.k === 'pr' && c.url && (
          <Link
            href={c.url}
            kind="git"
            className="no-ext"
            stop
          >
            {c.url.replace(/^https:\/\/github\.com\//, '')}
          </Link>
        )}
        {Number.isFinite(c.ts) && ( // the round under way has no time of its own
          <span
            className="muted"
            title={fullTime(c.ts)}
          >
            {fmtTime(c.ts)}
          </span>
        )}
      </button>
      {open && body && <div className="eb">{body}</div>}
    </div>
  )
}

// The needs-you card: the item's answer, as on the Factory screen's Needs you and with its cards (chat/cards.tsx): the
// question's, else the asking card with the document or the park's why. compact (the Ticket tab): the
// question's card too, else the asking card alone, its head and answer.
export function NeedCard({ lane, compact }: { lane: Lane; compact?: boolean }) {
  const drafts = useItemDrafts(),
    [busy, setBusy] = useState(false),
    asks = useAsk<ReturnType<typeof dropAsk>>(() => lane.item && `${lane.item.key}/${placeOf(lane.item)}`) // its Drop, asked first
  const i = lane.item,
    n = lane.pin.need
  if (!i || !n || n.kind === 'approval' || n.kind === 'watch') return null // approval: the chat's own question card answers it
  const f = needOf(i) === n ? foremanOf(i) : null, // a To PR under way hides it
    asking = asks.live()
  // a button's: one call at a time, the others off meanwhile; its refusal is said already
  const send: Act = (a, k) => (
    setBusy(true),
    lane
      .act(a, k)
      .catch(() => {})
      .finally(() => setBusy(false))
  )
  const foot = (
    <>
      {answerActs({ i, k: lane.k, drafts, send, confirm: asks.ask, busy }, n)}
      {asking && (
        <ConfirmDialog
          text={asking.text}
          label={asking.label}
          act={asking.act}
          close={asks.close}
        />
      )}
    </>
  )
  return (
    <div
      className={`lane-need${compact ? ' compact' : ''}`}
      data-need={n.kind}
    >
      {n.kind === 'question' ? (
        <LineQuestion
          key={`${n.id}/${f?.note ?? ''}`}
          draft={f?.note}
          wait={n.id}
          question={n.text}
          options={n.options}
          live
          answer={(x) => lane.act({ do: 'answer', text: x })}
        />
      ) : n.kind === 'step' ? (
        <DocCard
          head={needText(n)}
          doc={compact ? undefined : i.result}
          foot={foot}
        />
      ) : (
        <AskCard
          head={needText(n)}
          foot={foot}
        >
          {(n.kind === 'merge' || n.kind === 'go') && <div>{whyLine(n.kind === 'merge' ? n.why : i.why)}</div>}
          {!compact && n.kind === 'hold' && n.why?.code === 'protected' && <div>{whyLine(n.why)}</div>}
          {!compact && n.kind === 'hold' && i.verdict && !i.verdict.pass && <ItemVerdict v={i.verdict} />}
        </AskCard>
      )}
      {f && <div className="muted">{adviceLine(f)}</div>}
    </div>
  )
}

// An item's class, its reasons in the tooltip.
export const classTag = (i?: FactoryItem) =>
  i?.class && (
    <span
      className="fac-kind"
      data-class={i.class}
      title={classTip(i)}
    >
      {i.class}
    </span>
  )

// The Ticket tab's compact lane: needs-you, blockers, the rail (each run of the key, this one marked), the page link.
export function LaneSide({ lane, page }: { lane: Lane; page?: () => void }) {
  const i = lane.item,
    runs = i
      ? [...new Set(lane.log.filter((l) => l.key === i.key && l.project === i.project).map((l) => l.run))].sort(
          (a, b) => a - b,
        )
      : []
  const last = (r: number) =>
    lane.log
      .filter((l) => l.key === i!.key && l.project === i!.project && l.run === r)
      .sort((a, b) => a.ts - b.ts)
      .at(-1)
  return (
    <div className="lane-side">
      <div className="hrow gap-2">
        <b className="mono">{lane.pin.key}</b>
        {i && <span className="fac-kind">{i.kind}</span>}
        {classTag(i)}
        {lane.pin.pips && (
          <Pips
            ps={lane.pin.pips}
            i={lane.item}
          />
        )}
      </div>
      {lane.pin.title && <h3>{lane.pin.title}</h3>}
      <NeedCard
        lane={lane}
        compact
      />
      {lane.pin.blockers.length > 0 && (
        <div className="hrow gap-2 flex-wrap">
          {lane.pin.blockers.map((b) => (
            <span
              key={b}
              className="badge line err"
            >
              {BLOCKED_GLYPH} {b}
            </span>
          ))}
        </div>
      )}
      {runs.length > 0 && (
        <ul className="rail">
          {runs.map((r) => {
            const l = last(r)!,
              cur = r === i!.run
            const li = (
              <li
                key={r}
                className={cur ? (needOf(i!) ? 'w' : 'c') : 'd'}
                data-run={r}
              >
                <b>{t('lane.run', { n: r })}</b>{' '}
                <span className="muted">
                  {placeWord(l.to)}
                  {cur && lane.mine ? ` · ${t('lane.thisChat')}` : ''}
                </span>
              </li>
            )
            // this run's review rounds under it
            return [
              li,
              ...(cur
                ? lane.cards.flatMap((c) =>
                    c.k === 'review'
                      ? [
                          <li
                            key={`r${r}-${c.r.round}`}
                            className={c.r.verdict === 'approve' ? 'd' : c.r.verdict === 'changes' ? 'x' : 'c'}
                            data-review={c.r.round}
                          >
                            <b>{t('lane.card.review', { round: c.r.round })}</b>{' '}
                            <span className="muted">
                              {t(`lane.verdict.${c.r.verdict}`)} · {reviewLine(c.r)}
                            </span>
                          </li>,
                        ]
                      : [],
                  )
                : []),
            ]
          })}
        </ul>
      )}
      {lane.subtasks.length > 0 && (
        <>
          <span className="muted">{t('lane.subtasks')}</span>
          <ul className="subs">
            {lane.subtasks.map((x) => (
              <li key={x.key}>
                <b className="mono">{x.key}</b> <span>{x.title}</span> <span className="muted">{x.state}</span>
              </li>
            ))}
          </ul>
        </>
      )}
      {page && (
        <button
          className="link"
          onClick={page}
        >
          {t('lane.page')}
        </button>
      )}
    </div>
  )
}

// The run's brief to the builder (its first message: hostd's instructions and the prompt), folded under the task card.
const Brief = ({ seq, text }: { seq: number; text: string }) => (
  <Row
    at={rowKey(seq)}
    line="fold-line"
    head={
      <>
        <Chev />
        {t('lane.brief')}
      </>
    }
  >
    <pre className="log">{text}</pre>
  </Row>
)

// The Chat's lane prop: the task card first, this run's cards by time, the needs-you card last (the chat running the
// item's only: the others on its branch have the pin), and a run's opening brief (the first user message carrying the
// prompt's first line) folded.
export function laneFeed(lane: Lane, events: SessionEvent[]) {
  const seq = briefOf(lane, events),
    u = events.find((e) => e.seq === seq)
  return {
    head: lane.task ? (
      <TaskCard
        task={lane.task}
        item={lane.item}
      />
    ) : undefined,
    cards: [
      ...lane.cards.map((c, n) => ({ ts: c.ts, key: `lane-${n}-${c.k}`, node: <EventCard c={c} /> })),
      // the builder's own chat answers its question in the question's card (chat/cards.tsx LineQuestion): no second one
      ...(!lane.mine || lane.pin.need?.kind === 'question'
        ? []
        : [
            {
              ts: Infinity,
              key: 'lane-need',
              node: (
                <NeedCard
                  key={lane.pin.need?.kind}
                  lane={lane}
                />
              ),
            },
          ]),
    ],
    ...(u?.type === 'user' && {
      brief: {
        seq: u.seq,
        node: (
          <Brief
            seq={u.seq}
            text={u.text}
          />
        ),
      },
    }),
  }
}

// The ticket page's needs-you banner (work/item.tsx): the same card, by one of the ticket's chats (its item by the key).
export function TicketNeed({ client, host, s }: { client: WsClient; host: string; s: Session }) {
  const lane = useLane(client, host, s, { tracker: false })
  return lane ? <NeedCard lane={lane} /> : null
}
