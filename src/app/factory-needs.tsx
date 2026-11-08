/** @jsxImportSource react */
// Factory › Needs you: one entry per lost admission, proposed lesson, pending decision and waiting item, and the
// picked entry's detail.
import type { ReactNode, Dispatch, SetStateAction } from 'react'

import { chainOf, needWhy, titleOf, toPrOk } from '../client/lane.ts'
import { ago } from '../client/store.ts'
import { kindName, t } from '../i18n/index.ts'
import type { FactoryDecision, FactoryItem, FactoryLesson, ProjectId, Session, SessionId } from '../protocol.ts'
import { AskCard, Dispute, DocCard, LineQuestion, Spent, StatePip } from './chat-cards.tsx'
import { QuestionCard } from './chat-composer.tsx'
import { watchLine } from './factory-decisions.tsx'
import { lessonActs } from './factory-lessons.tsx'
import { ItemVerdict, ViewButtons, Cls, type FactoryProject } from './factory-parts.tsx'
import type { Client } from './modals.tsx'
import { isRemote } from './tauri.ts'
import { Empty } from './ui/ui.tsx'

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
export type NeedsModel = {
  client: Client
  err: string
  notes: Record<string, string>
  going: string
  needs: { p: FactoryProject; i: FactoryItem; k: string }[]
  ruling: { p: FactoryProject; d: FactoryDecision }[]
  lost: FactoryProject[]
  proposed: { p: FactoryProject; l: FactoryLesson }[]
  inbox: NeedEntry[]
  cur: NeedEntry | undefined
}
export type NeedsActions = {
  openChat: (host: string, s: Session) => void
  setNotes: Dispatch<SetStateAction<Record<string, string>>>
  setSel: Dispatch<SetStateAction<string>>
  act: (p: Promise<unknown>) => Promise<void>
  resolve: (host: string, k: string, project: ProjectId, key: string, to: 'queued' | 'pr' | 'dropped') => Promise<void>
  chatOf: (host: string, i: FactoryItem, id?: SessionId | null) => Session | undefined
  prim: (f: () => unknown) => () => unknown
  note: (k: string) => { value: string; onChange: (e: { target: { value: string } }) => void }
  clear: (k: string) => () => void
  where: (p: FactoryProject) => string
}

