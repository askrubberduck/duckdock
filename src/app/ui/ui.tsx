/** @jsxImportSource react */
// Small components whose markup or behavior repeats: IconButton, Dialog, DialogX, dialogFoot, ConfirmDialog, Confirm, Tabs, Switch,
// Checkbox, ScopeControl, Decision, Empty, Stat, Boundary, Fold, TicketChip, InBody, SplitAction, ProjectIcon.
// Everything else is a class of the design system in ui.css: .btn (solid, accent, danger, ghost, plan, sm), .input,
// .textarea, .combo, .chip, .meta, .dot, .badge-need, .pr-badge, .banner, .toast, .card, .section, .row, .table,
// .drag-handle, .drop-zone, .spin.
import {
  Component,
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type HTMLAttributes,
  type InputHTMLAttributes,
  type MouseEvent,
  type ReactNode,
} from 'react'
import { createPortal } from 'react-dom'

import { placeLook, placeWord } from '../../client/look.ts'
import { msg } from '../../client/store.ts'
import { t } from '../../i18n/index.ts'
import type { Place } from '../../protocol.ts'
import { imeKey, letter } from '../keys.ts'
import { Chev, Icon, type IconName } from './icons.tsx'

// Borderless square button; label is its tooltip and accessible name.
export const IconButton = ({
  icon,
  label,
  className = '',
  ...rest
}: { icon: IconName; label: string } & ButtonHTMLAttributes<HTMLButtonElement>) => (
  <button
    type="button"
    className={`icon-btn ${className}`.trim()}
    title={label}
    aria-label={label}
    {...rest}
  >
    <Icon name={icon} />
  </button>
)

const FOCUSABLE =
  "button:not(:disabled), input:not(:disabled):not([type=hidden]), textarea:not(:disabled), select:not(:disabled), [tabindex]:not([tabindex='-1'])"

const DialogCtx = createContext<{ leave: () => void; busy: boolean }>(null!)

// Modal panel over a backdrop. Focus moves in on open (unless a child took it), Tab cycles inside, and
// focus returns where it was on close. Esc, the backdrop and DialogX close it: never while it is aria-busy, and a
// changed draft (dirty) asks first. ⌘Enter presses the enabled primary action, unless the caller's onKeyDown took it.
export function Dialog({
  className = '',
  onClose,
  dirty = false,
  children,
  onKeyDown,
  ...rest
}: { onClose: () => void; dirty?: boolean; children: ReactNode } & HTMLAttributes<HTMLDivElement>) {
  const ref = useRef<HTMLDivElement>(null)
  const [asking, setAsking] = useState(false)
  const busy = !!rest['aria-busy']
  const leave = () => busy || (dirty ? setAsking(true) : onClose())
  // On the document: a control disabled while it had the focus leaves it on the body. The top dialog takes Esc, before
  // the window's listeners (Settings' closes the whole screen).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || imeKey(e)) return
      if ([...document.querySelectorAll('.modal')].at(-1) !== ref.current) return
      e.preventDefault()
      e.stopPropagation()
      leave()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  })
  useLayoutEffect(() => {
    const prev = document.activeElement as HTMLElement | null
    const el = ref.current!
    if (!el.contains(document.activeElement)) el.focus()
    return () => {
      const a = document.activeElement
      if (!a || a === document.body || el.contains(a)) prev?.focus?.()
    }
  }, [])
  return (
    <DialogCtx.Provider value={{ leave, busy }}>
      <div
        className="modal-bg"
        onMouseDown={(e) => e.target === e.currentTarget && leave()}
      >
        <div
          ref={ref}
          role="dialog"
          aria-modal="true"
          tabIndex={-1}
          className={`dialog modal ${className}`.trim()}
          {...rest}
          onKeyDown={(e) => {
            onKeyDown?.(e)
            if (e.defaultPrevented) return
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
              const b = ref.current!.querySelector<HTMLButtonElement>(
                '.dialog-foot .solid:not(:disabled), .actions .solid:not(:disabled)',
              )
              if (b) (e.preventDefault(), b.click())
              return
            }
            if (e.key !== 'Tab') return
            const all = [...ref.current!.querySelectorAll<HTMLElement>(FOCUSABLE)]
            const edge = e.shiftKey ? all[0] : all.at(-1)
            if (!all.length || document.activeElement === edge || document.activeElement === ref.current) {
              e.preventDefault()
              ;(e.shiftKey ? all.at(-1) : all[0])?.focus()
            }
          }}
        >
          {children}
        </div>
      </div>
      {asking && (
        <ConfirmDialog
          text={t('settings.leaveQ')}
          label={t('settings.discardLeave')}
          act={onClose}
          close={() => setAsking(false)}
        />
      )}
    </DialogCtx.Provider>
  )
}

