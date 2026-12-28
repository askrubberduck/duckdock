/** @jsxImportSource react */
// The foreman's own proposal in its feed (FactoryOffer): what it rests on and the human's answer; and a rule taken a
// moment ago, with its way back.
import { answerOffer } from '../client/factory-act.ts'
import { offerText } from '../client/offer.ts'
import { t } from '../i18n/index.ts'
import type { FactoryOffer, Result } from '../protocol.ts'
import type { WsClient } from './app-types.ts'
import { Why } from './factory-feed.tsx'
import { OwnWords } from './factory-foreman.tsx'
import { Chev } from './ui/icons.tsx'

export type TakenRule = { host: string; offer: Extract<FactoryOffer, { kind: 'rule' }> }

export function offerForm({
  client,
  host,
  o,
  act,
  prim,
  taken,
}: {
  client: WsClient
  host: string
  o: FactoryOffer
  act: (p: Promise<unknown>) => unknown
  prim: (f: () => unknown) => () => unknown
  taken: (x: TakenRule) => void
}) {
  const x = offerText(o)
  const send = (a: Parameters<typeof answerOffer>[3]) => {
    const p = answerOffer(client.call, host, o, a).then((r: Result<'factory.offer'>) => {
      if (r.did === 'take' && o.kind === 'rule') taken({ host, offer: o })
    })
    void act(p) // refused: the error shown aside
    return p
  }
  return (
    <div
      className="fac-q"
      data-offer={o.id}
    >
      <p>{x.lead}</p>
      <button
        className="fac-opt"
        data-best
        onClick={prim(() => send({ do: 'take' }).catch(() => {}))}
      >
        <span className="spread">
          <b>{x.yes.label}</b>
          <span className="accent">{t('factory.feed.best')}</span>
        </span>
        <span className="muted">{x.yes.does}</span>
      </button>
      <button
        className="fac-opt"
        onClick={() => void send({ do: 'decline' }).catch(() => {})}
      >
        <b>{x.no.label}</b>
        <span className="muted">{x.no.does}</span>
      </button>
      <OwnWords
        k={`offer/${o.project}/${o.id}/${o.updatedAt}`}
        label={t('factory.feed.own')}
        ask={(text) => send({ do: 'ask', text })}
        wait={t('factory.cause.wait')}
      />
      <Why
        quotes={x.quotes}
        cost={x.cost}
      />
      {x.task && (
        <details>
          <summary>
            <Chev />
            {t('factory.cause.task')}
          </summary>
          <div className="meta warn">{t('factory.untrusted')}</div>
          <pre>{x.task}</pre>
        </details>
      )}
    </div>
  )
}

export const justTaken = (x: TakenRule, undo: () => void) => (
  <article
    key={`${x.host}/${x.offer.id}`}
    className="card"
    data-taken={x.offer.id}
  >
    <div className="fac-q">
      <div className="hstack">
        <span className="grow">{x.offer.rule}</span>
        <button
          className="btn sm"
          onClick={undo}
        >
          {t('factory.offer.undo')}
        </button>
      </div>
      <p className="xs muted">{t('factory.offer.taken')}</p>
    </div>
  </article>
)
