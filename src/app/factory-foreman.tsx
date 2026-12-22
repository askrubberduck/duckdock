/** @jsxImportSource react */
// The foreman's advice on a parked item: what it advises and why, one main button, the other acts in a menu.
import { useState, type ReactNode } from 'react'

import type { Foreman } from '../client/foreman.ts'
import { resolveLabel, type ResolveAct } from '../client/lane.ts'
import { t } from '../i18n/index.ts'
import type { FactoryItem } from '../protocol.ts'
import { AskCard } from './chat-cards.tsx'
import { Icon } from './ui/icons.tsx'
import { MenuButton } from './ui/menu.tsx'

// go: an act pressed; note: the field for the builder's note, shown with rework.
export function ForemanCard({
  f,
  i,
  go,
  prim,
  note,
}: {
  f: Foreman
  i: FactoryItem
  go: (a: ResolveAct) => unknown
  prim: (f: () => unknown) => () => unknown
  note: ReactNode
}) {
  const { act } = f,
    [writing, setWriting] = useState(false), // rework picked over the advice: its note first
    main = writing ? 'rework' : act // the shortcut's too
  if (f.tone === 'muted')
    return (
      <div
        className="muted"
        data-foreman
      >
        {f.head}
      </div>
    )
  return (
    <AskCard
      head={<b>{f.head}</b>}
      label={f.head}
      className="fac-foreman"
      foot={
        act
        && main && (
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
        )
      }
    >
      <div>{f.reason}</div>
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
      {f.does && <div className="xs muted">{f.does}</div>}
    </AskCard>
  )
}
