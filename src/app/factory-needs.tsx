/** @jsxImportSource react */
// Factory's answer forms: one entry per lost admission, proposed lesson, pending decision and waiting item, its body the
// form the human answers it with (the YOU strip's and the ticket card's).
import type { ReactNode, Dispatch, SetStateAction } from 'react'

import {
  chainOf,
  type Need,
  needOf,
  needWhy,
  refinable,
  refine,
  failedReview,
  reviewAgainOk,
  reworkOk,
  titleOf,
  toPrOk,
} from '../client/lane.ts'
import { t } from '../i18n/index.ts'
import type { FactoryDecision, FactoryItem, FactoryLesson, ProjectId, Session, SessionId } from '../protocol.ts'
import type { WsClient } from './app-types.ts'
import { AskCard, Dispute, DocCard, LineQuestion } from './chat-cards.tsx'
import { QuestionCard } from './chat-composer.tsx'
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
  needs: { p: FactoryProject; i: FactoryItem; k: string }[]
  ruling: { p: FactoryProject; d: FactoryDecision }[]
  lost: FactoryProject[]
  proposed: { p: FactoryProject; l: FactoryLesson }[]
}
type NeedsActions = {
  openChat: (host: string, s: Session) => void
  setNotes: Dispatch<SetStateAction<Record<string, string>>>
  act: (host: string | null, p: Promise<unknown>) => Promise<void>
  resolve: (
    host: string,
    k: string,
    project: ProjectId,
    key: string,
    to: 'queued' | 'pr' | 'dropped' | 'reviewing',
  ) => unknown
  chatOf: (host: string, i: FactoryItem, id?: SessionId | null) => Session | undefined
  prim: (f: () => unknown) => () => unknown
  note: (k: string) => { value: string; onChange: (e: { target: { value: string } }) => void }
  clear: (k: string) => () => void
  where: (p: FactoryProject) => string
}

