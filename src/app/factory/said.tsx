/** @jsxImportSource react */
// What the human asked the foreman on the Factory page, and its answer.
import { didLine, stepLabel } from '../../client/bots/talk.ts'
import type { HostTalk } from '../../client/factory/line-talk.ts'
import { dayText } from '../../client/time.ts'
import { t } from '../../i18n/index.ts'
import type { FactoryLineTalk, Params } from '../../protocol.ts'
import { AskCard } from '../chat/cards.tsx'

// The human's words and the foreman's answer, with the steps that it offers and an order that it may keep.
export function Said({
  x,
  far,
  off,
  scope,
  busy,
  again,
  answer,
  act,
}: {
  x: HostTalk
  far: boolean // a paired device may not keep its order: it reaches another host
  off: boolean // it answers nothing now
  scope: string // whose the order is, where there are several projects
  busy: boolean
  again: () => void
  answer: (a: FactoryLineTalk['acts'][number]) => void // to the task's own question
  act: (a: Omit<Params<'factory.chat_do'>, 'id'>) => void
}) {
  const button = (label: string, go: () => void, look = '') => (
    <button
      key={label}
      type="button"
      className={`btn sm wrap${look}`}
      disabled={busy}
      onClick={go}
    >
      {label}
    </button>
  )
  return (
    <div
      className="fp-said"
      data-talk={`${x.host}/${x.id}`}
    >
      <p className="muted">{x.ask}</p>
      {x.state === 'asked' && <p className="muted">{t('factory.chat.wait')}</p>}
      {x.state === 'failed' && (
        <>
          <p
            className="err"
            role="alert"
          >
            {t('factory.chat.failed')}
          </p>
          {!off && <div className="hrow">{button(t('factory.chat.again'), again)}</div>}
        </>
      )}
      {x.say && <p>{x.say}</p>}
      {x.did && <p>{didLine(x.did)}</p>}
      {!!x.acts.length && (
        <div className="hrow gap-2 flex-wrap">
          {x.acts.map(({ do: d, ...a }) =>
            d === 'open'
              ? button(t('factory.chat.open', { title: a.title }), () => answer({ do: d, ...a }))
              : button(stepLabel({ do: d, title: a.title }), () =>
                  act({ do: d, project: a.project, key: a.key, seen: a.seen }),
                ),
          )}
        </div>
      )}
      {x.order?.state === 'open' && (
        <AskCard
          head={t('factory.chat.keep.q')}
          foot={
            <>
              {far ? (
                <span className="muted grow">{t('env.onComputer')}</span>
              ) : (
                button(t('factory.chat.keep.yes'), () => act({ do: 'keep' }), ' solid')
              )}
              {button(t('factory.chat.keep.no'), () => act({ do: 'leave' }), ' ghost')}
            </>
          }
        >
          <b>{x.order.text}</b>
          <span className="muted">
            {scope && `${scope} `}
            {x.order.until
              ? t('factory.chat.keep.yesUntil', { date: dayText(x.order.until) })
              : t('factory.chat.keep.yesDoes')}
          </span>
        </AskCard>
      )}
      {x.order?.state === 'kept' && <p className="muted">{t('factory.chat.kept', { text: x.order.text })}</p>}
    </div>
  )
}
