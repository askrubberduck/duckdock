/** @jsxImportSource react */
// The foreman's questions on its page (factory/foreman-page.tsx): the form of a task's, and of the tasks that one task holds up.
import { Fragment } from 'react'

import { type Foreman, type Plain, type PlainAnswer, starts, type Views } from '../../client/factory/foreman.ts'
import { type HeldAnswer, type HeldBy, shortTitle } from '../../client/factory/held-by.ts'
import { whyLine } from '../../client/factory/lane.ts'
import { t } from '../../i18n/index.ts'
import { isReviewFail, needOf, type FactoryItem } from '../../protocol.ts'
import { Chev } from '../ui/icons.tsx'
import { AskForeman } from './foreman.tsx'
import { Opinions, Said, Talk, answer } from './views.tsx'

// What the foreman's advice rests on and what it cost.
export const Why = ({
  quotes,
  cost,
  views = [],
}: {
  quotes: { by: string; text: string }[]
  cost?: string
  views?: Views[]
}) =>
  (quotes.length > 0 || cost || views.length > 0) && (
    <details>
      <summary className="spread">
        <span>
          <Chev />
          {t('factory.feed.why')}
        </span>
        <span className="muted">{t('foreman.name')}</span>
      </summary>
      {quotes.map((q, n) => (
        <blockquote key={n}>
          <span className="xs muted">{q.by}</span>
          <div>{q.text}</div>
        </blockquote>
      ))}
      {views.map((v, n) => (
        <Fragment key={n}>
          {!v.open && <Opinions v={v} />}
          {v.cost && <p className="xs muted">{v.cost}</p>}
        </Fragment>
      ))}
      {cost && <p className="xs muted">{cost}</p>}
    </details>
  )

// One question for all the tasks that one task off the line holds up.
export const HeldForm = ({
  h,
  send,
  prim,
  ask,
  open,
}: {
  h: HeldBy
  send: (a: HeldAnswer) => unknown
  prim: (f: () => unknown) => () => unknown
  ask: (text: string) => Promise<unknown>
  open: (i: FactoryItem) => void // a task's whole card
}) => (
  <div
    className="fac-q"
    data-held
  >
    <p>{h.reason}</p>
    {h.f && <Talk f={h.f} />}
    {h.views.map((v) => (
      <Said
        key={v.head}
        v={v}
      />
    ))}
    {h.answers.map((a) =>
      answer({
        ...{ k: a.label, label: a.label, does: a.does, best: a.best },
        go: a.best ? prim(() => send(a)) : () => send(a),
      }),
    )}
    {h.f?.asks && (
      <AskForeman
        i={h.lead}
        ask={ask}
        label={t('factory.feed.own')}
      />
    )}
    <details>
      <summary>
        <Chev />
        {t('factory.held.list', { n: h.held.length })}
      </summary>
      {h.held.map((i) => (
        <div key={i.key}>
          <button
            className="link"
            title={i.key}
            onClick={() => open(i)}
          >
            {shortTitle(i)}
          </button>
        </div>
      ))}
    </details>
    <Why
      quotes={h.why}
      cost={h.cost}
      views={h.views}
    />
  </div>
)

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
      {f.reason && <p>{[f.reason, f.keeps && t('foreman.keeps')].filter(Boolean).join(' ')}</p>}
      <Talk f={f} />
      <Said v={f.views} />
      {plain.answers.map((a, n) =>
        answer({
          ...{ k: n, label: a.label, does: a.does, best: a.best },
          go: a.best ? prim(() => send(a)) : () => send(a),
          more: a.was ? (
            <>
              <s className="muted">{a.was}</s>
              <span>{a.words}</span>
            </>
          ) : (
            a.words && <span className="muted">«{a.words}»</span>
          ),
        }),
      )}
      {f.asks && (
        <AskForeman
          i={i}
          ask={ask}
          label={t(toBuilder ? 'factory.feed.ownAnswer' : 'factory.feed.own')}
          draft={toBuilder ? 'answer' : 'ask'}
        />
      )}
      {f.missing && <p className="muted">{f.missing}</p>}
      {f.keeps?.reminds && <p className="muted">{t('foreman.reminds')}</p>}
      <Why
        quotes={before}
        cost={f.cost}
        views={f.views && [f.views]}
      />
      {i.prompt && plain.answers.some((a) => starts(a.send)) && (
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
