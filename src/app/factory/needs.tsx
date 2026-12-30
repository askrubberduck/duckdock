/** @jsxImportSource react */
// Factory's answer forms: one entry per repeated cause and waiting item, its body the
// form the human answers it with (the YOU strip's and the ticket card's).
import type { ReactNode } from 'react'

import type { ItemDraft } from '../../client/domains/answers.ts'
import { doAct, askForeman } from '../../client/factory/act.ts'
import { foremanOf } from '../../client/factory/foreman.ts'
import {
  chainOf,
  dropAsk,
  needText,
  PUSH,
  refinable,
  refine,
  type PlainAct,
  resolveActs,
  type Shown,
  titleOf,
} from '../../client/factory/lane.ts'
import { offerText } from '../../client/factory/offer.ts'
import { t } from '../../i18n/index.ts'
import {
  builderOf,
  reviewerOf,
  needOf,
  waitOf,
  type WaitKind,
  type FactoryAct,
  type FactoryItem,
  type FactoryCause,
  type FactoryOffer,
  type Session,
  type SessionId,
} from '../../protocol.ts'
import type { WsClient } from '../app-types.ts'
import { Dispute, DocCard, LineQuestion } from '../chat/cards.tsx'
import { QuestionCard } from '../chat/chat-composer.tsx'
import { disputeActs, holdActs, rework, reworkField, stepActs } from './answer.tsx'
import { causeForm } from './cause.tsx'
import { ForemanCard } from './foreman.tsx'
import { offerForm, type TakenRule } from './offer.tsx'
import { ItemVerdict, type FactoryProject } from './parts.tsx'

// A Needs you entry: why it is here, where, and its body.
type NeedEntry = {
  k: string
  item?: FactoryItem
  key: string
  where: string
  why: string
  attr: Record<string, string | number>
  body: () => ReactNode
}
type NeedsModel = {
  client: WsClient
  drafts: Record<string, ItemDraft>
  going: string
  needs: { p: FactoryProject; i: FactoryItem; k: string; n: Shown }[] // n: its formNeed
  causes: { p: FactoryProject; c: FactoryCause }[]
  offers: { p: FactoryProject; o: FactoryOffer }[]
}
type NeedsActions = {
  openChat: (host: string, s: Session) => void
  act: (host: string | null, p: Promise<unknown>) => Promise<void>
  send: (host: string, i: FactoryItem, a: FactoryAct) => Promise<void>
  sendNoted: (host: string, k: string, i: FactoryItem, a: FactoryAct) => Promise<void>
  resolve: (host: string, k: string, i: FactoryItem, a: PlainAct) => unknown
  chatOf: (host: string, i: FactoryItem, id?: SessionId | null) => Session | undefined
  prim: (f: () => unknown) => () => unknown
  ask: (k: string, a: ReturnType<typeof dropAsk>) => void
  taken: (x: TakenRule) => void
  where: (p: FactoryProject) => string
  openItem: (k: string) => (() => void) | undefined
}

// The need whose form is here: the first but those with a form of their own on the Factory screen (the gate's, the
// merge's), or its To PR under way.
const OWN_FORM: readonly WaitKind[] = ['go', 'merge']
export const formNeed = (i: FactoryItem): Shown | undefined =>
  waitOf(i, 'push') ?? needOf({ waits: i.waits.filter((w) => !OWN_FORM.includes(w.kind)) })

export const inboxOf = (
  { client, drafts, going, needs, causes, offers }: NeedsModel,
  { openChat, act, send, sendNoted, resolve, chatOf, prim, ask, taken, where, openItem }: NeedsActions,
): NeedEntry[] => [
  ...causes.map(({ p, c }) => ({
    k: `${p.host}/${c.project}/cause/${c.id}`,
    key: c.name,
    where: where(p),
    attr: { 'data-need': `cause/${c.id}` },
    why: c.question,
    body: () =>
      causeForm({
        client,
        host: p.host,
        c,
        act: (q) => act(p.host, q),
        prim,
        open: (key) => openItem(`${p.host}/${p.id}/${key}`),
      }),
  })),
  ...offers.map(({ p, o }) => ({
    k: `${p.host}/${o.project}/offer/${o.id}`,
    key: t('factory.offer.name'),
    where: where(p),
    attr: { 'data-need': `offer/${o.id}` },
    why: offerText(o).question,
    body: () => offerForm({ client, host: p.host, o, act: (q) => act(p.host, q), prim, taken }),
  })),
  ...needs.map(({ p, i, k, n: need }) => ({
    k,
    item: i,
    key: i.key,
    where: where(p),
    attr: { 'data-need': i.key },
    why: needText(need),
    body: () => {
      const chat = chatOf(p.host, i),
        builder = builderOf(i)?.session,
        n: Shown | undefined = going === k ? PUSH : need,
        parked = resolveActs(i),
        cx = {
          ...{ i, k, drafts, prim },
          confirm: (a: ReturnType<typeof dropAsk>) => ask(k, a),
          send: (a: FactoryAct, form?: string) =>
            form ? sendNoted(p.host, form, i, a) : a.do === 'toPr' ? resolve(p.host, k, i, a.do) : send(p.host, i, a),
        },
        advised = n === need ? foremanOf(i) : null // a To PR under way hides it
      return (
        <>
          <div
            className="muted"
            data-chain
          >
            {t('factory.chain', { chain: chainOf(i, p.config?.goal) })}
          </div>
          {n?.kind === 'step' && (
            <DocCard
              head={n.question ?? titleOf(i)}
              doc={i.result}
              foot={stepActs(cx, n)}
            />
          )}
          {n?.kind === 'dispute' && (
            <Dispute
              criterion={n.criterion}
              text={n.text}
              why={n.why}
              evidence={n.evidence}
              live
              foot={disputeActs(cx, n)}
            />
          )}
          {n?.kind === 'question' && (
            <LineQuestion
              key={`${k}/${n.id}/${advised?.note ?? ''}`} // the foreman's draft comes later
              draft={advised?.note}
              wait={n.id}
              question={n.text}
              options={n.options}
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
              note={reworkField(cx, true)}
              amend={(a) => send(p.host, i, a)}
              go={(a) => (a === 'rework' ? rework(cx) : resolve(p.host, k, i, a))}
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
              && parked.length > 0
              && holdActs(
                cx,
                refinable(i) && (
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
                ),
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
          </div>
        </>
      )
    },
  })),
]
