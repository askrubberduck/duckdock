/** @jsxImportSource react */
// Factory's answer forms: one entry per lost admission, proposed lesson, pending decision and waiting item, its body the
// form the human answers it with (the YOU strip's and the ticket card's).
import type { ReactNode, Dispatch, SetStateAction } from 'react'

import { doAct } from '../client/factory-act.ts'
import { askForeman, foremanOf } from '../client/foreman.ts'
import {
  chainOf,
  askText,
  needText,
  defectText,
  PUSH,
  refinable,
  refine,
  failedReview,
  type PlainAct,
  resolveActs,
  type Shown,
  titleOf,
  outcomeText,
} from '../client/lane.ts'
import { t } from '../i18n/index.ts'
import {
  builderOf,
  reviewerOf,
  toConfirm,
  needOf,
  waitIdOf,
  waitOf,
  type WaitKind,
  type FactoryAct,
  type FactoryDecision,
  type FactoryItem,
  type FactoryLesson,
  type Session,
  type SessionId,
} from '../protocol.ts'
import type { WsClient } from './app-types.ts'
import { AskCard, Dispute, DocCard, LineQuestion } from './chat-cards.tsx'
import { QuestionCard } from './chat-composer.tsx'
import { AmendAct, ForemanCard } from './factory-foreman.tsx'
import { lessonActs } from './factory-lessons.tsx'
import { ItemVerdict, pct, ViewButtons, type FactoryProject } from './factory-parts.tsx'

// A Needs you entry: why it is here, where, and its body.
export type NeedEntry = {
  k: string
  item?: FactoryItem
  row: string
  key: string
  kind?: string
  where: string
  ts?: number
  why: string
  attr: Record<string, string | number>
  body: () => ReactNode
}
type NeedsModel = {
  client: WsClient
  notes: Record<string, string>
  going: string
  needs: { p: FactoryProject; i: FactoryItem; k: string; n: Shown }[] // n: its formNeed
  ruling: { p: FactoryProject; d: FactoryDecision }[]
  lost: FactoryProject[]
  proposed: { p: FactoryProject; l: FactoryLesson }[]
}
type NeedsActions = {
  openChat: (host: string, s: Session) => void
  setNotes: Dispatch<SetStateAction<Record<string, string>>>
  act: (host: string | null, p: Promise<unknown>) => Promise<void>
  send: (host: string, i: FactoryItem, a: FactoryAct) => Promise<void>
  sendNoted: (host: string, k: string, i: FactoryItem, a: FactoryAct) => Promise<void>
  resolve: (host: string, k: string, i: FactoryItem, a: PlainAct) => unknown
  chatOf: (host: string, i: FactoryItem, id?: SessionId | null) => Session | undefined
  prim: (f: () => unknown) => () => unknown
  note: (k: string, wait: string | undefined) => { value: string; onChange: (e: { target: { value: string } }) => void }
  where: (p: FactoryProject) => string
}

// The need whose form is here: the first but those with a form of their own on the Factory screen (the gate's, its
// decision's entry, the merge's), or its To PR under way.
const OWN_FORM: readonly WaitKind[] = ['go', 'ruling', 'merge']
export const formNeed = (i: FactoryItem): Shown | undefined =>
  waitOf(i, 'push') ?? needOf({ waits: i.waits.filter((w) => !OWN_FORM.includes(w.kind)) })

// What a product's decision rests on: its reason, its text, the watch's answer.
export const rulingBody = (d: FactoryDecision) => (
  <>
    <div>{d.reason}</div>
    {d.text && <pre>{d.text}</pre>}
    {d.watch && <div className="muted">{watchLine(d)}</div>}
  </>
)

