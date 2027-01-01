/** @jsxImportSource react */
// Popover and the popup menu on it (dropdowns, right-click, chips), segmented buttons, and a filterable pick list
// (palette, folder picker).
import {
  Fragment,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type HTMLAttributes,
  type ReactNode,
} from 'react'
import { createPortal } from 'react-dom'

import { fuzzy } from '../../client/store.ts'
import { t } from '../../i18n/index.ts'
import { imeKey } from '../keys.ts'
import { reduced } from '../prefs.ts'
import { Icon, type IconName } from './icons.tsx'
import { Empty, InBody, Switch } from './ui.tsx'

// checked set: a radio item. toggle set: a switch at the row's end, which leaves the menu open. null in a list: separator. sub: a submenu (→ / hover opens it). glyph: before the label;
// font: the label's, where a note (mono) or an aside (sans) gives the wrong one; note: a second line under it; aside: muted text at the row's end, on its line; end: a control at the row's end (its clicks
// stay its own; a button's closes the menu after its act). bare: the glyph alone shows,
// the label is its name (a colour swatch). alt: what a ⌘-click (ctrl elsewhere) does in place of act. keep: its pick leaves
// the menu open (an act that shows its progress in it).
interface MenuItem {
  label: string
  font?: 'mono' | 'sans'
  bare?: boolean
  hint?: string
  title?: string
  kbd?: string
  danger?: boolean
  disabled?: boolean
  checked?: boolean
  toggle?: boolean
  sub?: MenuItems
  act?: () => void
  alt?: () => void
  keep?: boolean
  glyph?: ReactNode
  note?: ReactNode
  aside?: string
  end?: ReactNode
}
type Head = { title: string; note: string } // what the menu chooses
export type MenuItems = (MenuItem | null)[]
export type Anchor = { x: number; y: number } | DOMRect

type Box = { left: number; right: number; top: number; bottom: number }
type Frame = { L: number; R: number; T: number; B: number }
// The frame a popover keeps inside, 4 px in: the box of style.css's .frame-probe, which the frame block sizes (the
// notch, the band or the bottom inset, the keyboard). Laid out, not parsed: the frame's variables are expressions.
export function frameOf(w: Window): Frame {
  const d = w.document
  let probe = d.querySelector<HTMLElement>('.frame-probe')
  if (!probe) ((probe = d.createElement('div')), (probe.className = 'frame-probe'), d.body.append(probe))
  const r = probe.getBoundingClientRect()
  return { L: r.left + 4, R: r.right - 4, T: r.top + 4, B: r.bottom - 4 }
}
// stretch's width: the anchor's, no wider than the frame (a full-width composer beside a notch)
export const stretchW = (aw: number, w: Window) => {
  const f = frameOf(w)
  return Math.min(aw, f.R - f.L)
}
// Where a w × h popover goes at anchor a inside frame f: below it, above it (up) or beside it (right). Above or below,
// the other way when that has more room and this one is short; room: the height it gets (its max-height when shorter
// than it is); side: where it went (beside with no room on the right: left).
export function place(a: Box, w: number, h: number, f: Frame, side = 'down') {
  const beside = side === 'right',
    below = f.B - (beside ? a.top : a.bottom),
    above = a.top - f.T
  const up = !beside && (side === 'up' ? h <= above || above >= below : h > below && above > below)
  const room = Math.max(0, Math.min(f.B - f.T, beside ? f.B - f.T : up ? above : below)), // an anchor off the frame: all of it
    fit = Math.min(h, room)
  const at = beside ? a.right : a.left,
    flip = at + w > f.R
  const left = Math.max(f.L, !flip ? at : beside ? a.left - w : f.R - w) // an anchor in a closed drawer is left of the frame
  const top = Math.max(f.T, Math.min(beside ? a.top : up ? a.top - fit : a.bottom, f.B - fit))
  return { left, top, room, side: beside ? (flip ? 'left' : 'right') : up ? 'up' : 'down' }
}
// A popover's element placed at anchor a in window w (Popover; phone-harness places its frames' the same way): as tall
// as its content and its own CSS cap allow, no taller than the room it gets. data-side: the side it went, which its
// entrance moves from (ui-overlay.css).
export function placePop(el: HTMLElement, a: Box, side: string, w: Window) {
  el.style.maxHeight = ''
  // the layout size, not the box on screen: the entrance scales that one
  const h = el.offsetHeight,
    p = place(a, el.offsetWidth, h, frameOf(w), side)
  if (h > p.room) el.style.maxHeight = `${p.room}px`
  Object.assign(el.style, { left: `${p.left}px`, top: `${p.top}px` })
  el.dataset.side = p.side
}

