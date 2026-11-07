/** @jsxImportSource react */
// Settings screen (⌘,): full screen. On the left search and pages in groups: personal (this browser, every host),
// hosts (each configured host, expanding to its agents, environment, git, advanced and projects; picking one never
// switches the app's current host). Atomic values (segments, radios, one-line fields on blur/Enter) save at once with a
// small saved/failed mark; composite edits (env tables, scripts, local overrides) collect in a draft
// with a dirty footer (⌘S / Discard). Saves send a JSON merge patch from the loaded copy to the edited
// one; hostd validates and its error shows inline. App prefs live in this browser only, except the loadout (models.tsx);
// groups and pins are serve's state.db's (shared.ts).
import { createContext, useContext, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { createPortal } from 'react-dom'

import type { Installable } from '../client/install.ts'
import type { LastStore } from '../client/last.ts'
import { fmtTime, TRUST_LOOK } from '../client/look.ts'
import type { LoginKind } from '../client/native.ts'
import { hostProjects } from '../client/sidebar.ts'
import { changed, getVersion, loadTickets, loadUpdates, notify, notifyAct, state, subscribe } from '../client/store.ts'
import { systemRows } from '../client/system.ts'
import type { Client, HostState } from '../client/types.ts'
import { lastLine } from '../client/views.ts'
import type { createWsClient } from '../client/ws.ts'
import { langOf, locale, setLang, t, tn } from '../i18n/index.ts'
import {
  AGENTS,
  FACTORY_DEFAULTS,
  originKey,
  type AgentKind,
  type EffectiveSettings,
  type FactorySettings,
  type HostSystem,
  type Project,
  type ProjectSettings,
  type ToolStatus,
  type TrustMode,
  type ViewSettings,
  STYLES,
  type Style,
} from '../protocol.ts'
import { AGENTS_MODES, type RepoMap, type Tracker, type TrackersPatch } from '../tickets-shared.ts'
import { AgentsPage, InstallButton, toInstall, UpdateButton } from './agents.tsx'
import { DevicesPage } from './devices.tsx'
import { checkState, CheckList, cmdOf, formErrors, formOf, HostForm, useCheck } from './hostform.tsx'
import { kbd, keyChar } from './keys.ts'
import { links } from './markdown.tsx'
import { hostBrowsing, lab, Loadout, setLinks } from './models.tsx'
import { isRemote } from './tauri.ts'
import { Chev, Icon, type IconName } from './ui/icons.tsx'
import { MenuButton, Seg, type MenuItems } from './ui/menu.tsx'
import { Confirm, ConfirmDialog, Empty, IconButton, Switch } from './ui/ui.tsx'

export interface Prefs {
  fontSize: number
  fontFamily: string
  scrollback: number
  editor: 'code' | 'zed' | 'custom'
  editorTemplate: string // custom: argv words, {dir} {file} {host} substituted by serve
  notify: { approval: boolean; turn: boolean; error: boolean; script: boolean }
  lang: 'auto' | 'en' | 'ru' // auto: the browser's language
  theme: 'system' | 'light' | 'dark' // system: the OS scheme
  chatWidth: 'narrow' | 'medium' | 'full' // the chat column (Settings › Appearance)
  showCost: boolean // turn cost in chat and the Status panel (an API-equivalent estimate)
  recent: string[] // "host/workspaceId", last picked first (palette)
  host?: string // the host the sidebar shows (main.tsx); absent or no longer configured: local
  lastWs: Record<string, string> // host -> the workspace open there last (main.tsx switchHost)
  recentDirs: Record<string, string[]> // host -> parents of the last added project paths (folder picker)
  sideWidth?: number // px, dragged; absent: the stylesheet's default
  panelWidth?: number
  sideOpen: boolean // the right column: the panel over the dock (dock.tsx Side)
  leftOpen: boolean // the sidebar (main.tsx, ⌘B)
  bypassNoted?: boolean // the first chat's "runs in bypass" line was shown (main.tsx)
  dockHeight?: number // px, dragged
  dockMin?: boolean // the dock under the panel folded down to its tab row (dock.tsx)
  projOrder?: string[] // the sidebar's projects (sidebar.ts Group keys) as dragged; new projects go last
  diffStyle?: 'unified' | 'split' // All changes (diff.tsx); absent: unified
  hostExpert?: boolean // the host form's Expert switch (hostform.tsx), Add host's and Settings › Connection's
}
// last.ts's store for the app: a key of its own, so another window's prefs write never puts back an old one.
const LAST_KEY = 'duckdock.last'
export const lastPref: LastStore = {
  load: () => {
    try {
      return JSON.parse(localStorage.getItem(LAST_KEY)!)
    } catch {}
  },
  save: (l) => {
    try {
      localStorage.setItem(LAST_KEY, JSON.stringify(l))
    } catch {}
  },
}
const PREFS_KEY = 'duckdock.prefs' // index.html reads its theme before the first paint
const DEFAULTS: Prefs = {
  fontSize: 12,
  fontFamily: 'Menlo, Monaco, monospace',
  scrollback: 5000,
  editor: 'code',
  editorTemplate: 'subl {file}',
  notify: { approval: true, turn: true, error: true, script: true },
  lang: 'auto',
  theme: 'system',
  chatWidth: 'full',
  showCost: false,
  recent: [],
  lastWs: {},
  recentDirs: {},
  sideOpen: true,
  leftOpen: true,
}
let cached: Prefs | null = null
export function prefs(): Prefs {
  if (cached) return cached
  let saved: Partial<Prefs> = {}
  try {
    saved = JSON.parse(localStorage.getItem(PREFS_KEY) ?? '{}') ?? {}
  } catch {}
  if ((saved as { dockOpen?: boolean }).dockOpen === false) saved.dockMin ??= true // before 0.2.69 the dock hid apart: it stays out of the way, folded
  return apply((cached = { ...DEFAULTS, ...saved, notify: { ...DEFAULTS.notify, ...saved.notify } }))
}
// A host's projects in the nav and search as the sidebar orders them.
export const navProjects = (h: HostState) => hostProjects(h, prefs().projOrder)
export function setPrefs(p: Partial<Prefs>) {
  cached = { ...prefs(), ...p }
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(cached))
  } catch {}
  apply(cached)
  changed()
}
function apply(p: Prefs) {
  const l = p.lang === 'auto' ? langOf(globalThis.navigator?.language) : p.lang
  setLang(l)
  if (typeof document !== 'undefined') {
    const el = document.documentElement
    el.lang = l
    if (p.theme === 'system') delete el.dataset.theme
    else el.dataset.theme = p.theme
    el.dataset.chatWidth = p.chatWidth
  }
  return p
}
prefs() // the language and theme are set before the first render