export const inboxOf = (
  { client, notes, going, needs, ruling, lost, proposed }: NeedsModel,
  { openChat, setNotes, act, resolve, chatOf, prim, note, clear, where }: NeedsActions,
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
    why: `${t(`factory.ask.${d.outcome as 'confirm' | 'blocked' | 'unsure' | 'escalated'}`, { verdict: d.verdict ?? '', role: d.by.replace(/^product:/, '') })}${d.revises ? ` · ${t('factory.revises', { id: d.revises })}` : ''}`,
    body: () => (
      <AskCard
        head={d.matter}
        done={d.outcome === 'escalated'}
        foot={
          d.outcome !== 'escalated' && (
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
        <div>{d.reason}</div>
        {d.text && <pre>{d.text}</pre>}
        {d.watch && <div className="muted">{watchLine(d)}</div>}
      </AskCard>
    ),
  })),
  ...needs.map(({ p, i, k }) => ({
    k,
    item: i,
    row: `need:${i.key}`,
    key: i.key,
    kind: i.kind,
    where: where(p),
    ts: i.updatedAt,
    attr: { 'data-need': i.key },
    why: needWhy(i),
    body: () => {
      const chat = chatOf(p.host, i),
        n: Need | null = going === k ? { k: 'busy' } : needOf(i) // its one form: what it owes (lane.ts needOf)
      return (
        <>
          <div
            className="muted"
            data-chain
          >
            {t('factory.chain', { chain: chainOf(i, p.config?.product?.goal) })}
          </div>
          {n?.k === 'accept' && (
            <DocCard
              head={titleOf(i)}
              doc={i.result}
              foot={
                <>
                  <input
                    className="input"
                    aria-label={t('factory.rejectNote')}
                    placeholder={t('factory.rejectNote')}
                    {...note(k)}
                  />
                  {(['accept', 'reject'] as const).map((v) => {
                    const f = () =>
                      act(
                        p.host,
                        client
                          .call(p.host, 'factory.accept', {
                            project: p.id,
                            key: i.key,
                            verdict: v,
                            ...(notes[k]?.trim() && { note: notes[k] }),
                          })
                          .then(clear(k)),
                      )
                    return (
                      <button
                        key={v}
                        className={v === 'accept' ? 'btn sm solid' : 'btn sm'}
                        onClick={v === 'accept' ? prim(f) : f}
                      >
                        {t(`factory.${v}`)}
                      </button>
                    )
                  })}
                </>
              }
            />
          )}
          {n?.k === 'seen' && (
            <DocCard
              head={titleOf(i)}
              doc={i.result}
              foot={
                <button
                  className="btn sm solid"
                  onClick={prim(() =>
                    act(p.host, client.call(p.host, 'factory.accept', { project: p.id, key: i.key, verdict: 'seen' })),
                  )}
                >
                  {t('factory.seen')}
                </button>
              }
            />
          )}
          {i.dispute && n?.k === 'dispute' && (
            <Dispute
              criterion={i.dispute.criterion}
              text={i.dispute.text}
              why={i.dispute.why}
              evidence={i.dispute.evidence}
              live
              foot={
                <>
                  <input
                    className="input"
                    aria-label={t('factory.disputeNote')}
                    placeholder={t('factory.disputeNote')}
                    {...note(k)}
                  />
                  {(['keep', 'drop'] as const).map((v) => {
                    const f = () =>
                      act(
                        p.host,
                        client
                          .call(p.host, 'factory.dispute', {
                            project: p.id,
                            key: i.key,
                            verdict: v,
                            ...(notes[k]?.trim() && { note: notes[k] }),
                          })
                          .then(clear(k)),
                      )
                    return (
                      <button
                        key={v}
                        className={v === 'keep' ? 'btn sm solid' : 'btn sm'}
                        onClick={v === 'keep' ? prim(f) : f}
                      >
                        {t(v === 'keep' ? 'factory.keep' : 'factory.dropCriterion')}
                      </button>
                    )
                  })}
                </>
              }
            />
          )}
          {i.asking && n?.k === 'answer' && (
            <LineQuestion
              key={`${k}/${i.asking.ts}`}
              to="human"
              question={i.asking.question}
              options={i.asking.options}
              unanswered={i.asking.unanswered}
              live={!i.asking.answered}
              sent={i.asking.answered}
              prim={prim}
              answer={
                i.asking.answered
                  ? undefined
                  : (text) => {
                      // the card's the call itself (refused: its text stays), the error shown aside
                      const a = client.call(p.host, 'factory.answer', { project: p.id, key: i.key, text })
                      void act(p.host, a)
                      return a
                    }
              }
            />
          )}
          {i.verdict && (
            <ItemVerdict
              v={i.verdict}
              by={chatOf(p.host, i, i.reviewer)}
              open
            />
          )}
          {i.ask && i.session && n?.k === 'ask' && (
            <QuestionCard
              key={`${i.session}/${i.ask.id}`}
              q={{
                type: 'question',
                id: i.ask.id,
                questions: i.ask.questions,
                session: i.session,
                seq: 0,
                ts: i.ask.ts,
              }}
              answer={(answers) =>
                act(p.host, client.call(p.host, 'session.answer', { session: i.session!, id: i.ask!.id, answers }))
              }
            />
          )}
          <div className="hrow flex-wrap gap-1">
            {n?.k === 'busy' ? (
              <span className="muted">{t('page.need.busy')}</span>
            ) : (
              // a parked run's resolve, beside the form it owes first (a dispute, a chat's question)
              i.state === 'waiting-human' && (
                <>
                  {reworkOk(i) && (
                    <>
                      <input
                        className="input grow"
                        aria-label={t('factory.reworkNote')}
                        placeholder={t('factory.reworkNote')}
                        {...note(k)}
                      />
                      <button
                        className="btn sm solid"
                        onClick={prim(() =>
                          act(
                            p.host,
                            client
                              .call(p.host, 'factory.resolve', {
                                project: p.id,
                                key: i.key,
                                to: 'rework',
                                ...(notes[k]?.trim() && { note: notes[k] }),
                              })
                              .then(clear(k)),
                          ),
                        )}
                      >
                        {t('factory.rework')}
                      </button>
                    </>
                  )}
                  {reviewAgainOk(i) && (
                    <button
                      className="btn sm"
                      onClick={() => resolve(p.host, k, p.id, i.key, 'reviewing')}
                    >
                      {t('factory.reviewAgain')}
                    </button>
                  )}
                  <button
                    className={reworkOk(i) ? 'btn sm' : 'btn sm solid'}
                    onClick={prim(() => resolve(p.host, k, p.id, i.key, 'queued'))}
                  >
                    {t('factory.requeue')}
                  </button>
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
                  {toPrOk(i) && (
                    <button
                      className="btn sm"
                      onClick={() => resolve(p.host, k, p.id, i.key, 'pr')}
                    >
                      {t(failedReview(i) ? 'factory.toPrAnyway' : 'factory.toPr')}
                    </button>
                  )}
                  <button
                    className="btn danger sm"
                    onClick={() => resolve(p.host, k, p.id, i.key, 'dropped')}
                  >
                    {t('factory.drop')}
                  </button>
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