const ENTER: Record<string, string> = { down: '0 -2px', up: '0 2px', right: '-2px 0', left: '2px 0' }
// A floating surface (position: fixed) at its anchor, flipped to stay on screen: below it (a dropdown), beside it (side
// "right": a submenu) or above it (side "up"). anchor as a function: read from the popover's element once mounted (its
// parent's box). It closes on Esc and, unless nested (a submenu, which its root covers), on a press outside it (an
// opener's press toggles it instead; a press in another popover, such as a menu that it opened into body, is inside) or
// the window losing focus. focus: it takes the focus (unless a child took it) and
// gives it back on close; without, the focused field keeps it, and a press in that field leaves it open.
// stretch: as wide as the anchor.
export function Popover({
  anchor,
  close,
  side = 'down',
  nested,
  focus = true,
  stretch,
  className = '',
  onKeyDown,
  children,
  ...rest
}: {
  anchor: Anchor | ((el: HTMLElement) => Anchor)
  close: () => void
  side?: 'down' | 'right' | 'up'
  nested?: boolean
  focus?: boolean
  stretch?: boolean
  children: ReactNode
} & HTMLAttributes<HTMLDivElement>) {
  const ref = useRef<HTMLDivElement>(null)
  const [prev] = useState(() => globalThis.document?.activeElement as HTMLElement | null) // no document: a server render (tests)
  const shut = useRef(close)
  shut.current = close
  const live = useRef({ anchor, side, stretch })
  live.current = { anchor, side, stretch }
  const position = () => {
    const el = ref.current
    if (!el) return
    const { anchor: an, side: s, stretch: st } = live.current
    const at = typeof an === 'function' ? an(el) : an
    const a = at instanceof DOMRect ? at : { left: at.x, right: at.x, top: at.y, bottom: at.y, width: 0 }
    el.style.left = '-9999px'
    if (st) el.style.width = `${stretchW(a.width, window)}px`
    placePop(el, a, s, window)
  }
  // placed on every render (its content may change its size), measured offscreen: hidden would not take focus
  useLayoutEffect(position)
  // re-place when the viewport or soft keyboard moves the anchor or changes the frame
  useEffect(() => {
    const vv = globalThis.visualViewport
    addEventListener('resize', position)
    vv?.addEventListener('resize', position)
    vv?.addEventListener('scroll', position)
    return () => {
      removeEventListener('resize', position)
      vv?.removeEventListener('resize', position)
      vv?.removeEventListener('scroll', position)
    }
  }, [])
  // the entrance, once placed: from the side it went; reduced motion, a fade alone
  useLayoutEffect(() => {
    const el = ref.current!,
      from = ENTER[el.dataset.side ?? 'down']
    el.animate?.([reduced() ? { opacity: 0 } : { opacity: 0, translate: from, scale: 0.98 }, {}], {
      duration: 100,
      easing: 'ease',
    })
  }, [])
  useLayoutEffect(() => {
    const el = ref.current!
    if (focus && !el.contains(document.activeElement)) el.focus()
    if (nested || !focus) return
    return () => {
      const a = document.activeElement
      if (!a || a === document.body || el.contains(a)) prev?.focus?.()
    }
  }, [])
  useEffect(() => {
    if (nested) return
    const down = (e: MouseEvent) => {
      const el = e.target as Element
      if (
        !ref.current?.contains(el)
        && !el.closest?.('.pop, [aria-haspopup][aria-expanded="true"]')
        && !(!focus && prev?.contains(el))
      )
        shut.current()
    }
    const blur = () => shut.current()
    document.addEventListener('mousedown', down, true)
    window.addEventListener('blur', blur)
    return () => (document.removeEventListener('mousedown', down, true), window.removeEventListener('blur', blur))
  }, [])
  return (
    <div
      ref={ref}
      tabIndex={-1}
      className={`pop ${className}`}
      {...rest}
      onKeyDown={(e) => {
        onKeyDown?.(e)
        if (e.key === 'Escape' && !e.defaultPrevented) (e.preventDefault(), e.stopPropagation(), shut.current())
      }}
    >
      {children}
    </div>
  )
}

