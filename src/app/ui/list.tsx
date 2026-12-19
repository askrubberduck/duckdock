/** @jsxImportSource react */
// The settings lists' one pattern: a row shows its state, its body opens below it. One row open at a time. A row has
// at most one action, in a slot of one width (act), so rows do not jump; a row without a body has no chevron. Keys:
// ↑↓ move between rows, → or Enter opens, ← or Esc closes (Esc in the body too). off: a row turned off, its cells faint.
import {
  createContext,
  useContext,
  useId,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from 'react'

import type { Role } from '../../client/look.ts'
import { t } from '../../i18n/index.ts'
import { Chev } from './icons.tsx'

type Open = { open?: string; toggle: (id: string, on?: boolean) => void; base: string; act: boolean }
const Ctx = createContext<Open>({ toggle: () => {}, base: '', act: false })

// cols: the cells' grid columns (fixed or fr, so rows line up); act: the action slot's width, none without it. open and
// setOpen: the open row by its id, when the page owns it (a deep link); else the list keeps it.
export function List({
  cols,
  act,
  head,
  label,
  open: own,
  setOpen: setOwn,
  className = '',
  children,
}: {
  cols: string
  act?: string
  head?: ReactNode[]
  label: string
  open?: string
  setOpen?: (id: string | undefined) => void
  className?: string
  children: ReactNode
}) {
  const [mine, setMine] = useState<string>()
  const open = setOwn ? own : mine
  const set = setOwn ?? setMine
  const toggle = (id: string, on = open !== id) => set(on ? id : open === id ? undefined : open)
  const keys = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    // A row's target: its chevron, or the row itself without a body.
    const rows = [...e.currentTarget.querySelectorAll<HTMLElement>(':scope > .ls-item > .ls-row')]
    const target = (r?: HTMLElement) => r?.querySelector<HTMLElement>(':scope > .ls-open') ?? r
    const i = rows.findIndex((r) => target(r) === document.activeElement)
    if (i < 0) return
    e.preventDefault()
    target(rows[Math.max(0, Math.min(rows.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)))])?.focus()
  }
  const style = { '--cols': `16px ${cols}${act ? ` ${act}` : ''}` } as CSSProperties
  return (
    <Ctx.Provider value={{ open, toggle, base: useId(), act: !!act }}>
      <div
        className={`ls ${className}`.trim()}
        role="list"
        aria-label={label}
        style={style}
        onKeyDown={keys}
      >
        {head && (
          <div
            className="ls-head"
            aria-hidden
          >
            <span />
            {head.map((h, i) => (
              <span key={i}>{h}</span>
            ))}
            {act && <span />}
          </div>
        )}
        {children}
      </div>
    </Ctx.Provider>
  )
}

// cells: one a column of the list's cols, the first its name; name: the row's name in words, in the chevron's label;
// '—' is an empty one, which a phone leaves out (style-phone.css);
// action: the slot's one button (the list's act).
export function ListRow({
  id,
  cells,
  action,
  body,
  off,
  name,
}: {
  id: string
  cells: ReactNode[]
  action?: ReactNode
  body?: ReactNode
  off?: boolean
  name: string
}) {
  const { open, toggle, base, act } = useContext(Ctx)
  const on = !!body && open === id
  const bodyId = `${base}-${id}`
  // A click on the row opens it, but not one on a control of its own.
  const click = (e: MouseEvent) =>
    body
    && !(e.target as Element).closest(
      'button:not(.ls-open), a, input, select, textarea, label, summary, [role=button], [role=switch], [contenteditable]',
    )
    && toggle(id)
  const key = (e: KeyboardEvent) => {
    const to =
      e.key === 'ArrowRight' || e.key === 'Enter'
        ? true
        : e.key === 'ArrowLeft' || e.key === 'Escape'
          ? false
          : undefined
    if (to === undefined || (to === on && e.key !== 'Enter')) return // a closed row's Esc reaches the screen
    e.preventDefault()
    if (to !== on) toggle(id, to)
  }
  // Esc in the open body closes the row (not the screen around it) and gives the chevron the focus.
  const esc = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'Escape' || !on || e.defaultPrevented) return
    e.preventDefault()
    toggle(id, false)
    e.currentTarget.parentElement?.querySelector<HTMLElement>(':scope > .ls-row > .ls-open')?.focus()
  }
  return (
    <div
      className={`ls-item${on ? ' open' : ''}${off ? ' off' : ''}`}
      role="listitem"
      data-id={id}
    >
      <div
        className="ls-row"
        tabIndex={body ? undefined : -1}
        onClick={click}
      >
        {body ? (
          <button
            type="button"
            className="ls-open"
            aria-expanded={on}
            aria-controls={on ? bodyId : undefined}
            aria-label={t('list.more', { name })}
            onKeyDown={key}
            onClick={(e) => (e.stopPropagation(), toggle(id))}
          >
            <Chev />
          </button>
        ) : (
          <span />
        )}
        {cells.map((c, i) => (
          <span
            key={i}
            className={i ? (c === '—' ? 'ls-cell ls-none' : 'ls-cell') : 'ls-cell ls-name'}
          >
            {c}
          </span>
        ))}
        {act && <span className="ls-act">{action}</span>}
      </div>
      {on && (
        <div
          className="ls-body"
          id={bodyId}
          onKeyDown={esc}
        >
          {body}
        </div>
      )}
    </div>
  )
}

// A state's dot in its role. hollow: off or away; pulse: in progress.
export const StatusDot = ({ role, hollow, pulse }: { role: Role; hollow?: boolean; pulse?: boolean }) => (
  <span className={`dot ${role}${hollow ? ' hollow' : ''}${pulse ? ' pulse' : ''}`} />
)
// A row's state: a dot in its role and a word (client/look.ts). hollow: off or away; pulse: in progress.
export const ListStatus = ({
  role,
  word,
  hollow,
  pulse,
}: {
  role: Role
  word: string
  hollow?: boolean
  pulse?: boolean
}) => (
  <span
    className="ls-st"
    title={word} // a long one (an error) is cut in its cell
  >
    <StatusDot
      role={role}
      hollow={hollow}
      pulse={pulse}
    />{' '}
    <span className={role}>{word}</span>
  </span>
)
