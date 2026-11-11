/** @jsxImportSource react */
// The Factory screen's small pieces: its lines (summary, outcomes, kinds, router), item chips, view buttons, the
// projects it shows and its legend.
import { useEffect, useState } from 'react'

import { ttlCache } from '../cache.ts'
import {
  andon,
  answerWord,
  byText,
  decidingOf,
  classTip,
  fp,
  lineProjects,
  type LineStats as Stats,
  type stagesOf,
  waysIn,
} from '../client/lane.ts'
import { factoryLegend } from '../client/legend.ts'
import { state } from '../client/store.ts'
import { kindName, t } from '../i18n/index.ts'
import {
  decidePass,
  WATCH_MODEL,
  watchPass,
  type FactoryItem,
  type FactoryMetrics,
  type FactoryRoute,
  type FactoryRouteModel,
  type FactorySettings,
  type Result,
  type Session,
} from '../protocol.ts'
import { Verdict } from './chat-cards.tsx'
import { links } from './markdown.tsx'
import { lab } from './models.tsx'
import { reduced } from './prefs.ts'
import { isRemote } from './tauri.ts'
import { Popover } from './ui/menu.tsx'

// A text typed in (DD-139, the design's doing line): from where the old one and it part, 14 frames at most; typeFrames
// the steps. Typed: so while fresh (motion.ts doing: said otherwise, not on the first read or an unchanged poll), at
// once with reduced motion.
export function typeFrames(was: string, text: string): string[] {
  let i = 0
  while (i < was.length && was[i] === text[i]) i++
  const step = Math.max(1, Math.ceil((text.length - i) / 14)),
    out: string[] = []
  for (let n = i + step; n < text.length; n += step) out.push(text.slice(0, n))
  return [...out, text]
}
// k: its item's: the text it last showed kept a while by it, a card moved to another section (a new element) types too.
const last = ttlCache<string>(60_000)
export function Typed({ k, text, fresh }: { k: string; text: string; fresh: boolean }) {
  const [shown, setShown] = useState(() => (fresh && last.get(k)) || text)
  useEffect(() => {
    const from = last.get(k) ?? text
    last.set(k, text)
    if (from === text) return setShown(text)
    const frames = fresh && !reduced() ? typeFrames(from, text) : [text] // calm or not fresh: at once
    let n = 0
    setShown(frames[0]!)
    const iv = setInterval(() => (++n < frames.length ? setShown(frames[n]!) : clearInterval(iv)), 16)
    return () => clearInterval(iv)
  }, [text])
  return <>{shown}</>
}

export const summary = (c: FactorySettings) =>
  t('factory.summary', {
    wip: c.wip!,
    turns: c.maxTurns!,
    usd: c.maxUsd!,
    agent: [c.agent ?? 'claude', c.model].filter(Boolean).join(' '),
  })

export const pct = (x: number) => Math.round(x * 100)