// Whether a key picks the highlighted item: Enter, or Space once the human moved the highlight (a menu a key opened on
// its first item takes no stray Space); never a held key's repeat.
export const menuPicks = (e: { key: string; repeat: boolean }, idx: number, moved: boolean) =>
  idx >= 0 && !e.repeat && (e.key === 'Enter' || (e.key === ' ' && moved))
export function Menu({
  anchor,
  items,
  close,
  back,
  right,
  first,
  foot,
  head,
}: {
  anchor: Anchor | ((el: HTMLElement) => Anchor)
  items: MenuItems
  close: () => void
  back?: () => void
  right?: boolean // opens beside its anchor, as a submenu (a sidebar row's)
  first?: boolean // its first item highlighted: Enter picks it
  foot?: string // a line under its items
  head?: Head // over them
}) {
  const rows = useRef<(HTMLDivElement | null)[]>([])
  const ids = useId() // an item's id: the menu, which keeps the focus, names the highlighted one (aria-activedescendant)
  // first: the checked item (a radio menu's current value), else the first live one
  const firstAt = () => {
    const c = items.findIndex((x) => x?.checked && !x.disabled)
    return c >= 0 ? c : items.findIndex((x) => x && !x.disabled)
  }
  const [idx, setIdx] = useState(() => (first ? firstAt() : -1)),
    [moved, setMoved] = useState(!first)
  const [open, setOpen] = useState<{ i: number; at: DOMRect } | null>(null)
  const radio = items.some((x) => x?.checked !== undefined)

  // the rows that the arrows visit: an off row with its own buttons too, for the buttons
  const live = items.flatMap((x, i) => (x && (!x.disabled || x.end) ? [i] : []))
  const openSub = (i: number) => setOpen({ i, at: rows.current[i]!.getBoundingClientRect() })
  // A context menu can appear under a stationary pointer. Only motion expresses hover intent.
  const submenu = open && items[open.i]
  const pending = useRef<{ row: number; timer: number } | null>(null)
  const cancelHover = () => {
    if (pending.current) window.clearTimeout(pending.current.timer)
    pending.current = null
  }
  useEffect(() => cancelHover, [])
  const hover = (i: number) => {
    if (pending.current?.row === i || (open?.i === i && idx === i)) return
    cancelHover()
    // the old row hides its buttons: the keys stay the menu's
    const el = document.activeElement
    if (i !== idx && el?.closest('.mi-end')) el.closest<HTMLElement>('.menu')?.focus()
    setIdx(i)
    const item = items[i]
    if (!open && (!item?.sub || item.disabled)) return
    // Keep the current submenu while the pointer crosses a neighbour on its way there.
    const timer = window.setTimeout(() => {
      pending.current = null
      if (item?.sub && !item.disabled && rows.current[i]) openSub(i)
      else setOpen(null)
    }, 150)
    pending.current = { row: i, timer }
  }
  const pick = (i: number) => {
    cancelHover()
    const it = items[i]
    if (!it || it.disabled) return
    if (it.sub) {
      setIdx(i)
      return openSub(i)
    }
    if (!it.keep && it.toggle === undefined) close()
    it.act?.()
  }
  // in body: an ancestor's mask (.chat's fade) or transform clips even a fixed popover; no document: a server render (tests).
  // A submenu stays inside its root's element: in body it would be outside the root, whose press-outside closes the tree
  // on mousedown, before the submenu's click.
  const portal = (x: ReactNode) => (globalThis.document && !back ? createPortal(x, document.body) : x)
  return portal(
    <Popover
      anchor={anchor}
      close={back ?? close}
      side={back || right ? 'right' : 'down'}
      nested={!!back}
      role="menu"
      className="menu"
      aria-labelledby={head && `${ids}-title`}
      aria-describedby={head && `${ids}-note`}
      aria-activedescendant={items[idx] ? `${ids}-${idx}` : undefined}
      onContextMenu={(e) => e.preventDefault()}
      onKeyDown={(e) => {
        e.stopPropagation()
        cancelHover()
        const k = e.key,
          menu = e.currentTarget,
          // a row's own buttons (its `end`): → goes into them, ← and → move along them, ← at the first goes back to the row
          ends = [...(rows.current[idx]?.querySelectorAll<HTMLElement>('.mi-end button') ?? [])],
          at = ends.indexOf(document.activeElement as HTMLElement)
        if (at >= 0 && (k === 'Enter' || k === ' ')) return // the button's own click
        if (
          (k === 'ArrowRight' || k === 'ArrowLeft')
          && !items[idx]?.sub
          && (at >= 0 || (k === 'ArrowRight' && ends[0]))
        ) {
          const to = ends[at + (k === 'ArrowRight' ? 1 : -1)]
          if (to || at === 0) (to ?? menu).focus()
        } else if (k === 'ArrowDown' || k === 'ArrowUp') {
          if (at >= 0) menu.focus()
          const n = live.indexOf(idx)
          setIdx(live[k === 'ArrowDown' ? (n + 1) % live.length : n <= 0 ? live.length - 1 : n - 1] ?? -1)
          setMoved(true)
        } else if (k === 'Enter' || k === ' ') menuPicks(e, idx, moved) && pick(idx)
        else if (k === 'ArrowRight' && items[idx]?.sub) openSub(idx)
        else if (k === 'ArrowLeft' && back) back()
        else if (k === 'Escape') return // the Popover's
        else if (k !== 'Tab') return
        e.preventDefault()
      }}
    >
      {head && (
        <p className="mi-head">
          <b id={`${ids}-title`}>{head.title}</b>
          <span id={`${ids}-note`}>{head.note}</span>
        </p>
      )}
      {items.map((it, i) =>
        it ? (
          <div
            key={i}
            id={`${ids}-${i}`}
            ref={(el) => void (rows.current[i] = el)}
            role={
              it.toggle !== undefined ? 'menuitemcheckbox' : it.checked === undefined ? 'menuitem' : 'menuitemradio'
            }
            aria-checked={it.toggle ?? it.checked}
            aria-haspopup={it.sub ? 'menu' : undefined}
            aria-expanded={it.sub ? open?.i === i : undefined}
            aria-disabled={it.disabled}
            aria-label={it.bare ? it.label : undefined}
            title={it.title ?? (it.bare ? it.label : undefined)}
            className={`mi${i === idx ? ' is-hover' : ''}${it.checked ? ' on' : ''}${it.danger ? ' danger' : ''}${it.disabled ? ' off' : ''}`}
            onMouseMove={(e) => {
              if (e.movementX || e.movementY) hover(i)
            }}
            onMouseLeave={() => {
              if (pending.current && open) setIdx(open.i)
              cancelHover()
            }}
            onClick={(e) => (it.alt && !it.disabled && (e.metaKey || e.ctrlKey) ? (close(), it.alt()) : pick(i))}
          >
            {radio && <span className="mi-check">{it.checked && <Icon name="check" />}</span>}
            {it.glyph}
            {!it.bare && (
              <span
                className="mi-label"
                data-font={it.font}
              >
                {it.label}
                {it.hint && <span className="muted"> {it.hint}</span>}
                {it.note && <span className="mi-note">{it.note}</span>}
              </span>
            )}
            {it.aside && <span className="mi-aside">{it.aside}</span>}
            {it.kbd && <kbd>{it.kbd}</kbd>}
            {it.end && (
              <span
                className="mi-end"
                onClick={(e) => (e.stopPropagation(), (e.target as Element).closest?.('button') && close())}
              >
                {it.end}
              </span>
            )}
            {it.toggle !== undefined && (
              <Switch
                checked={it.toggle}
                readOnly
                tabIndex={-1}
                aria-hidden
              />
            )}
            {it.sub && (
              <span className="muted">
                <Icon name="chevronRight" />
              </span>
            )}
          </div>
        ) : (
          <div
            key={i}
            className="mi-sep"
            role="separator"
          />
        ),
      )}
      {foot && (
        <>
          <div className="mi-sep" />
          <p className="mi-foot">{foot}</p>
        </>
      )}
      {open && submenu?.sub && !submenu.disabled && (
        <Menu
          anchor={open.at}
          items={submenu.sub}
          close={close}
          back={() => (rows.current[open.i]?.parentElement?.focus(), setOpen(null))}
        />
      )}
    </Popover>,
  )
}