// A dialog's ×: closes it as Esc does.
export function DialogX() {
  const { leave, busy } = useContext(DialogCtx)
  return (
    <IconButton
      icon="x"
      label={`${t('settings.close')} (esc)`}
      disabled={busy}
      onClick={leave}
    />
  )
}

// Drag handle on the inner edge of a side column or the dock (its parent): edge is the parent's edge it sits on. The
// width (the dock's height) is set live while dragging and saved on release; a drag that loses its pointer or the window
// (a release missed outside it, or Esc) is undone, unsaved. Double-click or Home resets it (undefined), ←/→ (↑/↓) step 16px.
export function Resizer({
  edge,
  set,
  min,
  max,
  label,
}: {
  edge: 'left' | 'right' | 'top'
  set: (w: number | undefined) => void
  min: number
  max: () => number
  label: string
}) {
  const tall = edge === 'top'
  const dim = tall ? 'height' : 'width'
  const at = (e: { clientX: number; clientY: number }) => (tall ? e.clientY : e.clientX)
  const ref = useRef<HTMLDivElement>(null)
  // moved: a click alone saves nothing; was: the inline width to restore; ac: the drag's window listener
  const drag = useRef<{ x: number; w: number; was: string; ac: AbortController; moved?: boolean } | null>(null)
  const col = () => ref.current!.parentElement!
  const cur = () => col().getBoundingClientRect()[dim]
  const fit = (w: number) => Math.round(Math.min(Math.max(w, min), Math.max(min, max())))
  const toChat = edge === 'right' ? 1 : -1 // moving toward the chat widens the column (raises the dock)
  const show = (w: number) => ((col().style[dim] = `${w}px`), ref.current!.setAttribute('aria-valuenow', String(w)))
  const end = (save: boolean) => {
    const d = drag.current
    if (!d) return
    drag.current = null
    d.ac.abort()
    if (!d.moved) return
    if (save) set(fit(cur()))
    else col().style[dim] = d.was
  }
  const cancel = () => end(false)
  // The a11y values follow the column's size and the window's, never a render: reading the size right after each
  // commit forced a reflow per streamed event. A ResizeObserver calls back after layout, so its read forces none.
  // aria-valuemax reads no layout (min, and max's window size): set on each render, so a new min or max lands.
  const latest = useRef({ min, max })
  latest.current = { min, max }
  const top = () => {
    const { min, max } = latest.current
    ref.current!.setAttribute('aria-valuemax', String(Math.round(Math.max(min, max()))))
  }
  useLayoutEffect(top)
  useLayoutEffect(() => {
    const aria = () => (ref.current!.setAttribute('aria-valuenow', String(Math.round(cur()))), top())
    aria()
    const ro = new ResizeObserver(aria)
    ro.observe(col())
    addEventListener('resize', aria)
    return () => (ro.disconnect(), removeEventListener('resize', aria))
  }, [dim])
  return (
    <div
      ref={ref}
      role="separator"
      aria-orientation={tall ? 'horizontal' : 'vertical'}
      aria-label={label}
      aria-valuemin={min}
      tabIndex={0}
      className={`resizer at-${edge}`}
      onDoubleClick={() => set(undefined)}
      onPointerDown={(e) => {
        if (e.button !== 0) return
        e.preventDefault()
        e.currentTarget.setPointerCapture(e.pointerId)
        const ac = new AbortController()
        addEventListener('blur', cancel, { signal: ac.signal })
        // Esc drops the drag: the column takes back its start size
        addEventListener(
          'keydown',
          (k: KeyboardEvent) => k.key === 'Escape' && (k.preventDefault(), k.stopPropagation(), cancel()),
          { signal: ac.signal, capture: true },
        )
        drag.current = { x: at(e), w: cur(), was: col().style[dim], ac }
      }}
      onPointerMove={(e) => {
        const d = drag.current
        if (!d) return
        if (!(e.buttons & 1)) return cancel() // released where no pointerup reached us
        if (at(e) !== d.x) ((d.moved = true), show(fit(d.w + toChat * (at(e) - d.x))))
      }}
      onPointerUp={() => end(true)}
      onPointerCancel={cancel}
      onLostPointerCapture={cancel}
      onKeyDown={(e) => {
        if (e.key === 'Home') return (e.preventDefault(), set(undefined))
        const [less, more] = tall ? ['ArrowUp', 'ArrowDown'] : ['ArrowLeft', 'ArrowRight']
        if (e.key !== less && e.key !== more) return
        e.preventDefault()
        set(fit(cur() + (e.key === more ? 16 : -16) * toChat))
      }}
    />
  )
}

