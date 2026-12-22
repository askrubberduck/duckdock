/** @jsxImportSource react */
// The foreman's advice on a parked item: what it advises and why, one main button, the other acts in a menu.
import { useState, type ReactNode } from 'react'

import type { Foreman } from '../client/foreman.ts'
import { resolveLabel, type ResolveAct } from '../client/lane.ts'
import { t } from '../i18n/index.ts'
import type { FactoryAct, FactoryItem } from '../protocol.ts'
import { AskCard } from './chat-cards.tsx'
import { Icon } from './ui/icons.tsx'
import { MenuButton } from './ui/menu.tsx'

// The human's word to the foreman: a question, or what to do otherwise. Refused: the text stays.
function AskForeman({ ask }: { ask: (text: string) => Promise<unknown> }) {
  const [text, setText] = useState(''),
    [busy, setBusy] = useState(false)
  const send = () => {
    if (!text.trim() || busy) return
    setBusy(true)
    ask(text)
      .then(
        () => setText(''),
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
        aria-label={t('foreman.ask')}
        placeholder={t('foreman.ask')}
        maxLength={4000}
        value={text}
        onChange={(e) => setText(e.target.value)}
      />
      <button
        className="btn sm"
        disabled={busy || !text.trim()}
      >
        {t('foreman.send')}
      </button>
    </form>
  )
}

// go: an act pressed; note: the field for the builder's note, shown with rework; ask: the human's word to it.
export function ForemanCard({
  f,
  i,
  go,
  prim,
  note,
  ask,
}: {
  f: Foreman
  i: FactoryItem
  go: (a: ResolveAct) => unknown
  prim: (f: () => unknown) => () => unknown
  note: ReactNode
  ask: (text: string) => Promise<unknown>
}) {
  const { act } = f,
    [writing, setWriting] = useState(false), // rework picked over the advice: its note first
    main = writing ? 'rework' : act // the shortcut's too
  const field = f.asks && <AskForeman ask={ask} />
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
      foot={
        <>
          {act && main && (
            <>
              {main === 'rework' && note}
              <button
                className="btn sm solid"
                onClick={prim(() => go(main))}
              >
                {resolveLabel(i, main)}
              </button>
              {main !== act && (
                <button
                  className="btn sm"
                  onClick={() => go(act)}
                >
                  {resolveLabel(i, act)}
                </button>
              )}
              {f.rest.length > 0 && (
                <MenuButton
                  className="btn sm"
                  items={() =>
                    f.rest.map((a) => ({
                      label: resolveLabel(i, a),
                      danger: a === 'drop',
                      act: () => (a === 'rework' ? setWriting(true) : void go(a)),
                    }))
                  }
                >
                  {t('foreman.other')}
                  <Icon name="chevronDown" />
                </MenuButton>
              )}
            </>
          )}
          {field}
        </>
      }
    >
      {f.reason && <div>{f.reason}</div>}
      {f.missing && <div>{f.missing}</div>}
      {f.quotes.length > 0 && (
        <details>
          <summary>
            <span className="chev">›</span>
            {t('foreman.basis')}
          </summary>
          {f.quotes.map((q, n) => (
            <blockquote key={n}>
              <span className="xs muted">{q.who}</span>
              <div>{q.text}</div>
            </blockquote>
          ))}
        </details>
      )}
      {f.talk.map((x, n) => (
        <div
          key={n}
          className="fac-said"
        >
          <span className="xs muted">{x.who}</span>
          <div>{x.text}</div>
        </div>
      ))}
      {f.does && <div className="xs muted">{f.does}</div>}
    </AskCard>
  )
}

// The card with the note's field of its own, where the screen keeps no notes (a ticket's page).
export function ForemanNeed({
  f,
  i,
  send,
  resolve,
  ask,
}: Pick<Parameters<typeof ForemanCard>[0], 'f' | 'i' | 'ask'> & {
  send: (a: FactoryAct) => unknown
  resolve: (a: Exclude<ResolveAct, 'rework'>) => unknown
}) {
  const [note, setNote] = useState(f.note ?? '')
  return (
    <ForemanCard
      f={f}
      i={i}
      ask={ask}
      prim={(go) => go}
      go={(a) => (a === 'rework' ? send({ do: a, ...(note.trim() && { note: note.trim() }) }) : resolve(a))}
      note={
        <textarea
          className="input"
          aria-label={t('factory.reworkNote')}
          placeholder={t('factory.reworkNote')}
          value={note}
          onChange={(e) => setNote(e.target.value)}
        />
      }
    />
  )
}