// A button that opens a dropdown menu; items are built when it opens. label: the name of an icon-only button (its tooltip too).
// onOpen: runs as it opens (a list it loads then); right: the menu opens beside it.
export function MenuButton({
  items,
  children,
  className,
  title,
  label,
  disabled,
  first,
  onOpen,
  right,
  foot,
  head,
}: {
  items: () => MenuItems
  children: ReactNode
  className?: string
  title?: string
  label?: string
  disabled?: boolean
  first?: boolean // opened by a key (a click without a pointer, e.detail 0): its first item highlighted
  onOpen?: () => void
  right?: boolean
  foot?: string
  head?: Head
}) {
  const btn = useRef<HTMLButtonElement>(null),
    at = useRef<DOMRect | null>(null)
  const [open, setOpen] = useState(false),
    [byKey, setByKey] = useState(false)
  return (
    <>
      <button
        ref={btn}
        type="button"
        className={className}
        title={title ?? label}
        aria-label={label}
        disabled={disabled}
        aria-haspopup="menu"
        aria-expanded={open}
        onMouseDown={(e) => e.preventDefault()} // focus stays put; the menu returns it there
        onClick={(e) => (
          setByKey(e.detail === 0),
          open ? setOpen(false) : (onOpen?.(), (at.current = e.currentTarget.getBoundingClientRect()), setOpen(true))
        )}
      >
        {children}
      </button>
      {open && (
        <Menu
          anchor={() => btn.current?.getBoundingClientRect() ?? at.current!}
          items={items()}
          close={() => setOpen(false)}
          first={first && byKey}
          right={right}
          foot={foot}
          head={head}
        />
      )}
    </>
  )
}