// ConfirmDialog's text: a question and what the act does.
export const asked = (q: string, note: string) => (
  <>
    <b>{q}</b>
    <br />
    {note}
  </>
)

// Asks before an irreversible or destructive act (a reversible one asks in place: Confirm): Cancel first with the
// focus, the act last (danger unless told it is not). y or ⌘Enter does it; n, Esc, Enter (on Cancel) or the backdrop
// cancels. preventDefault: the key must not land in the field that takes the focus next. alt: a second act between them.
export function ConfirmDialog({
  text,
  label = t('common.remove'),
  danger = true,
  off = false,
  act,
  alt,
  close,
}: {
  text: ReactNode
  label?: string
  danger?: boolean
  off?: boolean // the act is not possible now; Cancel is
  act: () => unknown
  alt?: { label: string; act: () => unknown }
  close: () => void
}) {
  const ok = () => off || (close(), act())
  return (
    <Dialog
      onClose={close}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) return (e.preventDefault(), ok())
        if (e.metaKey || e.ctrlKey || e.altKey) return
        if (letter(e) === 'y') (e.preventDefault(), ok())
        else if (letter(e) === 'n') (e.preventDefault(), close())
      }}
    >
      <p>{text}</p>
      <div className="dialog-foot">
        <button
          type="button"
          className="btn"
          autoFocus
          onClick={close}
        >
          {t('common.cancel')} <kbd>n</kbd>
        </button>
        {alt && (
          <button
            type="button"
            className="btn"
            onClick={() => (close(), alt.act())}
          >
            {alt.label}
          </button>
        )}
        <button
          type="button"
          className={danger ? 'btn danger' : 'btn solid'}
          disabled={off}
          onClick={ok}
        >
          {label} <kbd>y</kbd>
        </button>
      </div>
    </Dialog>
  )
}

// A drop on a row goes before it, or after it past its middle.
export const pastMiddle = (e: { clientY: number; currentTarget: Element }) => {
  const r = e.currentTarget.getBoundingClientRect()
  return e.clientY > r.top + r.height / 2
}

