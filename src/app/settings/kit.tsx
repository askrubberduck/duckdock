/** @jsxImportSource react */
// The settings form's parts: loading and saving (merge patches, the saved mark, the dirty footer), fields, key-value
// tables and sections.
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'

import { hostLook } from '../../client/look.ts'
import { notify } from '../../client/notices.ts'
import { loadStatus, useDomainValue } from '../../client/scope.ts'
import type { OwnSummary } from '../../client/settings/own.ts'
import { msg } from '../../client/store.ts'
import type { Client, HostState } from '../../client/types.ts'
import { t } from '../../i18n/index.ts'
import { kbd } from '../keys.ts'
import { Chev, Icon, type IconName } from '../ui/icons.tsx'
import { List, ListRow, ListStatus } from '../ui/list.tsx'
import { IconButton, ScopeControl } from '../ui/ui.tsx'

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

// Merge patch turning a into b: keys gone from b become null; arrays and scalars replace.
export function diffPatch(a: unknown, b: unknown): unknown {
  if (!isObj(a) || !isObj(b)) return b
  const out: Record<string, unknown> = {}
  for (const k of Object.keys(a)) if (!(k in b)) out[k] = null
  for (const [k, v] of Object.entries(b)) {
    const p = diffPatch(a[k], v)
    // two objects compare by their patch, whatever their key order
    if (isObj(a[k]) && isObj(v) ? !empty(p) : JSON.stringify(a[k]) !== JSON.stringify(v)) out[k] = p
  }
  return out
}

// Drops empty strings and the objects they leave empty, so a cleared field deletes its setting.
export function prune(v: unknown): unknown {
  if (!isObj(v)) return v === '' ? undefined : v
  const o = Object.fromEntries(
    Object.entries(v)
      .map(([k, x]) => [k, prune(x)])
      .filter(([, x]) => x !== undefined),
  )
  return Object.keys(o).length ? o : undefined
}

export const patch = (a: unknown, b: unknown) => diffPatch(prune(a) ?? {}, prune(b) ?? {})

export const empty = (p: unknown) => JSON.stringify(p) === '{}'

// Fetches on deps change; reload fetches again and resolves once the new value is in. The value is
// null until it lands only when `reset` changes; otherwise the old value (and any form built on it)
// stays meanwhile. err: the failure's message; the value is null then. failed: the failure itself (its kind, for
// notify), kept while its message is the same.
export function useLoad<T>(
  fn: () => Promise<T>,
  deps: unknown[],
  reset = deps,
): [T | null, string, () => Promise<void>, unknown] {
  // The value with the reset it was loaded under: another reset's is never shown, not even for the frame before an
  // effect could clear it.
  const [got, setGot] = useState<{ r: unknown[]; v: T | null }>({ r: reset, v: null })
  const v = got.r.length === reset.length && got.r.every((x, i) => Object.is(x, reset[i])) ? got.v : null
  const setV = (x: T | null) => setGot({ r: reset, v: x })
  const [err, setErr] = useState<{ text: string; e?: unknown }>({ text: '' })
  const get = (live = () => true) =>
    fn().then(
      (r) => live() && (setErr((was) => (was.text ? { text: '' } : was)), setV(r)),
      (e) => live() && (setV(null), setErr((was) => (was.text === msg(e) ? was : { text: msg(e), e }))),
    )
  useEffect(() => {
    let live = true
    void get(() => live)
    return () => void (live = false)
  }, deps)
  return [v, err.text, () => get().then(() => {}), err.e]
}

// host.status for a settings page from the hosts domain: read as it opens (an install there reads it too,
// client/installs/installs.ts), a fresh one when the human presses Refresh; a failure shows while none is known.
export function useStatus(client: Pick<Client, 'call'>, host: string, connected: boolean) {
  useEffect(() => void loadStatus(client.call, host).catch(() => {}), [host, connected])
  // a status kept from before a drop is not live till a read after the return lands (usePageRead's rule)
  const { st, err } = useDomainValue('hosts', (s) => {
    const e = s.by[host],
      a = e?.reads.status
    return { st: (e?.up && a?.stale ? null : a?.v) ?? null, err: a?.err ?? '' }
  })
  const refresh = () =>
    loadStatus(client.call, host, true).then(
      () => {},
      () => {},
    )
  return [st, st ? '' : err, refresh] as const
}