// icon: Seg shows it in place of the label, which becomes the button's name and tooltip.
interface Choice<V extends string> {
  value: V
  label: string
  hint?: string
  disabled?: boolean
  title?: string
  icon?: IconName
  sep?: boolean // Chip: it starts a new group
}

// Current value + ▾, picks from a radio menu. name: also a hidden form field.
export function Chip<V extends string>({
  value,
  options,
  onChange,
  prefix,
  name,
  title,
  warn,
  onOpen,
}: {
  value: V
  options: Choice<V>[]
  onChange: (v: V) => void
  prefix?: string
  name?: string
  title?: string
  warn?: boolean
  onOpen?: () => void
}) {
  const label = options.find((o) => o.value === value)?.label ?? value
  return (
    <>
      {name && (
        <input
          type="hidden"
          name={name}
          value={value}
        />
      )}
      <MenuButton
        className={warn ? 'chip warn' : 'chip'}
        title={title}
        onOpen={onOpen}
        items={() =>
          options.flatMap((o, i) => [
            ...(o.sep && i > 0 ? [null] : []),
            {
              label: o.label,
              hint: o.hint,
              disabled: o.disabled,
              checked: o.value === value,
              act: () => onChange(o.value),
            },
          ])
        }
      >
        {prefix && <span className="muted">{prefix}</span>}
        {label}
        <Icon
          name="chevronDown"
          size={12}
        />
      </MenuButton>
    </>
  )
}

