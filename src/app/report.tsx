/** @jsxImportSource react */
// The usage report (cmd.report): sessions, messages, tokens and cost of every connected host, per period, project,
// account and model; filters, a stacked bar chart and a sortable table. Account names are saved in host settings.
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'

import { TYPESAFE_NAME, usd, agentName } from '../client/look.ts'
import { msg } from '../client/store.ts'
import {
  accountKey,
  accountLabel,
  accountName,
  allTokens,
  cost,
  fetchReport,
  n as short,
  pivot,
  totals,
  type By,
  type HostRow,
  type Merged,
} from '../client/usage.ts'
import { t, tn } from '../i18n/index.ts'
import { Duration, isoDay } from '../lib/time.ts'
import { periodOf, type UsageState } from '../protocol.ts'
import type { WsClient } from './app-types.ts'
import { Icon } from './ui/icons.tsx'
import { Popover, Seg, Select } from './ui/menu.tsx'
import { Empty, IconButton, Loading } from './ui/ui.tsx'

type Metric = 'cost' | 'tokens' | 'messages'

// Every period from..to (to exclusive), empty ones included. Steps 12 h so a DST day never skips a date.
export function periods(from: number, to: number, by: 'day' | 'week', tz: string): string[] {
  const out = new Set<string>()
  for (let ts = from; ts < to; ts += 12 * Duration.Hour) out.add(periodOf(ts, by, tz))
  return [...out]
}

const tokensOf = (r: HostRow) => allTokens(r.tokens)
const keyOf = (r: HostRow, by: By) =>
  by === 'project'
    ? r.project.name
    : by === 'model'
      ? r.model
      : by === 'provider'
        ? r.agent
        : accountKey(r.agent, r.account)

// One bar per period that has rows, its parts largest first; an unpriced row adds its priced part to a cost bar.
export function series(rows: HostRow[], by: By, metric: Metric) {
  const m = new Map<string, Map<string, number>>()
  for (const r of rows) {
    const p = m.get(r.period) ?? m.set(r.period, new Map()).get(r.period)!
    const k = keyOf(r, by)
    p.set(k, (p.get(k) ?? 0) + (metric === 'cost' ? r.costUsd : metric === 'messages' ? r.messages : tokensOf(r)))
  }
  return [...m]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([period, p]) => ({
      period,
      parts: [...p].map(([key, value]) => ({ key, value })).sort((a, b) => b.value - a.value),
    }))
}

// The chart's keys ranked over the fetched range: the filters do not move a key to another colour slot.
function ranked(rows: HostRow[], by: By, metric: Metric) {
  const rank = new Map<string, number>()
  for (const s of series(rows, by, metric)) for (const p of s.parts) rank.set(p.key, (rank.get(p.key) ?? 0) + p.value)
  return [...rank].sort((a, b) => b[1] - a[1]).map(([k]) => k)
}

// Local midnight n calendar days from ts's day (a DST day is 23 or 25 h).
export const days = (ts: number, n: number) => {
  const d = new Date(ts)
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n).getTime()
}
const midnight = (s: string) => new Date(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8)).getTime() // local
const SERIES = 8 // the dataviz palette's categorical slots; the rest fold into "other"
const ROWS = 15 // the table's rows shown before "more"
const STATE_ICON = { removed: 'circleX', external: 'globe' } as const // a project's state, before its name
// The axis top: v rounded up to 1, 2 or 5 of its power of ten, so the ticks read $0, $250, $500.
const nice = (v: number) => {
  if (!(v > 0)) return 0
  const p = 10 ** Math.floor(Math.log10(v))
  return [1, 2, 5, 10].map((k) => k * p).find((x) => x >= v * (1 - 1e-9))!
}