// Runs a save or an action: "saving…", then "saved ✓" for a moment, or hostd's error inline.
export function useSave() {
  const [st, setSt] = useState<'' | 'busy' | 'ok'>('')
  const [err, setErr] = useState('')
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const go = (p: () => Promise<unknown>) => {
    clearTimeout(timer.current)
    setSt('busy')
    setErr('')
    return p().then(
      () => (setSt('ok'), (timer.current = setTimeout(() => setSt(''), 2000)), true),
      (e) => (setSt(''), setErr(msg(e)), false),
    )
  }
  return { st, err, busy: st === 'busy', go, reset: () => (clearTimeout(timer.current), setSt(''), setErr('')) }
}

export type Save = ReturnType<typeof useSave>

export const Mark = ({ s }: { s: Save }) =>
  s.st === 'busy' ? (
    <span className="mark muted">{t('settings.saving')}</span>
  ) : s.st === 'ok' ? (
    <span className="mark ok">
      <Icon
        name="check"
        size={12}
      />{' '}
      {t('settings.saved')}
    </span>
  ) : s.err ? (
    <span className="mark err">{t('settings.failed')}</span>
  ) : null

export const Field = ({
  label,
  value,
  set,
  hint,
  area,
  ...rest
}: {
  label: string
  value: string
  set: (v: string) => void
  hint?: string
  area?: boolean
} & React.InputHTMLAttributes<HTMLInputElement>) => (
  <label className={label ? 'field' : 'field bare'}>
    {label && <span>{label}</span>}
    {area ? (
      <textarea
        className={`textarea ${rest.className ?? ''}`.trim()}
        rows={3}
        value={value}
        onChange={(e) => set(e.target.value)}
        placeholder={rest.placeholder}
      />
    ) : (
      <input
        value={value}
        onChange={(e) => set(e.target.value)}
        {...rest}
        className={`input ${rest.className ?? ''}`.trim()}
      />
    )}
    {hint && <small className="muted">{hint}</small>}
  </label>
)

// Over's «Same as all hosts» was pressed: the text of the field that it takes away is dropped, never saved as it goes.
const Dropped = createContext<{ current: boolean } | null>(null)

// One-line field saved on blur or Enter when its trimmed text (raw: as typed, an env value) differs from the saved value.
// A failed save leaves the text unsaved (marked; blur, Enter or unmount try again); an edit still pending when
// the screen closes or the page changes is saved on unmount, with a toast if that fails too.
export function AutoField({
  label,
  value,
  save,
  undo,
  hint,
  raw,
  className = '',
  ...rest
}: {
  label: string
  value: string
  save: (v: string) => Promise<boolean>
  undo?: () => void // the saved value is back in the field: a refusal's error goes
  hint?: string
  raw?: boolean
} & React.InputHTMLAttributes<HTMLInputElement>) {
  const [v, setV] = useState(value)
  const [bad, setBad] = useState(false)
  const dropped = useContext(Dropped)
  const sent = useRef<string | null>(null) // in flight or saved, so blur and unmount do not send it twice
  useEffect(() => (setV(value), void (sent.current = null)), [value]) // a reset value takes the same text again
  const commit = () => {
    const x = raw ? v : v.trim()
    if (x === value) return (setBad(false), undo?.())
    if (x === sent.current) return
    sent.current = x
    void save(x).then((ok) => (setBad(!ok), ok || (sent.current = null)))
  }
  const flush = useRef(() => {})
  flush.current = () => {
    const x = raw ? v : v.trim()
    if (x !== value && x !== sent.current && !dropped?.current)
      void save(x).then(
        (ok) => ok || notify(`${label || rest['aria-label'] || rest.name}: ${t('settings.failed')}`, 'error'),
      )
  }
  useEffect(() => () => flush.current(), [])
  return (
    <Field
      label={label}
      value={v}
      set={setV}
      hint={hint}
      className={className}
      aria-invalid={bad || undefined}
      onBlur={commit}
      onKeyDown={(e) => e.key === 'Enter' && commit()}
      {...rest}
    />
  )
}

export type Rows = [string, string][]

export const rowsOf = (o?: Record<string, string>): Rows => Object.entries(o ?? {})

export const objOf = (r: Rows) => Object.fromEntries(r.filter(([k]) => k.trim()).map(([k, v]) => [k.trim(), v]))

