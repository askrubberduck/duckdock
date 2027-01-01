/** @jsxImportSource react */
// The parts that the foreman's cards share: an answer's button and the talk.
import type { ReactNode } from 'react'

import type { Foreman } from '../../client/factory/foreman.ts'
import { t } from '../../i18n/index.ts'

// best: the foreman's own pick. more: between its label and what it does.
export const answer = ({
  k,
  label,
  does,
  best,
  go,
  more,
}: {
  k?: string | number // its key in a list
  label: string
  does: string
  best?: boolean
  go: () => unknown
  more?: ReactNode
}) => (
  <button
    key={k}
    className="fac-opt"
    data-best={best || undefined}
    onClick={() => void go()}
  >
    <span className="spread">
      <b>{label}</b>
      {best && <span className="accent">{t('factory.feed.best')}</span>}
    </span>
    {more}
    <span className="muted">{does}</span>
  </button>
)
export const Talk = ({ f }: { f: Foreman }) =>
  f.talk.map((x, n) => (
    <div
      key={n}
      className="fac-said"
    >
      <span className="xs muted">{x.who}</span>
      <div>{x.text}</div>
    </div>
  ))