// Two or three exclusive options as joined buttons.
export function Seg<V extends string>({
  value,
  options,
  onChange,
  name,
  label,
  className,
}: {
  value: V
  options: Choice<V>[]
  onChange: (v: V) => void
  name?: string
  label?: string
  className?: string
}) {
  return (
    <span
      className={className ? `seg ${className}` : 'seg'}
      role="radiogroup"
      data-name={name}
      aria-label={label}
    >
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={o.value === value}
          className={o.value === value ? 'on' : ''}
          disabled={o.disabled}
          title={o.title ?? (o.icon && o.label)}
          aria-label={o.icon && o.label}
          onClick={() => onChange(o.value)}
        >
          {o.icon ? (
            <Icon
              name={o.icon}
              size={14}
            />
          ) : (
            o.label
          )}
        </button>
      ))}
    </span>
  )
}

// Joined buttons that each turn on and off, several on at once (a kit's groups).
export function Toggles<V extends string>({
  on,
  options,
  onChange,
  label,
  disabled,
}: {
  on: readonly V[]
  // off: shown faint, still picked; wait: shown on and faint, not on yet; title: also in its accessible name
  options: { value: V; label: string; title?: string; off?: boolean; wait?: boolean }[]
  onChange: (v: V) => void
  label?: string
  disabled?: boolean
}) {
  return (
    <span
      className="seg"
      role="group"
      aria-label={label}
    >
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          aria-pressed={on.includes(o.value)}
          className={`${on.includes(o.value) || o.wait ? 'on' : ''}${o.off || o.wait ? ' off' : ''}`}
          title={o.title}
          aria-label={o.title && `${o.label}: ${o.title}`}
          disabled={disabled}
          onClick={() => onChange(o.value)}
        >
          {o.label}
        </button>
      ))}
    </span>
  )
}

// disabled: shown greyed, never picked. extra: a control at the row's end (its clicks stay its own).
export interface PickItem {
  id: string
  label: string
  group?: string
  groupNote?: string // a line under the group's heading: why its rows act as they do
  hint?: string
  kbd?: string
  badge?: string
  glyph?: ReactNode
  cls?: string
  keywords?: string
  disabled?: boolean
  extra?: ReactNode
  sub?: ReactNode // a second line under the label (a message hit's snippet)
  // The palette's two-line row (main-p2.html): title in place of the label on its first line, context (or sub) on its
  // second, aside and asideSub at the right. label and keywords still find and rank it.
  title?: string
  context?: string
  aside?: string
  asideSub?: string
}

// Matched characters of s (the fuzzy() subsequence, first fit) in bold.
function hl(s: string, q: string): ReactNode {
  if (!q) return s
  let j = 0
  return [...s].map((ch, i) => (j < q.length && ch.toLowerCase() === q[j] ? (j++, (<b key={i}>{ch}</b>)) : ch))
}

// A part of a two-line row: q's first run in it marked. A fuzzy match marks nothing: its scattered letters over two
// lines read as noise.
// Under two letters marks nothing; a string whose lower case changes its length is left plain.
const hlPart = (s: string, q: string): ReactNode => {
  const l = s.toLowerCase(),
    i = q.length > 1 && l.length === s.length ? l.indexOf(q) : -1
  return i < 0 ? s : [s.slice(0, i), <b key="q">{s.slice(i, i + q.length)}</b>, s.slice(i + q.length)]
}