// A bar of p with a tick at the pass mark (the app's stage strip).
// n: its place among the answers, its grow's delay (Stages fresh).
const PBar = ({ p, pass, n = 0 }: { p: number; pass: number; n?: number }) => (
  <span className="fac-lb fac-pb">
    <i style={{ width: `${pct(p)}%`, animationDelay: `${n * 100}ms` }} />
    <b style={{ left: `${pct(pass)}%` }} />
  </span>
)
// A matter's rungs (the TUI's stageSegs), the card's strip in its track (its matter is live: factory.list's decisions
// are its open matters'): decide's answers, each its question, a bar of p with the pass marked, p and the answer when
// not yes/no/none (a shadow one a dashed ghost, said so); → product «verdict» and its reason; → watch, its answer, bar
// and p. tail: where it goes on: → you: why (the human's, accent), → you «their answer», → product… or watch… while
// it decides, else settled · verdict · who. fresh: a decision just came (motion.ts decide), its bars grow in turn.
export function Stages({
  s,
  config,
  fresh,
  tail,
}: {
  s: ReturnType<typeof stagesOf>
  config: FactorySettings | undefined
  fresh?: boolean
  tail?: boolean
}) {
  const d = s.product,
    w = d?.watch
  const who = decidingOf(s)
  const end = !tail
    ? null
    : who === 'you'
      ? { hu: true, text: `→ ${t('factory.term.st.you')}: ${d?.text ?? d?.matter}` }
      : d?.outcome === 'confirmed' || d?.outcome === 'rejected'
        ? { text: `→ ${t('factory.term.st.you')} «${t(`factory.outcome.${d.outcome}`)}»` }
        : who === 'product' || who === 'watch'
          ? { text: `→ ${t('factory.st.deciding', { who: t(`factory.stage.${who}`) })}` }
          : {
              settled: true,
              text: t('factory.st.settled', {
                what: [
                  d?.verdict ?? s.fast.find((x) => answerWord(x.verdict))?.verdict,
                  d ? byText(d.by, null) : t('factory.by.decide'),
                ]
                  .filter(Boolean)
                  .join(' · '),
              }),
            }
  return (
    <div
      className={tail ? 'fac-stages-in strip' : 'fac-stages-in small'}
      data-fresh={fresh || undefined}
      data-stages
    >
      {s.fast.length > 0 && <span className="dim">{t('factory.by.decide')}</span>}
      {s.fast.map((x, n) => (
        <span
          key={x.question}
          className={`fac-stage ${x.outcome}`}
          data-q={x.question}
        >
          <span className="mono">{x.question}</span>
          <PBar
            p={x.p ?? 0}
            pass={decidePass(config, x.question)}
            n={n}
          />
          <span className="mono">{fp(x.p ?? 0)}</span>
          {answerWord(x.verdict) && <span>{x.verdict}</span>}
          {x.outcome === 'shadow' && <span className="dim">{t('factory.outcome.shadow')}</span>}
        </span>
      ))}
      {d && (
        <span
          className="fac-stage-product"
          title={d.reason ?? undefined}
        >
          <span className="dim">
            {s.fast.length > 0 && '→ '}
            {t('factory.stage.product')}
          </span>{' '}
          {d.verdict ? `«${d.verdict}»` : t(`factory.outcome.${d.outcome}`)}
          {d.reason && <span className="dim"> {d.reason}</span>}
        </span>
      )}
      {w && (
        <span className={`fac-stage ${w.answer === 'ok' ? 'applied' : 'unsure'}`}>
          <span className="dim">→ {t('factory.stage.watch')}</span>
          <span>{w.answer}</span>
          <PBar
            p={w.p}
            pass={watchPass(config)}
            n={s.fast.length}
          />
          <span className="mono">{fp(w.p)}</span>
        </span>
      )}
      {end && (
        <span
          className={end.hu ? 'hu' : end.settled ? 'rg' : undefined}
          data-tail
        >
          {end.text}
        </span>
      )}
    </div>
  )
}

// The ways in to the line over every set-up project (lane.ts waysIn): its sources summed as tiles, each project's auto
// rules with its week cap's meter (named when more than one), the gate summed.
export function WaysIn({ projects }: { projects: FactoryProject[] }) {
  const ws = projects.flatMap((p) => (p.config ? [{ p, w: waysIn(p.items, p.config, p.week) }] : []))
  if (!ws.length) return null
  const sum = (f: (w: ReturnType<typeof waysIn>) => number) => ws.reduce((n, x) => n + f(x.w), 0)
  return (
    <div
      className="fac-box fac-ways"
      data-ways
    >
      <span className="lbl">{t('factory.ways')}</span>
      <div className="src">
        {(['agent', 'chat', 'tracker', 'human'] as const).map((k) => (
          <span key={k}>
            <b>{sum((w) => w.src[k])}</b>
            {t(`factory.ways.${k}`)}
          </span>
        ))}
      </div>
      {ws.map(({ p, w }) => (
        <div key={`${p.host}/${p.id}`}>
          {ws.length > 1 && <b>{p.name} </b>}
          {w.autoText}
          {w.pct !== null && (
            <div className="meter">
              <i style={{ width: `${pct(w.pct)}%` }} />
            </div>
          )}
        </div>
      ))}
      <div>{t('factory.ways.gate', { p: sum((w) => w.gate.p), d: sum((w) => w.gate.d), x: sum((w) => w.gate.x) })}</div>
    </div>
  )
}

export const outcomes = (m: FactoryMetrics) =>
  m.held
    ? t('factory.metrics', {
        days: m.days,
        k: m.held.k,
        n: m.held.n,
        lo: pct(m.held.lo),
        hi: pct(m.held.hi),
        usd: m.usdPerKept === null ? '—' : `$${m.usdPerKept.toFixed(2)}`,
        win: m.inWindow,
      })
    : t('factory.metricsNone', { days: m.days, win: m.inWindow })

export const kindsLine = (m: FactoryMetrics) =>
  (m.kinds ?? [])
    .map((k) =>
      t('factory.kindMetrics', {
        kind: kindName(k.kind),
        a: k.accepted,
        r: k.rejected,
        e: k.escaped,
        usd: k.usdPerAccepted === null ? '—' : `$${k.usdPerAccepted.toFixed(2)}`,
      }),
    )
    .join(' · ')

// The router's line: by kind, each builder model's share, interval and $, then the best (none: n < minN for all).
const modelName = (m: FactoryRouteModel) => `${m.agent} ${m.model ?? t('common.default')}`

