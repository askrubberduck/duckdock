/** @jsxImportSource react */
// Factory's view of one project's line, read-only: the map (its steps, the arcs over those that may be passed over, the
// returns, each ticket at its step), or the tickets (a row a ticket, a column a step), and under both the path of one
// ticket: each step with its state and its reason. hostd says all of it (factory.line); this only draws.
import { useEffect, useRef, useState, type FormEvent, type Ref } from 'react'

import { useLineView } from '../client/factory-reads.ts'
import { questionOf } from '../client/factory-screen.ts'
import { outcomeText, titleOf } from '../client/lane.ts'
import { ruleText, stepAbout, stepTitle, stepWhy, whenText } from '../client/line-text.ts'
import { t, tn } from '../i18n/index.ts'
import {
  baseOf,
  isOwn,
  type FactoryLineView,
  isEnd,
  isStep,
  placeOf,
  type StepId,
  type WayStep,
  wordsIn,
} from '../protocol.ts'
import type { WsClient } from './app-types.ts'
import type { Tok } from './factory-floor.tsx'
import type { FactoryProject } from './factory-parts.tsx'
import { lineMap, type MapStep } from './line-map.ts'
import { useDevice } from './phone.tsx'
import { reduced } from './prefs.ts'
import { Elapsed } from './ui/elapsed.tsx'
import { Icon, type IconName } from './ui/icons.tsx'
import { Seg } from './ui/menu.tsx'

const STACK = 8 // a station's tickets on the map; the rest in the rows

type State = NonNullable<MapStep['state']>
const stateOf = (s: WayStep): State =>
  s.is === 'no'
    ? 'skip'
    : s.mark === 'failed' || s.outcome === 'fail'
      ? 'failed'
      : s.is === 'unknown'
        ? 'later'
        : (s.mark ?? 'ahead')
const GLYPH: Record<State, string> = { done: '●', none: '◇', failed: '✕', now: '▶', ahead: '○', skip: '–', later: '?' }
// A ticket's own state: its mark and its word, never a colour alone.
const standOf = (x: Tok): { icon: IconName; word: string } =>
  x.f.cond === 'YOU'
    ? { icon: 'bell', word: t('line.ticket.you') }
    : x.f.cond === 'FAIL'
      ? { icon: 'alert', word: t('line.ticket.fail') }
      : x.f.cond === 'STOP'
        ? { icon: 'stop', word: t('line.ticket.stop') }
        : x.f.cond === 'WAIT' || !x.i.step
          ? { icon: 'clock', word: t('line.ticket.wait') }
          : { icon: 'play', word: t('line.ticket.run') }