export const inboxOf = (
  { client, notes, going, needs, ruling, lost, proposed }: NeedsModel,
  { openChat, setNotes, act, send, sendNoted, resolve, chatOf, prim, note, where }: NeedsActions,
): NeedEntry[] => [
  ...lost.map((p) => ({
    k: `${p.host}/${p.id}/admission`,
    row: `admission:${p.id}`,
    key: p.name,
    where: p.host,
    attr: { 'data-admission': p.id },
    why: t('factory.admissionLost', {
      agree: p.admission!.eval?.agree ?? 0,
      n: p.admission!.eval?.n ?? 0,
      model: p.admission!.model,
    }),
    body: () => (
      <div className="hrow flex-wrap gap-1">
        <button
          className="btn sm solid"
          onClick={prim(() => act(p.host, client.call(p.host, 'factory.watch_eval', { project: p.id })))}
        >
          {t('factory.evalAgain')}
        </button>
      </div>
    ),
  })),
  ...proposed.map(({ p, l }) => ({
    k: `${p.host}/L${l.id}`,
    row: `lesson:${l.id}`,
    key: `L${l.id}`,
    where: where(p),
    ts: l.ts,
    attr: { 'data-lesson': l.id },
    why: t('factory.lessonFrom', { key: l.source.key }),
    body: () =>
      lessonActs(
        client,
        p.host,
        l,
        (q) => act(p.host, q),
        notes[`${p.host}/L${l.id}`] ?? l.text,
        (v) => setNotes((n) => ({ ...n, [`${p.host}/L${l.id}`]: v })),
        prim,
      ),
  })),
  ...ruling.map(({ p, d }) => ({
    k: `${p.host}/${d.id}`,
    row: `decision:${d.id}`,
    key: d.key,
    where: where(p),
    ts: d.ts,
    attr: { 'data-decision': d.id },
    why: askText(d),
    body: () => (
      <AskCard
        head={d.matter}
        done={!toConfirm(d)}
        foot={
          toConfirm(d) && (
            <>
              <button
                className="btn sm solid"
                onClick={prim(() =>
                  act(p.host, client.call(p.host, 'factory.confirm', { project: p.id, decision: d.id, ok: true })),
                )}
              >
                {t('factory.confirm')}
              </button>
              <button
                className="btn sm"
                onClick={() =>
                  act(p.host, client.call(p.host, 'factory.confirm', { project: p.id, decision: d.id, ok: false }))
                }
              >
                {t('factory.rejectDecision')}
              </button>
            </>
          )
        }
      >
        {rulingBody(d)}
      </AskCard>
    ),
  })),
  ...needs.map(({ p, i, k, n: need }) => ({
    k,
    item: i,
    row: `need:${i.key}`,
    key: i.key,
    kind: i.kind,
    where: where(p),
    ts: i.updatedAt,
    attr: { 'data-need': i.key },
    why: needText(need),
    body: () => {
      const chat = chatOf(p.host, i),
        builder = builderOf(i)?.session,
        n: Shown | undefined = going === k ? PUSH : need,
        parked = resolveActs(i),
        rework = parked.includes('rework'),
        noted = (k: string) => (notes[k]?.trim() ? { note: notes[k] } : {}),
        advised = n === need ? foremanOf(i) : null, // a To PR under way hides it
        words = notes[k] ?? advised?.note ?? '', // the foreman's draft, till the human writes
        reworks = () => sendNoted(p.host, k, i, { do: 'rework', ...(words.trim() && { note: words }) }),
        noteProps = {
          'aria-label': t('factory.reworkNote'),
          placeholder: t('factory.reworkNote'),
          ...note(k, waitIdOf(i, 'rework')),
          value: words,
        },
        // the foreman's draft is read before it goes: whole
        noteField = advised?.act ? (
          <textarea
            className="input"
            {...noteProps}
          />
        ) : (
          <input
            className="input grow"
            {...noteProps}
          />
        ),
        first = advised?.pick === 'dropCriterion' ? 'dropCriterion' : 'keep', // a dispute's main button
        dk = `${k}/dispute` // a parked run shows this form and the rework's at one time
      return (
        <>
          <div
            className="muted"
            data-chain
          >
            {t('factory.chain', { chain: chainOf(i, p.config?.product?.goal) })}
          </div>
          {n?.kind === 'step' && (
            <DocCard
              head={n.question ?? titleOf(i)}
              doc={i.result}
              foot={
                <>
                  <input
                    className="input"
                    aria-label={t('factory.rejectNote')}
                    placeholder={t('factory.rejectNote')}
                    {...note(k, n.id)}
                  />
                  {n.outcomes.map((v, nth) => {
                    const f = () => sendNoted(p.host, k, i, { do: 'choose', outcome: v, ...noted(k) })
                    return (
                      <button
                        key={v}
                        className={nth ? 'btn sm' : 'btn sm solid'}
                        onClick={nth ? f : prim(f)}
                      >
                        {outcomeText(v)}
                      </button>
                    )
                  })}
                </>
              }
            />
          )}
          {n?.kind === 'report' && (
            <DocCard
              head={titleOf(i)}
              doc={i.result}
              foot={
                <button
                  className="btn sm solid"
                  onClick={prim(() => send(p.host, i, { do: 'seen' }))}
                >
                  {t('factory.seen')}
                </button>
              }
            />
          )}
          {n?.kind === 'defect' && (
            <AskCard
              head={defectText(n)}
              foot={
                <>
                  <button
                    className="btn sm solid"
                    onClick={prim(() => send(p.host, i, { do: 'defect' }))}
                  >
                    {t('factory.defect')}
                  </button>
                  <button
                    className="btn sm"
                    onClick={() => send(p.host, i, { do: 'notDefect' })}
                  >
                    {t('factory.notDefect')}
                  </button>
                </>
              }
            />
          )}
          {n?.kind === 'dispute' && (
            <Dispute
              criterion={n.criterion}
              text={n.text}
              why={n.why}
              evidence={n.evidence}
              live
              foot={
                <>
                  <input
                    className="input"
                    aria-label={t('factory.disputeNote')}
                    placeholder={t('factory.disputeNote')}
                    {...note(dk, n.id)}
                  />
                  {(['keep', 'dropCriterion'] as const).map((v) => {
                    const f = () => sendNoted(p.host, dk, i, { do: v, ...noted(dk) })
                    return (
                      <button
                        key={v}
                        className={v === first ? 'btn sm solid' : 'btn sm'}
                        onClick={v === first ? prim(f) : f}
                      >
                        {t(`factory.${v}`)}
                      </button>
                    )
                  })}
                </>
              }
            />
          )}
          {n?.kind === 'question' && (
            <LineQuestion
              key={`${k}/${n.id}/${advised?.note ?? ''}`} // the foreman's draft comes later
              draft={advised?.note}
              to="human"
              wait={n.id}
              question={n.text}
              options={n.options}
              unanswered={n.unanswered}
              live
              prim={prim}
              answer={(text) => {
                // the card's the call itself (refused: its text stays), the error shown aside
                const a = doAct(client.call, p.host, i, { do: 'answer', text })
                void act(p.host, a)
                return a
              }}
            />
          )}
          {advised && (
            <ForemanCard
              key={advised.id}
              f={advised}
              i={i}
              prim={prim}
              note={noteField}
              amend={(a) => send(p.host, i, a)}
              go={(a) => (a === 'rework' ? reworks() : resolve(p.host, k, i, a))}
              ask={(text) => {
                // the field's the call itself (refused: its text stays), the error shown aside
                const a = askForeman(client.call, p.host, i, text)
                void act(p.host, a)
                return a
              }}
            />
          )}
          {i.verdict && (
            <ItemVerdict
              v={i.verdict}
              by={chatOf(p.host, i, reviewerOf(i)?.session ?? null)}
            />
          )}
          {builder && n?.kind === 'approval' && (
            <QuestionCard
              key={`${builder}/${n.ask}`}
              q={{
                type: 'question',
                id: n.ask,
                questions: n.questions,
                session: builder,
                seq: 0,
                ts: n.since,
              }}
              answer={(answers) =>
                act(p.host, client.call(p.host, 'session.answer', { session: builder, id: n.ask, answers }))
              }
            />
          )}
          <div className="hrow flex-wrap gap-1">
            {n?.kind === 'push' ? (
              <span className="muted">{t('page.need.push')}</span>
            ) : (
              // a parked run's resolve, beside the form it owes first (a dispute, a chat's question)
              !advised?.act
              && parked.length > 0 && (
                <>
                  {rework && (
                    <>
                      {noteField}
                      <button
                        className="btn sm solid"
                        onClick={prim(reworks)}
                      >
                        {t('factory.rework')}
                      </button>
                    </>
                  )}
                  {parked.includes('reviewAgain') && (
                    <button
                      className="btn sm"
                      onClick={() => resolve(p.host, k, i, 'reviewAgain')}
                    >
                      {t('factory.reviewAgain')}
                    </button>
                  )}
                  {parked.includes('amend') && (
                    <AmendAct
                      i={i}
                      send={(a) => send(p.host, i, a)}
                    />
                  )}
                  {(['rerun', 'skip'] as const)
                    .filter((x) => parked.includes(x))
                    .map((x) => {
                      const f = () => resolve(p.host, k, i, x)
                      return (
                        <button
                          key={x}
                          className={x === 'rerun' ? 'btn sm solid' : 'btn sm'}
                          onClick={x === 'rerun' ? prim(f) : f}
                        >
                          {t(`factory.${x}`)}
                        </button>
                      )
                    })}
                  {parked.includes('requeue') && (
                    <button
                      className={rework ? 'btn sm' : 'btn sm solid'}
                      onClick={prim(() => resolve(p.host, k, i, 'requeue'))}
                    >
                      {t('factory.requeue')}
                    </button>
                  )}
                  {refinable(i) && (
                    <button
                      className="btn sm"
                      title={t('factory.refineTip')}
                      onClick={() =>
                        act(
                          p.host,
                          refine(client.call, p.host, i).then((s) => openChat(p.host, s)),
                        )
                      }
                    >
                      {t('factory.refine')}
                    </button>
                  )}
                  {parked.includes('toPr') && (
                    <button
                      className="btn sm"
                      onClick={() => resolve(p.host, k, i, 'toPr')}
                    >
                      {t(failedReview(i) ? 'factory.toPrAnyway' : 'factory.toPr')}
                    </button>
                  )}
                  {parked.includes('drop') && (
                    <button
                      className="btn danger sm"
                      onClick={() => resolve(p.host, k, i, 'drop')}
                    >
                      {t('factory.drop')}
                    </button>
                  )}
                </>
              )
            )}
            {chat && (
              <button
                className="btn sm"
                onClick={() => openChat(p.host, chat)}
              >
                {t('work.openChat')}
              </button>
            )}
            <ViewButtons
              host={p.host}
              i={i}
              names={p.views}
            />
          </div>
        </>
      )
    },
  })),
]

// The watch's answer on a decision, in a line.
const watchLine = (d: FactoryDecision) =>
  d.watch
  && t('factory.watchSaid', {
    answer: d.watch.answer,
    p: pct(d.watch.p),
    point: t(`factory.point.${d.watch.point as 'journal' | 'goal' | 'limits' | 'loop'}`),
    reason: d.watch.reason,
  })