// at: where hostd's errors put this table ("local.env"), so a row its error names is marked.
export function KV({
  rows,
  set,
  err = '',
  at = '',
}: {
  rows: Rows
  set: (r: Rows) => void
  err?: string
  at?: string
}) {
  const edit = (i: number, j: 0 | 1, v: string) => set(rows.map((r, n) => (n === i ? (j ? [r[0], v] : [v, r[1]]) : r)))
  const added = useRef(false) // a row "+ variable" adds takes the focus (autoFocus acts on mount only)
  return (
    <div className="vstack gap-1 items-start">
      {rows.map(([k, v], i) => (
        <div
          key={i}
          className="hrow gap-1 w-full"
        >
          <input
            className="input mono grow"
            aria-invalid={(at && k.trim() && err.includes(`${at}.${k.trim()} `)) || undefined}
            value={k}
            placeholder={t('settings.kvName')}
            spellCheck={false}
            autoFocus={added.current && i === rows.length - 1}
            onChange={(e) => edit(i, 0, e.target.value)}
          />
          <input
            className="input mono grow"
            value={v}
            placeholder={t('settings.kvValue')}
            spellCheck={false}
            onChange={(e) => edit(i, 1, e.target.value)}
          />
          <IconButton
            icon="trash"
            className="danger"
            label={t('common.remove')}
            onClick={() => set(rows.filter((_, n) => n !== i))}
          />
        </div>
      ))}
      <button
        className="btn sm"
        onClick={() => ((added.current = true), set([...rows, ['', '']]))}
      >
        <Icon
          name="plus"
          size={12}
        />{' '}
        {t('settings.addVar')}
      </button>
    </div>
  )
}

// retry: a failed load's, next to its message
export const Err = ({ e, retry }: { e: string; retry?: () => unknown }) =>
  e ? (
    <div className="banner err">
      <span className="grow">{e}</span>
      {retry && (
        <button
          className="btn"
          onClick={() => void retry()}
        >
          {t('tab.retry')}
        </button>
      )}
    </div>
  ) : null

// The dirty-draft hookup between a page and the screen. foot: the screen's footer slot, below the scrolling body; save:
// the open draft's save, for the screen's ⌘S; sec: the section the screen opened on, scrolled to once it shows; guard: go
// once a dirty draft is discarded (asked), else at once.
export const Ctx = createContext<{
  foot: HTMLElement | null
  dirty: boolean // a draft is open
  setDirty: (on: boolean) => void
  save: { current: (() => void) | null }
  leaving: boolean
  stay: () => void
  leave: () => void
  guard: (go: () => void) => void
  sec: { current?: string }
  copy?: boolean // dock.json here is a moved panel's copy: the shared list is read-only
}>(null!)

// The element a deep link's sec scrolls to.
export function useSecRef<T extends HTMLElement>(id: string) {
  const c = useContext(Ctx),
    ref = useRef<T>(null)
  useEffect(() => void (c?.sec?.current === id && (ref.current?.scrollIntoView?.(), (c.sec.current = undefined))), [])
  return ref
}
export function Sec({
  id,
  title,
  note,
  head,
  save,
  children,
  className = '',
}: {
  id: string
  title?: ReactNode // none: no header (a section a deep link scrolls to)
  note?: ReactNode
  head?: ReactNode
  save?: Save
  children: ReactNode
  className?: string
}) {
  const ref = useSecRef<HTMLElement>(id)
  return (
    <section
      ref={ref}
      id={`sec-${id}`}
      className={`section ${className}`}
    >
      {(title || head || save) && (
        <header>
          <b>{title}</b>
          {note && <span className="muted">{note}</span>}
          {save && !head && <span className="grow" />}
          {save && <Mark s={save} />}
          {head}
        </header>
      )}
      {children}
    </section>
  )
}

// A row's hint shows whole. Only a long instruction (over LONG characters, of more sentences) shows its first sentence
// and folds the rest under More (settings-p2.html).
const LONG = 240
const hintOf = (x: ReactNode) => {
  const i = typeof x === 'string' && x.length > LONG ? x.search(/[.!?] \S/) : -1
  if (typeof x !== 'string' || i < 0) return <span className="xs muted">{x}</span>
  const text = x
  return (
    <>
      <span className="xs muted">{text.slice(0, i + 1)}</span>
      <details className="setting-more">
        <summary className="xs muted">{t('settings.more')}</summary>
        <span className="xs muted">{text.slice(i + 2)}</span>
      </details>
    </>
  )
}