// The view's state and reads. toks: the screen's, of any project; p: the one whose line it shows.
export function useLineScreen(client: WsClient, p: FactoryProject | undefined, all: readonly Tok[], on: boolean) {
  const pk = p ? `${p.host}/${p.id}` : ''
  const touch = useDevice() !== 'desktop' // its buttons are taller
  const [rows, setRows] = useState(false)
  const [text, setText] = useState('') // the key typed
  const [pick, setPick] = useState({ pk: '', key: '' }) // the ticket shown
  const [step, setStep] = useState<StepId>() // the step read, over the path
  const box = useRef<HTMLDivElement>(null),
    path = useRef<HTMLElement>(null),
    top = useRef<HTMLDivElement>(null)
  const toks = all.filter((x) => x.p === p && !isEnd(placeOf(x.i))),
    first = toks.find((x) => x.f.cond === 'YOU' && x.i.step) ?? toks.find((x) => x.i.step) ?? toks[0],
    key = (pick.pk === pk && pick.key) || first?.i.key
  const line = useLineView(client, p?.host ?? '', p?.id, undefined, on),
    one = useLineView(client, p?.host ?? '', key ? p?.id : undefined, key, on)
  useEffect(() => (setPick({ pk: '', key: '' }), setText(''), setStep(undefined), void (due.current = false)), [pk])
  // the picked ticket into sight, beside the sticky column
  useEffect(() => {
    const el = box.current,
      x = el?.querySelector<HTMLElement>('[data-at]')
    if (!el || !x) return
    const a = el.getBoundingClientRect(),
      b = x.getBoundingClientRect(),
      stick = rows ? (el.querySelector<HTMLElement>('.ln-subject')?.offsetWidth ?? 0) : 0
    if (b.left < a.left + stick || b.right > a.right)
      el.scrollLeft += b.left - a.left - stick - (el.clientWidth - stick) / 2
    if (b.top < a.top + 72 || b.bottom > a.bottom) el.scrollTop += b.top - a.top - el.clientHeight / 2
  }, [rows, key, !!line?.v, on])
  // a ticket or a step picked: its text into sight once it is there (a key off the line is read first)
  const due = useRef(false)
  useEffect(() => {
    if (!path.current && (one?.v ? !one.v.item : one?.err)) due.current = false // no path comes
    if (!due.current || !path.current) return
    due.current = false
    path.current.scrollIntoView({ block: 'start', behavior: reduced() ? 'auto' : 'smooth' })
    path.current.focus({ preventScroll: true })
  })
  const show = () => void (due.current = true)
  return {
    p,
    toks,
    key,
    tok: toks.find((x) => x.i.key === key),
    line: line?.v ?? undefined,
    lineErr: line?.v ? '' : (line?.err ?? ''),
    one: one?.v?.item?.key === key ? one?.v?.item : undefined,
    err: one?.v ? '' : (one?.err ?? ''),
    none: !!one?.v && !one.v.item, // its settings make no line: no path for a ticket that is not on it
    rows,
    touch,
    setRows,
    text,
    setText,
    step,
    box,
    path,
    top,
    // a ticket by a click or by its key: its path under the view
    open: (k: string) => (setPick({ pk, key: k.trim().toUpperCase() }), setText(k), setStep(undefined), show()),
    read: (id: StepId) => (setStep(id), show()),
    back: () => (top.current?.scrollIntoView({ block: 'end' }), top.current?.querySelector('button')?.focus()),
  }
}
type Screen = ReturnType<typeof useLineScreen>
type LineSteps = FactoryLineView['steps']

// The steps drawn: the project's, or, while its settings make no line, those of the ticket with the longest one.
const drawn = (v: FactoryLineView): (WayStep | LineSteps[number])[] =>
  v.steps.length ? v.steps : ((v.ways ?? []).toSorted((a, b) => b.steps.length - a.steps.length)[0]?.steps ?? [])
// Where a ticket stands on them: its step, else the built-in one of the same place (its step has left the settings).
const columnOf = (steps: readonly { id: StepId }[], id: StepId | null) => {
  const n = steps.findIndex((s) => s.id === id)
  return n >= 0 || !id ? n : steps.findIndex((s) => s.id === baseOf(id))
}