// A dialog's foot: its ghost cancel, the caller's own buttons, its one primary act. Called, not mounted.
export const dialogFoot = ({
  close,
  closing = t('common.cancel'),
  label,
  act,
  off,
  busy,
  children,
}: {
  close: () => void
  closing?: string
  label: string
  act: () => void
  off?: boolean
  busy?: boolean
  children?: ReactNode
}) => (
  <div className="dialog-foot">
    <button
      className="btn ghost"
      type="button"
      disabled={busy}
      onClick={close}
    >
      {closing}
    </button>
    {children}
    <button
      type="button"
      className="btn solid"
      disabled={off}
      onClick={act}
    >
      {label}
    </button>
  </div>
)

// A button that asks once more in place: label → Cancel (focused) + "label?" (Esc cancels).
// A button that asks once more before act; icon: an IconButton until armed.
export function Confirm({
  label,
  act,
  danger,
  icon,
}: {
  label: string
  act: () => unknown
  danger?: boolean
  icon?: IconName
}) {
  const [armed, setArmed] = useState(false)
  return armed ? (
    <span
      className="confirm"
      onKeyDown={(e) => e.key === 'Escape' && (e.preventDefault(), e.stopPropagation(), setArmed(false))}
    >
      <button
        className="btn"
        autoFocus
        onClick={() => setArmed(false)}
      >
        {t('common.cancel')}
      </button>
      <button
        className={danger ? 'btn danger' : 'btn'}
        onClick={() => (setArmed(false), act())}
      >
        {label}?
      </button>
    </span>
  ) : icon ? (
    <IconButton
      icon={icon}
      label={label}
      onClick={() => setArmed(true)}
    />
  ) : (
    <button
      className={danger ? 'btn danger' : 'btn'}
      onClick={() => setArmed(true)}
    >
      {label}
    </button>
  )
}

// Which ends of a sideways strip hide content: ui-tabs.css fades those ends.
const edges = (el: HTMLElement) => {
  el.toggleAttribute('data-more-l', el.scrollLeft > 1)
  el.toggleAttribute('data-more-r', el.scrollLeft + el.clientWidth < el.scrollWidth - 1)
}
// A row of underlined tabs that scrolls sideways (a mouse wheel too).
export function Tabs({
  label,
  className,
  children,
  ...rest
}: { label?: string; className?: string; children: ReactNode } & HTMLAttributes<HTMLDivElement>) {
  const ref = useRef<HTMLDivElement>(null)
  // the strip or a tab changes size (a window, a title, a tab that came or went): its ends again
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const ro = new ResizeObserver(() => edges(el))
    for (const x of [el, ...el.children]) ro.observe(x)
    return () => ro.disconnect()
  }, [children])
  return (
    <div
      {...rest}
      ref={ref}
      className={className ? `tabs ${className}` : 'tabs'}
      role="tablist"
      aria-label={label}
      onWheel={(e) => !e.deltaX && (e.currentTarget.scrollLeft += e.deltaY)}
      onScroll={(e) => edges(e.currentTarget)}
    >
      {children}
    </div>
  )
}
// One tab; close: a close button after it (its own focus stop), the tab and it underlined as one; extra: controls before the close.
export function Tab({
  on,
  close,
  closeLabel = t('tab.close'),
  extra,
  className = '',
  children,
  ...rest
}: {
  on: boolean
  close?: () => void
  closeLabel?: string
  extra?: ReactNode
} & ButtonHTMLAttributes<HTMLButtonElement>) {
  const cls = `tab${on ? ' on' : ''}${className && ` ${className}`}`,
    wrap = close || extra
  const b = (
    <button
      type="button"
      role="tab"
      aria-selected={on}
      className={wrap ? undefined : cls}
      {...rest}
    >
      {children}
    </button>
  )
  return wrap ? (
    <span className={cls}>
      {b}
      {extra}
      {close && (
        <button
          type="button"
          className="tab-x"
          title={closeLabel}
          aria-label={closeLabel}
          onClick={close}
        >
          <Icon
            name="x"
            size={12}
          />
        </button>
      )}
    </span>
  ) : (
    b
  )
}

