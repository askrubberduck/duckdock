/** @jsxImportSource react */
// The parts that the foreman's cards share: an answer's button, the talk, and what the human's bots think of the case.
import type { ReactNode } from 'react'

import type { Foreman, Views } from '../../client/factory/foreman.ts'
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

export const Opinions = ({ v }: { v: Views }) =>
  v.rows.map((x, n) => (
    <blockquote
      key={n}
      data-side={v.open && x.off ? 'off' : 'on'}
    >
      <span className="xs muted">{[x.who, x.pick].filter(Boolean).join(' · ')}</span>
      <div>{x.text}</div>
    </blockquote>
  ))
// The helpers' opinions over the buttons: whole where they are not of one mind, else in one line.
export const Said = ({ v }: { v?: Views }) =>
  v?.head && (
    <>
      <p className={v.open && !v.calm ? 'warn' : 'muted'}>{v.open ? <b>{v.head}</b> : v.head}</p>
      {v.open && <Opinions v={v} />}
    </>
  )