export function lineScreen(s: Screen, openSettings: () => void) {
  const { p, line: v } = s
  if (!p) return null
  if (!v)
    return s.lineErr ? (
      <div
        className="err"
        role="alert"
      >
        {s.lineErr}
      </div>
    ) : (
      <p
        className="muted"
        role="status"
      >
        {t('common.loading')}
      </p>
    )
  const steps = drawn(v),
    ways = new Map(v.ways?.map((w) => [w.key, w.steps])),
    // a ticket's own line: those steps may have left the settings
    way = (s.key ? ways.get(s.key) : undefined) ?? s.one?.steps,
    warning = v.ignored ? v.warning : '', // of another table: not the line's
    missing = !!s.key && !way && (!!s.err || s.none)
  const own = (x: Tok) => ways.get(x.i.key)?.find((y) => y.id === x.i.step)
  // a ticket's step in words: its own one's, also where it stands at another station
  const at = (x: Tok) =>
    x.i.step ? stepTitle(own(x) ?? { id: x.i.step }) : t(x.i.phase === 'queued' ? 'page.st.queue' : 'page.st.gate')
  const name = (x: Tok) => `${x.i.key} · ${titleOf(x.i)} · ${at(x)} · ${standOf(x).word}`
  return (
    <div
      className="ln"
      data-line
    >
      {(v.errors.length > 0 || warning || v.file) && (
        <div
          className={`ln-alert${v.errors.length ? ' bad' : ''}`}
          role={v.errors.length ? 'alert' : 'status'}
          data-line-error
        >
          <b className={v.errors.length ? 'err' : undefined}>
            {t(v.errors.length ? 'line.error' : v.file ? 'line.file' : 'line.warning')}
          </b>
          {v.errors.map((e) => {
            const [, path, why] = /^(?:project settings: )?(\S+) (must be .*)$/s.exec(e) ?? []
            return (
              <div key={e}>
                {path && <code>{path}</code>}
                {path ? ` ${why}` : e}
              </div>
            )
          })}
          {warning && <div>{warning}</div>}
          <span className="muted">
            {[
              v.errors.length && !v.steps.length && t(v.on ? 'line.errorNote' : 'line.errorHold'),
              v.errors.length && !v.steps.length && steps.length && t('line.oldSteps'),
              v.file && t('line.fileNote'),
            ]
              .filter(Boolean)
              .join(' ')}
          </span>
          <button
            className="btn sm"
            onClick={openSettings}
          >
            {t('factory.settingsOpen')}
          </button>
        </div>
      )}
      <div
        className="ln-tools"
        ref={s.top}
      >
        <Seg
          label={t('line.views')}
          value={s.rows ? 'rows' : 'map'}
          options={[
            { value: 'map', label: t('factory.tab.line') },
            { value: 'rows', label: t('line.tickets') },
          ]}
          onChange={(x) => s.setRows(x === 'rows')}
        />
        <span className="muted">{tn('line.count', s.toks.length)}</span>
        <form
          className="hstack gap-2"
          onSubmit={(e: FormEvent) => (e.preventDefault(), s.open(s.text))}
        >
          <label className="hstack gap-2">
            {t('line.key')}
            <input
              className="input sm mono"
              name="key"
              required
              autoComplete="off"
              placeholder={s.toks[0]?.i.key}
              value={s.text}
              onChange={(e) => s.setText(e.target.value)}
            />
          </label>
          <button className="btn sm">{t('line.show')}</button>
        </form>
      </div>
      <div role="status">
        {missing && (
          <div
            className="err"
            data-line-missing
          >
            {s.err ? t('line.noKey', { key: s.key!, error: s.err }) : t('line.noWay', { key: s.key! })}
          </div>
        )}
      </div>
      {!s.toks.length && <p className="muted ln-none">{t('line.empty')}</p>}
      {steps.length > 0 && (
        <>
          {legend(s.rows)}
          <div
            ref={s.box}
            className="ln-window"
            role="region"
            tabIndex={0}
            aria-label={t(s.rows ? 'line.tickets' : 'line.map')}
            style={{ ['--n' as string]: steps.length }}
          >
            {s.rows ? table(s, steps, ways, way, at, name) : map(s, steps, way, at, name)}
          </div>
        </>
      )}
      {path(s, steps, way, at)}
    </div>
  )
}

// The steps that an outcome of a step goes back to, with an attempt spent: their places. None on a line of a ticket alone.
const backOf = (steps: ReturnType<typeof drawn>, id: StepId) => {
  const x = steps.find((y) => y.id === id)
  return x && 'outcomes' in x
    ? [...new Set(x.outcomes.filter((o) => o.spends).map((o) => steps.findIndex((y) => y.id === o.to)))]
    : []
}
const returns = (steps: ReturnType<typeof drawn>, id: StepId) =>
  backOf(steps, id).map((n) => t('line.return', { step: stepTitle(steps[n]!) }))

