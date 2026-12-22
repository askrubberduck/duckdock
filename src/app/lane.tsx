/** @jsxImportSource react */
// The ticket lane in a chat (DD-41, client/ticket-lane.ts): the pin under the chat bar, the task card heading the feed, this
// run's event cards in it, the needs-you card with its answer, and the compact lane on the right panel's Ticket tab.
// factory.list of the chat's project is read while the chat shows a ticket (client/use-chat-lane.ts), and its run's review rounds once it has a PR; an answer goes
// to the same hostd call the Factory screen makes, so it clears there too.
import { Fragment, useEffect, type ReactNode, useState } from 'react'

import { doAct, type Ruling } from '../client/factory-act.ts'
import { readFactory } from '../client/factory-reads.ts'
import { adviceLine, foremanOf } from '../client/foreman.ts'
import type { ChatRef, KindLine } from '../client/kind-line.ts'
import {
  classTip,
  type Shown,
  type Pip,
  PIP_ROLE,
  pipsTitle,
  reviewLine,
  askText,
  dropAsk,
  suggestionOf,
  resolveActs,
  resolveLabel,
  gateVerdicts,
  needText,
  defectText,
  short,
  roundLine,
  whyLine,
  outcomeText,
} from '../client/lane.ts'
import { BLOCKED_GLYPH, CRITERION_LOOK, fmtTime, fullTime, placeWord } from '../client/look.ts'
import { notify } from '../client/notices.ts'
import { briefOf, type Card, type LaneData, opens, type Pin, type Task } from '../client/ticket-lane.ts'
import { useChatLane } from '../client/use-chat-lane.ts'
import { t } from '../i18n/index.ts'
import {
  type FactoryAct,
  type FactoryDecision,
  type FactoryItem,
  type FactoryReview,
  needOf,
  type Session,
  type SessionEvent,
  type SessionId,
  type WaitOf,
  prNumber,
  placeOf,
} from '../protocol.ts'
import { type Ticket } from '../tickets-shared.ts'
import type { WsClient } from './app-types.ts'
import { AskCard, Dispute, DocCard, LineQuestion, roleClass, Verdict } from './chat-cards.tsx'
import { AmendAct } from './factory-foreman.tsx'
import { rulingBody } from './factory-needs.tsx'
import { ItemVerdict } from './factory-parts.tsx'
import { useAsk } from './hooks/use-ask.ts'
import { Link } from './markdown.tsx'
import { Markdown, TicketText } from './markdown.tsx'
import { Icon } from './ui/icons.tsx'
import { ConfirmDialog, Fold } from './ui/ui.tsx'

type Act = (a: FactoryAct | Ruling) => Promise<unknown>

// subtasks: the tracker's children of the ticket; items: the project's line (factory.list), for its ticket links' cards
export type Lane = LaneData & { act: Act; subtasks: Ticket[]; items: FactoryItem[] }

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
  const act: Act = (a) =>
    doAct(client.call, host, d.item!, a).then(
      () => void readFactory(client.call, host, s?.workspace.projectId).catch(() => {}),
      (e: Error) => {
        notify(e)
        throw e
      },
    )
  return { ...d, act, subtasks: view?.children ?? [], items: fl?.items ?? [] }
}

// The pips of the item's steps (lane.ts; i: none, a ticket off the line), the chat's pin, the Ticket tab and the Factory's queue alike.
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