export const routeLine = (r: FactoryRoute) =>
  t('factory.routeLine', {
    days: r.days,
    auto: r.auto ? t('factory.routeAuto') : '',
    kinds: r.kinds
      .map(
        (k) =>
          `${kindName(k.kind)}: ${k.models
            .map((m) =>
              t('factory.routeModel', {
                model: modelName(m),
                k: m.k,
                n: m.n,
                lo: pct(m.lo),
                hi: pct(m.hi),
                usd: m.usdPerOk === null ? '—' : `$${m.usdPerOk.toFixed(2)}`,
              }),
            )
            .join(', ')} → ${k.best ? modelName(k.best) : t('factory.routeNoBest', { minN: r.minN })}`,
      )
      .join(' · '),
  })

// The Line's header (in its bar): the line's numbers (lineStats) over every project shown, the andon's pill at the end.
// names: the projects', its count's title; slots: each host's held/wip, WIP's title.
const M = ({ k, v, cls, title }: { k: string; v: string; cls?: string; title?: string }) => (
  <span
    className={cls ? `m ${cls}` : 'm'}
    title={title}
  >
    {k} <b>{v}</b>
  </span>
)
// needs: Needs you's entries (the count N goes to); a click goes there too.
export function LineHead({
  s,
  names,
  slots,
  needs,
  go,
}: {
  s: Stats
  names: string
  slots: string
  needs: number
  go: (fv: 'needs') => void
}) {
  const a = andon(s)
  return (
    <div className="fac-hdr">
      <b>{t('factory.view.line')}</b>
      <M
        k={t('factory.stats.projects')}
        v={String(s.projects)}
        title={names}
      />
      <M
        k={t('factory.stats.wip')}
        v={`${s.wip.n}/${s.wip.max ?? '–'}`}
        title={slots}
      />
      <M
        k={t('factory.stats.usd')}
        v={s.usdPerKept === null ? '—' : `$${s.usdPerKept.toFixed(2)}`}
      />
      <M
        k={t('factory.stats.fpy')}
        v={s.fpy === null ? '—' : `${pct(s.fpy)}%`}
      />
      <M
        k={t('factory.stats.autonomy')}
        v={s.autonomy === null ? '—' : `${pct(s.autonomy)}%`}
      />
      <M
        k={t('factory.stats.by')}
        v={t('factory.stats.byValue', { d: s.by.decide, p: s.by.product, h: s.by.human })}
      />
      <M
        k={t('factory.stats.mk')}
        v={`${s.merged} · ${s.kept}${s.escaped ? ` · ✕${s.escaped}` : ''}`}
      />
      <M
        k={t('factory.stats.blocked')}
        v={String(s.blocked)}
        cls={s.blocked ? 'blk on' : 'blk'}
      />
      <button
        className={`m needs${needs ? ' on' : ''}`}
        onClick={() => go('needs')}
      >
        {t('factory.view.needs')} <b>{needs}</b>
      </button>
      <span className="grow" />
      <span
        className={`andon${a.stopped ? ' stop' : ''}`}
        data-andon
      >
        {a.stopped ? a.head : t('factory.stats.running')}
      </span>
    </div>
  )
}

// An item's kind, as a chip.
export const Kind = ({ i }: { i: FactoryItem }) => <span className="fac-kind">{kindName(i.kind)}</span>

// An item's class, as a chip; its limits the tip.
export const Cls = ({ i }: { i: FactoryItem }) =>
  i.class && (
    <span
      className="fac-kind"
      data-class={i.class}
      title={classTip(i)}
    >
      {i.class}
    </span>
  )

// The run's latest review, with its reviewer chat's agent and model.
export const ItemVerdict = ({
  v,
  by,
  open,
}: {
  v: NonNullable<FactoryItem['verdict']>
  by?: Session
  open?: boolean
}) => (
  <Verdict
    criteria={v.criteria}
    notes={v.notes}
    by={by && `${by.agent} ${by.model ?? t('common.default')}`}
    open={open}
  />
)

// An item's views (ViewSettings), a button each by name: open in a tab at once (it builds there unless ready),
// spinning while it builds, red with its log's tail when it failed (a click builds it again).
export const openView = (host: string, i: FactoryItem, name: string) =>
  links.view({ host, name, target: i.key, at: { project: i.project, key: i.key }, ws: i.workspace })

export const viewTip = (v: NonNullable<FactoryItem['views']>[number] | undefined, name: string) =>
  v?.state === 'failed'
    ? t('view.failedTip', { log: v.log ?? '' })
    : t(v?.state === 'ready' ? 'view.openTip' : 'view.buildTip', { name })

export const ViewButtons = ({ host, i, names }: { host: string; i: FactoryItem; names: string[] }) => (
  <>
    {names.map((name) => {
      const v = i.views?.find((x) => x.name === name)
      return (
        <button
          key={name}
          className={`sm fac-view${v?.state === 'failed' ? ' failed' : ''}`}
          data-view={name}
          disabled={v?.state === 'building'}
          title={viewTip(v, name)}
          onClick={() => openView(host, i, name)}
        >
          {v?.state === 'building' && <span className="spin" />}
          {name}
          {v && v.state !== 'building' && (
            <span className={`fac-vtag ${v.state === 'ready' ? 'ok' : 'err'}`}>{t(`view.${v.state}`)}</span>
          )}
        </button>
      )
    })}
  </>
)

