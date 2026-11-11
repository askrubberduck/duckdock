/** @jsxImportSource react */
// The Factory screen's small pieces: its lines (summary, outcomes, kinds, router), item chips, view buttons, the
// projects it shows and its legend.
import {
  andon,
  answerWord,
  classTip,
  fp,
  lineProjects,
  type LineStats as Stats,
  spark,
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
import { isRemote } from './tauri.ts'
import { Popover } from './ui/menu.tsx'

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
// A matter's rungs under its row (the TUI's stageSegs): decide's answers, each its question, a bar of p with the pass
// marked, p and the answer when not yes/no/none (a shadow one dimmed, said so); → product «verdict» and its reason;
// → watch, its answer, bar and p. fresh: a decision just came (motion.ts decide), its bars grow one after another.
export function Stages({
  s,
  config,
  fresh,
}: {
  s: ReturnType<typeof stagesOf>
  config: FactorySettings | undefined
  fresh?: boolean
}) {
  const d = s.product,
    w = d?.watch
  return (
    <div
      className="fac-stages-in small"
      data-fresh={fresh || undefined}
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
    </div>
  )
}

// The project's ways in to the line (lane.ts waysIn): its sources, its auto rules with the week cap's meter, its gate.
export function WaysIn({ items, config, week }: { items: FactoryItem[]; config: FactorySettings; week: number }) {
  const w = waysIn(items, config, week)
  return (
    <div
      className="dim small fac-ways"
      data-ways
    >
      <b>{t('factory.ways')}</b>
      <div>{w.srcText}</div>
      <div>
        {w.pct !== null && (
          <meter
            min={0}
            max={1}
            value={w.pct}
          />
        )}
        {w.autoText}
      </div>
      <div>{w.gateText}</div>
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

// The line's numbers (lineStats) over every project shown, under the Line's bar.
// A day a block, oldest first (lineStats' trend); one day or none: no spark.
const Spark = ({ v, ok }: { v: (number | null)[]; ok?: boolean }) =>
  v.length > 1 && (
    <span
      className={`spark${ok ? ' ok' : ''}`}
      aria-hidden
    >
      {spark(v)}
    </span>
  )
export const LineStats = ({ s }: { s: Stats }) => (
  <div className="fac-stats">
    <span>
      {t('factory.stats.usd')} <b>{s.usdPerKept === null ? '—' : `$${s.usdPerKept.toFixed(2)}`}</b>
      <Spark v={s.trend.usd} />
    </span>
    <span>
      {t('factory.stats.fpy')} <b>{s.fpy === null ? '—' : `${pct(s.fpy)}%`}</b>
      <Spark
        v={s.trend.fpy}
        ok
      />
    </span>
    <span>
      {t('factory.stats.human')} <b>{t('factory.stats.min', { n: Math.round(s.humanMin) })}</b>
      <Spark v={s.trend.human} />
    </span>
    <span>
      {t('factory.stats.by')} <b>{t('factory.stats.byValue', { d: s.by.decide, p: s.by.product, h: s.by.human })}</b>
    </span>
    <span>
      {t('factory.stats.mk')}{' '}
      <b>
        {s.merged} · {s.kept}
        {s.escaped ? ` · ✕${s.escaped}` : ''}
      </b>
    </span>
    <span className={`blk${s.blocked ? ' on' : ''}`}>
      {t('factory.stats.blocked')} <b>{s.blocked}</b>
    </span>
    <span className={`needs${s.needs ? ' on' : ''}`}>
      {t('factory.view.needs')} <b>{s.needs}</b>
    </span>
    <span className={`andon${andon(s).stopped ? ' stop' : ''}`}>{andon(s).text}</span>
  </div>
)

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

// The legend (? in the bar): each mark the line draws in its role's colour (legend.ts), then the view's keys.
export const Legend = ({ close }: { close: () => void }) => (
  <Popover
    anchor={(el) => el.parentElement!.getBoundingClientRect()}
    close={close}
    role="dialog"
    aria-label={t('factory.legend.title')}
    className="fac-key"
  >
    <h3>{t('factory.legend.title')}</h3>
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
    <div className="fac-key-r dim">
      <span className="fac-key-m">
        <kbd>N</kbd>
      </span>
      <span>{t('factory.view.needs')}</span>
    </div>
    <div className="fac-key-r dim">
      <span className="fac-key-m">
        <kbd>G</kbd>
      </span>
      <span>{t('factory.putOnGate')}</span>
    </div>
    <div className="fac-key-r dim">
      <span className="fac-key-m">
        <kbd>J</kbd>
        <kbd>K</kbd>
      </span>
      <span>
        {t('factory.view.needs')}: {t('factory.nextPrev')}
      </span>
    </div>
    <div className="fac-key-r dim">
      <span className="fac-key-m">
        {Object.keys(GATE_KEYS).map((k) => (
          <kbd key={k}>{k.toUpperCase()}</kbd>
        ))}
      </span>
      <span>
        {t('factory.view.gate')}:{' '}
        {Object.values(GATE_KEYS)
          .map((v) => t(`factory.path.${v}`))
          .join(', ')}
      </span>
    </div>
    <div className="fac-key-r dim">
      <span className="fac-key-m" />
      <span>{t('factory.sec.dragNote')}</span>
    </div>
    <div className="fac-key-r dim">
      <span className="fac-key-m">
        <kbd>?</kbd>
      </span>
      <span>{t('factory.legend.title')}</span>
    </div>
  </Popover>
)