// A line chat's kind line (client/kind-line.ts) in its pin's place, with the pin's needs-you; a human chat's checkers
// above its pin. open: a named chat's link (a gone one plain text); mine, ticket: as LanePin's.
export function KindPin({
  line,
  open,
  mine,
  ticket,
}: {
  line: KindLine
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
          {t(`kind.${line.of.how}`)} {chat(line.of)}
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

export function TaskCard({ task, item, heading }: { heading?: string; task: Task; item?: FactoryItem }) {
  return (
    <div
      className="card flush ecard tick"
      data-task={task.key}
    >
      <div className="eh">
        <span className="ic">#</span>
        <b>{t('lane.task')}</b>
        <span
          className="muted"
          title={fullTime(task.read)}
        >
          {t('lane.read', { key: task.key, at: fmtTime(task.read) })}
        </span>
      </div>
      <div className="eb">
        {task.title !== heading && <h3>{task.title}</h3>}
        {task.body && (
          <Fold>
            <Markdown text={task.body} />
          </Fold>
        )}
        {task.criteria.length > 0 && (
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
    </div>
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
// One line; only a failed check or a park opens by itself (ticket-lane.ts opens), a review a click away.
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
        className="btn eh ghost"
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

// The buttons of a need that the Factory screen has a form of its own for: the gate's verdicts, a decision's confirm, the
// merge's accept, a late defect's ruling. A write batch goes on only there, where its rows show. ask: a kill, asked first.
export function NeedActs({
  i,
  n,
  act,
  ask,
  busy,
}: {
  i: FactoryItem
  n: WaitOf<'go' | 'ruling' | 'merge' | 'defect'>
  act: (a: FactoryAct | Ruling) => unknown
  ask: (a: ReturnType<typeof dropAsk>) => void
  busy?: boolean
}) {
  const f = foremanOf(i),
    draft = f?.pick === 'clarify' ? f.note : undefined,
    [typed, setNote] = useState<string | null>(null), // null: not touched, the foreman's draft stands
    note = typed ?? draft ?? ''
  const btn = (key: string, label: string, f: () => unknown, cls = 'btn sm') => (
    <button
      key={key}
      disabled={busy}
      className={cls}
      onClick={f}
    >
      {label}
    </button>
  )
  if (n.kind === 'merge')
    return btn('sign', t('factory.accept.sha', { sha: short(n.id) }), () => act({ do: 'sign' }), 'btn sm solid')
  if (n.kind === 'defect')
    return (
      <>
        {btn('defect', t('factory.defect'), () => act({ do: 'defect' }), 'btn sm solid')}
        {btn('notDefect', t('factory.notDefect'), () => act({ do: 'notDefect' }))}
      </>
    )
  if (n.kind === 'ruling') {
    const rule = (ok: boolean) => () => act({ do: 'confirm', decision: (n as WaitOf<'ruling'>).decision, ok })
    return (
      <>
        {btn('yes', t('factory.confirm'), rule(true), 'btn sm solid')}
        {btn('no', t('factory.rejectDecision'), rule(false))}
      </>
    )
  }
  const main = f?.pick ?? 'go',
    Field = draft ? 'textarea' : 'input',
    // an untouched draft goes with the act that it is for alone
    noted = (v: string) => ((v === 'clarify' ? note : (typed ?? '')).trim() ? { note } : {})
  return (
    <>
      <Field
        className="input"
        aria-label={t('factory.note')}
        placeholder={t('factory.note')}
        value={note}
        onChange={(e: { target: { value: string } }) => setNote(e.target.value)}
      />
      {!i.writes
        && btn(
          'go',
          t('factory.enqueue'),
          () => act({ do: 'go', ...noted('go') }),
          main === 'go' ? 'btn sm solid' : 'btn sm',
        )}
      {gateVerdicts(i).map((v) => {
        const go = () => act({ do: v, ...noted(v) })
        return v === 'kill'
          ? btn(
              v,
              t('factory.kill'),
              () => ask({ text: t('factory.killAsk', { key: i.key }), label: t('factory.kill'), act: go }),
              'btn danger sm',
            )
          : btn(v, t(`factory.${v}`), go, v === main ? 'btn sm solid' : 'btn sm')
      })}
    </>
  )
}

// What a product suggests for the question or the dispute above it (lane.ts suggestionOf), with its Confirm and No.
export function Suggestion({
  i,
  d,
  act,
}: {
  i: FactoryItem
  d?: FactoryDecision
  act: (a: Ruling) => Promise<unknown>
}) {
  const [busy, setBusy] = useState(false) // one call at a time
  const s = suggestionOf(i, d)
  return (
    s && (
      <AskCard
        head={askText(s.d)}
        foot={
          <NeedActs
            key={s.wait.id}
            i={i}
            n={s.wait}
            act={(a) =>
              a.do === 'confirm'
              && (setBusy(true),
              act(a)
                .catch(() => {}) // said by the caller
                .finally(() => setBusy(false)))
            }
            ask={() => {}}
            busy={busy}
          />
        }
      >
        {rulingBody(s.d)}
      </AskCard>
    )
  )
}

// The needs-you card: the item's answer, as on the Factory screen's Needs you and with its cards (chat-cards.tsx): the
// question's, the dispute's, else the asking card with the document or the park's why. compact (the Ticket tab): the
// question's card too, else the asking card alone, its head and answer.
export function NeedCard({ lane, compact }: { lane: Lane; compact?: boolean }) {
  const [typed, setText] = useState<string | null>(null), // null: not touched, the foreman's draft stands
    [busy, setBusy] = useState(false),
    asks = useAsk<ReturnType<typeof dropAsk>>(() => lane.item && `${lane.item.key}/${placeOf(lane.item)}`) // its Drop, asked first
  const i = lane.item,
    n = lane.pin.need
  // what was typed for one wait is no answer to the next
  useEffect(() => setText(null), [n?.kind, n?.id])
  if (!i || !n || n.kind === 'approval' || n.kind === 'watch') return null // approval: the chat's own question card answers it
  const f = needOf(i) === n ? foremanOf(i) : null, // a To PR under way hides it
    text = typed ?? f?.note ?? ''
  const note: { note?: string } = text.trim() ? { note: text } : {},
    acts = resolveActs(i),
    asking = asks.live()
  // a button's: one call at a time, the others off meanwhile; its refusal is said already
  const fire: Act = (a) => (
    setBusy(true),
    lane
      .act(a)
      .catch(() => {})
      .finally(() => setBusy(false))
  )
  const Field = f?.note ? 'textarea' : 'input' // a draft is read before it goes: whole
  const field = (label: string) => (
    <Field
      className="input"
      aria-label={label}
      placeholder={label}
      value={text}
      onChange={(e: { target: { value: string } }) => setText(e.target.value)}
    />
  )
  const foot = (
    <>
      {n.kind === 'hold'
        && acts.map((x) => {
          if (x === 'amend')
            return (
              <AmendAct
                key={`${x}/${n.id}`}
                i={i}
                send={fire}
              />
            )
          const primary = f?.act
            ? x === f.act
            : x === 'already'
              || x === 'rerun'
              || x === 'rework'
              || (x === 'toPr' && !acts.includes('rework'))
              || (x === 'requeue' && i.kind !== 'code' && !acts.includes('rework'))
          return (
            <Fragment key={x}>
              {x === 'rework' && field(t('factory.reworkNote'))}
              <button
                disabled={busy}
                className={x === 'drop' ? 'btn danger sm' : primary ? 'btn sm solid' : 'btn sm'}
                onClick={() => {
                  const go = () => fire({ do: x, ...(x === 'rework' && note) })
                  if (x === 'drop') asks.ask(dropAsk(i.key, go))
                  else void go()
                }}
              >
                {resolveLabel(i, x)}
              </button>
            </Fragment>
          )
        })}
      {(n.kind === 'go' || n.kind === 'ruling' || n.kind === 'merge' || n.kind === 'defect') && (
        <NeedActs
          key={n.id}
          i={i}
          n={n}
          act={fire}
          ask={asks.ask}
          busy={busy}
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
      {n.kind === 'dispute' && (
        <>
          {field(t('factory.disputeNote'))}
          <button
            disabled={busy}
            className={f?.pick === 'dropCriterion' ? 'btn sm' : 'btn sm solid'}
            onClick={() => fire({ do: 'keep', ...note })}
          >
            {t('factory.keep')}
          </button>
          <button
            disabled={busy}
            className={f?.pick === 'dropCriterion' ? 'btn sm solid' : 'btn sm'}
            onClick={() => fire({ do: 'dropCriterion', ...note })}
          >
            {t('factory.dropCriterion')}
          </button>
        </>
      )}
      {n.kind === 'step' && (
        <>
          {field(t('factory.rejectNote'))}
          {n.outcomes.map((outcome, k) => (
            <button
              key={outcome}
              disabled={busy}
              className={k ? 'btn sm' : 'btn sm solid'}
              onClick={() => fire({ do: 'choose', outcome, ...note })}
            >
              {outcomeText(outcome)}
            </button>
          ))}
        </>
      )}
      {n.kind === 'report' && (
        <button
          disabled={busy}
          className="btn sm solid"
          onClick={() => fire({ do: 'seen' })}
        >
          {t('factory.seen')}
        </button>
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
          to="human"
          wait={n.id}
          question={n.text}
          options={n.options}
          unanswered={n.unanswered}
          live
          answer={(x) => lane.act({ do: 'answer', text: x })}
        />
      ) : !compact && n.kind === 'dispute' ? (
        <Dispute
          criterion={n.criterion}
          text={n.text}
          why={n.why}
          evidence={n.evidence}
          live
          foot={foot}
        />
      ) : n.kind === 'step' || n.kind === 'report' ? (
        <DocCard
          head={needText(n)}
          doc={compact ? undefined : i.result}
          foot={foot}
        />
      ) : (
        <AskCard
          head={(n.kind === 'ruling' && lane.ruling?.matter) || needText(n)}
          foot={foot}
        >
          {n.kind === 'ruling' && lane.ruling && rulingBody(lane.ruling)}
          {n.kind === 'defect' && <div>{defectText(n)}</div>}
          {(n.kind === 'merge' || n.kind === 'go') && <div>{whyLine(n.kind === 'merge' ? n.why : i.why)}</div>}
          {!compact && n.kind === 'hold' && n.why?.code === 'protected' && <div>{whyLine(n.why)}</div>}
          {!compact && n.kind === 'hold' && i.verdict && !i.verdict.pass && <ItemVerdict v={i.verdict} />}
        </AskCard>
      )}
      {f && <div className="muted">{adviceLine(f)}</div>}
      <Suggestion
        i={i}
        d={lane.ruling}
        act={lane.act}
      />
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
function Brief({ text }: { text: string }) {
  const [open, setOpen] = useState(false)
  return (
    <div className="lane-brief">
      <button
        className="link"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <Icon
          name={open ? 'chevronDown' : 'chevronRight'}
          size={12}
        />
        {t('lane.brief')}
      </button>
      {open && <pre>{text}</pre>}
    </div>
  )
}

// The Chat's lane prop: the task card first, this run's cards by time, the needs-you card last (the chat running the
// item's only: the others on its branch have the pin), and a run's opening brief (the first user message carrying the
// prompt's first line) folded.
export function laneFeed(lane: Lane, events: SessionEvent[], heading?: string) {
  const seq = briefOf(lane, events),
    u = events.find((e) => e.seq === seq)
  return {
    head: lane.task ? (
      <TaskCard
        task={lane.task}
        heading={heading}
        item={lane.item}
      />
    ) : undefined,
    cards: [
      ...lane.cards.map((c, n) => ({ ts: c.ts, key: `lane-${n}-${c.k}`, node: <EventCard c={c} /> })),
      // the builder's own chat answers its question in the question's card (chat-cards.tsx LineQuestion): no second one,
      // only what a product suggests
      ...(!lane.mine
        ? []
        : [
            {
              ts: Infinity,
              key: 'lane-need',
              node:
                lane.pin.need?.kind === 'question' ? (
                  <Suggestion
                    i={lane.item!}
                    d={lane.ruling}
                    act={lane.act}
                  />
                ) : (
                  <NeedCard
                    key={lane.pin.need?.kind}
                    lane={lane}
                  />
                ),
            },
          ]),
    ],
    ...(u?.type === 'user' && { brief: { seq: u.seq, node: <Brief text={u.text} /> } }),
  }
}

// The ticket page's needs-you banner (work-item.tsx): the same card, by one of the ticket's chats (its item by the key).
export function TicketNeed({ client, host, s }: { client: WsClient; host: string; s: Session }) {
  const lane = useLane(client, host, s, { tracker: false })
  return lane ? <NeedCard lane={lane} /> : null
}