const legend = (rows: boolean) => (
  <div className="ln-legend muted">
    <span className="hstack gap-1">
      <i className="ln-mark" />
      {t('line.builtIn')}
    </span>
    <span className="hstack gap-1">
      <i className="ln-mark own" />
      {t('line.own')}
    </span>
    {rows
      && (Object.keys(GLYPH) as State[]).map((x) => (
        <span
          key={x}
          className="hstack gap-1"
        >
          <span aria-hidden>{GLYPH[x]}</span>
          {t(`line.state.${x}`)}
        </span>
      ))}
  </div>
)
const mark = (id: StepId) => <i className={`ln-mark${isOwn(id) ? ' own' : ''}`} />

function map(
  s: Screen,
  steps: ReturnType<typeof drawn>,
  way: WayStep[] | undefined,
  at: (x: Tok) => string,
  name: (x: Tok) => string,
) {
  const stacks = [-1, ...steps.keys()].map((n) => s.toks.filter((x) => columnOf(steps, x.i.step) === n)),
    states = steps.map((x) => way?.find((y) => y.id === x.id)).map((x) => x && stateOf(x))
  const row = s.touch ? 48 : 28,
    stray = (x: Tok) => (strayed(steps, x) ? at(x) : ''),
    // the step read, else the one that the ticket stands at
    from = s.step ? steps.findIndex((x) => x.id === s.step) : states.indexOf('now')
  const g = lineMap(
    steps.map((x, n) => ({
      off: 'off' in x && !!x.off,
      open: 'outcomes' in x && (!!x.off || !!x.when || !!x.needs?.class || !!x.needs?.rule),
      ...(states[n] && { state: states[n] }),
      back: backOf(steps, x.id),
    })),
    stacks.map(
      (xs) => xs.slice(0, STACK).reduce((h, x) => h + row + (stray(x) ? 16 : 0), 0) + (xs.length > STACK ? row : 0),
    ),
    from < 0 ? undefined : from,
  )
  const px = (x: number) => `${(100 * x) / g.w}%`
  return (
    <div
      className="ln-map"
      style={{ height: g.h, ['--y' as string]: `${g.y}px` }}
    >
      <svg
        viewBox={`0 0 ${g.w} ${g.h}`}
        preserveAspectRatio="none"
        aria-hidden
      >
        {[...g.returns.map((r) => ({ d: r.d, look: '' })), ...g.arcs, ...g.rail].map(({ d, look }) => (
          <path
            key={d}
            d={d}
            className={look}
          />
        ))}
      </svg>
      {stacks.map((xs, n) => {
        const x = n ? steps[n - 1]! : undefined,
          state = n ? states[n - 1] : undefined
        return (
          <div
            key={x?.id ?? ''}
            className="ln-station"
            data-step={x?.id ?? 'in'}
          >
            <div className="ln-stack">
              {xs.length > STACK && (
                <button
                  className="chip"
                  onClick={() => s.setRows(true)}
                  aria-label={t('line.more', { n: xs.length - STACK })}
                  title={t('line.more', { n: xs.length - STACK })}
                >
                  +{xs.length - STACK}
                </button>
              )}
              {xs.slice(0, STACK).map((y) => cargo(y, y.i.key === s.key, s.open, name, stray(y)))}
            </div>
            {x ? (
              <button
                className={`ln-stop ${state ?? ''}`}
                title={stepTitle(x)}
                onClick={() => s.read(x.id)}
              >
                {mark(x.id)}
                <span className="ln-name">{stepTitle(x)}</span>
                {state ? (
                  <small>
                    <span aria-hidden>{GLYPH[state]} </span>
                    {t(`line.state.${state}`)}
                  </small>
                ) : (
                  'off' in x && x.off && <small>{t('line.off')}</small>
                )}
              </button>
            ) : (
              <span className="ln-stop">
                <i className="ln-mark in" />
                <span className="ln-name">{t('page.st.in')}</span>
              </span>
            )}
          </div>
        )
      })}
      {g.arcs.map((a) => (
        <span
          key={a.from}
          className="ln-note"
          style={{ left: px(a.x), top: a.top - 20 }}
          data-arc={steps[a.from]!.id}
        >
          {t(a.passed ? 'line.state.skip' : 'line.arc')}
        </span>
      ))}
      {g.returns.map((r) => (
        <span
          key={r.to}
          className="ln-note back"
          style={{ left: px(r.x), top: r.low + 2 }}
        >
          ← {t('line.return', { step: stepTitle(steps[r.to]!) })}
        </span>
      ))}
    </div>
  )
}
// It stands at a station that is not its own step.
const strayed = (steps: readonly { id: StepId }[], x: Tok) => !!x.i.step && !steps.some((y) => y.id === x.i.step)
const cargo = (x: Tok, on: boolean, open: Screen['open'], name: (x: Tok) => string, own: string) => (
  <span
    key={x.k}
    className="ln-load"
  >
    <button
      className={`chip mono ln-cargo${on ? ' on' : ''}${x.f.cond === 'YOU' ? ' you' : ''}`}
      data-ticket={x.i.key}
      {...(on && { 'data-at': '' })}
      aria-pressed={on}
      aria-label={name(x)}
      title={name(x)}
      onClick={() => open(x.i.key)}
    >
      <Icon
        name={standOf(x).icon}
        size={12}
      />
      {x.i.key}
    </button>
    {own && <small className="trunc">{own}</small>}
  </span>
)