// A label starting with q first, then one with a word starting with it, then containing it, then the fuzzy rest. Groups
// move as a whole, by their best item, so each heading shows once; the order holds within a rank.
const rank = (label: string, q: string) => {
  const l = label.toLowerCase()
  return l.startsWith(q) ? 0 : l.split(/[^\p{L}\p{N}]+/u).some((w) => w.startsWith(q)) ? 1 : l.includes(q) ? 2 : 3
}
function ranked<T extends PickItem>(xs: T[], q: string): T[] {
  if (!q) return xs
  const r = new Map(xs.map((x) => [x, rank(x.label, q)])),
    best = new Map<string | undefined, number>(),
    first = new Map<string | undefined, number>()
  xs.forEach(
    (x, i) => (
      best.set(x.group, Math.min(best.get(x.group) ?? 3, r.get(x)!)),
      first.has(x.group) || first.set(x.group, i)
    ),
  )
  const key = (x: T) => [best.get(x.group)!, first.get(x.group)!, r.get(x)!]
  return xs.toSorted((a, b) => key(a).reduce((d, v, i) => d || v - key(b)[i]!, 0))
}

// Input + list filtered with fuzzy() on filter (default: the input), in item order with group headings.
// onKey runs first and may preventDefault to take the key.
export function PickList<T extends PickItem>({
  items,
  q,
  setQ,
  filter = q,
  onPick,
  onKey,
  placeholder,
  empty,
  cur,
}: {
  items: T[]
  q: string
  setQ: (q: string) => void
  filter?: string
  onPick: (x: T) => void
  onKey?: (e: React.KeyboardEvent<HTMLInputElement>, sel: T | undefined) => void
  placeholder?: string
  empty?: ReactNode
  cur?: string // the current value's id: highlighted while nothing is typed
}) {
  const list = useRef<HTMLDivElement>(null)
  const listId = useId()
  const f = filter.toLowerCase()
  const shown = ranked(
    items.filter((x) => fuzzy(f, `${x.label} ${x.keywords ?? ''}`)),
    f,
  )
  const at = shown.findIndex((x) => x.id === cur),
    start = () => (f || at < 0 ? 0 : at)
  const [idx, setIdx] = useState(start)
  const i = Math.max(0, Math.min(idx, shown.length - 1))
  const sel = shown[i]
  useEffect(() => setIdx(start()), [f, items.length, cur])
  useLayoutEffect(
    () => void list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' }),
    [i, f],
  )
  return (
    <div className="pick">
      <input
        className="input"
        autoFocus
        value={q}
        placeholder={placeholder}
        spellCheck={false}
        autoComplete="off"
        role="combobox"
        aria-expanded
        aria-controls={listId}
        onChange={(e) => setQ(e.target.value)}
        onKeyDown={(e) => {
          onKey?.(e, sel)
          if (e.defaultPrevented) return
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault()
            if (shown.length) setIdx((i + (e.key === 'ArrowUp' ? -1 : 1) + shown.length) % shown.length)
          } else if (e.key === 'Enter' && !imeKey(e.nativeEvent) && sel && !sel.disabled) {
            e.preventDefault()
            onPick(sel)
          }
        }}
      />
      <div
        className="pick-list"
        id={listId}
        role="listbox"
        ref={list}
      >
        {shown.map((x, n) => (
          <Fragment key={x.id}>
            {x.group && x.group !== shown[n - 1]?.group && (
              <>
                <div className="pick-group">{x.group}</div>
                {x.groupNote && <div className="pick-group-note">{x.groupNote}</div>}
              </>
            )}
            <div
              role="option"
              aria-selected={n === i}
              aria-disabled={x.disabled}
              aria-label={
                x.title === undefined ? undefined : [x.title, x.context, x.aside, x.asideSub].filter(Boolean).join(', ')
              }
              className={`row ${x.cls ?? ''}${x.title !== undefined ? ' two' : ''}${x.disabled ? ' off' : ''}${n === i ? ' is-hover' : ''}`}
              onMouseMove={() => n !== i && setIdx(n)}
              onClick={() => !x.disabled && onPick(x)}
            >
              {x.glyph !== undefined && <span className="glyph">{x.glyph}</span>}
              {x.title !== undefined ? (
                <>
                  <span className="name">
                    <span className="trunc">{hlPart(x.title, f)}</span>
                    {x.context ? (
                      <span className="sub trunc">{hlPart(x.context, f)}</span>
                    ) : (
                      x.sub && <span className="sub trunc">{x.sub}</span>
                    )}
                  </span>
                  {(x.aside || x.asideSub) && (
                    <span className="aside">
                      <span>{x.aside}</span>
                      <span>{x.asideSub}</span>
                    </span>
                  )}
                </>
              ) : (
                <span className="name trunc">
                  {hl(x.label, f)}
                  {x.hint && <span className="muted"> {x.hint}</span>}
                  {x.sub && <span className="sub trunc">{x.sub}</span>}
                </span>
              )}
              {x.badge && <span className="badge">{x.badge}</span>}
              {x.kbd && <kbd>{x.kbd}</kbd>}
              {x.extra}
            </div>
          </Fragment>
        ))}
        {!shown.length && <Empty>{empty ?? t('pick.empty')}</Empty>}
      </div>
    </div>
  )
}