type Col = 'key' | 'sessions' | 'messages' | 'in' | 'out' | 'cache' | 'cost'
const COLS: Col[] = ['key', 'sessions', 'messages', 'in', 'out', 'cache', 'cost']
function cell(rs: HostRow[], c: Exclude<Col, 'key'>): number {
  const x = totals(rs)
  return c === 'sessions'
    ? x.sessions
    : c === 'messages'
      ? x.messages
      : c === 'in'
        ? x.tokens.in
        : c === 'out'
          ? x.tokens.out
          : c === 'cache'
            ? x.tokens.cacheRead + x.tokens.cacheWrite
            : x.costUsd
}

// The head (usage.html .head) of the Spend and the Accounts pages on the kit topbar: its title and scope, the page's own acts, Close.
export const UsageBar = ({
  nav,
  title,
  all = true,
  close,
  children,
}: {
  nav?: ReactNode
  title: string
  all?: boolean // the page adds up every host's
  close: () => void
  children?: ReactNode
}) => (
  <header
    className="topbar"
    data-tauri-drag-region
  >
    <div className="hrow gap-2">
      {nav}
      <div className="hrow gap-3 items-baseline usage-title">
        <h1 className="title">{title}</h1>
        {all && <span className="xs muted">{t('report.allHosts')}</span>}
      </div>
      {children && <div className="hrow gap-2 usage-acts">{children}</div>}
    </div>
    <div className="hrow gap-3">
      <IconButton
        icon="x"
        label={`${t('settings.close')} (esc)`}
        onClick={close}
      />
    </div>
  </header>
)

