/** @jsxImportSource react */
// The foreman's feed (the Factory screen's first view): a card per thing that waits for the human, one of them open
// with its answer form, and under them what goes on and got done without the human.
import type { ReactNode } from 'react'

import { doneToday, goingOn, offLine, offText, type FeedRow, type OffLine } from '../client/feed.ts'
import type { Foreman, Plain, PlainAnswer } from '../client/foreman.ts'
import { whyLine } from '../client/lane.ts'
import { t } from '../i18n/index.ts'
import { isReviewFail, needOf, type FactoryItem } from '../protocol.ts'
import type { Tok } from './factory-floor.tsx'
import { AskForeman } from './factory-foreman.tsx'
import { Chev, Icon } from './ui/icons.tsx'

// title: what it is; q: what it asks, in the foreman's words where it has them; open: its whole card, where it has one.
type FeedCard = {
  k: string
  key: string
  pc?: string
  where?: string
  title?: string
  q: string
  plain?: Plain
  open?: () => void
}

// The foreman's question: its answers as buttons that say what each does, and the human's own words. A ticket at the
// gate has its text to read too: an agent may have written it.
export function QuestionForm({
  f,
  plain,
  i,
  send,
  prim,
  ask,
}: {
  f: Foreman
  plain: Plain
  i: FactoryItem
  send: (a: PlainAnswer) => unknown
  prim: (f: () => unknown) => () => unknown
  ask: (text: string) => Promise<unknown> // the human's own words
}) {
  const n = needOf(i),
    toBuilder = n?.kind === 'question',
    builder = t('foreman.from.builder'),
    before = [
      ...(n?.kind === 'question'
        ? [
            {
              by: builder,
              text: [
                n.text,
                ...(n.options ?? []).map((o) => `– ${[o.label, o.description].filter(Boolean).join(': ')}`),
              ].join('\n'),
            },
          ]
        : n?.kind === 'dispute'
          ? [
              { by: builder, text: `${n.text}\n${n.why}` },
              ...(n.evidence ? [{ by: t('foreman.from.review'), text: n.evidence }] : []),
            ]
          : n?.kind === 'hold' && !f.guard && !isReviewFail(n.why)
            ? [{ by: t('foreman.from.line'), text: whyLine(n.why) }]
            : []),
      ...f.quotes,
    ]
  return (
    <div
      className="fac-q"
      data-question
    >
      {f.guard && (
        <p>
          <b>{f.guard}</b>
        </p>
      )}
      {f.reason && <p>{f.reason}</p>}
      {f.talk.map((x, n) => (
        <div
          key={n}
          className="fac-said"
        >
          <span className="xs muted">{x.who}</span>
          <div>{x.text}</div>
        </div>
      ))}
      {plain.answers.map((a, n) => (
        <button
          key={n}
          className="fac-opt"
          data-best={a.best || undefined}
          onClick={a.best ? prim(() => send(a)) : () => send(a)}
        >
          <span className="spread">
            <b>{a.label}</b>
            {a.best && <span className="accent">{t('factory.feed.best')}</span>}
          </span>
          {a.was ? (
            <>
              <s className="muted">{a.was}</s>
              <span>{a.words}</span>
            </>
          ) : (
            a.words && <span className="muted">«{a.words}»</span>
          )}
          <span className="muted">{a.does}</span>
        </button>
      ))}
      {f.asks && (
        <AskForeman
          i={i}
          ask={ask}
          label={t(toBuilder ? 'factory.feed.ownAnswer' : 'factory.feed.own')}
          draft={toBuilder ? 'answer' : 'ask'}
        />
      )}
      {f.missing && <p className="muted">{f.missing}</p>}
      {(before.length > 0 || f.cost) && (
        <details>
          <summary className="spread">
            <span>
              <Chev />
              {t('factory.feed.why')}
            </span>
            <span className="muted">{t('foreman.name')}</span>
          </summary>
          {before.map((q, n) => (
            <blockquote key={n}>
              <span className="xs muted">{q.by}</span>
              <div>{q.text}</div>
            </blockquote>
          ))}
          {f.cost && <p className="xs muted">{f.cost}</p>}
        </details>
      )}
      {i.prompt && plain.answers.some((a) => a.send.do === 'go') && (
        <details>
          <summary>
            <span className="chev">›</span>
            {t('factory.feed.ticket')}
          </summary>
          <div className="meta warn">{t('factory.untrusted')}</div>
          <pre>{i.prompt}</pre>
        </details>
      )}
    </div>
  )
}

const rowsOf = (title: string, rows: FeedRow[], open: (k: string) => void) =>
  rows.length > 0 && (
    <section>
      <h3 className="title">{title}</h3>
      <ul className="fac-rows">
        {rows.map((r) => (
          <li key={r.x.k}>
            <button
              className="link"
              onClick={() => open(r.x.k)}
            >
              {r.title}
            </button>
            <span className="mono muted">{r.cost}</span>
            <span className="muted">{r.text}</span>
          </li>
        ))}
      </ul>
    </section>
  )

export const feedView = ({
  cards,
  picked,
  pick,
  form,
  toks,
  open,
  queueAll,
  now,
}: {
  cards: FeedCard[]
  picked?: string // the open card's k
  pick: (k: string) => void
  form: (k: string) => ReactNode // the open card's
  toks: readonly Tok[]
  open: (k: string) => void // a ticket's whole card
  queueAll: (x: OffLine) => unknown
  now: number
}) => (
  <div
    className="fac-feed"
    data-feed
  >
    <h2 className="title">
      {cards.length === 0
        ? t('factory.feed.none')
        : cards.length === 1
          ? t('factory.feed.one')
          : t('factory.feed.waits', { n: cards.length })}
    </h2>
    {!cards.length && <p className="muted">{t('factory.feed.noneHint')}</p>}
    {cards.map((c) => {
      const on = c.k === picked,
        name = c.title ?? c.key
      return (
        <article
          key={c.k}
          className="card"
          data-you={c.key}
          data-on={on || undefined}
        >
          <div className="spread">
            <span className="hstack gap-2">
              {c.pc && (
                <i
                  className="pc"
                  style={{ ['--pc' as string]: c.pc }}
                />
              )}
              {c.where && <span className="meta">{c.where}</span>}
              {c.open ? (
                <button
                  className="link"
                  title={c.key}
                  onClick={c.open}
                >
                  {name}
                </button>
              ) : (
                <span title={c.key}>{name}</span>
              )}
            </span>
            {!on && <Icon name="chevronRight" />}
          </div>
          {on ? (
            <>
              <h3>{c.plain?.question ?? c.q}</h3>
              {form(c.k)}
            </>
          ) : (
            <button
              className="fac-feed-more"
              aria-expanded={false}
              onClick={() => pick(c.k)}
            >
              <b>{c.plain?.question ?? c.q}</b>
            </button>
          )}
        </article>
      )
    })}
    {offLine(toks).map((x) => (
      <div
        key={x.k}
        className="card spread"
        data-off={x.keys.join(' ')}
      >
        <span>{offText(x)}</span>
        <button onClick={() => queueAll(x)}>{t('factory.feed.offAll')}</button>
      </div>
    ))}
    {rowsOf(t('factory.feed.leads'), goingOn(toks), open)}
    {rowsOf(t('factory.feed.done'), doneToday(toks, now), open)}
  </div>
)