function table(
  s: Screen,
  steps: ReturnType<typeof drawn>,
  ways: ReadonlyMap<string, WayStep[]>,
  way: WayStep[] | undefined,
  at: (x: Tok) => string,
  name: (x: Tok) => string,
) {
  const now = way?.find((x) => x.mark === 'now')?.id ?? null,
    here = columnOf(steps, now)
  return (
    <div className="ln-rows">
      <div className="ln-head">
        <span className="ln-subject">{t('line.ticket')}</span>
        {steps.map((x, n) => (
          <button
            key={x.id}
            className={`ln-column${n === here ? ' on' : ''}`}
            title={stepTitle(x)}
            onClick={() => s.read(x.id)}
          >
            <span className="ln-name">{stepTitle(x)}</span>
            {mark(x.id)}
          </button>
        ))}
      </div>
      {s.toks.map((x) => {
        const w = ways.get(x.i.key),
          on = x.i.key === s.key,
          col = columnOf(steps, x.i.step)
        return (
          <button
            key={x.k}
            className={`ln-row${on ? ' on' : ''}`}
            data-ticket={x.i.key}
            aria-pressed={on}
            aria-label={name(x)}
            onClick={() => s.open(x.i.key)}
          >
            <span className="ln-subject">
              <span className="mono muted">{x.i.key}</span>
              <span className="ln-title">{titleOf(x.i)}</span>
              <small className={x.f.cond === 'YOU' ? 'accent' : 'muted'}>
                {at(x)} · {standOf(x).word} ·{' '}
                <Elapsed
                  from={x.i.updatedAt}
                  short
                />
              </small>
            </span>
            {steps.map((y, n) => {
              const z = w?.find((q) => q.id === y.id),
                state = n === col ? 'now' : z && stateOf(z)
              return (
                <span
                  key={y.id}
                  className={`ln-cell ${state ?? ''}${n ? '' : ' first'}${n === here ? ' here' : ''}`}
                  title={z && state ? `${stepTitle(y)} · ${t(`line.state.${state}`)} · ${stepWhy(z, w!)}` : undefined}
                  {...(on && n === Math.max(col, 0) && { 'data-at': '' })}
                >
                  <i>
                    {state === 'now' ? (
                      <Icon
                        name={standOf(x).icon}
                        size={14}
                      />
                    ) : (
                      state && GLYPH[state]
                    )}
                  </i>
                </span>
              )
            })}
          </button>
        )
      })}
    </div>
  )
}