export function Report({ client, close, nav }: { client: WsClient; close: () => void; nav?: ReactNode }) {
  const today = midnight(isoDay(Date.now()))
  const [range, setRange] = useState<'7' | '30' | '90' | 'custom'>('30')
  const [custom, setCustom] = useState({ from: isoDay(days(today, -29)), to: isoDay(today) })
  const [by, setBy] = useState<'day' | 'week'>('day')
  const [f, setF] = useState({ project: '', account: '', host: '', state: '' })
  const [stack, setStack] = useState<By>('project')
  const [metric, setMetric] = useState<Metric>('cost')
  const [group, setGroup] = useState<By>('project')
  const [sort, setSort] = useState<{ c: Col; desc: boolean }>({ c: 'cost', desc: true })
  const [m, setM] = useState<Merged | null>(null)
  const [got, setGot] = useState('') // the range m answers: another one is still loading
  const [err, setErr] = useState('')
  const [renameErr, setRenameErr] = useState('') // kept apart: a refetch clears err
  const [tick, setTick] = useState(0) // a refetch: scanning, or a rename
  const [naming, setNaming] = useState<{ key: string; name: string } | null>(null)
  // the chart's focus and arrows show the columns' tooltips, as a hover does
  const showBar = (svg: Element, to: (n: number, count: number) => number) => {
    const gs = [...svg.querySelectorAll('[data-bar]')],
      n = gs.findIndex((g) => Number((g as SVGElement).dataset.bar) === tip?.i),
      g = gs[Math.min(gs.length - 1, Math.max(0, to(n < 0 ? gs.length - 1 : n, gs.length)))] as SVGElement | undefined
    if (g) setTip({ i: Number(g.dataset.bar), at: g.getBoundingClientRect() })
  }
  const [iso, setIso] = useState<string | null>(null) // the legend key isolated in the chart; "": other
  const [sel, setSel] = useState<string | null>(null) // a table row's key
  const [tip, setTip] = useState<{ i: number; at: DOMRect } | null>(null)
  const [width, setWidth] = useState(800) // the chart's own width: a viewBox unit is a pixel, its text keeps its size
  const [more, setMore] = useState('') // the view (range, filters, grouping) whose table shows all its rows
  const chart = useRef<ResizeObserver | null>(null)
  const sized = useCallback((el: SVGSVGElement | null) => {
    chart.current?.disconnect()
    chart.current = el ? new ResizeObserver(([e]) => setWidth(Math.round(e!.contentRect.width) || 800)) : null
    if (el) chart.current!.observe(el)
  }, [])

  const from = range === 'custom' ? midnight(custom.from) : days(today, 1 - +range)
  const to = days(range === 'custom' ? midnight(custom.to) : today, 1) // the last day included
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone
  const asked = `${from}/${to}/${by}`
  useEffect(() => {
    let live = true
    if (!(to > from)) return
    fetchReport(client, { from, to, by, tz }).then(
      (x) => {
        if (!live) return
        ;(setM(x), setGot(asked), setErr(''))
      },
      (e) => live && (setGot(asked), setErr(msg(e))),
    )
    return () => void (live = false)
  }, [from, to, by, tick])
  // A host's first history scan fills in while we look.
  useEffect(() => {
    if (!m?.scanning.length) return
    const timer = setTimeout(() => setTick((n) => n + 1), 3000)
    return () => clearTimeout(timer)
  }, [m])

  const all = m?.rows ?? []
  const acct = (agent: string, id: string) => m?.accounts.find((a) => a.agent === agent && a.id === id)
  const rows = all.filter(
    (r) =>
      (!f.project || r.project.name === f.project)
      && (!f.account
        || (f.account.includes(':') ? accountKey(r.agent, r.account) === f.account : r.agent === f.account))
      && (!f.host || r.host === f.host)
      && (!f.state || r.state === f.state),
  )
  const uniq = <T extends string>(xs: T[]) => [...new Set(xs)].sort()
  const sum = totals(rows)
  const stale = !!m && got !== asked // the old range's numbers stay, dimmed, until the new one comes

  // Chart: keys ranked over the unfiltered range; the top ones keep a palette slot each.
  // ponytail: a new range or metric can still reorder the slots; pin them per key if that confuses.
  const ser = series(rows, stack, metric)
  const top = ranked(all, stack, metric)
  const shown = new Set(ser.flatMap((s) => s.parts.map((p) => p.key)))
  const slot = (k: string) => {
    const i = top.indexOf(k)
    return i < SERIES ? i + 1 : 0
  }
  const other = [...shown].some((k) => !slot(k))
  const name = (k: string) =>
    stack !== 'account'
      ? k
      : (() => {
          const [agent, ...id] = k.split(':')
          return accountLabel(m?.accounts ?? [], agent!, id.join(':'))
        })()
  const fmt = (v: number) => (metric === 'cost' ? usd(v) : short(v))
  // Dimmed: all but the isolated legend key's slot, else the selected row's when the table groups as the chart stacks;
  // nothing when that key left the chart (a filter).
  const litKey = iso ?? (sel !== null && group === stack ? sel : null)
  const lit = litKey === null ? null : litKey === '' ? (other ? 0 : null) : shown.has(litKey) ? slot(litKey) : null
  const ps = periods(from, to, by, tz)
  const bars = ps.map((period) => {
    const parts = ser.find((s) => s.period === period)?.parts ?? []
    const folded = new Map<number, { key: string; value: number }>() // by slot: "other" sums its keys
    for (const p of parts) {
      const s = slot(p.key),
        x = folded.get(s)
      folded.set(
        s,
        x ? { key: x.key, value: x.value + p.value } : { key: s ? name(p.key) : t('report.other'), value: p.value },
      )
    }
    return { period, parts: [...folded].sort(([a], [b]) => (a || 99) - (b || 99)).map(([s, x]) => ({ ...x, s })) }
  })
  const max = nice(Math.max(0, ...bars.map((b) => b.parts.reduce((a, p) => a + p.value, 0))))
  const W = width,
    H = 200,
    L = 56,
    B = 20,
    bw = (W - L) / Math.max(1, ps.length)
  const y = (v: number) => (max ? ((H - B - 12) * v) / max : 0) // 12: room for the top label
  const every = Math.ceil(ps.length / Math.min(10, Math.max(1, Math.floor((W - L) / 60)))) // at most ~10 period labels, each with 60 px

  // A project's own state across hosts: live on any, else removed on any, else outside duckdock.
  const projectState = (rs: HostRow[]) =>
    (['live', 'removed', 'external'] as const).find((x) => rs.some((r) => r.projectState === x))!
  const view = JSON.stringify([asked, f, group])
  const full = more === view // "more" holds for the view it was asked in
  const groups = pivot(rows, group, m?.accounts)
    .map((g) => ({
      ...g,
      v: Object.fromEntries(COLS.slice(1).map((c) => [c, cell(g.rows, c as Exclude<Col, 'key'>)])),
    }))
    .sort(
      (a, b) => (sort.c === 'key' ? a.name.localeCompare(b.name) : a.v[sort.c]! - b.v[sort.c]!) * (sort.desc ? -1 : 1),
    )
  const rename = async (rs: HostRow[], name: string) => {
    setNaming(null)
    // Every connected host keeps its own names, so the account is named on each, rows in range or not (the key
    // is harmless where it never shows); an empty name drops it, the account's charge day stays.
    const accounts = Object.fromEntries(
      [...new Set(rs.map((r) => accountKey(r.agent, r.account)))].map((k) => [k, { name: name.trim() || null }]),
    )
    const hosts = client.hosts().filter((h) => h.connected)
    const res = await Promise.allSettled(
      hosts.map((h) => client.call(h.name, 'settings.setHost', { patch: { accounts } })),
    )
    const bad = res.flatMap((x, i) => (x.status === 'rejected' ? [`${hosts[i]!.name}: ${msg(x.reason)}`] : []))
    setTick((n) => n + 1)
    setRenameErr(bad.join('\n'))
  }
  // A chip per filter set; the account's: one account or all of an agent's.
  const chip = {
    project: f.project,
    account: !f.account.includes(':')
      ? f.account && t('report.allOf', { agent: f.account })
      : (() => {
          const [ag, ...id] = f.account.split(':')
          return accountName(acct(ag!, id.join(':')), id.join(':'))
        })(),
    host: f.host,
    state: f.state && t(`report.state.${f.state as UsageState}`),
  }
  const chips = (Object.keys(chip) as (keyof typeof f)[]).filter((k) => f[k])
  return (
    <section
      className={`work report${stale ? ' stale' : ''}`}
      aria-label={t('usage.tab.report')}
      aria-busy={stale}
    >
      <UsageBar
        nav={nav}
        title={t('usage.tab.report')}
        close={close}
      />
      <div className="report-body">
        <div className="report-filters">
          <div className="hrow gap-2 flex-wrap">
            <Select
              label={t('report.range')}
              value={range}
              onChange={setRange}
              options={[
                { value: '7' as const, label: t('report.days', { n: 7 }) },
                { value: '30' as const, label: t('report.days', { n: 30 }) },
                { value: '90' as const, label: t('report.days', { n: 90 }) },
                { value: 'custom' as const, label: t('report.custom') },
              ]}
            />
            {range === 'custom' && (
              <>
                <input
                  className="input"
                  type="date"
                  aria-label={t('report.from')}
                  value={custom.from}
                  max={custom.to}
                  onChange={(e) => e.target.value && setCustom({ ...custom, from: e.target.value })}
                />
                <input
                  className="input"
                  type="date"
                  aria-label={t('report.to')}
                  value={custom.to}
                  min={custom.from}
                  onChange={(e) => e.target.value && setCustom({ ...custom, to: e.target.value })}
                />
              </>
            )}
            <Seg
              label={t('report.period')}
              value={by}
              onChange={setBy}
              options={[
                { value: 'day', label: t('report.byDay') },
                { value: 'week', label: t('report.byWeek') },
              ]}
            />
          </div>
          <div className="hrow gap-2 flex-wrap">
            <Select
              label={t('report.project')}
              value={f.project}
              onChange={(project) => setF({ ...f, project })}
              options={[
                { value: '', label: t('report.allProjects') },
                ...uniq(all.map((r) => r.project.name)).map((x) => ({ value: x, label: x })),
              ]}
            />
            <Select
              label={t('report.account')}
              value={f.account}
              onChange={(account) => setF({ ...f, account })}
              options={[
                { value: '', label: t('report.allAccounts') },
                ...uniq((m?.accounts ?? []).map((a) => a.agent)).flatMap((ag) => {
                  const agName = ag === 'typesafe' ? TYPESAFE_NAME : agentName(ag)
                  return [
                    { value: ag, label: t('report.allOf', { agent: agName }), aside: agName },
                    ...m!.accounts
                      .filter((a) => a.agent === ag)
                      .map((a) => ({
                        value: accountKey(a.agent, a.id),
                        label: `${accountName(a, a.id)}${a.label ? ` · ${a.label}` : ''} · ${t(`report.kind.${a.kind}`)}`,
                        aside: agName,
                      })),
                  ]
                }),
              ]}
            />
            <Select
              label={t('common.host')}
              value={f.host}
              onChange={(host) => setF({ ...f, host })}
              options={[
                { value: '', label: t('report.allHosts') },
                ...uniq(all.map((r) => r.host)).map((x) => ({ value: x, label: x })),
              ]}
            />
            <Select
              label={t('report.state')}
              value={f.state}
              onChange={(state) => setF({ ...f, state })}
              options={[
                { value: '', label: t('report.allStates') },
                ...(['live', 'archived', 'removed', 'external'] as UsageState[]).map((s) => ({
                  value: s,
                  label: t(`report.state.${s}`),
                })),
              ]}
            />
            {stale && (
              <span
                className="muted"
                role="status"
              >
                {t('common.loading')}
              </span>
            )}
          </div>
        </div>
        {chips.length > 0 && (
          <div className="chips">
            {chips.map((k) => (
              <button
                key={k}
                type="button"
                className="chip on"
                aria-label={t('report.clearFilter', { filter: chip[k] })}
                onClick={() => setF({ ...f, [k]: '' })}
              >
                {chip[k]}
                <Icon
                  name="x"
                  size={10}
                />
              </button>
            ))}
            {chips.length > 1 && (
              <button
                type="button"
                className="link muted"
                onClick={() => setF({ project: '', account: '', host: '', state: '' })}
              >
                {t('report.clearAll')}
              </button>
            )}
          </div>
        )}

        {err && <div className="banner err">{err}</div>}
        {renameErr && <div className="banner err">{renameErr}</div>}
        {m?.offline.length ? (
          <div className="banner">
            <span className="warn">!</span>
            <span className="grow">
              {t('report.offline', { hosts: m.offline.join(', ') })}
              <span className="muted"> {t('report.offlineHint')}</span>
            </span>
          </div>
        ) : null}
        {m?.scanning.length ? (
          <div className="banner">
            <span className="grow">
              {t('report.scanning', { hosts: m.scanning.join(', ') })}
              <span className="muted"> {t('report.scanningHint')}</span>
            </span>
          </div>
        ) : null}
        {m?.missing ? (
          <div className="banner">
            <span className="warn">!</span>
            <span className="grow">{tn('report.missing', m.missing)}</span>
          </div>
        ) : null}

        {!m ? (
          <Loading />
        ) : (
          <>
            <div className="kpis">
              <div className="kpi">
                <span className="xs muted">{t('report.cost')}</span>
                <span className="fig">{usd(sum.costUsd)}</span>
                {rows.some((r) => r.estimated) && <span className="xs muted">{t('report.estimated')}</span>}
                {sum.unpriced && <span className="xs muted">{t('report.unpriced')}</span>}
              </div>
              <div className="kpi">
                <span className="xs muted">{t('report.sessions')}</span>
                <span className="fig">{sum.sessions}</span>
              </div>
              <div className="kpi">
                <span className="xs muted">{t('report.messages')}</span>
                <span className="fig">{sum.messages}</span>
              </div>
              <div className="kpi">
                <span className="xs muted">{t('report.tokens')}</span>
                <span className="fig">{short(allTokens(sum.tokens))}</span>
                <span className="xs muted">
                  {t('report.tokenSplit', {
                    in: short(sum.tokens.in),
                    out: short(sum.tokens.out),
                    cache: short(sum.tokens.cacheRead + sum.tokens.cacheWrite),
                  })}
                </span>
              </div>
            </div>

            {!rows.length ? (
              <Empty>
                {t('report.empty')}
                <div className="muted">{t('report.emptyHint')}</div>
              </Empty>
            ) : (
              <>
                <div className="report-chart-bar">
                  <Seg
                    label={t('report.stackBy')}
                    value={stack}
                    onChange={(v) => (setStack(v), setIso(null))}
                    options={[
                      { value: 'project', label: t('report.byProject') },
                      { value: 'account', label: t('report.byAccount') },
                      { value: 'model', label: t('report.byModel') },
                      { value: 'provider', label: t('report.byProvider') },
                    ]}
                  />
                  <Seg
                    label={t('report.metric')}
                    value={metric}
                    onChange={setMetric}
                    options={[
                      { value: 'cost', label: t('report.cost') },
                      { value: 'tokens', label: t('report.tokens') },
                      { value: 'messages', label: t('report.messages') },
                    ]}
                  />
                  <div className="report-legend">
                    {[
                      ...top
                        .slice(0, SERIES)
                        .flatMap((k, i) => (shown.has(k) ? [{ k, s: i + 1, label: name(k) }] : [])),
                      ...(other ? [{ k: '', s: 0, label: t('report.other') }] : []),
                    ].map(({ k, s, label }) => (
                      <button
                        key={s}
                        type="button"
                        className="btn ghost sm"
                        aria-pressed={iso === k}
                        title={t('report.isolate')}
                        onClick={() => setIso(iso === k ? null : k)}
                      >
                        <i style={{ background: `var(--series-${s || 'other'})` }} />
                        {label}
                      </button>
                    ))}
                  </div>
                </div>
                <svg
                  ref={sized}
                  className="report-chart"
                  viewBox={`0 0 ${W} ${H}`}
                  role="img"
                  aria-label={t('report.chart')}
                  tabIndex={0}
                  onFocus={(e) => e.currentTarget.matches(':focus-visible') && showBar(e.currentTarget, (n) => n)}
                  onBlur={() => setTip(null)}
                  onKeyDown={(e) => {
                    if (e.metaKey || e.ctrlKey || e.altKey) return
                    const to = {
                      ArrowLeft: (n: number) => n - 1,
                      ArrowRight: (n: number) => n + 1,
                      Home: () => 0,
                      End: (_: number, count: number) => count - 1,
                    }[e.key]
                    if (to) (e.preventDefault(), showBar(e.currentTarget, to))
                  }}
                >
                  {/* the bars as text, for a screen reader */}
                  <desc>
                    {bars
                      .filter((b) => b.parts.length)
                      .map((b) => `${b.period}: ${b.parts.map((p) => `${p.key} ${fmt(p.value)}`).join(', ')}`)
                      .join('; ')}
                  </desc>
                  {[0, 0.5, 1].map((q) => (
                    <g key={q}>
                      <line
                        x1={L}
                        x2={W}
                        y1={H - B - y(max * q)}
                        y2={H - B - y(max * q)}
                        className="grid"
                      />
                      <text
                        x={L - 6}
                        y={H - B - y(max * q) + 4}
                        textAnchor="end"
                      >
                        {metric === 'cost' && max >= 10 ? `$${Math.round(max * q)}` : fmt(max * q)}
                      </text>
                    </g>
                  ))}
                  {bars.map((b, i) => {
                    let at = H - B
                    const x = L + i * bw + bw * 0.15
                    // the whole column hovers: one tooltip per bar
                    return (
                      <g
                        key={b.period}
                        className={tip?.i === i ? 'on' : undefined}
                        {...(b.parts.length && {
                          'data-bar': i,
                          onMouseEnter: (e) => setTip({ i, at: e.currentTarget.getBoundingClientRect() }),
                          onMouseLeave: () => setTip(null),
                        })}
                      >
                        {b.parts.length > 0 && (
                          <rect
                            className="hit"
                            x={L + i * bw}
                            y={0}
                            width={bw}
                            height={H - B}
                          />
                        )}
                        {b.parts.map((p) => {
                          const h = y(p.value)
                          at -= h
                          // a 2 px gap between stacked parts, in the surface color
                          return (
                            <rect
                              key={p.s}
                              x={x}
                              y={at}
                              width={bw * 0.7}
                              height={Math.max(0, h - 2)}
                              rx={0}
                              className={lit !== null && p.s !== lit ? 'faded' : undefined}
                              style={{ fill: `var(--series-${p.s || 'other'})` }}
                            />
                          )
                        })}
                        {i % every === 0 && (
                          <text
                            x={x + bw * 0.35}
                            y={H - 4}
                            textAnchor="middle"
                          >
                            {b.period.slice(5)}
                          </text>
                        )}
                      </g>
                    )
                  })}
                </svg>
                {tip && bars[tip.i] && (
                  <Popover
                    role="tooltip"
                    className="report-tip"
                    anchor={tip.at}
                    side="right"
                    focus={false}
                    close={() => setTip(null)}
                  >
                    <b>{bars[tip.i]!.period}</b>
                    {bars[tip.i]!.parts.map((p) => (
                      <div key={p.s}>
                        <span>
                          <i style={{ background: `var(--series-${p.s || 'other'})` }} />
                          {p.key}
                        </span>
                        <span>{fmt(p.value)}</span>
                      </div>
                    ))}
                    <div className="report-tip-total">
                      <span>{t('report.total')}</span>
                      <span>{fmt(bars[tip.i]!.parts.reduce((a, p) => a + p.value, 0))}</span>
                    </div>
                  </Popover>
                )}
                <div className="report-chart-bar">
                  <b>{t('report.breakdown')}</b>
                  <span className="grow" />
                  <span className="muted">{t('report.groupByShort')}</span>
                  <Seg
                    label={t('report.groupBy')}
                    value={group}
                    onChange={(v) => (setGroup(v), setSel(null))}
                    options={[
                      { value: 'project', label: t('report.byProject') },
                      { value: 'account', label: t('report.byAccount') },
                      { value: 'model', label: t('report.byModel') },
                      { value: 'provider', label: t('report.byProvider') },
                    ]}
                  />
                </div>
                <div className="report-scroll">
                  <table className="table report-table">
                    <thead>
                      <tr>
                        {COLS.map((c) => (
                          <th
                            key={c}
                            className={c === 'key' ? undefined : 'num'}
                            aria-sort={sort.c === c ? (sort.desc ? 'descending' : 'ascending') : undefined}
                          >
                            <button
                              className="link"
                              onClick={() => setSort({ c, desc: sort.c === c ? !sort.desc : c !== 'key' })}
                            >
                              {c === 'key' ? t(`report.${group}`) : t(`report.col.${c}`)}
                              {c === 'cost' && rows.some((r) => r.estimated) && (
                                <span
                                  className="muted"
                                  title={t('report.estimated')}
                                >
                                  {' ≈'}
                                </span>
                              )}
                              {sort.c === c ? (sort.desc ? ' ↓' : ' ↑') : ''}
                            </button>
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {(full ? groups : groups.slice(0, ROWS)).map((g) => {
                        const r0 = g.rows[0]!,
                          a = group === 'account' ? acct(r0.agent, r0.account) : undefined
                        const ps = group === 'project' ? projectState(g.rows) : 'live'
                        const pick = () => setSel(sel === g.key ? null : g.key)
                        // a row selects on click or enter/space; its rename keeps its own
                        return (
                          <tr
                            key={g.key}
                            tabIndex={0}
                            aria-selected={sel === g.key}
                            className={sel === g.key ? 'sel' : undefined}
                            title={ps !== 'live' ? t(`report.project.${ps}`) : undefined}
                            onClick={(e) => (e.target as Element).closest('input, button') || pick()}
                            onKeyDown={(e) =>
                              e.target === e.currentTarget
                              && (e.key === 'Enter' || e.key === ' ')
                              && (e.preventDefault(), pick())
                            }
                          >
                            <td className={ps !== 'live' ? 'mono muted' : 'mono'}>
                              <span className="hrow gap-2">
                                {group === 'project' && (
                                  <span
                                    className="report-st"
                                    role={ps !== 'live' ? 'img' : undefined}
                                    aria-label={ps !== 'live' ? t(`report.project.${ps}`) : undefined}
                                  >
                                    {ps !== 'live' && (
                                      <Icon
                                        name={STATE_ICON[ps]}
                                        size={14}
                                      />
                                    )}
                                  </span>
                                )}
                                {naming?.key === g.key ? (
                                  <input
                                    className="input"
                                    autoFocus
                                    value={naming.name}
                                    aria-label={t('report.rename')}
                                    onChange={(e) => setNaming({ key: g.key, name: e.target.value })}
                                    onBlur={() => setNaming(null)}
                                    onKeyDown={(e) => {
                                      if (e.key === 'Enter') void rename(g.rows, naming.name)
                                      if (e.key === 'Escape') setNaming(null) // main.tsx's overlay Esc skips this field
                                    }}
                                  />
                                ) : (
                                  <span>{g.name}</span>
                                )}
                                {group === 'account' && g.rows.some((r) => r.assumed) && (
                                  <span
                                    className="muted"
                                    title={t('report.assumedHint')}
                                    aria-label={t('report.assumedHint')}
                                  >
                                    *
                                  </span>
                                )}
                                {a && <span className="badge">{t(`report.kind.${a.kind}`)}</span>}
                                {a && naming?.key !== g.key && (
                                  <IconButton
                                    icon="pencil"
                                    label={t('report.rename')}
                                    onClick={(e) => (
                                      e.stopPropagation(),
                                      setNaming({ key: g.key, name: a.name ?? '' })
                                    )}
                                  />
                                )}
                              </span>
                            </td>
                            {COLS.slice(1, -1).map((c) => (
                              <td
                                key={c}
                                className="num"
                              >
                                {c === 'sessions' || c === 'messages' ? g.v[c] : short(g.v[c]!)}
                              </td>
                            ))}
                            <td className="num">{cost(g.rows, false)}</td>
                          </tr>
                        )
                      })}
                      {!full && groups.length > ROWS && (
                        <tr className="report-more">
                          <td colSpan={COLS.length}>
                            <button
                              type="button"
                              className="link muted"
                              onClick={() => setMore(view)}
                            >
                              {tn('report.more', groups.length - ROWS, {
                                cost: cost(
                                  groups.slice(ROWS).flatMap((g) => g.rows),
                                  false,
                                ),
                              })}
                            </button>
                          </td>
                        </tr>
                      )}
                    </tbody>
                    <tfoot>
                      <tr className="strong">
                        <td>{t('report.total')}</td>
                        {COLS.slice(1, -1).map((c) => (
                          <td
                            key={c}
                            className="num"
                          >
                            {c === 'sessions' || c === 'messages'
                              ? cell(rows, c)
                              : short(cell(rows, c as Exclude<Col, 'key'>))}
                          </td>
                        ))}
                        <td className="num">{cost(rows, false)}</td>
                      </tr>
                    </tfoot>
                  </table>
                </div>
                {group === 'project' && groups.some((g) => projectState(g.rows) !== 'live') && (
                  <div className="report-keys muted">
                    {(['removed', 'external'] as const).map((x) => (
                      <span key={x}>
                        <Icon
                          name={STATE_ICON[x]}
                          size={14}
                        />
                        {t(`report.project.${x}`)}
                      </span>
                    ))}
                  </div>
                )}
                {group !== 'account' && rows.some((r) => r.assumed) && (
                  <div className="muted">{t('report.assumedNote')}</div>
                )}
              </>
            )}
          </>
        )}
      </div>
    </section>
  )
}
