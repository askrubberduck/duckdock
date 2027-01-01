/** @jsxImportSource react */
// The foreman's advice on what an item waits for: what it advises and why. The wait's own form has the buttons.
import { useState } from 'react'

import type { Foreman } from '../../client/factory/foreman.ts'
import { dropAnswer, keptAnswer, useKeepAnswer } from '../../client/scope.ts'
import { t } from '../../i18n/index.ts'
import { type FactoryItem, needOf } from '../../protocol.ts'
import { AskCard } from '../chat/cards.tsx'
import { Chev } from '../ui/icons.tsx'

// A form's unsent words, kept by its stop: the feed and the ticket card hand the form to each other.
const draftKey = (i: FactoryItem, what: string) => `foreman/${i.project}/${i.key}/${needOf(i)?.id}/${what}`

// The human's word to the foreman: a question, or what to do otherwise. Refused: the text stays.
function AskForeman({
  i,
  ask,
  label = t('foreman.ask'),
  draft = 'ask',
}: {
  i: FactoryItem
  ask: (text: string) => Promise<unknown>
  label?: string
  draft?: string // whose words they are: a draft to one never goes to another
}) {
  return (
    <OwnWords
      k={draftKey(i, draft)}
      label={label}
      ask={ask}
    />
  )
}
// The human's own words, one line; k: whose draft it is; wait: what the send waits for, said while it runs.
export function OwnWords({
  k,
  label,
  ask,
  wait,
  bare = false,
  focus = false,
}: {
  k: string
  label: string
  ask: (text: string) => Promise<unknown>
  wait?: string
  bare?: boolean // it goes without words too
  focus?: boolean // opened by the human's press
}) {
  const [text, setText] = useState(() => keptAnswer(k)?.typed[0] ?? ''),
    [busy, setBusy] = useState(false)
  useKeepAnswer(k, () => (text ? { i: 0, picked: [], typed: [text] } : null))
  const none = busy || !(bare || text.trim())
  const send = () => {
    if (none) return
    setBusy(true)
    ask(text)
      .then(
        () => (setText(''), dropAnswer(k)),
        () => {},
      )
      .finally(() => setBusy(false))
  }
  return (
    <form
      className="hrow gap-1"
      onSubmit={(e) => (e.preventDefault(), send())}
    >
      <input
        className="input grow"
        autoFocus={focus}
        aria-label={label}
        placeholder={label}
        maxLength={4000}
        value={text}
        onChange={(e) => setText(e.target.value)}
      />
      <button
        className="btn sm"
        disabled={none}
      >
        {t('foreman.send')}
      </button>
      {busy && wait && <span className="meta">{wait}</span>}
    </form>
  )
}

const Talk = ({ f }: { f: Foreman }) =>
  f.talk.map((x, n) => (
    <div
      key={n}
      className="fac-said"
    >
      <span className="xs muted">{x.who}</span>
      <div>{x.text}</div>
    </div>
  ))

// ask: the human's word to it.
export function ForemanCard({ f, i, ask }: { f: Foreman; i: FactoryItem; ask: (text: string) => Promise<unknown> }) {
  const field = f.asks && (
    <AskForeman
      i={i}
      ask={ask}
    />
  )
  if (f.tone === 'muted' && !f.talk.length)
    return (
      <>
        <div
          className="muted"
          data-foreman
        >
          {f.head}
        </div>
        {field}
      </>
    )
  return (
    <AskCard
      head={<b>{f.head}</b>}
      label={f.head}
      className="fac-foreman"
      foot={field}
    >
      {f.reason && <div>{f.reason}</div>}
      {(f.quotes.length > 0 || f.cost) && (
        <details>
          <summary>
            <Chev />
            {t('foreman.basis')}
          </summary>
          {f.quotes.map((q, n) => (
            <blockquote key={n}>
              <span className="xs muted">{q.who}</span>
              <div>{q.text}</div>
            </blockquote>
          ))}
          {f.cost && <div className="xs muted">{f.cost}</div>}
        </details>
      )}
      <Talk f={f} />
      {f.does && <div className="xs muted">{f.does}</div>}
    </AskCard>
  )
}