// The watch of the same family as the product (claude, its only agent): no independent check.
export const sameFamily = (c?: FactorySettings) =>
  !!c?.product && WATCH_MODEL.exec(c.watch?.model ?? '')?.[1] === 'claude'
// A project shows while its line is set up, has items or is halted; its name from the host's list.
export const projectsOf = (
  shown: [string, Result<'factory.list'>][],
  metrics: Record<string, FactoryMetrics[]>,
  routes: Record<string, FactoryRoute[]>,
) =>
  shown.flatMap(([host, r]) => {
    const h = state.hosts.find((x) => x.name === host)
    return lineProjects(r).map((id) => ({
      host,
      id,
      metrics: metrics[host]?.find((m) => m.project === id),
      route: routes[host]?.find((x) => x.project === id),
      name: h?.projects.find((p) => p.id === id)?.name ?? id,
      views: (lab('views') && !isRemote && h?.projects.find((p) => p.id === id)?.views) || [],
      halted: r.halted[id],
      paused: (r.paused ?? []).includes(id),
      config: r.configured[id],
      items: r.items.filter((i) => i.project === id),
      log: r.log.filter((l) => l.project === id),
      events: r.events.filter((e) => e.project === id),
      decisions: (r.decisions ?? []).filter((d) => d.project === id),
      admission: r.admission?.[id],
      signoff: r.signoff?.[id],
      releases: r.releases?.[id],
      week: r.week[id] ?? 0,
      mergeQueue: r.mergeQueue[id],
    }))
  })
export type FactoryProject = ReturnType<typeof projectsOf>[number]

// The Gate view's verdict keys (factory.tsx binds them; the legend lists them).
export const GATE_KEYS: Record<string, 'kill' | 'defer' | 'clarify' | 'research'> = {
  k: 'kill',
  d: 'defer',
  c: 'clarify',
  r: 'research',
}

// The legend (the Line's right column; ? in the bar on the other views): each mark the line draws in its role's colour
// (legend.ts), what its motion means, then the view's keys.
const MOTION = ['step', 'belt', 'pass', 'beam', 'arc', 'bars', 'band', 'tag', 'load', 'hot'] as const
const KeyRow = ({ keys, text }: { keys: string[]; text: string }) => (
  <div className="fac-key-r dim">
    <span className="fac-key-m">
      {keys.map((k) => (
        <kbd key={k}>{k}</kbd>
      ))}
    </span>
    <span>{text}</span>
  </div>
)
export const legendBody = () => (
  <>
    {factoryLegend().map((r) => (
      <div
        key={r.id}
        className="fac-key-r"
        data-legend={r.id}
      >
        <span className="fac-key-m">
          {r.marks.map((m, n) => (
            <b
              key={n}
              className={m.role}
              data-role={m.role}
            >
              {m.glyph}
            </b>
          ))}
        </span>
        <span>{r.text}</span>
      </div>
    ))}
    <span className="lbl">{t('factory.legend.motion')}</span>
    {MOTION.map((k) => (
      <div
        key={k}
        className="fac-key-w"
        data-motion={k}
      >
        <b>{t(`factory.motion.${k}`)}</b> · {t(`factory.motion.${k}Why`)}
      </div>
    ))}
    <span className="lbl">{t('factory.legend.keysTitle')}</span>
    <KeyRow
      keys={['N']}
      text={t('factory.view.needs')}
    />
    <KeyRow
      keys={['G']}
      text={t('factory.putOnGate')}
    />
    <KeyRow
      keys={['J', 'K']}
      text={`${t('factory.view.needs')}: ${t('factory.nextPrev')}`}
    />
    <KeyRow
      keys={Object.keys(GATE_KEYS).map((k) => k.toUpperCase())}
      text={`${t('factory.view.gate')}: ${Object.values(GATE_KEYS)
        .map((v) => t(`factory.path.${v}`))
        .join(', ')}`}
    />
    <KeyRow
      keys={[]}
      text={t('factory.sec.dragNote')}
    />
    <KeyRow
      keys={['?']}
      text={t('factory.legend.title')}
    />
  </>
)
export const Legend = ({ close }: { close: () => void }) => (
  <Popover
    anchor={(el) => el.parentElement!.getBoundingClientRect()}
    close={close}
    role="dialog"
    aria-label={t('factory.legend.title')}
    className="fac-key"
  >
    <h3>{t('factory.legend.title')}</h3>
    {legendBody()}
  </Popover>
)