// A settings row: its title, an optional grey line and hint, the control on one axis right. Three looks by what it
// holds (settings-p2.html): simple (title and control: a tighter row), with a hint, extended (a mark, warnings).
// mark: its save's (Mark), after the text; tag: a chip on the title's line; icon: before the title (a connection's);
// wide: a long control (a form, a list) under the title.
export function Row({
  id,
  icon,
  title,
  desc,
  hint,
  mark,
  tag,
  wide,
  children,
}: {
  id: string
  icon?: IconName
  title: ReactNode
  desc?: ReactNode
  hint?: string
  tag?: ReactNode
  mark?: ReactNode
  wide?: boolean
  children: ReactNode
}) {
  const ref = useSecRef<HTMLElement>(id)
  return (
    <section
      ref={ref}
      id={`sec-${id}`}
      className={`setting-row${wide ? ' wide' : ''}${desc || hint || mark ? '' : ' simple'}`}
    >
      <div className="setting-label">
        <b>
          {icon && (
            <>
              <Icon
                name={icon}
                size={14}
              />{' '}
            </>
          )}
          {title}
          {tag && <> {tag}</>}
        </b>
        {desc && hintOf(desc)}
        {hint && hintOf(hint)}
        {mark}
      </div>
      <div className="setting-ctl">{children}</div>
    </section>
  )
}

// A text setting: its title and chip, the field under them, the hint under that.
export const TextRow = ({
  id,
  title,
  tag,
  hint,
  className = '',
  children,
}: {
  id: string
  title: string
  tag?: ReactNode
  hint: string
  className?: string
  children: ReactNode
}) => (
  <Sec
    id={id}
    title={
      <>
        {title} {tag}
      </>
    }
    className={`text-row ${className}`}
  >
    {children}
    <small className="muted">{hint}</small>
  </Sec>
)

// A host's value over every host's (the human, 2026-11-28): none of its own, the inherited value as text and
// «Own for this host»; its own, the control and «Same as all hosts». words: another layer's two links; label:
// the setting's name, for the link's accessible one.
export function Over({
  own,
  inherited,
  onOwn,
  onInherit,
  words = { own: t('env.own'), inherit: t('settings.asAllHosts') },
  label,
  children,
}: {
  own: boolean
  inherited: string
  onOwn: () => void
  onInherit: () => void
  words?: { own: string; inherit: string }
  label?: string
  children: ReactNode
}) {
  const dropped = useRef(false)
  return (
    <ScopeControl
      own={own}
      inherited={inherited}
      act={own ? words.inherit : words.own}
      label={label}
      onAct={() => {
        dropped.current = own
        if (own) onInherit()
        else onOwn()
      }}
    >
      <Dropped.Provider value={dropped}>{children}</Dropped.Provider>
    </ScopeControl>
  )
}

// A number with its unit inside the box; saved on blur or Enter, the trimmed text ('' for none).
export function UnitField({
  unit,
  label,
  value,
  save,
  disabled,
  min,
}: {
  unit: string
  label: string
  value: string
  save: (v: string) => unknown
  disabled?: boolean
  min?: number
}) {
  const [v, setV] = useState(value)
  useEffect(() => setV(value), [value])
  const commit = () => void (v.trim() !== value && save(v.trim()))
  return (
    <span className="combo unit">
      <input
        type="number"
        aria-label={label}
        value={v}
        min={min}
        disabled={disabled}
        onChange={(e) => setV(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => e.key === 'Enter' && commit()}
      />
      <span>{unit}</span>
    </span>
  )
}

// Days, or never: the box with its unit and a «never» checkbox; unticked, the last number comes back (else min).
export function DaysField({
  value,
  min,
  first = min,
  label,
  save,
}: {
  value: number | 'off'
  min: number
  first?: number // the days it starts at as never is unchecked, which saves them at once
  label: string
  save: (v: number | 'off') => unknown
}) {
  const [last, setLast] = useState(value === 'off' ? first : value)
  useEffect(() => void (value !== 'off' && setLast(value)), [value])
  const off = value === 'off'
  return (
    <>
      <UnitField
        unit={t('archive.unitDays')}
        label={label}
        min={min}
        disabled={off}
        value={String(off ? last : value)}
        save={(x) => x && save(Number(x))} // below min: the schema refuses, the page shows why
      />
      <label className="hstack gap-1">
        <input
          className="cb"
          type="checkbox"
          checked={off}
          onChange={(e) => void save(e.target.checked ? 'off' : last)}
        />{' '}
        {t('archive.neverBox')}
      </label>
    </>
  )
}

// A folded block: chevron, title and its values as one meta line; the head opens it. empty: the text with no value.
// fold: its open state when the page opens it too (a link elsewhere), else its own.
export function ChipFold({
  title,
  chips,
  empty: none,
  mark,
  fold,
  children,
}: {
  title: string
  chips: string[]
  empty?: string
  mark?: ReactNode
  fold?: [boolean, (open: boolean) => void]
  children: ReactNode
}) {
  const own = useState(false)
  const [open, setOpen] = fold ?? own
  return (
    <div className={`arc-sub${open ? ' open' : ''}`}>
      <div
        className="arc-sub-head"
        role="button"
        tabIndex={0}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), setOpen(!open))}
      >
        <Chev />
        <b>{title}</b>
        {chips.length ? (
          <span className="meta trunc">{chips.join(' · ')}</span>
        ) : (
          none && <span className="muted">{none}</span>
        )}
        <span className="grow" />
        {mark}
      </div>
      {open && <div className="arc-sub-body">{children}</div>}
    </div>
  )
}

