/** @jsxImportSource react */
// The foreman's questions on its page (factory/foreman-page.tsx): the form of a task's, and of the tasks that one task holds up.

import { type Foreman, type Plain, type PlainAnswer, starts } from '../../client/factory/foreman.ts'
import { t } from '../../i18n/index.ts'
import { needOf, type FactoryItem } from '../../protocol.ts'
import { Chev } from '../ui/icons.tsx'
import { AskForeman } from './foreman.tsx'
import { Talk, answer } from './views.tsx'

// What the foreman's advice rests on and what it cost.
export const Why = ({ quotes, cost }: { quotes: { by: string; text: string }[]; cost?: string }) =>
  (quotes.length > 0 || cost) && (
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
      {cost && <p className="xs muted">{cost}</p>}
    </details>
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
    before = [
      ...(n?.kind === 'question'
        ? [
            {
              by: t('foreman.from.builder'),
              text: [
                n.text,
                ...(n.options ?? []).map((o) => `– ${[o.label, o.description].filter(Boolean).join(': ')}`),
              ].join('\n'),
            },
          ]
        : []),
      ...f.quotes,
    ]
  return (
    <div
      className="fac-q"
      data-question
    >
      {f.reason && <p>{[f.reason, f.keeps && t('foreman.keeps')].filter(Boolean).join(' ')}</p>}
      <Talk f={f} />
      {plain.answers.map((a, n) =>
        answer({
          ...{ k: n, label: a.label, does: a.does, best: a.best },
          go: a.best ? prim(() => send(a)) : () => send(a),
          more: a.words && <span className="muted">«{a.words}»</span>,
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
      {f.keeps?.reminds && <p className="muted">{t('foreman.reminds')}</p>}
      <Why
        quotes={before}
        cost={f.cost}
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