// The step read, then the picked ticket's path: each step of its own line, its state and its reason.
function path(s: Screen, steps: ReturnType<typeof drawn>, way: WayStep[] | undefined, at: (x: Tok) => string) {
  const x = s.tok,
    i = s.one,
    read = steps.find((y) => y.id === s.step)
  if (!read && !way) return null
  const rules = (i?.rules ?? []).filter((r) => r.is === 'yes').map((r) => ruleText(r.rule, way!))
  return (
    <article
      ref={s.path as Ref<HTMLElement>}
      className="ln-path"
      tabIndex={-1}
      aria-label={t('line.path')}
    >
      {read && detail(read, steps)}
      {way && (
        <>
          <header>
            <h2 className="title">{[s.key, x && titleOf(x.i)].filter(Boolean).join(' · ')}</h2>
            <span className={x?.f.cond === 'YOU' ? 'accent strong' : 'strong'}>
              {x ? (
                <>
                  {at(x)} · {standOf(x).word} ·{' '}
                  <Elapsed
                    from={x.i.updatedAt}
                    short
                  />
                </>
              ) : (
                t('line.notOn')
              )}
            </span>
          </header>
          {x?.f.cond === 'YOU' && questionOf(x) !== titleOf(x.i) && <p>{questionOf(x)}</p>}
          {i && (
            <p className="muted">
              {t('line.class', { cls: i.class, n: i.limits.reviewers })}
              {rules.map((r) => (
                <span key={r}> {t('line.rule', { rule: r })}</span>
              ))}
            </p>
          )}
          <ol data-path={s.key}>
            {way.map((y) => {
              const state = stateOf(y)
              return (
                <li
                  key={y.id}
                  className={state}
                  data-state={state}
                  data-step={y.id}
                  aria-current={state === 'now' ? 'step' : undefined}
                >
                  <b>{stepTitle(y)}</b>
                  <span>
                    <span aria-hidden>{GLYPH[state]} </span>
                    {t(`line.state.${state}`)}
                    {y.outcome && isOwn(y.id) && `: ${outcomeText(y.outcome)}`}
                  </span>
                  <small>{stepWhy(y, way)}</small>
                  {state !== 'skip' && returns(steps, y.id).map((r) => <small key={r}>{r}</small>)}
                </li>
              )
            })}
          </ol>
        </>
      )}
      <button
        className="btn ghost sm"
        onClick={s.back}
      >
        {t('line.top')}
      </button>
    </article>
  )
}
function detail(x: ReturnType<typeof drawn>[number], steps: ReturnType<typeof drawn>) {
  const goal = (to: string) =>
    to === 'hold'
      ? t('line.ticket.you')
      : isStep(to as StepId)
        ? stepTitle(steps.find((y) => y.id === to) ?? { id: to as StepId })
        : t('line.end')
  return (
    <section data-step-read={x.id}>
      <h2 className="title">{stepTitle(x)}</h2>
      <p>{stepAbout(x.id, 'type' in x ? x.type : undefined)}</p>
      <p className="muted">
        {[
          'off' in x && x.off
            ? t('line.why.off')
            : x.when
              ? whenText(x.when, steps)
              : isOwn(x.id) && t('line.why.always'),
          'minutes' in x && x.minutes !== undefined && t('line.minutes', { n: x.minutes }),
        ]
          .filter(Boolean)
          .join(' · ')}
      </p>
      {!isOwn(x.id)
        && returns(steps, x.id).map((r) => (
          <p
            key={r}
            className="muted"
          >
            {r}
          </p>
        ))}
      {'outcomes' in x && isOwn(x.id) && (
        <p className="muted">
          {x.outcomes
            .filter((o) => wordsIn({ outcomes: [o.id] }).length)
            .map((o) => `${outcomeText(o.id)} → ${goal(o.to)}${o.spends ? ` (${t('line.spends')})` : ''}`)
            .join(' · ')}
        </p>
      )}
    </section>
  )
}