// The tri-state checkbox: mixed shows a bar (a group partly picked).
export const Checkbox = ({ mixed, ...p }: { mixed?: boolean } & InputHTMLAttributes<HTMLInputElement>) => (
  <input
    type="checkbox"
    className="cb"
    ref={(el) => void (el && (el.indeterminate = !!mixed))}
    {...p}
  />
)

// A setting that another layer can set (all hosts → group → host): none of its own, the inherited value as text and
// the act that makes one; its own, the control and the act that drops it.
export function ScopeControl({
  own,
  inherited,
  act,
  label,
  onAct,
  children,
}: {
  own: boolean
  inherited: ReactNode
  act: string
  label?: string
  onAct: () => void
  children: ReactNode
}) {
  return (
    <span className={own ? 'scope-ctl scope-own' : 'scope-ctl'}>
      {own ? children : <span className="scope-src">{inherited}</span>}
      <button
        type="button"
        className="btn ghost sm"
        aria-label={label && `${act}: ${label}`}
        onClick={onAct}
      >
        {act}
      </button>
    </span>
  )
}

// An open human decision in the stream: one left rule in its role's colour, a head (role word, title, aside right),
// the body, its buttons, the hint after them. strip: the latest, over the composer.
export const Decision = ({
  role,
  tag,
  title,
  aside,
  strip,
  actions,
  hint,
  children,
}: {
  role?: 'question' | 'plan' | 'aside' | 'settled' | 'denied'
  tag: string
  title?: ReactNode
  aside?: ReactNode
  strip?: boolean
  actions?: ReactNode
  hint?: string
  children?: ReactNode
}) => (
  <div
    className={`decision${role ? ` ${role}` : ''}${strip ? ' strip' : ''}`}
    role="region"
    aria-label={typeof title === 'string' ? title : tag}
  >
    <div className="decision-head">
      <span className="decision-title">
        <span className="decision-role">{tag}</span>
        {title && <b>{title}</b>}
      </span>
      {aside}
    </div>
    {children}
    {actions && <div className="decision-actions">{actions}</div>}
    {hint && <span className="meta">{hint}</span>}
  </div>
)

// The one on/off control.
export const Switch = (p: InputHTMLAttributes<HTMLInputElement>) => (
  <input
    type="checkbox"
    role="switch"
    className="switch"
    {...p}
  />
)

// Nothing to show yet, or at all: a quiet line in place of the content.
export const Empty = ({ children }: { children: ReactNode }) => <div className="empty-note">{children}</div>
export const Loading = ({ on = true }: { on?: boolean }) => (on ? <Empty>{t('common.loading')}</Empty> : null)

// A page's render error stays in the page: its message, Retry, and Close when the page has one; the rest of the app runs on.
// hidden: a background terminal's, shown when its tab is.
export class Boundary extends Component<
  { children: ReactNode; close?: () => void; className?: string; hidden?: boolean },
  { e: unknown }
> {
  override state: { e: unknown } = { e: null }
  static getDerivedStateFromError(e: unknown) {
    return { e }
  }
  override componentDidCatch(e: unknown) {
    console.error(e)
  }
  override render() {
    const { e } = this.state
    if (!e) return this.props.children
    return (
      <div
        className={`pad crashed ${this.props.className ?? ''}`}
        role="alert"
        hidden={this.props.hidden}
      >
        <p className="err">{t('common.crashed')}</p>
        <pre>{msg(e)}</pre>
        <div className="actions">
          <button
            className="btn sm"
            onClick={() => this.setState({ e: null })}
          >
            {t('tab.retry')}
          </button>
          {this.props.close && (
            <button
              className="btn sm"
              onClick={this.props.close}
            >
              {t('settings.close')}
            </button>
          )}
        </div>
      </div>
    )
  }
}

// A diffstat: +added −removed (U+2212), coloured by ui.css's .add / .del.
export const Stat = ({
  add,
  del,
  className,
  title,
}: {
  add: number
  del: number
  className?: string
  title?: string
}) => (
  <span
    className={className}
    title={title}
  >
    <span className="add">+{add}</span> <span className="del">−{del}</span>
  </span>
)