const TRUST_ICON: Record<Exclude<Project['trustColor'], 'grey'>, IconName> = {
  green: 'shieldCheck',
  yellow: 'shieldAlert',
  red: 'shieldOff',
}
// The project file's trust as a shield in its look.ts role; open: a button to the project's settings. grey (no file):
// an empty slot that keeps names aligned.
export function TrustIcon({ p, open }: { p: Project; open?: () => void }) {
  if (p.trustColor === 'grey') return <span className="trust" />
  const label = t('trust.label', { tip: t(`trust.${p.trustColor}`), mode: t(`trust.mode.${p.trustMode}`) })
  const cls = `trust ${TRUST_LOOK[p.trustColor].role}`,
    icon = TRUST_ICON[p.trustColor]
  return open ? (
    <IconButton
      icon={icon}
      label={t('trust.open', { label })}
      className={cls}
      onClick={(e) => (e.stopPropagation(), open())}
    />
  ) : (
    <span
      className={cls}
      role="img"
      aria-label={label}
      title={label}
    >
      <Icon name={icon} />
    </span>
  )
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
// Merge patch turning a into b: keys gone from b become null; arrays and scalars replace.
export function diffPatch(a: unknown, b: unknown): unknown {
  if (!isObj(a) || !isObj(b)) return b
  const out: Record<string, unknown> = {}
  for (const k of Object.keys(a)) if (!(k in b)) out[k] = null
  for (const [k, v] of Object.entries(b)) if (JSON.stringify(a[k]) !== JSON.stringify(v)) out[k] = diffPatch(a[k], v)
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

export const msg = (e: unknown) => String((e as Error)?.message ?? e)
// Fetches on deps change; reload fetches again and resolves once the new value is in. The value is
// null until it lands only when `reset` changes; otherwise the old value (and any form built on it)
// stays meanwhile. err: the failure's message; the value is null then.
export function useLoad<T>(
  fn: () => Promise<T>,
  deps: unknown[],
  reset = deps,
): [T | null, string, () => Promise<void>] {
  // The value with the reset it was loaded under: another reset's is never shown, not even for the frame before an
  // effect could clear it.
  const [got, setGot] = useState<{ r: unknown[]; v: T | null }>({ r: reset, v: null })
  const v = got.r.length === reset.length && got.r.every((x, i) => Object.is(x, reset[i])) ? got.v : null
  const setV = (x: T | null) => setGot({ r: reset, v: x })
  const [err, setErr] = useState('')
  const get = (live = () => true) =>
    fn().then(
      (r) => live() && (setErr(''), setV(r)),
      (e) => live() && (setV(null), setErr(msg(e))),
    )
  useEffect(() => {
    let live = true
    void get(() => live)
    return () => void (live = false)
  }, deps)
  return [v, err, () => get().then(() => {})]
}

// host.status for a settings page: gh's cached answer when it opens, a fresh one when the user presses Refresh.
export function useStatus(client: Pick<Client, 'call'>, host: string, connected: boolean) {
  const fresh = useRef(false)
  const [st, err, reload] = useLoad(
    () => remember(`${host}/status`, client.call(host, 'host.status', fresh.current ? { refresh: true } : {})),
    [host, connected],
    [host],
  )
  const refresh = () => ((fresh.current = true), reload().finally(() => void (fresh.current = false)))
  return [st, err, refresh] as const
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
type Save = ReturnType<typeof useSave>
export const Mark = ({ s }: { s: Save }) =>
  s.st === 'busy' ? (
    <span className="mark dim">{t('settings.saving')}</span>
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

const Field = ({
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
  <label className="field">
    <span>{label}</span>
    {area ? (
      <textarea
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
      />
    )}
    {hint && <small className="dim">{hint}</small>}
  </label>
)

// One-line field saved on blur or Enter when its trimmed text differs from the saved value. A failed
// save leaves the text unsaved (marked; blur, Enter or unmount try again); an edit still pending when
// the screen closes or the page changes is saved on unmount, with a toast if that fails too.
export function AutoField({
  label,
  value,
  save,
  hint,
  className = '',
  ...rest
}: {
  label: string
  value: string
  save: (v: string) => Promise<boolean>
  hint?: string
} & React.InputHTMLAttributes<HTMLInputElement>) {
  const [v, setV] = useState(value)
  const [bad, setBad] = useState(false)
  useEffect(() => setV(value), [value])
  const sent = useRef<string | null>(null) // in flight or saved, so blur and unmount do not send it twice
  const commit = () => {
    const x = v.trim()
    if (x === value || x === sent.current) return
    sent.current = x
    void save(x).then((ok) => (setBad(!ok), ok || (sent.current = null)))
  }
  const flush = useRef(() => {})
  flush.current = () => {
    const x = v.trim()
    if (x !== value && x !== sent.current)
      void save(x).then((ok) => ok || notify(`${label}: ${t('settings.failed')}`, 'error'))
  }
  useEffect(() => () => flush.current(), [])
  return (
    <Field
      label={label}
      value={v}
      set={setV}
      hint={hint}
      className={`${className}${bad ? ' bad' : ''}`}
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
    <div className="kv">
      {rows.map(([k, v], i) => (
        <div
          key={i}
          className={`kv-row${at && k.trim() && err.includes(`${at}.${k.trim()} `) ? ' bad' : ''}`}
        >
          <input
            className="mono"
            value={k}
            placeholder={t('settings.kvName')}
            spellCheck={false}
            autoFocus={added.current && i === rows.length - 1}
            onChange={(e) => edit(i, 0, e.target.value)}
          />
          <input
            className="mono"
            value={v}
            placeholder={t('settings.kvValue')}
            spellCheck={false}
            onChange={(e) => edit(i, 1, e.target.value)}
          />
          <IconButton
            icon="x"
            className="rm"
            label={t('common.remove')}
            onClick={() => set(rows.filter((_, n) => n !== i))}
          />
        </div>
      ))}
      <button
        className="sm"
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

// Text with a "\0" where ${secret:NAME} goes, shown as code.
const withRef = (s: string) => s.split('\0').flatMap((x, i) => (i ? [<code key={i}>${'{secret:NAME}'}</code>, x] : [x]))

// retry: a failed load's, next to its message
export const Err = ({ e, retry }: { e: string; retry?: () => unknown }) =>
  e ? (
    <div className="banner err">
      <span className="grow">{e}</span>
      {retry && <button onClick={() => void retry()}>{t('tab.retry')}</button>}
    </div>
  ) : null
const Loading = ({ on }: { on: boolean }) => (on ? <Empty>{t('common.loading')}</Empty> : null)

// Last values a host answered with: a disconnected host's pages show them, read-only.
const known = new Map<string, unknown>()
export const remember = <T,>(k: string, p: Promise<T>): Promise<T> =>
  p.then(
    (v) => (known.set(k, v), v),
    (e) => (known.has(k) ? (known.get(k) as T) : Promise.reject(e)),
  )

// The dirty-draft hookup between a page and the screen. foot: the screen's footer slot, below the scrolling body; save:
// the open draft's save, for the screen's ⌘S; sec: the section the screen opened on, scrolled to once it shows; guard: go
// once a dirty draft is discarded (asked), else at once.
const Ctx = createContext<{
  foot: HTMLElement | null
  setDirty: (on: boolean) => void
  save: { current: (() => void) | null }
  leaving: boolean
  stay: () => void
  leave: () => void
  guard: (go: () => void) => void
  sec: { current?: string }
}>(null!)

export function Sec({
  id,
  title,
  note,
  head,
  children,
  className = '',
}: {
  id: string
  title: string
  note?: string
  head?: ReactNode
  children: ReactNode
  className?: string
}) {
  const c = useContext(Ctx),
    ref = useRef<HTMLElement>(null)
  useEffect(() => void (c?.sec.current === id && (ref.current?.scrollIntoView?.(), (c.sec.current = undefined))), [])
  return (
    <section
      ref={ref}
      id={`sec-${id}`}
      className={`card ${className}`}
    >
      <header>
        <b>{title}</b>
        {note && <span className="dim">{note}</span>}
        {head}
      </header>
      {children}
    </section>
  )
}

// Sticky footer while a page's draft differs from the saved settings; ⌘S saves it. When the user
// leaves the page meanwhile, it asks to discard first.
// label: the save button's; blocked: why the draft can't be saved yet (save disabled).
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
  useEffect(() => (c.setDirty(on), () => c.setDirty(false)), [on])
  useEffect(() => {
    if (!on) return
    c.save.current = () => ref.current()
    return () => void (c.save.current = null)
  }, [on])
  if (!on || !c.foot) return null
  return createPortal(
    <>
      {s.err && <div className="banner err">{s.err}</div>}
      {c.leaving ? (
        <div className="dirty">
          <span className="grow">{t('settings.leaveQ')}</span>
          <button
            className="danger"
            onClick={() => (discard(), c.leave())}
          >
            {t('settings.discardLeave')}
          </button>
          <button
            autoFocus
            onClick={c.stay}
          >
            {t('settings.stay')}
          </button>
        </div>
      ) : (
        <div className="dirty">
          <span className="grow">
            {t('settings.unsaved')}
            {blocked && ` · ${blocked}`}
          </span>
          <button
            onClick={() => (s.reset(), discard())}
            disabled={s.busy}
          >
            {t('settings.discard')}
          </button>
          <button
            className="primary"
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
}

function Secrets({ client, host }: { client: Client; host: string }) {
  const [list, err, reload] = useLoad(() => remember(`${host}/secrets`, client.call(host, 'secret.list', {})), [host])
  const [name, setName] = useState('')
  const [value, setValue] = useState('')
  const [del, setDel] = useState<string | null>(null)
  const valueField = useRef<HTMLInputElement>(null)
  const s = useSave()
  const set = (n: string, v: string) => s.go(() => client.call(host, 'secret.set', { name: n, value: v }).then(reload))
  // One form adds and replaces (secret.set upserts): a known name turns Save into Replace; a row's Replace fills it in.
  const known = !!list?.some((x) => x.name === name.trim())
  return (
    <Sec
      id="secrets"
      title={t('settings.tab.secrets')}
      head={
        <>
          <span className="grow" />
          <Mark s={s} />
        </>
      }
    >
      <p className="dim">{withRef(t('settings.secrets.intro', { host, ref: '\0' }))}</p>
      <form
        className="secret-add"
        onSubmit={(e) => {
          e.preventDefault()
          void set(name.trim(), value).then((ok) => ok && (setName(''), setValue('')))
        }}
      >
        <input
          className="mono"
          name="secret-name"
          placeholder={t('settings.kvName')}
          value={name}
          onChange={(e) => setName(e.target.value)}
          required
          spellCheck={false}
        />
        <input
          ref={valueField}
          type="password"
          name="secret-value"
          autoComplete="new-password"
          placeholder={t(known ? 'settings.secrets.newValue' : 'settings.secrets.value')}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          required
        />
        <button
          className="primary"
          disabled={s.busy}
        >
          {t(known ? 'settings.secrets.replace' : 'settings.secrets.save')}
        </button>
      </form>
      <Err
        e={s.err || err}
        retry={!s.err && err ? reload : undefined}
      />
      {list && !list.length && <div className="dim">{t('settings.secrets.none')}</div>}
      {list?.map((x) => (
        <div
          key={x.name}
          className="secret-row"
        >
          <span className="mono">{x.name}</span>
          <span className="dim small grow">
            {t('settings.secrets.updated', { date: new Date(x.updatedAt).toLocaleString(locale()) })}
          </span>
          <button onClick={() => (setName(x.name), setValue(''), valueField.current?.focus())}>
            {t('settings.secrets.replace')}
          </button>
          <button onClick={() => setDel(x.name)}>{t('common.remove')}</button>
        </div>
      ))}
      {del && (
        <ConfirmDialog
          text={t('confirm.removeSecret', { name: del })}
          close={() => setDel(null)}
          act={() => s.go(() => client.call(host, 'secret.delete', { name: del }).then(reload))}
        />
      )}
    </Sec>
  )
}

const MODES: TrustMode[] = ['ask', 'trusted', 'unsafe']
const TRUST = { none: '', trusted: 'ok', changed: 'err', untrusted: 'warn' } as const

// The factory line's settings, in the local layer. On, every number is written (an empty table would be pruned away,
// and the line with it); off writes none. locked: the trusted project file has [factory], which a local delete can't
// override; values set here still win over the file's.
type Fac = typeof FACTORY_DEFAULTS & { agent: string; model: string; tracker: boolean }
export const facOf = (eff?: FactorySettings): Fac => ({
  ...FACTORY_DEFAULTS,
  agent: '',
  model: '',
  tracker: true,
  ...eff,
})
// The draft's factory table: turned on here, all of it; already on, only what changed goes over the local values
// (the rest may be the file's).
export function factoryNext(
  cur: ProjectSettings,
  eff: FactorySettings | undefined,
  on: boolean,
  fac: Fac,
): FactorySettings | undefined {
  if (!on) return undefined
  if (!eff) return fac as FactorySettings
  const was = facOf(eff)
  return { ...cur.factory, ...Object.fromEntries(Object.entries(fac).filter(([k, v]) => v !== was[k as keyof Fac])) }
}
const LIMITS = ['maxTurns', 'maxUsd', 'stallTurns', 'retries', 'heldDays'] as const
function FactorySec({
  on,
  setOn,
  fac,
  setFac,
  locked,
}: {
  on: boolean
  setOn: (on: boolean) => void
  fac: Fac
  setFac: (f: Fac) => void
  locked: boolean
}) {
  const num = (k: Exclude<keyof typeof FACTORY_DEFAULTS, 'weekUsd'>, min: number) => (
    <label
      key={k}
      className="field"
    >
      <span>{t(`settings.project.factory.${k}`)}</span>
      <input
        name={`factory-${k}`}
        type="number"
        min={min}
        step={k === 'maxUsd' ? 0.5 : 1}
        value={fac[k]}
        onChange={(e) => e.target.valueAsNumber >= min && setFac({ ...fac, [k]: e.target.valueAsNumber })}
      />
      <small className="dim">{t(`settings.project.factory.${k}Hint`)}</small>
    </label>
  )
  return (
    <Sec
      id="factory"
      title={t('settings.sec.factory')}
      note={locked ? t('settings.project.factory.fromFile') : undefined}
      head={
        <>
          <span className="grow" />
          <Switch
            name="factory"
            aria-label={t('settings.project.factory.on')}
            title={t('settings.project.factory.on')}
            checked={on}
            disabled={locked}
            onChange={(e) => setOn(e.target.checked)}
          />
        </>
      }
    >
      {!on ? (
        <small className="dim">{t('settings.project.factory.offHint')}</small>
      ) : (
        <>
          <div className="fac-group">{t('settings.project.factory.line')}</div>
          {num('wip', 1)}
          <label className="field">
            <span>{t('settings.project.factory.tracker')}</span>
            <Switch
              name="factory-tracker"
              checked={fac.tracker}
              onChange={(e) => setFac({ ...fac, tracker: e.target.checked })}
            />
            <small className="dim">{t('settings.project.factory.trackerHint')}</small>
          </label>
          <div className="fac-group">{t('settings.project.factory.limits')}</div>
          {LIMITS.map((k) => num(k, k === 'maxUsd' || k === 'retries' ? 0 : 1))}
          <div className="fac-group">{t('settings.project.factory.builder')}</div>
          <div className="field">
            <span>{t('settings.project.factory.agent')}</span>
            <Seg
              name="factory-agent"
              value={fac.agent || 'claude'}
              onChange={(agent) => setFac({ ...fac, agent })}
              options={(['claude', 'codex'] as const).map((a) => ({ value: a, label: a }))}
            />
          </div>
          <Field
            label={t('settings.project.factory.model')}
            value={fac.model}
            set={(model) => setFac({ ...fac, model })}
            name="factory-model"
            className="mono"
            placeholder={t('common.default')}
            hint={t('settings.project.factory.modelHint')}
          />
        </>
      )}
    </Sec>
  )
}

// Views (ViewSettings) in the local layer, a draft row each; the trusted file's shown read only (a local one of the
// same name merges over it, as every local setting does, and is listed as local). Presets only fill the fields.
type ViewDraft = {
  name: string
  at: ('gate' | 'accept')[]
  agent: string
  model: string
  keep: string
  serve: string
  prompt: string
}
const viewDraft = (name: string, v: ViewSettings): ViewDraft => ({
  name,
  at: v.at ?? [],
  agent: v.agent ?? '',
  model: v.model ?? '',
  keep: v.keep ?? '',
  serve: v.serve ?? '',
  prompt: v.prompt ?? '',
})
export const VIEW_PRESETS = {
  floorplan: {
    at: ['gate', 'accept'],
    agent: 'claude',
    model: '',
    keep: 'floorplan',
    serve: 'node floorplan/serve.mjs --port $PORT --no-open --idle-exit 120',
    prompt:
      'Run /floorplan:floorplan --refresh in this directory (a full map if none exists).\n{stage}-specific: gate: write floorplan/recent-work.json with the cards this ticket will touch, planned.\naccept: mark recent work from {range}. Ticket: {ticket}',
  },
  graphify: {
    at: ['accept'],
    agent: 'claude',
    model: '',
    keep: 'graphify-out',
    serve: 'python3 -m http.server $PORT -d graphify-out',
    prompt: 'Run /graphify . --update.\nStage: {stage}. Ticket: {ticket}. Changes: {range}.',
  },
  static: {
    at: [],
    agent: 'claude',
    model: '',
    keep: '',
    serve: 'python3 -m http.server $PORT -d view',
    prompt: 'Write a static HTML page to view/index.html that shows {ticket}. Stage: {stage}. Changes: {range}.',
  },
  empty: { at: [], agent: '', model: '', keep: '', serve: '', prompt: '' },
} satisfies Record<string, Omit<ViewDraft, 'name'>>
export const viewsNext = (vs: ViewDraft[]): Record<string, ViewSettings> | undefined =>
  vs.length
    ? Object.fromEntries(
        vs
          .filter((v) => v.name.trim())
          .map((v) => [
            v.name.trim(),
            {
              ...(v.at.length && { at: v.at }),
              ...(v.agent && { agent: v.agent as AgentKind }),
              model: v.model,
              keep: v.keep,
              serve: v.serve,
              prompt: v.prompt,
            },
          ]),
      )
    : undefined
export const viewsBad = (vs: ViewDraft[]) =>
  vs.some((v) => !v.serve.includes('$PORT')) ? t('settings.views.serveBad') : undefined
function ViewsSec({
  views,
  set,
  file,
  build,
}: {
  views: ViewDraft[]
  set: (v: ViewDraft[]) => void
  file: [string, ViewSettings][]
  build?: (name: string) => void
}) {
  const [sel, setSel] = useState<number | null>(null)
  const edit = (p: Partial<ViewDraft>) => set(views.map((v, n) => (n === sel ? { ...v, ...p } : v)))
  const add = (k: keyof typeof VIEW_PRESETS) => {
    const base = k === 'empty' ? 'view' : k,
      taken = [...file.map(([n]) => n), ...views.map((v) => v.name)]
    let name = base
    for (let n = 2; taken.includes(name); n++) name = `${base}-${n}`
    set([...views, { name, ...VIEW_PRESETS[k], at: [...VIEW_PRESETS[k].at] as ViewDraft['at'] }])
    setSel(views.length)
  }
  const tags = (at: ViewDraft['at']) =>
    (at.length ? at : ['manual' as const]).map((a) => (
      <span
        key={a}
        className="fac-kind"
      >
        {t(`settings.views.${a}`)}
      </span>
    ))
  const v = sel === null ? undefined : views[sel]
  return (
    <Sec
      id="views"
      title={t('settings.sec.views')}
      head={
        <>
          <span className="grow" />
          <MenuButton
            className="sm"
            items={() => [
              ...(['floorplan', 'graphify', 'static'] as const).map((k) => ({
                label: k === 'static' ? 'static HTML' : k,
                hint: t(`settings.views.preset.${k}`),
                act: () => add(k),
              })),
              null,
              { label: t('settings.views.preset.empty'), act: () => add('empty') },
            ]}
          >
            <Icon
              name="plus"
              size={12}
            />{' '}
            {t('settings.views.add')} ▾
          </MenuButton>
        </>
      }
    >
      <small className="dim">
        {t('settings.views.intro')} {t('settings.views.presetHint')}
      </small>
      {file.map(([name, x]) => (
        <div
          key={name}
          className="view-row"
          data-view={name}
        >
          <b className="mono">{name}</b>
          {tags(x.at ?? [])}
          <span className="grow" />
          <span className="dim small">{t('settings.views.fromFile')}</span>
        </div>
      ))}
      {views.map((x, i) => (
        <div
          key={i}
          className={`view-row${sel === i ? ' open' : ''}`}
          data-view={x.name}
        >
          <button
            type="button"
            className="link mono"
            aria-expanded={sel === i}
            onClick={() => setSel(sel === i ? null : i)}
          >
            <b>{x.name || '…'}</b>
          </button>
          {tags(x.at)}
          <span className="grow" />
          <button
            type="button"
            className="sm"
            onClick={() => (set(views.filter((_, n) => n !== i)), setSel(null))}
          >
            {t('common.remove')}
          </button>
        </div>
      ))}
      {v && (
        <div className="view-edit">
          <Field
            label={t('settings.views.name')}
            value={v.name}
            set={(name) => edit({ name: name.toLowerCase().replace(/[^a-z0-9-]/g, '') })}
            name="view-name"
            className="mono"
          />
          <div className="field">
            <span>{t('settings.views.when')}</span>
            <div>
              {(['gate', 'accept'] as const).map((a) => (
                <label
                  key={a}
                  className="check"
                >
                  <input
                    type="checkbox"
                    name={`view-at-${a}`}
                    checked={v.at.includes(a)}
                    onChange={(e) =>
                      edit({ at: e.target.checked ? [...v.at.filter((x) => x !== a), a] : v.at.filter((x) => x !== a) })
                    }
                  />{' '}
                  {t(a === 'gate' ? 'settings.views.atGate' : 'settings.views.atAccept')}
                </label>
              ))}
            </div>
            <small className="dim">{t('settings.views.whenHint')}</small>
          </div>
          <div className="field">
            <span>{t('settings.views.agent')}</span>
            <Seg
              name="view-agent"
              value={v.agent || 'claude'}
              onChange={(agent) => edit({ agent })}
              options={(['claude', 'codex'] as const).map((a) => ({ value: a, label: a }))}
            />
          </div>
          <Field
            label={t('settings.views.model')}
            value={v.model}
            set={(model) => edit({ model })}
            name="view-model"
            className="mono"
            placeholder={t('common.default')}
          />
          <Field
            label={t('settings.views.keep')}
            value={v.keep}
            set={(keep) => edit({ keep })}
            name="view-keep"
            className="mono"
            hint={t('settings.views.keepHint')}
          />
          <Field
            label={t('settings.views.serve')}
            value={v.serve}
            set={(serve) => edit({ serve })}
            name="view-serve"
            className="mono"
            hint={t('settings.views.serveHint')}
          />
          {!v.serve.includes('$PORT') && (
            <div
              className="err small"
              role="alert"
            >
              {t('settings.views.serveBad')}
            </div>
          )}
          <Field
            label={t('settings.views.prompt')}
            area
            value={v.prompt}
            set={(prompt) => edit({ prompt })}
            hint={t('settings.views.promptHint')}
          />
          <div className="row-actions">
            <button
              type="button"
              className="sm"
              disabled={!build}
              title={t('settings.views.buildTip')}
              onClick={() => build?.(v.name)}
            >
              {t('settings.views.build')}
            </button>
          </div>
        </div>
      )}
    </Sec>
  )
}

// The local overrides as four of the page's sections (one draft): scripts, variables, factory, advanced (with the effective result).
export function LocalForm({
  cur,
  save,
  discard,
  s: sv,
  host,
  toEnv,
  effective,
  fileFactory,
  build,
}: {
  cur: ProjectSettings
  save: (patch: unknown) => void
  discard: () => void
  s: Save
  host: string
  toEnv: () => void
  effective: unknown
  fileFactory: boolean
  build?: (name: string) => void
}) {
  const [env, setEnv] = useState(rowsOf(cur.env))
  const [f, setF] = useState({
    setup: cur.scripts?.setup ?? '',
    teardown: cur.scripts?.teardown ?? '',
    runMode: cur.scripts?.runMode ?? '',
    branchPrefix: cur.branchPrefix ?? '',
    prompt: cur.prompt ?? '',
    files: (cur.files ?? []).join('\n'),
  })
  const [auto, setAuto] = useState(!!cur.autoArchiveOnMerge)
  const [plan, setPlan] = useState(cur.plan === undefined ? '' : cur.plan ? 'on' : 'off')
  const [style, setStyle] = useState<'' | Style>(cur.style ?? '')
  const [run, setRun] = useState(
    Object.entries(cur.scripts?.run ?? {}).map(([name, r]) => ({
      name,
      command: r.command,
      cwd: r.cwd ?? '',
      default: !!r.default,
    })),
  )
  const eff = (effective as EffectiveSettings).factory
  const [views, setViews] = useState(() => Object.entries(cur.views ?? {}).map(([n, v]) => viewDraft(n, v)))
  const fileViews = Object.entries((effective as EffectiveSettings).views ?? {}).filter(([n]) => !cur.views?.[n])
  const [facOn, setFacOn] = useState(!!eff)
  const [fac, setFac] = useState(() => facOf(eff))
  // The line came or went under the page (the file trusted or untrusted, a save that emptied the local table): the
  // switch starts over from the new effective table; the rest of the draft stays.
  const facKey = `${fileFactory}:${!!eff}`,
    facWas = useRef(facKey)
  useEffect(() => {
    if (facWas.current === facKey) return
    facWas.current = facKey
    setFacOn(!!eff)
    setFac(facOf(eff))
  }, [facKey])
  const s = (k: keyof typeof f) => (v: string) => setF({ ...f, [k]: v })
  const editRun = (i: number, p: Partial<(typeof run)[number]>) =>
    setRun(run.map((r, n) => (n === i ? { ...r, ...p } : r)))
  const addedRun = useRef(false) // as KV's added
  const files = f.files
    .split('\n')
    .map((x) => x.trim())
    .filter(Boolean)
  const next: ProjectSettings = {
    env: objOf(env),
    scripts: {
      setup: f.setup,
      teardown: f.teardown,
      runMode: f.runMode,
      run: Object.fromEntries(
        run
          .filter((r) => r.name.trim())
          .map((r) => [r.name.trim(), { command: r.command, cwd: r.cwd, ...(r.default && { default: true }) }]),
      ),
    },
    branchPrefix: f.branchPrefix,
    prompt: f.prompt,
    ...(files.length && { files }),
    ...(auto && { autoArchiveOnMerge: true }),
    ...(plan && { plan: plan === 'on' }),
    ...(style && { style }),
    factory: factoryNext(cur, eff, facOn, fac),
    views: viewsNext(views),
  }
  const p = patch(cur, next),
    viewErr = lab('views') ? viewsBad(views) : undefined
  return (
    <>
      <Sec
        id="scripts"
        title={t('settings.sec.scripts')}
        note={t('settings.project.localNote')}
        head={
          <>
            <span className="grow" />
            <Mark s={sv} />
          </>
        }
      >
        <Field
          label={t('settings.project.setup')}
          value={f.setup}
          set={s('setup')}
          className="mono"
          placeholder={t('settings.project.setupPlaceholder')}
        />
        <Field
          label={t('settings.project.teardown')}
          value={f.teardown}
          set={s('teardown')}
          className="mono"
          placeholder={t('settings.project.teardownPlaceholder')}
        />
        <div className="field">
          <span>{t('settings.project.runMode')}</span>
          {/* "" is concurrent: one option for both, a saved "concurrent" stays until another is picked */}
          <Seg
            value={f.runMode === 'concurrent' ? '' : f.runMode}
            onChange={s('runMode')}
            options={[
              { value: '', label: t('settings.project.runModeDefault') },
              { value: 'nonconcurrent', label: t('settings.project.nonconcurrent') },
            ]}
          />
        </div>
        <div className="field">
          <span>{t('settings.project.runScripts')}</span>
          <div className="kv">
            {run.map((r, i) => (
              <div
                key={i}
                className="kv-row run-row"
              >
                <input
                  className="mono"
                  value={r.name}
                  placeholder={t('common.name')}
                  autoFocus={addedRun.current && i === run.length - 1}
                  onChange={(e) => editRun(i, { name: e.target.value })}
                />
                <input
                  className="mono"
                  value={r.command}
                  placeholder={t('common.command')}
                  onChange={(e) => editRun(i, { command: e.target.value })}
                />
                <input
                  className="mono"
                  value={r.cwd}
                  placeholder={t('settings.project.cwd')}
                  onChange={(e) => editRun(i, { cwd: e.target.value })}
                />
                <label title={t('settings.project.defaultTip')}>
                  <input
                    type="radio"
                    checked={r.default}
                    onChange={() => setRun(run.map((x, n) => ({ ...x, default: n === i })))}
                  />{' '}
                  {t('common.default')}
                </label>
                <IconButton
                  icon="x"
                  className="rm"
                  label={t('common.remove')}
                  onClick={() => setRun(run.filter((_, n) => n !== i))}
                />
              </div>
            ))}
            <button
              className="sm"
              onClick={() => (
                (addedRun.current = true),
                setRun([...run, { name: '', command: '', cwd: '', default: !run.length }])
              )}
            >
              <Icon
                name="plus"
                size={12}
              />{' '}
              {t('settings.project.addScript')}
            </button>
          </div>
        </div>
      </Sec>
      <Sec
        id="variables"
        title={t('settings.sec.variables')}
      >
        <KV
          rows={env}
          set={setEnv}
          err={sv.err}
          at="local.env"
        />
        <small className="dim">
          {t('settings.project.envOverrides')}{' '}
          <button
            type="button"
            className="link"
            onClick={toEnv}
          >
            {t('settings.project.envLink', { host })}
          </button>
        </small>
      </Sec>
      {lab('factory') && (
        <FactorySec
          on={facOn}
          setOn={(on) => (setFacOn(on), on && setFac(facOf(eff)))}
          fac={fac}
          setFac={setFac}
          locked={fileFactory}
        />
      )}
      {lab('views') && !isRemote && (
        <ViewsSec
          views={views}
          set={setViews}
          file={fileViews}
          build={empty(p) ? build : undefined}
        />
      )}
      <Sec
        id="advanced"
        title={t('settings.page.advanced')}
      >
        <Field
          label={t('settings.project.files')}
          area
          value={f.files}
          set={s('files')}
          placeholder={'.env\nconfig/*.local.json'}
          hint={t('settings.project.filesHint')}
        />
        <Field
          label={t('settings.project.branchPrefix')}
          value={f.branchPrefix}
          set={s('branchPrefix')}
          placeholder="duckdock/"
          className="mono"
        />
        <Field
          label={t('common.prompt')}
          area
          value={f.prompt}
          set={s('prompt')}
          placeholder={t('settings.project.promptPlaceholder')}
        />
        <label className="field">
          <span>{t('settings.project.autoArchive')}</span>
          <Switch
            name="autoArchiveOnMerge"
            checked={auto}
            onChange={(e) => setAuto(e.target.checked)}
          />
          <small className="dim">{t('settings.project.autoArchiveHint')}</small>
        </label>
        <div className="field">
          <span>{t('settings.plan')}</span>
          <Seg
            name="plan"
            value={plan}
            onChange={setPlan}
            options={[
              { value: '', label: t('settings.project.planHost') },
              { value: 'on', label: t('tui.on') },
              { value: 'off', label: t('tui.off') },
            ]}
          />
        </div>
        <div className="field">
          <span>{t('settings.style')}</span>
          <Seg
            name="style"
            value={style}
            onChange={setStyle}
            options={[
              { value: '', label: t('settings.project.planHost') },
              ...STYLES.map((v) => ({
                value: v,
                label: t(`settings.style.${v}`),
                title: t(`settings.style.${v}Hint`),
              })),
            ]}
          />
        </div>
        <details>
          <summary>
            <Chev /> {t('settings.project.effective')}{' '}
            <span className="dim">{t('settings.project.effectiveNote')}</span>
          </summary>
          <pre className="log">{JSON.stringify(effective, null, 2)}</pre>
        </details>
      </Sec>
      <Dirty
        on={!empty(p)}
        s={sv}
        discard={discard}
        save={() => save(p)}
        blocked={viewErr}
      />
    </>
  )
}

function ProjectPage({
  client,
  host,
  p,
  workspaces,
  removed,
  toEnv,
}: {
  client: Client
  host: string
  p: Project
  workspaces: number
  removed: () => void
  toEnv: () => void
}) {
  const [v, err, reload] = useLoad(
    () => client.call(host, 'settings.get', { project: p.id }),
    [host, p.id, p.trustColor, p.trustMode],
    [host, p.id],
  )
  const mode = useSave()
  const file = useSave()
  const local = useSave()
  const [ask, setAsk] = useState<'trusted' | 'remove' | null>(null)
  const [gen, setGen] = useState(0) // bumped by Discard: the local form starts over
  const setMode = (m: TrustMode) => (
    setAsk(null),
    mode.go(() => client.call(host, 'project.setTrust', { project: p.id, mode: m }))
  )
  const tr = v?.trust
  // A view built now in the project's own folder workspace (its main checkout), else its first worktree; a toast says how it went.
  const buildIn = state.hosts
    .find((h) => h.name === host)
    ?.workspaces.filter((w) => w.projectId === p.id && !w.archivedAt)
    .sort((a, b) => Number(b.mode === 'folder') - Number(a.mode === 'folder'))[0]
  // Shown in place of Settings, the draft guarded as on leaving the page; its close comes back to this project's Views.
  const c = useContext(Ctx),
    ctx = useRef(c)
  ctx.current = c
  const openView = (name: string) =>
    buildIn
    && ctx.current.guard(
      () =>
        void client.call(host, 'view.open', { workspace: buildIn.id, name }).then(
          ({ port }) =>
            links.view({
              host,
              port,
              name,
              target: buildIn.name,
              at: { workspace: buildIn.id },
              back: { k: 'settings', tab: 'project', host, project: `${host}/${p.id}`, sec: 'views' },
            }),
          (e) => notify(msg(e), 'error'),
        ),
    )
  const buildView = (name: string) =>
    buildIn
    && void client.call(host, 'view.run', { workspace: buildIn.id, name }).then(
      (s) =>
        s.state === 'ready'
          ? notifyAct(
              t('view.toastReady', { name, key: buildIn.name }),
              'ok',
              t('view.open'),
              () => void openView(name),
            )
          : notify(t('view.toastFailed', { name, key: buildIn.name, line: lastLine(s.log) }), 'error'),
      (e) => notify(msg(e), 'error'),
    )
  const removeText = workspaces
    ? tn('confirm.removeProjectWs', workspaces, { name: p.name })
    : t('confirm.removeProject', { name: p.name })
  return (
    <>
      <Sec
        id="trust"
        title={t('settings.sec.trust')}
        head={
          <>
            <TrustIcon p={p} />
            <span className="dim mono">
              {host}:{p.path}
            </span>
            <span className="grow" />
            <Mark s={mode} />
          </>
        }
      >
        <div className="modes">
          {MODES.map((m) => (
            <label
              key={m}
              className={`mode${p.trustMode === m ? ' on' : ''}`}
            >
              <input
                type="radio"
                name="mode"
                value={m}
                checked={p.trustMode === m}
                disabled={mode.busy}
                onChange={() => (m === 'trusted' ? setAsk('trusted') : setMode(m))}
              />
              <b>{t(`trust.mode.${m}`)}</b> <span className="dim">{t(`settings.project.${m}`)}</span>
            </label>
          ))}
        </div>
        {ask === 'trusted' && (
          <ConfirmDialog
            text={t('confirm.trusted', { name: p.name })}
            label={t('trust.mode.trusted')}
            danger={false}
            act={() => setMode('trusted')}
            close={() => setAsk(null)}
          />
        )}
        <Err e={mode.err} />
        {v && (
          <>
            <div className="row-actions trust-file">
              <b>{t('settings.project.file')}</b>
              <span className="dim">{v.source ?? t('settings.project.none')}</span>
              {tr && <span className={`badge ${TRUST[tr.state]}`}>{t(`settings.project.state.${tr.state}`)}</span>}
              <span className="grow" />
              <Mark s={file} />
              {p.trustMode === 'ask' && tr?.hash && tr.state !== 'trusted' && (
                <button
                  className="primary"
                  disabled={file.busy || !!v.error}
                  title={t('settings.project.approveTip')}
                  onClick={() =>
                    file.go(() =>
                      client.call(host, 'settings.trust', { project: p.id, hash: tr.hash! }).finally(reload),
                    )
                  }
                >
                  {t('settings.project.approve')}
                </button>
              )}
              {p.trustMode === 'ask' && tr?.state === 'trusted' && (
                <Confirm
                  label={t('settings.project.revoke')}
                  act={() => file.go(() => client.call(host, 'settings.untrust', { project: p.id }).then(reload))}
                />
              )}
            </div>
            {tr?.hash && (
              <div className="dim small mono hash">
                {t('settings.hash')} {tr.hash}
              </div>
            )}
            <Err e={file.err} />
            {v.error && <div className="banner err">{v.error}</div>}
            {v.warning && <div className="banner warn">{v.warning}</div>}
            {p.trustMode === 'unsafe' && v.fileText !== undefined && (
              <div className="banner err">{t('settings.project.unsafeIgnored')}</div>
            )}
            {v.fileText !== undefined ? (
              <pre className="log">{v.fileText}</pre>
            ) : (
              <div className="dim">{t('settings.project.noFile')}</div>
            )}
          </>
        )}
      </Sec>
      <Err
        e={err}
        retry={reload}
      />
      {v && (
        <LocalForm
          key={gen}
          cur={v.local ?? {}}
          s={local}
          host={host}
          toEnv={toEnv}
          discard={() => setGen(gen + 1)}
          effective={v.effective}
          fileFactory={!!v.fileFactory}
          build={buildIn && ((name) => buildView(name))}
          save={(patch) =>
            local.go(() => client.call(host, 'settings.setLocal', { project: p.id, patch }).then(reload))
          }
        />
      )}
      <Sec
        id="danger"
        title={t('settings.danger')}
        className="danger-zone"
      >
        <div className="danger-row">
          <span className="grow">{removeText}</span>
          <button
            className="danger"
            onClick={() => setAsk('remove')}
          >
            {t('side.removeProject')}
          </button>
        </div>
        {ask === 'remove' && (
          <ConfirmDialog
            text={removeText}
            close={() => setAsk(null)}
            act={() =>
              mode
                .go(() => client.call(host, 'project.remove', { id: p.id, force: true }))
                .then((ok) => ok && removed())
            }
          />
        )}
      </Sec>
    </>
  )
}

// APP pages (this browser's prefs, every host).
const REPO = 'https://github.com/askrubberduck/duckdock'
// openFile: a file on serve's machine, in the user's editor.
// push: serve --remote's, its phrase then follows a language picked here (pushLang).
function GeneralPage({ openFile, push }: { openFile: (path: string) => void; push?: WsClient['push'] }) {
  const p = prefs(),
    l = hostBrowsing()
  return (
    <>
      <Sec
        id="language"
        title={t('settings.app.language')}
        className="row"
      >
        <Seg
          name="lang"
          value={p.lang}
          onChange={(lang) => (setPrefs({ lang }), push && void pushLang(push).catch(() => {}))}
          options={[
            { value: 'auto', label: t('settings.app.langAuto') },
            { value: 'en', label: 'English' },
            { value: 'ru', label: 'Русский' },
          ]}
        />
      </Sec>
      <Sec
        id="links"
        title={t('settings.app.openLinks')}
        note={t('settings.app.openLinksNote')}
        className="row"
      >
        <Seg
          name="openLinks"
          value={l.openLinks}
          onChange={(openLinks) => setLinks({ openLinks })}
          options={[
            { value: 'ask', label: t('settings.app.linksAsk') },
            { value: 'system', label: t('settings.app.linksSystem') },
            { value: 'host', label: t('settings.app.linksHost') },
          ]}
        />
      </Sec>
      <Sec
        id="hostBrowser"
        title={t('settings.app.hostBrowser')}
        note={t('settings.app.hostBrowserNote')}
        className="row"
      >
        {l.browsers.length ? (
          <Seg
            name="hostBrowser"
            value={l.browsers.some((b) => b.id === l.hostBrowser) ? l.hostBrowser! : l.browsers[0]!.id}
            onChange={(hostBrowser) => setLinks({ hostBrowser })}
            options={l.browsers.map((b) => ({ value: b.id, label: b.name }))}
          />
        ) : (
          <small className="dim">{t('settings.app.noHostBrowser')}</small>
        )}
      </Sec>
      <Sec
        id="browserProfile"
        title={t('settings.app.browserProfile')}
        note={t('settings.app.browserProfileNote')}
        className="row"
      >
        <Seg
          name="browserProfile"
          value={l.browserProfile}
          onChange={(browserProfile) => setLinks({ browserProfile })}
          options={[
            { value: 'once', label: t('settings.app.profileOnce') },
            { value: 'host', label: t('settings.app.profileHost') },
            { value: 'shared', label: t('settings.app.profileShared') },
          ]}
        />
      </Sec>
      <Sec
        id="chat"
        title={t('settings.app.showCost')}
        note={t('settings.app.showCostHint')}
        className="row"
      >
        <Switch
          name="showCost"
          aria-label={t('settings.app.showCost')}
          checked={p.showCost}
          onChange={(e) => setPrefs({ showCost: e.target.checked })}
        />
      </Sec>
      <Sec
        id="about"
        title={t('settings.about')}
      >
        <div className="about">
          <span
            className="logo"
            role="img"
            aria-label="duckdock"
          />
          <div className="field-block">
            <span>
              <b>duckdock</b> <span className="mono dim">{l.version ?? '…'}</span>
            </span>
            <button
              className="link"
              onClick={() => links.open(REPO, 'local')}
            >
              {REPO.replace('https://', '')}
            </button>
          </div>
        </div>
        {l.prefsFile
          && !isRemote && ( // the Mac's editor
            <div className="row-actions">
              <button
                className="sm"
                onClick={() => openFile(l.prefsFile!)}
              >
                <Icon
                  name="file"
                  size={12}
                />
                {t('settings.openFile')}
              </button>
              <span
                className="dim small mono"
                title={t('settings.openFileTip')}
              >
                {l.prefsFile}
              </span>
            </div>
          )}
      </Sec>
    </>
  )
}

// Web Push to this device (DD-53; serve --remote, push.ts): the browser's subscription, told to the panel. Needs the
// service worker and a push manager: on iOS only in the app added to the Home Screen.
async function pushOn(api: WsClient['push']) {
  if ((await Notification.requestPermission()) !== 'granted') throw new Error(t('settings.app.pushDenied'))
  const reg = await navigator.serviceWorker.register('/sw.js', { scope: '/' })
  await navigator.serviceWorker.ready
  const { key } = await api.key()
  const sub =
    (await reg.pushManager.getSubscription())
    ?? (await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: Uint8Array.from(atob(key.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0)),
    }))
  const j = sub.toJSON()
  await api.subscribe({ endpoint: j.endpoint!, p256dh: j.keys!.p256dh!, auth: j.keys!.auth!, lang: locale() })
}
// The push phrase's language is the subscription's: told again, the same endpoint, when the app's changes.
export async function pushLang(
  api: Pick<WsClient['push'], 'subscribe'>,
  reg = globalThis.navigator?.serviceWorker?.getRegistration('/'),
) {
  const j = (await (await reg)?.pushManager.getSubscription())?.toJSON()
  if (j?.endpoint)
    await api.subscribe({ endpoint: j.endpoint, p256dh: j.keys!.p256dh!, auth: j.keys!.auth!, lang: locale() })
}
async function pushOff(api: WsClient['push']) {
  await (await (await navigator.serviceWorker.getRegistration('/'))?.pushManager.getSubscription())?.unsubscribe()
  await api.unsubscribe()
}
function PushSec({ api }: { api: WsClient['push'] }) {
  const can = 'serviceWorker' in navigator && 'PushManager' in globalThis && 'Notification' in globalThis
  const [on, setOn] = useState(false),
    [err, setErr] = useState(''),
    [busy, setBusy] = useState(false)
  useEffect(
    () =>
      void (
        can
        && navigator.serviceWorker
          .getRegistration('/')
          .then((r) => r?.pushManager.getSubscription())
          .then(
            (x) => setOn(!!x),
            () => {},
          )
      ),
    [],
  )
  const set = (v: boolean) => (
    setBusy(true),
    setErr(''),
    (v ? pushOn(api) : pushOff(api))
      .then(
        () => setOn(v),
        (e) => setErr(msg(e)),
      )
      .finally(() => setBusy(false))
  )
  return (
    <Sec
      id="push"
      title={t('settings.app.push')}
      head={
        <>
          <span className="grow" />
          <Switch
            name="push"
            aria-label={t('settings.app.push')}
            checked={on}
            disabled={!can || busy}
            onChange={(e) => void set(e.target.checked)}
          />
        </>
      }
    >
      <p className="dim">{can ? t('settings.app.pushNote') : t('settings.app.pushInstall')}</p>
      <Err e={err} />
    </Sec>
  )
}

function NotificationsPage({ push }: { push?: WsClient['push'] }) {
  const p = prefs()
  return (
    <>
      {push && <PushSec api={push} />}
      <p className="dim">{t('settings.app.notificationsNote')}</p>
      {(
        [
          ['approval', t('settings.app.notifyApproval')],
          ['turn', t('settings.app.notifyTurn')],
          ['error', t('settings.app.notifyError')],
          ['script', t('settings.app.notifyScript')],
        ] as const
      ).map(([k, label]) => (
        <Sec
          key={k}
          id={`notify-${k}`}
          title={label}
          className="row"
        >
          <Switch
            name={`notify-${k}`}
            aria-label={label}
            checked={p.notify[k]}
            onChange={(e) => setPrefs({ notify: { ...p.notify, [k]: e.target.checked } })}
          />
        </Sec>
      ))}
    </>
  )
}

function AppearancePage() {
  const p = prefs()
  const fonts = [
    ['ui-monospace, Menlo, Consolas, monospace', t('settings.app.themeSystem')],
    ['Menlo, Monaco, monospace', 'Menlo'],
    ['"JetBrains Mono", monospace', 'JetBrains Mono'],
    ['"Courier New", monospace', 'Courier'],
  ] as const
  return (
    <>
      <Sec
        id="theme"
        title={t('settings.app.theme')}
        className="row"
      >
        <Seg
          name="theme"
          value={p.theme}
          onChange={(theme) => setPrefs({ theme })}
          options={[
            { value: 'system', label: t('settings.app.themeSystem') },
            { value: 'light', label: t('settings.app.themeLight') },
            { value: 'dark', label: t('settings.app.themeDark') },
          ]}
        />
      </Sec>
      <Sec
        id="chatWidth"
        title={t('settings.app.chatWidth')}
        className="row"
      >
        <Seg
          name="chatWidth"
          value={p.chatWidth}
          onChange={(chatWidth) => setPrefs({ chatWidth })}
          options={(['narrow', 'medium', 'full'] as const).map((w) => ({ value: w, label: t(`bar.width.${w}`) }))}
        />
      </Sec>
      {!isRemote && (
        <Sec
          id="terminal"
          title={t('settings.app.terminal')}
        >
          <div className="field">
            <span>{t('settings.app.fontSize')}</span>
            <Seg
              name="fontSize"
              value={String(p.fontSize)}
              onChange={(v) => setPrefs({ fontSize: Number(v) })}
              options={['11', '12', '13', '14', '16'].map((v) => ({ value: v, label: v }))}
            />
          </div>
          <div className="field">
            <span>{t('settings.app.fontFamily')}</span>
            <Seg
              name="fontFamily"
              value={p.fontFamily}
              onChange={(fontFamily) => setPrefs({ fontFamily })}
              options={fonts.map(([value, label]) => ({ value, label }))}
            />
          </div>
          <pre
            className="term-preview"
            style={{ fontFamily: p.fontFamily, fontSize: p.fontSize }}
          >
            {'$ git status\nOn branch main  0O 1lI {}[]'}
          </pre>
          <label className="field">
            <span>{t('settings.app.scrollback')}</span>
            <input
              name="scrollback"
              type="number"
              min={100}
              step={1000}
              value={p.scrollback}
              onChange={(e) => e.target.valueAsNumber > 0 && setPrefs({ scrollback: e.target.valueAsNumber })}
            />
          </label>
        </Sec>
      )}
    </>
  )
}

function EditorPage() {
  const p = prefs()
  return (
    <Sec
      id="editor"
      title={t('settings.app.openWith')}
    >
      <Seg
        name="editor"
        value={p.editor}
        onChange={(editor) => setPrefs({ editor })}
        options={[
          { value: 'code', label: 'VS Code' },
          { value: 'zed', label: 'Zed' },
          { value: 'custom', label: t('settings.app.customCommand') },
        ]}
      />
      {p.editor === 'custom' && (
        <Field
          label={t('common.command')}
          value={p.editorTemplate}
          set={(editorTemplate) => setPrefs({ editorTemplate })}
          name="editorTemplate"
          className="mono"
          hint={t('settings.app.commandHint')}
        />
      )}
    </Sec>
  )
}

// Linear and Jira, in trackers.json on serve's machine: one place for every host. A saved token is never shown again;
// Test signs in with the saved one.
type WsClient = ReturnType<typeof createWsClient>
type TicketsApi = WsClient['tickets']
function TrackersPage({ api }: { api: TicketsApi }) {
  const [v, err, reload] = useLoad(() => api.config(), [])
  const [user, setUser] = useState<Partial<Record<Tracker, string>>>({})
  const sl = useSave(),
    sj = useSave(),
    sa = useSave(),
    sr = useSave()
  const save = (s: Save, patch: TrackersPatch) => s.go(() => api.configure(patch).then(reload))
  // Repositories: every project's origin on every host, connected or not, and every saved mapping.
  const repos = new Map<string, { origins: Set<string>; uses: string[] }>()
  const at = (k: string) => repos.get(k) ?? repos.set(k, { origins: new Set(), uses: [] }).get(k)!
  for (const h of state.hosts)
    for (const p of h.projects) {
      const k = p.origin && originKey(p.origin)
      if (k) (at(k).origins.add(p.origin!), at(k).uses.push(`${p.name} (${h.name})`))
    }
  for (const k of Object.keys(v?.repos ?? {})) at(k)
  // serve dropped its cached listings; the app's go stale for up to 60 s otherwise (main.tsx polls)
  const saveRepo = (k: string, m: RepoMap | null) =>
    void save(sr, { repos: { [k]: m } }).then(
      (ok) => ok && repos.get(k)?.origins.forEach((o) => void loadTickets(api.list, o)),
    )
  const test = (s: Save, x: Tracker) => s.go(() => api.test(x).then((r) => setUser((u) => ({ ...u, [x]: r.user }))))
  const saved = (s: Save, x: Tracker) => (
    <div className="secret-row">
      <span className="grow">{user[x] ? t('trackers.as', { user: user[x] }) : t('trackers.saved')}</span>
      <button
        disabled={s.busy}
        onClick={() => test(s, x)}
      >
        {t('trackers.test')}
      </button>
      <button
        disabled={s.busy}
        onClick={() => save(s, { [x]: null }).then(() => setUser((u) => ({ ...u, [x]: undefined })))}
      >
        {t('trackers.clear')}
      </button>
    </div>
  )
  return (
    <>
      <Err
        e={err}
        retry={reload}
      />
      <Sec
        id="linear"
        title="Linear"
        note={t('trackers.linearNote')}
        head={
          <>
            <span className="grow" />
            <Mark s={sl} />
          </>
        }
      >
        <form
          className="secret-add"
          onSubmit={(e) => {
            e.preventDefault()
            const f = e.currentTarget
            void save(sl, { linear: { apiKey: String(new FormData(f).get('apiKey')) } }).then((ok) => ok && f.reset())
          }}
        >
          <input
            type="password"
            name="apiKey"
            autoComplete="new-password"
            placeholder={v?.linear ? t('trackers.replaceKey') : 'lin_api_…'}
            required
          />
          <button
            className="primary"
            disabled={sl.busy}
          >
            {t('common.save')}
          </button>
        </form>
        {v?.linear && saved(sl, 'linear')}
        <Err e={sl.err} />
      </Sec>
      <Sec
        id="jira"
        title="Jira Cloud"
        note={t('trackers.jiraNote')}
        head={
          <>
            <span className="grow" />
            <Mark s={sj} />
          </>
        }
      >
        <form
          key={JSON.stringify(v?.jira)}
          className="secret-add"
          onSubmit={(e) => {
            e.preventDefault()
            const f = new FormData(e.currentTarget),
              token = String(f.get('token'))
            void save(sj, {
              jira: { site: String(f.get('site')), email: String(f.get('email')), ...(token && { token }) },
            })
          }}
        >
          <input
            name="site"
            defaultValue={v?.jira?.site}
            placeholder="https://acme.atlassian.net"
            required
            spellCheck={false}
          />
          <input
            name="email"
            type="email"
            defaultValue={v?.jira?.email}
            placeholder="me@acme.com"
            required
          />
          <input
            type="password"
            name="token"
            autoComplete="new-password"
            placeholder={v?.jira ? t('trackers.replaceKey') : t('trackers.jiraToken')}
            required={!v?.jira}
          />
          <button
            className="primary"
            disabled={sj.busy}
          >
            {t('common.save')}
          </button>
        </form>
        {v?.jira && saved(sj, 'jira')}
        <Err e={sj.err} />
      </Sec>
      <Sec
        id="trackerAgents"
        title={t('trackers.agents')}
        note={t('trackers.agentsNote')}
        head={
          <>
            <span className="grow" />
            <Mark s={sa} />
          </>
        }
      >
        {v && (
          <>
            <Seg
              name="agents"
              value={v.agents}
              onChange={(m) => save(sa, { agents: m })}
              options={AGENTS_MODES.map((m) => ({ value: m, label: t(`trackers.mode.${m}`), disabled: sa.busy }))}
            />
            <small className="dim">{t(`trackers.modeNote.${v.agents}`)}</small>
          </>
        )}
        <Err e={sa.err} />
      </Sec>
      <Sec
        id="trackerRepos"
        title={t('trackers.repos')}
        note={t('trackers.reposNote')}
        head={
          <>
            <span className="grow" />
            <Mark s={sr} />
          </>
        }
      >
        {v
          && [...repos]
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([k, x]) => (
              <RepoRow
                key={`${k}\0${JSON.stringify(v.repos[k] ?? null)}`}
                k={k}
                m={v.repos[k]}
                uses={x.uses}
                set={{ linear: !!v.linear, jira: !!v.jira }}
                busy={sr.busy}
                save={saveRepo}
              />
            ))}
        <small className="dim">{t('trackers.reposAll')}</small>
        <Err e={sr.err} />
      </Sec>
    </>
  )
}

// A repository's tracker and filter (tickets.ts RepoMap). Keyed by its saved entry too: a save resets the draft.
function RepoRow({
  k,
  m,
  uses,
  set,
  busy,
  save,
}: {
  k: string
  m?: RepoMap
  uses: string[]
  set: Record<Tracker, boolean>
  busy: boolean
  save: (k: string, m: RepoMap | null) => void
}) {
  const own = (x: Tracker | '') => (x && x === m?.tracker ? m[x === 'jira' ? 'project' : 'team'] : '') ?? ''
  const [tr, setTr] = useState<Tracker | ''>(m?.tracker ?? '')
  const [key, setKey] = useState(own(tr))
  const [scope, setScope] = useState<'' | 'free' | 'all'>(m?.scope ?? '')
  const jql = tr === 'jira' && m?.jql // Jira's only: switching to Linear drops it
  const name = { linear: 'Linear', jira: 'Jira' }
  return (
    <div className="repo-row">
      <div>
        <span className="mono">{k}</span>{' '}
        <span className="dim">· {uses.length ? uses.join(', ') : t('trackers.noProject')}</span>
      </div>
      <form
        className="secret-add"
        onSubmit={(e) => {
          e.preventDefault()
          save(
            k,
            tr
              ? {
                  tracker: tr,
                  ...(key.trim() && { [tr === 'jira' ? 'project' : 'team']: key.trim() }),
                  ...(scope && { scope }),
                  ...(jql && { jql }),
                }
              : null,
          )
        }}
      >
        <Seg
          name={`repo-${k}`}
          value={tr}
          onChange={(x) => (setTr(x), setKey(own(x)))}
          options={[
            { value: '' as const, label: t('trackers.allTrackers') },
            ...(['linear', 'jira'] as const).map((x) => ({
              value: x,
              label: set[x] ? name[x] : `${name[x]} (${t('trackers.notSet')})`,
            })),
          ]}
        />
        {tr && (
          <input
            value={key}
            onChange={(e) => setKey(e.target.value)}
            placeholder={t(tr === 'jira' ? 'trackers.projectKey' : 'trackers.teamKey')}
            spellCheck={false}
          />
        )}
        {tr && !jql && (
          <Seg
            name={`scope-${k}`}
            value={scope}
            onChange={setScope}
            options={[
              { value: '' as const, label: t('trackers.scopeMine') },
              { value: 'free' as const, label: t('trackers.scopeFree') },
              { value: 'all' as const, label: t('trackers.scopeAll') },
            ]}
          />
        )}
        <button
          className="primary"
          disabled={busy}
        >
          {t('common.save')}
        </button>
        {m && (
          <button
            type="button"
            disabled={busy}
            onClick={() => save(k, null)}
          >
            {t('trackers.clear')}
          </button>
        )}
      </form>
      {tr && !set[tr] && <small className="dim">{t('trackers.notSetNote', { tracker: name[tr] })}</small>}
      {jql && (
        <small className="dim">
          <code>{jql}</code> · {t('trackers.jqlNote')}
        </small>
      )}
    </div>
  )
}

// HOST pages. A disconnected host shows its last known values; its form controls are disabled.
export function useHostSettings(client: Pick<Client, 'call'>, h: HostState) {
  const [v, err, reload] = useLoad(
    () => remember(`${h.name}/settings`, client.call(h.name, 'settings.get', {})),
    [h.name, h.connected],
    [h.name],
  )
  const setHost = (p: unknown) => client.call(h.name, 'settings.setHost', { patch: p }).then(reload)
  return { hs: v?.host, err, setHost, reload, loading: !v && !err }
}

function EnvPage({ client, h }: { client: Client; h: HostState }) {
  const host = h.name
  const { hs, err, setHost, reload, loading } = useHostSettings(client, h)
  const [draft, setDraft] = useState<Rows | null>(null)
  const save = useSave()
  const rows = draft ?? rowsOf(hs?.env)
  const p = patch(hs?.env, objOf(rows))
  return (
    <>
      <Sec
        id="env"
        title={t('settings.env.title')}
        head={
          <>
            <span className="grow" />
            <Mark s={save} />
          </>
        }
      >
        <p className="dim">{withRef(t('settings.env.intro', { host, ref: '\0' }))}</p>
        <Err
          e={err}
          retry={reload}
        />
        <Loading on={loading} />
        {hs && (
          <KV
            rows={rows}
            set={setDraft}
            err={save.err}
            at="host.env"
          />
        )}
        <small className="dim">{t('settings.env.agentsNote')}</small>
      </Sec>
      <Secrets
        client={client}
        host={host}
      />
      <Dirty
        on={!empty(p)}
        s={save}
        discard={() => setDraft(null)}
        save={() => save.go(() => setHost({ env: p })).then((ok) => ok && setDraft(null))}
      />
    </>
  )
}

function GitPage({ client, h }: { client: Client; h: HostState }) {
  const { hs, err, setHost, reload, loading } = useHostSettings(client, h)
  const s = useSave()
  // Commit signing: read-only, the host's git config decides.
  const [sign, signErr] = useLoad(() => client.call(h.name, 'git.signing', {}), [h.name, h.connected])
  const how =
    sign
    && [t('settings.git.signingKey', { format: SIGN_FORMAT[sign.format] ?? sign.format }), sign.key]
      .filter(Boolean)
      .join(' ')
  return (
    <>
      <Sec
        id="git"
        title={t('settings.git.title')}
        head={
          <>
            <span className="grow" />
            <Mark s={s} />
          </>
        }
      >
        <Err
          e={err || s.err}
          retry={err ? reload : undefined}
        />
        <Loading on={loading} />
        {hs && (
          <AutoField
            label={t('settings.project.branchPrefix')}
            value={hs.branchPrefix ?? ''}
            placeholder="duckdock/"
            className="mono"
            name="branchPrefix"
            hint={t('settings.git.hint')}
            save={(v) => s.go(() => setHost({ branchPrefix: v || null }))}
          />
        )}
      </Sec>
      {(sign || signErr) && (
        <Sec
          id="signing"
          title={sign?.on ? t('settings.git.signingOn', { how: how! }) : t('settings.git.signingOff')}
          note={t('settings.git.signingHint')}
          className="row"
        >
          <Err e={h.connected ? signErr : ''} />
        </Sec>
      )}
    </>
  )
}
const SIGN_FORMAT: Record<string, string> = { ssh: 'SSH', openpgp: 'GPG', x509: 'X.509' }

// The machine, refreshed every 5 s while the page is open.
function SystemSec({ client, h }: { client: Client; h: HostState }) {
  const [sys, setSys] = useState<HostSystem | null>(null)
  const [err, setErr] = useState('')
  useEffect(() => {
    if (!h.connected) return
    let on = true
    const load = () =>
      client.call(h.name, 'host.system', {}).then(
        (s) => on && (setSys(s), setErr('')),
        (e) => on && setErr(String(e?.message ?? e)),
      )
    void load()
    const id = setInterval(load, 5000)
    return () => ((on = false), clearInterval(id))
  }, [h.name, h.connected])
  const rows = sys ? systemRows(sys) : []
  return (
    <Sec
      id="system"
      title={t('settings.sys.title')}
    >
      <Err e={err} />
      <Loading on={!sys && !err && h.connected} />
      {sys && (
        <table className="table tools">
          <tbody>
            {rows.map(([k, v], i) => (
              <tr key={i}>
                <td>{k}</td>
                <td className="mono">{v}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Sec>
  )
}

function AdvancedPage({
  client,
  h,
  install,
  remove,
}: {
  client: Client
  h: HostState
  install: (t: Installable, up?: { via?: ToolStatus['via'] }) => void
  remove: () => void
}) {
  const host = h.name
  const { hs, err, setHost, reload, loading } = useHostSettings(client, h)
  const [st, stErr, recheck] = useStatus(client, host, h.connected)
  const [ask, setAsk] = useState(false)
  const [restart, setRestart] = useState(false)
  useEffect(() => void (h.connected && loadUpdates(client, host)), [host, h.connected])
  const s = useSave(),
    rs = useSave()
  const restartText =
    h.outdated === 'client'
      ? t('confirm.restartNewerHostd', { name: host })
      : t(h.outdated ? 'confirm.restartHostd' : 'confirm.forceHostd', { name: host, v: h.version ?? '' })
  return (
    <>
      <SystemSec
        client={client}
        h={h}
      />
      <Sec
        id="hostd"
        title="hostd"
        head={
          <>
            <span className="grow" />
            <Mark s={rs} />
          </>
        }
      >
        <Err e={rs.err} />
        <div className="danger-row">
          <span className="grow mono">{h.version ?? '?'}</span>
          <button
            disabled={!h.connected || rs.busy}
            onClick={() => setRestart(true)}
          >
            {t('menu.restartHostd')}
          </button>
        </div>
        {restart && (
          <ConfirmDialog
            text={restartText}
            label={t('confirm.restartBtn')}
            act={() => rs.go(() => client.call(host, 'host.shutdown', { force: true }))}
            close={() => setRestart(false)}
          />
        )}
      </Sec>
      <Sec
        id="shell"
        title={t('settings.adv.shell')}
        head={
          <>
            <span className="grow" />
            <Mark s={s} />
          </>
        }
      >
        <Err
          e={err || s.err}
          retry={err ? reload : undefined}
        />
        <Loading on={loading} />
        {hs && (
          <AutoField
            label={t('settings.adv.shellLabel')}
            value={hs.shell ?? ''}
            placeholder="$SHELL"
            className="mono"
            name="shell"
            hint={t('settings.adv.shellHint')}
            save={(v) => s.go(() => setHost({ shell: v || null }))}
          />
        )}
      </Sec>
      <Sec
        id="tools"
        title={t('settings.adv.tools')}
        head={
          <>
            <span className="grow" />
            <IconButton
              icon="refresh"
              label={t('common.refresh')}
              onClick={recheck}
            />
          </>
        }
      >
        <Err
          e={stErr}
          retry={recheck}
        />
        <Loading on={!st && !stErr && h.connected} />
        {st && (
          <table className="table tools">
            <tbody>
              {Object.entries(st.tools).map(([tool, x]) => (
                <tr key={tool}>
                  <td>{tool}</td>
                  <td className="mono">
                    {x ? (x.version ?? '?') : <span className="err">{t('settings.hosts.missing')}</span>}
                  </td>
                  <td className="mono dim">
                    {x?.path}{' '}
                    {toInstall(tool, x) ? (
                      <InstallButton
                        tool={tool as Installable}
                        host={h.name}
                        install={install}
                        upgrade={!!x}
                      />
                    ) : (
                      <UpdateButton
                        tool={tool as Installable}
                        host={h.name}
                        x={x}
                        install={install}
                      />
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Sec>
      {host !== 'local' && (
        <Sec
          id="danger"
          title={t('settings.danger')}
          className="danger-zone"
        >
          <div className="danger-row">
            <span className="grow">{t('settings.removeHostNote')}</span>
            <button
              className="danger"
              onClick={() => setAsk(true)}
            >
              {t('settings.hosts.remove')}
            </button>
          </div>
          {ask && (
            <ConfirmDialog
              text={t('confirm.removeHost', { name: host })}
              act={remove}
              close={() => setAsk(false)}
            />
          )}
        </Sec>
      )}
    </>
  )
}

// The Expert switch, remembered.
export function useExpert() {
  const [on, setOn] = useState(!!prefs().hostExpert)
  return [on, (x: boolean) => (setOn(x), setPrefs({ hostExpert: x }))] as const
}

// The host's ssh setup: its block in duckdock's ssh_config, editable while the host is offline (no hostd involved). An
// alias only in ~/.ssh/config shows read-only until copied in. Saving reconnects the host with it.
export function ConnectionPage({ client, host }: { client: WsClient; host: string }) {
  const [got, err, reload] = useLoad(() => client.sshHost(host), [host])
  const [aliases] = useLoad(() => client.sshAliases(), [])
  const [keys] = useLoad(() => client.sshKeys(), [])
  const [draft, setDraft] = useState<string | null>(null)
  const [expert, setExpert] = useExpert()
  const [check, startCheck, resetCheck] = useCheck()
  const s = useSave()
  const raw = draft ?? got?.raw ?? '',
    ro = !!got && !got.own
  const dirty = !ro && draft !== null && draft !== got?.raw,
    bad = !!got && Object.keys(formErrors(raw, { alias: host })).length > 0
  const running = !!check && checkState(check) === 'run'
  const save = (r: string, done: string) =>
    s
      .go(() => client.setSshHost(host, r).then(reload))
      .then((ok) => ok && (setDraft((d) => (d === r ? null : d)), notify(done, 'ok'))) // edits made while it saved stay a draft
  const runCheck = () => {
    startCheck(
      (step, signal) => client.checkSsh(dirty ? { raw } : { alias: host }, step, signal),
      (e) => notify(msg(e), 'error'),
    )
  }
  return (
    <>
      <Err
        e={err}
        retry={reload}
      />
      {got
        && (ro ? (
          <div
            className="banner"
            role="note"
          >
            <Icon name="info" />
            <span className="grow">{t('host.ro')}</span>
            <button
              className="sm"
              disabled={s.busy}
              onClick={() => void save(raw, t('host.adopted', { host }))}
            >
              <Icon
                name="copy"
                size={12}
              />
              {t('host.adopt')}
            </button>
          </div>
        ) : (
          <div className="s-file">
            <Icon
              name="file"
              size={12}
            />
            {t('host.file', { host })}
          </div>
        ))}
      {got && (
        <HostForm
          raw={raw}
          set={(r) => (setDraft(r), resetCheck())}
          aliases={aliases ?? []}
          keys={keys ?? []}
          alias={host}
          readOnly={ro}
          expert={expert}
          setExpert={setExpert}
          wrap={(id, title, body, head) => (
            <Sec
              key={id}
              id={id}
              title={title}
              head={head}
            >
              {body}
            </Sec>
          )}
        />
      )}
      {got && (
        <Sec
          id="check"
          title={t('host.check.title')}
          head={
            <>
              <span className="grow" />
              <button
                className="sm"
                disabled={running || bad}
                onClick={runCheck}
              >
                {running ? (
                  <>
                    <span className="spin" />
                    {t('host.checking')}
                  </>
                ) : (
                  <>
                    <Icon
                      name="refresh"
                      size={12}
                    />
                    {t('host.check')}
                  </>
                )}
              </button>
            </>
          }
        >
          {check ? (
            <CheckList
              c={check}
              alias={host}
              term={ro ? `ssh ${host}` : cmdOf(raw)}
              identity={formOf(raw).key}
            />
          ) : (
            <small className="dim">{t('host.check.idle')}</small>
          )}
        </Sec>
      )}
      <Dirty
        on={dirty}
        s={s}
        discard={() => setDraft(null)}
        save={() => void save(raw, t('host.saved', { host }))}
        label={t('host.saveReconnect')}
        blocked={bad ? t('host.fixToSave') : undefined}
      />
    </>
  )
}

const APP_PAGES = ['general', 'appearance', 'notifications', 'models', 'editor', 'trackers', 'devices'] as const
const HOST_PAGES = ['connection', 'agents', 'env', 'git', 'advanced'] as const
type PageK = (typeof APP_PAGES)[number] | (typeof HOST_PAGES)[number]
// Devices only with the "remote" lab on. A paired phone keeps the pages of its own: serve --remote refuses what the rest
// write (the loadout, trackers, devices, every host's settings: secrets, trust, ssh).
const REMOTE_PAGES: readonly PageK[] = ['general', 'appearance', 'notifications']
const appPages = () => APP_PAGES.filter((k) => (isRemote ? REMOTE_PAGES.includes(k) : k !== 'devices' || lab('remote')))
// The deep-link vocabulary main.tsx uses: a page, or a project's.
export type SettingsTab = PageK | 'project'
const ICON = {
  general: 'settings',
  appearance: 'sparkles',
  notifications: 'bell',
  models: 'listChecks',
  editor: 'pencil',
  trackers: 'plug',
  devices: 'phone',
  connection: 'plug',
  agents: 'terminal',
  env: 'key',
  git: 'file',
  advanced: 'wrench',
} as const
const pageTitle = (k: PageK) => t(`settings.page.${k}`)
// Search terms per page beyond its title: its field labels, in the current language.
const TERMS: Record<PageK, () => string[]> = {
  general: () => [
    t('settings.about'),
    t('settings.openFile'),
    'about version build github prefs.json',
    t('settings.app.language'),
    'English Русский language язык',
    t('settings.app.showCost'),
    'cost price usd $',
    t('settings.app.openLinks'),
    'link browser url',
    t('settings.app.hostBrowser'),
    'chrome chromium edge brave',
    t('settings.app.browserProfile'),
    'profile cookies профиль',
  ],
  notifications: () => [
    t('settings.app.notifyApproval'),
    t('settings.app.notifyTurn'),
    t('settings.app.notifyError'),
    t('settings.app.notifyScript'),
    'notify',
  ],
  appearance: () => [
    t('settings.app.theme'),
    t('settings.app.themeLight'),
    t('settings.app.themeDark'),
    'theme dark light',
    t('settings.app.chatWidth'),
    'width narrow medium full',
    t('settings.app.terminal'),
    t('settings.app.fontSize'),
    t('settings.app.fontFamily'),
    t('settings.app.scrollback'),
    'font',
  ],
  models: () => [t('loadout.title'), 'model loadout slot effort fast', t('models.effort'), t('models.fast')],
  editor: () => [t('settings.app.openWith'), t('settings.app.customCommand'), 'vs code zed'],
  trackers: () => [
    'linear jira atlassian ticket issue token api key agents mcp relay sync repo repository project team filter',
    t('trackers.test'),
    t('trackers.agents'),
    t('trackers.repos'),
  ],
  devices: () => [
    'phone iphone ipad tailscale tailnet remote pair qr code token revoke launchagent',
    t('devices.access'),
    t('devices.add'),
    t('devices.paired'),
    t('devices.revoke'),
  ],
  connection: () => [
    'ssh ssh_config hostname host user port identity key agent ssh-agent jump proxyjump bastion check expert remote binary',
    t('host.sec.address'),
    t('host.sec.auth'),
    t('host.sec.route'),
    t('host.f.key'),
    t('host.f.jump'),
    t('host.check.title'),
    t('host.ex.bin'),
  ],
  agents: () => [
    AGENTS.join(' '),
    'github gh git',
    t('settings.plan'),
    'plan mode',
    t('agents.signin'),
    t('agents.cli'),
    t('agents.api'),
    'api key login usage limit plan balance credits',
    t('usage.title'),
    t('agents.executable'),
    t('agents.advTitle'),
    'proxy base url home CLAUDE_CONFIG_DIR CODEX_HOME',
    t('settings.agents.defaultPermission'),
    'settings.json config.toml',
  ],
  env: () => [
    'environment variables PATH secret token key password',
    t('settings.tab.secrets'),
    t('settings.secrets.value'),
  ],
  git: () => [
    t('settings.project.branchPrefix'),
    'branch prefix',
    t('settings.git.signingHint'),
    'signing sign gpg ssh key commit.gpgsign',
  ],
  advanced: () => [
    'hostd',
    t('menu.restartHostd'),
    t('settings.adv.shell'),
    'shell git tmux version tools',
    t('settings.hosts.missing'),
    t('settings.hosts.remove'),
  ],
}
type Page = { k: PageK } | { k: 'project'; id: string }

export function Settings({
  client,
  tickets,
  init,
  close,
  login,
  install,
  addHost,
  reconnect,
  openFile,
  fileItems,
}: {
  client: WsClient
  tickets: TicketsApi
  init: { tab: SettingsTab; host?: string; project?: string; agent?: AgentKind; sec?: string } // project: "host/projectId"; sec: a section to scroll to
  close: () => void
  login: (host: string, kind: LoginKind, device?: boolean) => void
  install: (host: string, tool: Installable, up?: { via?: ToolStatus['via'] }) => void
  addHost: () => void
  reconnect: (host: string) => void
  openFile: (host: string, path: string) => void // an agent's settings file or the app's (About), in the user's editor
  fileItems: (host: string, path: string) => MenuItems
}) {
  useSyncExternalStore(subscribe, getVersion)
  const pk = init.project
  const [host, setHost] = useState(() => {
    const want = pk ? pk.slice(0, pk.indexOf('/')) : init.host
    return state.hosts.some((h) => h.name === want) ? want! : (state.hosts[0]?.name ?? 'local')
  })
  // Expanded hosts in the nav: the opener's and the app's current one.
  const [open, setOpen] = useState(() => new Set([host, prefs().host ?? 'local']))
  const toggle = (x: string) => setOpen((o) => (o.has(x) ? (o.delete(x), new Set(o)) : new Set(o.add(x))))
  const [page, setPage] = useState<Page>(() =>
    isRemote && !REMOTE_PAGES.includes(init.tab as PageK)
      ? { k: 'general' }
      : init.tab === 'project' && pk
        ? { k: 'project', id: pk.slice(pk.indexOf('/') + 1) }
        : { k: init.tab === 'project' ? 'general' : init.tab },
  )
  const [agent, setAgent] = useState<AgentKind | 'gh' | 'typesafe' | null>(init.agent ?? 'claude') // the open row on Agents
  const [q, setQ] = useState('')
  const [dirty, setDirty] = useState(false)
  const [leaving, setLeaving] = useState<(() => void) | null>(null)
  const [foot, setFoot] = useState<HTMLDivElement | null>(null)
  const save = useRef<(() => void) | null>(null) // the open draft's (Dirty)
  const sec = useRef(init.sec)
  const search = useRef<HTMLInputElement>(null)
  const guard = (go: () => void) => (dirty ? setLeaving(() => go) : go())
  const pickAgent = (a: AgentKind | 'gh' | 'typesafe' | null) => a !== agent && guard(() => setAgent(a)) // the draft is the open agent's
  const go = (to: Page, toHost = host, a?: AgentKind) => {
    if (JSON.stringify(to) === JSON.stringify(page) && toHost === host) return a && pickAgent(a)
    guard(() => {
      setPage(to)
      setHost(toHost)
      setOpen((o) => new Set(o.add(toHost)))
      if (a) setAgent(a)
      setLeaving(null)
    })
  }
  const leave = () => {
    const f = leaving
    setLeaving(null)
    setDirty(false)
    f?.()
  }

  // The screen takes the keys: what was focused behind it (the composer) would get them (main.tsx makes it inert).
  useEffect(() => search.current?.focus(), [])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement
      if (e.defaultPrevented || el.closest?.('.menu')) return
      const mod = e.metaKey || e.ctrlKey
      const k = keyChar(e) // as main.tsx's keys: any layout
      if (mod && k === ',') return (e.preventDefault(), guard(close)) // ⌘, toggles the screen
      if (mod && k === 'f') return (e.preventDefault(), search.current?.focus(), search.current?.select())
      if (mod && k === 's') return (e.preventDefault(), save.current?.()) // never the browser's Save Page
      if (e.key !== 'Escape') return
      e.preventDefault()
      if (leaving) setLeaving(null)
      else if (el === search.current && q) setQ('')
      else guard(close)
    }
    addEventListener('keydown', onKey)
    return () => removeEventListener('keydown', onKey)
  })

  const h = state.hosts.find((x) => x.name === host)
  const proj = page.k === 'project' ? h?.projects.find((p) => p.id === page.id) : undefined
  const cur = state.hosts.some((x) => x.name === prefs().host) ? prefs().host : 'local' // the app's, as main.tsx's
  const hostPage = page.k === 'project' || (HOST_PAGES as readonly string[]).includes(page.k)
  const gone = hostPage && (!h || (page.k === 'project' && !proj) || (page.k === 'connection' && host === 'local')) // local: no ssh
  useEffect(() => void (gone && dirty && notify(t('settings.lost'), 'error')), [gone]) // its page unmounted with the draft
  // Every page of every host, for search; a pick switches the host.
  const all: { page: Page; host: string; agent?: AgentKind; path: string; terms: string }[] = [
    ...appPages().map((k) => ({ page: { k } as Page, host, path: pageTitle(k), terms: TERMS[k]().join(' ') })),
    ...(isRemote ? [] : state.hosts).flatMap((x) => [
      ...AGENTS.map((a) => ({
        page: { k: 'agents' } as Page,
        host: x.name,
        agent: a,
        path: `${x.name} › ${pageTitle('agents')} › ${a}`,
        terms: TERMS.agents().join(' '),
      })),
      ...HOST_PAGES.filter((k) => k !== 'agents' && (k !== 'connection' || x.name !== 'local')).map((k) => ({
        page: { k } as Page,
        host: x.name,
        path: `${x.name} › ${pageTitle(k)}`,
        terms: TERMS[k]().join(' '),
      })),
      ...navProjects(x).map((p) => ({
        page: { k: 'project', id: p.id } as Page,
        host: x.name,
        path: `${x.name} › ${p.name}`,
        terms: [
          t('settings.sec.trust'),
          t('settings.project.file'),
          t('settings.sec.scripts'),
          t('settings.sec.variables'),
          ...(lab('factory') ? [t('settings.sec.factory'), 'factory line wip limits'] : []),
          t('settings.page.advanced'),
          'settings.toml conductor setup teardown env',
        ].join(' '),
      })),
    ]),
  ]
  const ql = q.trim().toLowerCase()
  const found = ql ? all.filter((x) => `${x.path} ${x.terms}`.toLowerCase().includes(ql)) : []
  const pick = (x: (typeof all)[number]) => (go(x.page, x.host, x.agent), setQ(''))
  const navBtn = (key: string, on: boolean, to: Page, toHost: string, icon: IconName, label: string, cls = '') => (
    <button
      key={key}
      className={`ghost nav-item${cls}${on ? ' on' : ''}`}
      aria-current={on ? 'page' : undefined}
      onClick={() => go(to, toHost)}
    >
      <Icon
        name={icon}
        size={14}
      />
      {label}
    </button>
  )
  const item = (k: PageK) => navBtn(k, page.k === k, { k }, host, ICON[k], pageTitle(k))
  const on = t('settings.on', { host })
  const title =
    page.k === 'project' ? (
      proj && (
        <>
          <span className="mono">{proj.name}</span>{' '}
          <span className="scope">
            · {proj.path} · {on}
          </span>
        </>
      )
    ) : (
      <>
        {pageTitle(page.k)}
        {hostPage && (
          <>
            {' '}
            <span className="scope">· {on}</span>
          </>
        )}
      </>
    )

  return (
    <div
      className="settings settings-screen"
      role="dialog"
      aria-modal="true"
      aria-label={t('settings.title')}
    >
      <nav
        className="settings-nav"
        data-tauri-drag-region
      >
        <input
          ref={search}
          className="settings-search"
          type="search"
          placeholder={t('settings.search')}
          value={q}
          spellCheck={false}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && found[0] && pick(found[0])}
        />
        {ql ? (
          <div className="found">
            {found.map((x) => (
              <button
                key={`${x.host}${x.path}`}
                className="ghost nav-item"
                onClick={() => pick(x)}
              >
                {x.path}
              </button>
            ))}
            {!found.length && <Empty>{t('settings.searchEmpty')}</Empty>}
          </div>
        ) : (
          <>
            <div className="nav-group">{t('settings.group.personal')}</div>
            {appPages().map(item)}
            {!isRemote && <div className="nav-group">{t('settings.group.hosts')}</div>}
            {(isRemote ? [] : state.hosts).map((x) => [
              <button
                key={x.name}
                className="ghost nav-item nav-host"
                aria-expanded={open.has(x.name)}
                onClick={() => toggle(x.name)}
              >
                <span className={`dot ${x.connected ? 'ok' : 'hollow'}`} />
                <span className="mono">{x.name}</span>
                <Chev />
                <span className="grow" />
                <span className="dim">
                  {x.name === cur ? t('settings.nav.current') : x.connected ? '' : t('settings.nav.offline')}
                </span>
              </button>,
              ...(open.has(x.name)
                ? [
                    ...HOST_PAGES.filter((k) => k !== 'connection' || x.name !== 'local').map((k) =>
                      navBtn(
                        `${x.name}/${k}`,
                        page.k === k && host === x.name,
                        { k },
                        x.name,
                        ICON[k],
                        pageTitle(k),
                        ' sub',
                      ),
                    ),
                    ...navProjects(x).map((p) =>
                      navBtn(
                        `${x.name}/p/${p.id}`,
                        page.k === 'project' && page.id === p.id && host === x.name,
                        { k: 'project', id: p.id },
                        x.name,
                        'folder',
                        p.name,
                        ' sub mono',
                      ),
                    ),
                  ]
                : []),
            ])}
            {!isRemote && (
              <button
                className="ghost nav-item"
                onClick={() => guard(addHost)}
              >
                <Icon
                  name="plus"
                  size={14}
                />
                {t('cmd.addHost')}
              </button>
            )}
          </>
        )}
      </nav>
      <main className="settings-main">
        <div
          className="settings-head"
          data-tauri-drag-region
        >
          <h2>{title}</h2>
          <IconButton
            icon="x"
            label={`${t('settings.close')} (esc)`}
            onClick={() => guard(close)}
          />
        </div>
        <Ctx.Provider
          value={{ foot, setDirty, save, leaving: !!leaving, stay: () => setLeaving(null), leave, sec, guard }}
        >
          <div className="settings-body">
            {hostPage && h && !h.connected && (
              <div className="banner warn">
                <span className="grow">
                  {h.downSince
                    ? t('settings.quiet', { host, at: fmtTime(h.downSince) })
                    : t('settings.offline', { host })}
                  {h.error ? `\n${h.error}` : ''}
                </span>
                <button onClick={() => reconnect(host)}>{t('menu.reconnect')}</button>
              </div>
            )}
            {page.k === 'general' && (
              <GeneralPage
                openFile={(path) => openFile('local', path)}
                push={isRemote ? client.push : undefined}
              />
            )}
            {page.k === 'notifications' && <NotificationsPage push={isRemote ? client.push : undefined} />}
            {page.k === 'appearance' && <AppearancePage />}
            {page.k === 'editor' && <EditorPage />}
            {page.k === 'trackers' && <TrackersPage api={tickets} />}
            {page.k === 'devices' && appPages().includes('devices') && (
              <DevicesPage
                api={client.devices}
                hosts={client
                  .hosts()
                  .filter((h) => h.name !== 'local' && h.connected)
                  .map((h) => h.name)}
              />
            )}
            {page.k === 'models' && (
              <Loadout
                call={(...x) => client.call(...x)}
                host={host}
                setup={(a) => go({ k: 'agents' }, host, a)}
              />
            )}
            {hostPage
              && (gone ? (
                <div className="dim">{t('settings.gone')}</div>
              ) : page.k === 'connection' ? (
                <ConnectionPage
                  key={host}
                  client={client}
                  host={host}
                />
              ) : (
                <fieldset
                  className="host-page"
                  disabled={!h!.connected}
                  key={host}
                >
                  {page.k === 'agents' && (
                    <AgentsPage
                      client={client}
                      h={h!}
                      agent={agent}
                      setAgent={pickAgent}
                      login={(a, device) => guard(() => login(host, a, device))}
                      install={(x, up) => guard(() => install(host, x, up))}
                      openFile={(path) => openFile(host, path)}
                      fileItems={(path) => fileItems(host, path)}
                    />
                  )}
                  {page.k === 'env' && (
                    <EnvPage
                      client={client}
                      h={h!}
                    />
                  )}
                  {page.k === 'git' && (
                    <GitPage
                      client={client}
                      h={h!}
                    />
                  )}
                  {page.k === 'advanced' && (
                    <AdvancedPage
                      client={client}
                      h={h!}
                      install={(x, up) => guard(() => install(host, x, up))}
                      remove={() =>
                        client.removeHost(host).then(
                          () => (setHost(state.hosts[0]?.name ?? 'local'), setPage({ k: 'general' })),
                          (e) => notify(msg(e), 'error'),
                        )
                      }
                    />
                  )}
                  {page.k === 'project' && proj && (
                    <ProjectPage
                      client={client}
                      host={host}
                      p={proj}
                      workspaces={h!.workspaces.filter((w) => w.projectId === proj.id).length}
                      removed={() => setPage({ k: 'general' })}
                      toEnv={() => go({ k: 'env' })}
                    />
                  )}
                </fieldset>
              ))}
          </div>
          <div
            className="settings-foot"
            ref={setFoot}
          />
        </Ctx.Provider>
      </main>
    </div>
  )
}
