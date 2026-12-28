/** @jsxImportSource react */
// What the human's helpers think of a case that the foreman advises on (client/foreman.ts Views).
import type { Views } from '../client/foreman.ts'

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