// Custom non-jumping Select: uses Popover + Menu (<8 options) or searchable PickList (8+ options, e.g. 20+ projects /
// 100+ hosts) so the OS native <select> popup never appears, while .dd-sel-sizer locks width to the widest option.
export function Select<V extends string>({
  value,
  options,
  onChange,
  label,
  id,
  name,
  disabled,
  className = '',
}: {
  value: V
  options: (Choice<V> & { aside?: string })[]
  onChange: (v: V) => void
  label?: string
  id?: string
  name?: string
  disabled?: boolean
  className?: string
}) {
  const [anchor, setAnchor] = useState<DOMRect | null>(null)
  const [q, setQ] = useState('')
  const cur = options.find((o) => o.value === value)
  const searchable = options.length >= 8
  return (
    <span className={`dd-sel${anchor ? ' open' : ''} ${className}`.trim()}>
      <button
        id={id}
        name={name}
        type="button"
        className="dd-sel-btn"
        aria-haspopup={searchable ? 'listbox' : 'menu'}
        aria-expanded={!!anchor}
        aria-label={label && `${label}: ${cur?.label ?? value}`}
        disabled={disabled}
        onClick={(e) => {
          setQ('')
          setAnchor(anchor ? null : e.currentTarget.getBoundingClientRect())
        }}
      >
        <span className="dd-sel-val">{cur?.label ?? value}</span>
        <span
          className="dd-sel-sizer"
          aria-hidden="true"
        >
          {options.map((o) => (
            <span key={o.value}>{o.label}</span>
          ))}
        </span>
      </button>
      {anchor
        && (searchable ? (
          // in body, as Menu's: inside a <label>, a click on an option would click the trigger again
          <InBody>
            <Popover
              anchor={anchor}
              close={() => setAnchor(null)}
              className="menu"
            >
              <PickList
                items={options
                  .filter((o) => !o.disabled)
                  .map((o) => ({ id: o.value, value: o.value, label: o.label, hint: o.aside }))}
                q={q}
                setQ={setQ}
                cur={value}
                onPick={(x) => {
                  onChange(x.value)
                  setAnchor(null)
                }}
              />
            </Popover>
          </InBody>
        ) : (
          <Menu
            anchor={anchor}
            close={() => setAnchor(null)}
            items={options.map((o) => ({
              label: o.label,
              aside: o.aside,
              checked: o.value === value,
              disabled: o.disabled,
              title: o.title,
              act: () => onChange(o.value),
            }))}
          />
        ))}
    </span>
  )
}