// A draft on the page (on): leaving the page meanwhile asks in the footer to discard it first. Alone in a form with its
// own Save and Cancel; Dirty has it too.
export function Leave({ on, discard }: { on: boolean; discard: () => void }) {
  const c = useContext(Ctx)
  useEffect(() => (c.setDirty(on), () => c.setDirty(false)), [on])
  if (!on || !c.foot || !c.leaving) return null
  return createPortal(
    <div className="hrow gap-2">
      <span className="grow">{t('settings.leaveQ')}</span>
      <button
        className="btn danger"
        onClick={() => (discard(), c.leave())}
      >
        {t('settings.discardLeave')}
      </button>
      <button
        className="btn"
        autoFocus
        onClick={c.stay}
      >
        {t('settings.stay')}
      </button>
    </div>,
    c.foot,
  )
}

// Sticky footer while a page's draft differs from the saved settings; ⌘S saves it.
// label: the save button's; blocked: why the draft can't be saved yet (save disabled); at: a link to where that is.
export function Dirty({
  on,
  save,
  discard,
  s,
  label = t('common.save'),
  blocked,
}: {
  on: boolean
  save: () => void
  discard: () => void
  s: Save
  label?: string
  blocked?: string
}) {
  const c = useContext(Ctx)
  const ref = useRef(save)
  ref.current = s.busy || blocked ? () => {} : save
  useEffect(() => {
    if (!on) return
    c.save.current = () => ref.current()
    return () => void (c.save.current = null)
  }, [on])
  const bar =
    on
    && c.foot
    && createPortal(
      <>
        {s.err && <div className="banner err">{s.err}</div>}
        {!c.leaving && (
          <div className="hrow gap-2">
            <span className="grow">
              {t('settings.unsaved')}
              {blocked && ` · ${blocked}`}
            </span>
            <button
              className="btn"
              onClick={() => (s.reset(), discard())}
              disabled={s.busy}
            >
              {t('settings.discard')}
            </button>
            <button
              className="btn solid"
              onClick={save}
              disabled={s.busy || !!blocked}
            >
              {s.busy && <span className="spin" />}
              {label} <kbd>{kbd('s')}</kbd>
            </button>
          </div>
        )}
      </>,
      c.foot,
    )
  return (
    <>
      {bar}
      <Leave
        on={on}
        discard={discard}
      />
    </>
  )
}

// A per-host page's hosts (Settings' layout A): each a disclosure row, one open at a time, its form under it, loaded only
// while open and disabled while its host is offline.
export function HostRows({
  hosts,
  open,
  setOpen,
  render,
  summary,
}: {
  hosts: HostState[]
  open: string | null
  setOpen: (host: string | null) => void
  render: (h: HostState) => ReactNode
  summary: (h: HostState) => OwnSummary | null // what it has of its own there; null: not read yet
}) {
  return (
    <Sec
      id="hosts"
      title={t('agents.hosts')}
    >
      <List
        label={t('agents.hosts')}
        className="host-rows own-rows"
        cols="minmax(120px, 1fr) minmax(130px, 1fr) minmax(220px, 2.4fr)"
        head={[t('agents.col.host'), t('agents.col.status'), t('settings.title')]}
        open={open ?? undefined}
        setOpen={(x) => setOpen(x ?? null)}
      >
        {hosts.map((h) => {
          const look = hostLook(h),
            sum = summary(h)
          return (
            <ListRow
              key={h.name}
              id={h.name}
              name={h.name}
              cells={[
                h.name,
                <ListStatus
                  key="st"
                  role={look.role}
                  word={h.connected ? look.word : look.down}
                  hollow={!h.connected}
                  pulse={look.pulse}
                />,
                sum ? (
                  <span
                    key="own"
                    className={sum.own ? 'scope-own' : undefined}
                    title={sum.all ?? sum.text}
                  >
                    {sum.text}
                  </span>
                ) : (
                  !h.connected && t('settings.own.unknown')
                ),
              ]}
              body={
                <fieldset
                  className="host-page"
                  disabled={!h.connected}
                >
                  {render(h)}
                </fieldset>
              }
            />
          )
        })}
      </List>
    </Sec>
  )
}