// Content taller than its cap shows the cap and a more/less toggle; shorter, as it is. open and toggle: its state is
// the caller's (a chat row's), else its own.
export function Fold({ children, open: on, toggle }: { children: ReactNode; open?: boolean; toggle?: () => void }) {
  const box = useRef<HTMLDivElement>(null)
  const [own, setOwn] = useState(false),
    [over, setOver] = useState(false)
  const open = on ?? own
  const measure = () => {
    const el = box.current
    if (el && !open) setOver(el.scrollHeight > el.clientHeight + 1)
  }
  useLayoutEffect(measure)
  // a narrower window wraps the text taller: measure again, or a cut tail has no "more"
  useLayoutEffect(() => {
    const el = box.current
    if (!el || open || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(measure)
    for (const x of [el, ...el.children]) ro.observe(x)
    return () => ro.disconnect()
  }, [open, children])
  return (
    <>
      <div
        ref={box}
        className={`fold-box${open ? '' : ' shut'}`}
      >
        {children}
      </div>
      {(over || open) && (
        <button
          type="button"
          className="btn ghost sm"
          aria-expanded={open}
          onClick={toggle ?? (() => setOwn(!own))}
        >
          <Chev />
          {t(open ? 'lane.less' : 'lane.more')}
        </button>
      )}
    </>
  )
}

// A ticket by its key: its factory state when known (a dot coloured by placeLook, the state's word),
// its title on hover; open: opens it; menu: the chip's own menu (mute a feed label).
export const TicketChip = ({
  k,
  state,
  title,
  open,
  menu,
}: {
  k: string
  state?: Place
  title?: string
  open?: () => void
  menu?: (e: MouseEvent) => void
}) => (
  <button
    type="button"
    className="tk-chip"
    data-ticket={k}
    title={title ? `${k}: ${title}` : k}
    disabled={!open}
    onClick={open}
    onContextMenu={
      menu
      && ((e) => {
        e.preventDefault()
        menu(e)
      })
    }
  >
    {state && <i className={placeLook(state).role} />}
    {k}
    {state && <span>{placeWord(state)}</span>}
  </button>
)

// In document.body: an ancestor's mask (.chat's fade) or transform clips even a fixed element. No document: a server
// render (tests).
export const InBody = ({ children }: { children: ReactNode }) =>
  globalThis.document ? createPortal(children, document.body) : children

// SplitAction: internal action (left) | 1px divider | external action (right, arrowUpRight).
export function SplitAction({
  children,
  onClick,
  title,
  onExternal,
  extTitle,
}: {
  children: ReactNode
  onClick?: () => void
  title?: string
  onExternal?: () => void
  extTitle?: string
}) {
  return (
    <span className="split-btn">
      <button
        type="button"
        title={title}
        onClick={onClick}
      >
        {children}
      </button>
      <button
        type="button"
        className="ext"
        title={extTitle}
        aria-label={extTitle}
        onClick={onExternal}
      >
        <Icon
          name="arrowUpRight"
          size={12}
        />
      </button>
    </span>
  )
}

// ProjectIcon: 16x16 square monogram, a calm tint picked by the project's name (the design's tint-a, tint-b recipe).
const TINTS = ['var(--accent)', 'var(--mode-plan)', 'var(--ok)', 'var(--warn)', 'var(--mode-shell)']
export function ProjectIcon({ name }: { name: string }) {
  const ch = (name.trim()[0] ?? '?').toUpperCase()
  let h = 0
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) >>> 0
  const c = TINTS[h % TINTS.length]
  return (
    <span
      className="proj-ic"
      aria-hidden="true"
      style={{
        background: `color-mix(in srgb, ${c} 18%, var(--surface-2))`,
        borderColor: `color-mix(in srgb, ${c} 45%, var(--border-strong))`,
      }}
    >
      {ch}
    </span>
  )
}