export const inboxOf = (
  {
    client,
    notes,
    going,
    needs,
    ruling,
    lost,
    proposed,
  }: Pick<NeedsModel, 'client' | 'notes' | 'going' | 'needs' | 'ruling' | 'lost' | 'proposed'>,
  {
    openChat,
    setNotes,
    act,
    resolve,
    chatOf,
    prim,
    note,
    clear,
    where,
  }: Pick<NeedsActions, 'openChat' | 'setNotes' | 'act' | 'resolve' | 'chatOf' | 'prim' | 'note' | 'clear' | 'where'>,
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
      <div className="fac-acts">
        {!isRemote && (
          <button
            className="sm primary"
            onClick={prim(() => act(client.call(p.host, 'factory.watch_eval', { project: p.id })))}
          >
            {t('factory.evalAgain')}
          </button>
        )}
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
        act,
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
                className="sm primary"
                onClick={prim(() =>
                  act(client.call(p.host, 'factory.confirm', { project: p.id, decision: d.id, ok: true })),
                )}
              >
                {t('factory.confirm')}
              </button>
              <button
                className="sm"
                onClick={() =>
                  act(client.call(p.host, 'factory.confirm', { project: p.id, decision: d.id, ok: false }))
                }
              >
                {t('factory.rejectDecision')}
              </button>
            </>
          )
        }
      >
        <div>{d.reason}</div>
        {d.text && <pre className="small">{d.text}</pre>}
        {d.watch && <div className="dim small">{watchLine(d)}</div>}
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
      const chat = chatOf(p.host, i)
      return (
        <>
          <div
            className="dim small"
            data-chain
          >
            {t('factory.chain', { chain: chainOf(i, p.config?.product?.goal) })}
          </div>
          {i.state === 'delivered' && (
            <DocCard
              head={titleOf(i)}
              doc={i.result}
              foot={
                <>
                  <input
                    aria-label={t('factory.rejectNote')}
                    placeholder={t('factory.rejectNote')}
                    {...note(k)}
                  />
                  {(['accept', 'reject'] as const).map((v) => {
                    const f = () =>
                      act(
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
                        className={v === 'accept' ? 'sm primary' : 'sm'}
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
          {i.report && (
            <DocCard
              head={titleOf(i)}
              doc={i.result}
              foot={
                <button
                  className="sm primary"
                  onClick={prim(() =>
                    act(client.call(p.host, 'factory.accept', { project: p.id, key: i.key, verdict: 'seen' })),
                  )}
                >
                  {t('factory.seen')}
                </button>
              }
            />
          )}
          {i.dispute && !i.dispute.product && (
            <Dispute
              criterion={i.dispute.criterion}
              text={i.dispute.text}
              why={i.dispute.why}
              evidence={i.dispute.evidence}
              live
              foot={
                <>
                  <input
                    aria-label={t('factory.disputeNote')}
                    placeholder={t('factory.disputeNote')}
                    {...note(k)}
                  />
                  {(['keep', 'drop'] as const).map((v) => {
                    const f = () =>
                      act(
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
                        className={v === 'keep' ? 'sm primary' : 'sm'}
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
          {i.asking?.to === 'human' && !i.asking.product && (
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
                      void act(a)
                      return a
                    }
              }
            />
          )}
          {i.verdict && (
            <ItemVerdict
              v={i.verdict}
              by={chatOf(p.host, i, i.inspector)}
              open
            />
          )}
          {i.ask && i.session && (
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
                act(client.call(p.host, 'session.answer', { session: i.session!, id: i.ask!.id, answers }))
              }
            />
          )}
          <div className="fac-acts">
            {i.state === 'waiting-human'
              && (i.busy || going === k ? (
                <span className="dim small">{t('page.need.busy')}</span>
              ) : (
                <>
                  <button
                    className="sm primary"
                    onClick={prim(() => resolve(p.host, k, p.id, i.key, 'queued'))}
                  >
                    {t('factory.requeue')}
                  </button>
                  {toPrOk(i, p.config) && (
                    <button
                      className="sm"
                      onClick={() => resolve(p.host, k, p.id, i.key, 'pr')}
                    >
                      {t('factory.toPr')}
                    </button>
                  )}
                  <button
                    className="sm"
                    onClick={() => resolve(p.host, k, p.id, i.key, 'dropped')}
                  >
                    {t('factory.drop')}
                  </button>
                </>
              ))}
            {chat && (
              <button
                className="sm"
                onClick={() => openChat(p.host, chat)}
              >
                {t('work.openChat')}
              </button>
            )}
            <ViewButtons
              host={p.host}
              i={i}
              names={p.views}
              act={act}
              client={client}
            />
          </div>
        </>
      )
    },
  })),
]

export const factoryNeeds = ({ err, inbox, cur }: NeedsModel, { setSel }: NeedsActions) => (
  <div className="fac-inbox">
    <div
      className="fac-ilist"
      role="listbox"
      aria-label={t('factory.view.needs')}
    >
      {inbox.map((x) => (
        <button
          key={x.k}
          role="option"
          aria-selected={x === cur}
          className="fac-ii"
          data-row={x.row}
          onClick={() => setSel(x.k)}
        >
          <span className="h">
            <b className="mono">{x.key}</b>
            {x.kind && <span className="fac-kind">{kindName(x.kind)}</span>}
            {x.ts ? <span className="age">{ago(Date.now() - x.ts)}</span> : null}
          </span>
          <span className="why">{x.why}</span>
          <span className="w">{x.where}</span>
        </button>
      ))}
    </div>
    {cur ? (
      <div
        className="fac-det"
        {...cur.attr}
      >
        <div className="dim small fac-dhead">
          {cur.where} · {cur.key}
          {cur.kind ? ` · ${kindName(cur.kind)}` : ''}
          {cur.item && (
            <>
              {' '}
              <Cls i={cur.item} /> <StatePip state={cur.item.state} />{' '}
              <Spent
                turns={cur.item.turns}
                cost={cur.item.costUsd}
              />
            </>
          )}
        </div>
        <h3>{cur.why}</h3>
        {err && (
          <div
            className="err small"
            role="alert"
          >
            {err}
          </div>
        )}
        {cur.body()}
      </div>
    ) : (
      <div className="fac-det">
        <Empty>{t('factory.needsEmpty')}</Empty>
      </div>
    )}
  </div>
)
